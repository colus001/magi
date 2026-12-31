# Publishing the Magi site

| Host                  | Owner                         | Purpose                                           |
| --------------------- | ----------------------------- | ------------------------------------------------- |
| `magi.bvlt.run`       | Cloudflare Worker `magi-site` | Homepage, downloads and `/docs/`                  |
| `cloud.magi.bvlt.run` | Existing Disco Cloud project  | Web app, API, SSE, authentication and attachments |

The Worker serves `apps/site/dist` first. Its only dynamic routes are in
[`worker.ts`](../apps/site/worker.ts). It needs no application credentials, storage
bindings or access to the Cloud backend. Never add third-party scripts to the former
app origin: browsers may still have data associated with it.

## Prepare and rehearse

From the workspace root, use the pinned Node and pnpm versions:

```sh
pnpm install --frozen-lockfile
pnpm check --filter=@magi/site... --output-logs=errors-only
pnpm --filter @magi/site worker:check
```

The last command runs Wrangler in dry-run mode and does not publish. Review the
desktop links in `apps/site/src/release.ts` against the public release assets.
The site and the downloadable desktop app have independent source tags.

## First cutover

1. Record the existing DNS, proxy and Disco configuration privately. Back up
   PostgreSQL and attachments and verify recovery. Keep the same project, Firebase
   project and hosted `authDomain`, database, schema, attachment volume and
   `MAGI_CLOUD_CREDENTIAL_KEY`. Avoid concurrent servers writing to the same data.
2. Configure `cloud.magi.bvlt.run` on the existing Disco project. Verify DNS and
   TLS for that exact name. A certificate for `*.bvlt.run` does not cover it.
   For Cloudflare DNS-only, use the origin's valid certificate. For proxied DNS,
   verify edge coverage too, preserve Host and check SSE streaming.
3. Add the new hostname to Firebase Authentication's authorized domains. Check
   third-party callback registrations, including `/api/mcp/openfolio/callback`
   if enabled. Keep the registered desktop loopback and mobile OAuth callbacks.
4. Drain active runs and announce the sign-in change. Set
   `MAGI_CLOUD_ORIGIN=https://cloud.magi.bvlt.run` in Disco and restart the existing
   service. Check any `MAGI_CLOUD_ALLOWED_HOSTS` and `MAGI_CLOUD_ALLOWED_ORIGINS`
   overrides; the static site should have no privileged API access.
5. Verify `/api/health`, `/api/auth/config` and `/.well-known/oauth-authorization-server`
   at the new address. Sign in with a test account and verify existing chats,
   an attachment, provider status, streamed replies, desktop and mobile sign-in.
   Confirm an unrelated account cannot see the test data. Keep the old Firebase
   authorization available through the rollback window.
6. Only after these checks, release the old hostname from Disco and remove any
   conflicting DNS record at `magi.bvlt.run` just before publishing. Leave the
   new Cloud DNS record intact. Wrangler creates the exact Workers Custom Domain
   in the active Cloudflare zone; do not assign a wildcard route.

## Publish

Configure the GitHub `site-production` environment for `main` with reviewer
approval, a `CLOUDFLARE_ACCOUNT_ID` variable and a scoped `CLOUDFLARE_API_TOKEN`
secret for Workers Scripts and the target zone's Workers routes/custom domain.
Use a public `site-vX.Y.Z` tag at the current `main` commit. From GitHub Actions,
run **Publish Magi site** on `main` and supply that tag. Pushes do not deploy.
The workflow verifies the tag, builds with `MAGI_SITE_SOURCE_REF`, runs a dry run
and checks the new Cloud identity and OAuth endpoints before publishing.

Verify `/`, `/docs/ko/`, a nested guide, and the source link in a signed-out browser.
Check that `/api/auth/config`, `/oauth/token` and OAuth discovery on the site return
`410` without a redirect. A legacy `/s/<id>` or `/t/<id>` bookmark should redirect
to the equivalent Cloud page without query or fragment data. `/sw.js` retires
the old shell cache when the browser updates it. Keep it available for returning users.

Users select the new server and sign in with the same account. Older apps can
enter the new address manually. Reinstall home-screen shortcuts from Cloud.
No archive transfer or credential copying is needed. After the rollback window,
remove the previous hostname from Firebase's authorized domains.

## Rollback

For a site-only issue, restore the prior Worker version and its assets. For a failed
first cutover, detach the Worker's custom domain before restoring the previous DNS
and Disco hostname, Cloud origin and callback registrations. Verify identity,
login, attachment reads and streaming again. Preserve the live database and
volume, including any new writes. Tell users which origin to select.
