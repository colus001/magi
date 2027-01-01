# Magi

[한국어](README.ko.md) · [Downloads](https://github.com/colus001/magi/releases) · [Self-hosting](docs/self-hosting.md) · [Privacy](docs/privacy.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Chat with different AI models in the same conversation. Run Magi on your own
computer without a Magi account, or connect to a cloud server you choose.
The web app and Electron desktop app share a UI. The native iOS client is
available as Expo source.

- Switch providers between turns without losing messages, files or citations.
- Answer grouped questions, select follow-ups and search past conversations.
- Review or forget learned preferences. Connect OpenFolio or other HTTPS MCP
  services and inspect proposed changes before approving them.
- Read public pages, search the web, analyze files and export conversation archives.

**Try it locally** with Node.js 24.15.0 and pnpm 10.33.4:

```sh
git clone https://github.com/colus001/magi.git
cd magi
pnpm install --frozen-lockfile
pnpm start
```

Open <http://127.0.0.1:4121>, connect a provider in Settings and choose a model.
Inference and search services may charge you. Local storage does not make remote
inference offline. Keep the account-free API on loopback unless you have set up
your own access controls.

**License:** Copyright © 2026 Magi contributors. Free software under the
[GNU Affero General Public License version 3 only](LICENSE), without warranty.
See [distribution and corresponding source](docs/licensing.md) and
[third-party notices](THIRD_PARTY_NOTICES.md). The [changelog](CHANGELOG.md)
lists public releases.

The product and architecture are defined in [DESIGN.md](DESIGN.md). Current MVP
work is tracked in [TODO.md](TODO.md).
The iOS-first React Native + Expo development plan is tracked in
[MOBILE_TODO.md](MOBILE_TODO.md).

The interface supports English, Korean, Japanese, and Simplified Chinese. It follows
your device/browser language by default. Choose Settings > General > Language on web
and Desktop, or Settings > Language on iOS, to override it for that device. Changing
the interface language preserves conversation content, drafts, and model selection;
it does not instruct the model to answer in a different language.

## Requirements

- Node.js 24.15 or newer
- pnpm 10.33.4 or newer

## Development

```sh
pnpm install
pnpm dev
```

`pnpm dev` prints the available development modes without starting services.
Choose the runtime you want to develop:

```sh
pnpm dev:local     # Browser UI and local API
pnpm dev:desktop   # Electron UI and its embedded local API
pnpm dev:cloud     # Cloud API
pnpm dev:web       # Vite web UI only
pnpm dev:site      # Product site only (http://127.0.0.1:3439)
pnpm dev:server    # Local API only
pnpm dev:mobile    # Local API + web connection UI + Expo + iOS simulator
```

The standalone product site in `apps/site` uses scripted example conversations and
links to the hosted web app. Run `pnpm build --filter=@magi/site...` to generate
`apps/site/dist` for a static host. `MAGI_SITE_PORT` overrides the development port;
`pnpm --filter @magi/site preview` uses `MAGI_SITE_PREVIEW_PORT` (default `3440`).
For publication, build from a clean, published tag with `MAGI_SITE_SOURCE_REF` set to
that tag so the footer offers matching site source. Verify the separate desktop tag and
installer names in `apps/site/src/release.ts` against the published GitHub release.
See the [Cloudflare Workers deployment and Cloud migration checklist](docs/site-deployment.md)
before assigning the product domain.

The guide starts at `/docs/` (English), `/docs/ko/`, `/docs/ja/` and `/docs/zh-Hans/`.
Each language has a Markdown file under `apps/site/docs`. Keep top-level chapters in the
order of `apps/site/src/docs/paths.ts` and second-level sections aligned across translations.
The build renders a directory with `index.html` for each chapter. Serve directory indexes
and preserve trailing slashes. Search runs inside the browser.

`dev:local`, `dev:desktop`, and `dev:mobile` open the same local data directory. Run only
one of them at a time. Desktop development loads the Vite server for HMR while
the Electron main process owns the local API.

Use these root development commands for backend work. Turbo watch rebuilds shared
packages, including prompt resources, before restarting the dependent API or
Electron process. Vite keeps its own HMR. Prompt resources are loaded as an
immutable set at backend startup, so a running process cannot mix cached code
with a newly edited on-disk prompt contract. A development process started with
an earlier command needs one stop/start to pick up this watch configuration.
Active work interrupted by a backend restart resumes only through its saved
recovery controls.

Default local endpoints:

- Web: `http://127.0.0.1:3436`
- API: `http://127.0.0.1:4121`

Native iOS setup and the Metro port override are documented in
[apps/mobile/README.md](apps/mobile/README.md).

Override them with `MAGI_WEB_PORT`, `MAGI_WEB_PREVIEW_PORT`, `MAGI_API_PORT`,
`MAGI_API_HOST`, `MAGI_API_URL`, and `MAGI_WEB_ROOT`.
Set `MAGI_SERVER_NAME` to change the server name shown in the interface.
The local entrypoint defaults to loopback and also supports personal self-hosting
on a configured network interface or behind a reverse proxy; see below.
OpenAI browser OAuth uses its registered loopback callback port `1455`; controlled
environments may override it with `MAGI_OPENAI_OAUTH_PORT`.

The backend is split into two deployable applications. `apps/local` owns the
account-free personal server and local files; `apps/cloud` owns Firebase sessions,
PostgreSQL, and encrypted cloud credentials. Both compose the HTTP and streaming
boundary from `packages/api` and use the same `packages/chat`, `packages/storage`,
and `packages/llm` behavior.

## Local Startup

Build and run the production-like local application with one command:

```sh
pnpm start
```

This builds the workspace, then starts the loopback API on
`http://127.0.0.1:4121`. The API serves the built `apps/web/dist` from that same
origin, including conversation deep links. `pnpm start:built` starts an existing
workspace build without rebuilding. Startup fails if the web build or its
`index.html` is missing. This is separate from `pnpm dev:local`, which keeps Vite's
development server and API proxy flow and does not require a production web build.

The combined server accepts only `GET` and `HEAD` for static files. Hashed
assets are immutable-cached and `index.html` is no-cache. API paths never use
the SPA fallback; missing files with extensions return 404. Set `MAGI_WEB_ROOT`
only when serving a different trusted web build directory.

## Personal Self-Hosting (Tailscale, LAN, Or Reverse Proxy)

With a current Docker Engine and Compose, run `docker compose up -d --wait` at the
repository root, then open <http://127.0.0.1:4121>. This builds the personal server
with a separate SQLite volume. Quit Desktop first if it occupies that port, or
set `MAGI_API_PORT` in `.env`. See the [setup guide](docs/self-hosting.md) for
[AI agent prompts](docs/self-hosting.md#delegate-setup-to-an-ai-agent), backups
and the separate multi-user Cloud configuration.

The local runtime can serve your other devices using the same SQLite database,
attachments, and provider connections. It requires neither a Magi account nor
Firebase or PostgreSQL. The host machine stores the data and executes conversations;
it must stay running while you use it remotely. Everyone who can reach this
account-free server has access to the same data and settings. Use your Tailscale
access policy, private network, or authenticated reverse proxy to control access.

### Tailscale Serve

Keep Magi listening on loopback and set its externally reachable origin:

```sh
MAGI_LOCAL_ORIGIN=https://your-host.your-tailnet.ts.net pnpm start
```

In another terminal on that host, expose it within your tailnet:

```sh
tailscale serve --bg http://127.0.0.1:4121
```

Use the actual HTTPS origin assigned by Tailscale Serve for `MAGI_LOCAL_ORIGIN`.
Open that URL from a Tailscale-connected phone or computer, or install its PWA.
This uses Serve's tailnet access, not public Tailscale Funnel exposure.

### Direct Tailscale Or LAN Access

Bind to the host's reachable IP address instead of loopback:

```sh
MAGI_API_HOST=100.64.0.10 pnpm start
```

Open `http://100.64.0.10:4121` from another connected device. The listen hostname
is automatically allowed. For a wildcard listener (for example in a container),
declare the externally reachable origin or exact hostnames:

```sh
MAGI_API_HOST=0.0.0.0 \
MAGI_LOCAL_ORIGIN=http://192.168.1.20:4121 \
MAGI_LOCAL_ALLOWED_HOSTS=magi.home \
pnpm start
```

Use HTTPS through Tailscale Serve or another reverse proxy for PWA installation
and browser secure-context features on remote devices.

### Network Configuration

| Variable                     | Purpose                                                                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAGI_API_HOST`              | Listen interface or hostname; defaults to `127.0.0.1`. Supports specific IPs, `0.0.0.0`, and IPv6 `::`.                                         |
| `MAGI_API_PORT`              | Listen port; defaults to `4121` and fails on collision.                                                                                         |
| `MAGI_LOCAL_ORIGIN`          | Exact browser-facing HTTP(S) origin. Also allows its hostname and browser Origin, including when a proxy rewrites Host.                         |
| `MAGI_LOCAL_ALLOWED_HOSTS`   | Additional comma-separated exact hostnames/IPs, without schemes, ports, or paths. IPv6 addresses must be bracketed. Wildcards are not accepted. |
| `MAGI_LOCAL_ALLOWED_ORIGINS` | Additional comma-separated exact HTTP(S) origins for trusted browser applications. Usually unnecessary for the same-origin web UI.              |
| `MAGI_SERVER_NAME`           | Display name, for example `Home Magi`.                                                                                                          |

Local loopback hostnames remain allowed. A wildcard listen address does not allow
arbitrary Host headers; configure the addresses clients actually use. Behind an
HTTPS proxy, set `MAGI_LOCAL_ORIGIN` to the browser-facing HTTPS origin. Magi does
not infer trusted addresses from `Forwarded` or `X-Forwarded-*` headers. Preserve
streaming responses without buffering and allow long-lived `/api/*/events`
connections. Host and Origin validation remain active; neither is user authentication.

Remote-access configurations offer **ChatGPT Pro/Plus (headless)** and API-key
setup. The browser OAuth method is available only in loopback-only configurations,
because its registered callback must reach the server's `localhost:1455`.
Existing provider credentials continue to work. The separate Magi Cloud connection
broker also uses a loopback callback: initiating a new Cloud account connection
requires a browser on the server machine and a loopback-accessible listener.
Alternatively, open the Cloud server's own web app directly on your remote device.

## Desktop

Run the Electron application with the Vite renderer and embedded local API:

```sh
pnpm dev:desktop
```

Create Apple Silicon and Intel `.dmg` and `.zip` packages on macOS:

```sh
pnpm package:desktop
```

On Windows or Linux x64, build the shared dependencies first, then run the
packaging command for the current operating system:

```sh
pnpm build --filter=@magi/desktop... --filter=@magi/web...
pnpm --filter @magi/desktop package:win   # Windows NSIS installer
pnpm --filter @magi/desktop package:linux # Linux AppImage and .deb
```

Packages are written to `apps/desktop/release`. The desktop app embeds the
local server and shared web build. It uses the same data directory as `pnpm start`
(`%LOCALAPPDATA%\Magi` on Windows, `${XDG_DATA_HOME:-~/.local/share}/magi` on macOS and Linux), so existing
conversations, attachments, provider credentials, research settings, and cloud
connections continue
in place. Stop the command-line local server before opening the desktop app; the
exclusive data lock intentionally prevents both processes from opening the same
data. Electron's server list remains in its browser profile and may need to be
configured again.

When Desktop selects and signs in to a Cloud server, that Cloud account automatically
uses the connected Desktop for public webpage reads, including conversations started
from web or mobile. Requests leave from the PC's network; conversations, model calls,
and tool results remain on Cloud. Desktop connects outward using its existing Cloud
OAuth connection, so no inbound port or paid proxy is needed. If Desktop is unavailable
or delivery fails, Cloud reads the page instead. The chat header distinguishes Desktop
ready, request delivery, active reading, and Cloud continuation; research activity shows
the source currently being read. Settings show Desktop availability, and completed page
reads identify whether they ran on Desktop or Cloud. This first
`webfetch` reader uses HTTP extraction. Connected Desktop additionally provides agent-only Chromium tools for
public JavaScript pages: open, viewport snapshot, click, fill, scroll and close, plus Network request/response and
Console inspection. These use isolated temporary browser sessions, not your Magi or system-browser login.
Cloud browser sessions stay on the Desktop that opened them; disconnects interrupt them instead of replaying
actions or falling back to Cloud. Search uses the Cloud account's existing Exa integration.

Run the offline Chromium integration check with `pnpm --filter @magi/desktop test:browser` after building
the workspace. It uses real Electron Chromium and fixture HTTP to verify page interaction, Network/Console,
Cloud delivery, branch isolation and blocked private redirects.

### Desktop releases

Download from the [Magi site](https://magi.bvlt.run/#download) or browse
[all GitHub releases](https://github.com/colus001/magi/releases). The site
automatically selects the newest complete stable desktop version, or the
newest complete preview when no stable build is available.
Choose `mac-arm64` for Apple Silicon,
`mac-x64` for Intel, `win-x64` for Windows, or `linux-x86_64` (AppImage) or
`linux-amd64` (Debian) for Linux. Check the downloaded file against `SHA256SUMS`
using `shasum -a 256`, `Get-FileHash -Algorithm SHA256`, or `sha256sum`.
For AppImage, make the downloaded file executable before launching it.

To release, update `apps/desktop/package.json` and the matching `magiSourceUrl`
in `packages/chat/src/contracts.ts` to a new `X.Y.Z` version, merge
through `develop` into `main`, then tag the reviewed commit. For example:

```sh
git fetch origin main --tags
git tag -a desktop-v0.1.0 origin/main -m "Magi Desktop 0.1.0"
git push origin refs/tags/desktop-v0.1.0
```

The Desktop release workflow validates the version, source offer and
commit ancestry. It runs packaged startup, web, conversation and attachment tests
on four native runners. It checks the artifact hashes again before publishing all
seven files and `SHA256SUMS` together. Pull requests to `develop` changing the
workflow, desktop manifest or package smoke test run the builds without publishing.
An ordinary branch push does not publish a desktop release.

Create a GitHub Actions environment named `macos-release`. In its deployment
rules, select tags matching `desktop-v*` only. Restrict who can create these
tags: anyone who can run arbitrary workflows on an allowed tag can access the
signing secrets. Store the following as **environment secrets**. Encode binary
files as single-line base64. Keep the original keys outside the checkout.

- `MAC_CERTIFICATE_BASE64`: Developer ID Application certificate and private key
  exported as a password-protected `.p12`.
- `MAC_CERTIFICATE_PASSWORD`: password for the `.p12`.
- `APPLE_API_KEY_BASE64`: App Store Connect team API key (`.p8`).
- `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`: key ID and issuer ID for that key.

Tagged Mac builds require all five secrets. Each runner signs and notarizes
the app before packaging, then signs and notarizes the DMG. Stapled tickets and
Gatekeeper assessments must pass before publication. PR builds use ad hoc
signatures without the release environment.

Windows signing uses optional repository secrets `WIN_CERTIFICATE_BASE64`
(Authenticode `.pfx`) and `WIN_CERTIFICATE_PASSWORD`. The job verifies both
the app and installer when configured. An unsigned Windows build marks the
release as a pre-release. Check the release notes for each version's signing status.

## Server Selection And PWA

The sidebar shows the current Magi server. **Switch Magi server** saves complete HTTP(S)
origins and changes the server used by the app without changing the address bar's origin.
The selected server owns the visible conversations, attachments, provider credentials,
account authorization boundary, streams, and model execution. Requests go directly from
the browser to that server; Magi does not proxy APIs or forward provider keys, optimistic
messages, or active runs between servers.

Each cloud server owns its account login and exposes Magi's OAuth Authorization Code +
PKCE connection facade. Local mode never shows Magi account sign-in. When a local or
desktop app selects an unauthenticated cloud, the app opens that cloud's sign-in in the
system browser and receives the short-lived code on its exact loopback callback. The
local server stores origin-keyed access and rotating refresh credentials in private
`cloud-auth.json`; refresh credentials never enter the browser, while access credentials
are supplied on demand and kept only in memory. Disconnecting revokes the remote token
family and removes the local credential. A cloud-hosted web app uses its same-origin
account session; cross-cloud web selection temporarily retains the constrained popup
connection path until HTTPS browser callbacks are implemented.
Cloud CORS allows public server discovery and bearer-authenticated requests while
unlisted cross-origin cookie requests remain blocked. `MAGI_CLOUD_ALLOWED_ORIGINS` is
needed for an additional trusted browser return origin or cookie-authenticated origin;
Magi's registered default local app origins are accepted automatically. Personal servers
default to loopback and do not expose data to arbitrary websites. Set
`MAGI_LOCAL_ALLOWED_ORIGINS` to an exact comma-separated allowlist only when another
trusted Magi web origin needs direct access to the personal server.

A local conversation is not automatically copied to a cloud server. Use **Export
archive** on the source server and **Restore archive** on the destination when an
explicit transfer is needed. A conversation URL may not exist on another server; Magi
shows it as missing instead of recreating or importing it silently.

The production web build is installable as a PWA. Its service worker caches only the
same-origin application shell and static assets. Every `/api/*` request, non-GET request,
and cross-origin request bypasses Cache Storage, so authenticated conversation data and
provider settings are never served from the PWA cache. The shell can open without a
network connection, but chatting, account checks, and server data require the selected
server to be reachable.

On mobile, `localhost` refers to the mobile device rather than the user's PC. A PC-hosted
Magi can be selected from mobile only through a separately configured reachable, trusted
HTTP(S) origin. Selecting Magi Cloud is the normal way to continue while the PC is off.

## Providers, Search, And Attachments

Configure providers from the local Settings screen, or use the provider API
keys supported by the server's environment-backed setup, including
`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`,
`XAI_API_KEY`, and the catalog's other provider-specific `*_API_KEY` variables.
Azure and Cloudflare integrations also require their documented resource,
account, gateway, or base URL settings. Stored provider credentials are kept
in private `auth.json`; they are not in the conversation database or served to
the browser. OpenAI ChatGPT browser OAuth uses the loopback callback on port `1455`;
personal self-hosting uses headless device login or an API key instead.

`webfetch` is always available for reading HTTP(S) pages. Local execution also exposes
the Hena-derived `search_web` tool without requiring a credential, selecting an anonymous
Exa or Parallel MCP endpoint deterministically for each conversation. Set
`MAGI_WEBSEARCH_PROVIDER=exa|parallel` to choose one explicitly. Configuring Exa in
Settings or with `EXA_API_KEY` uses the direct Exa API; `PARALLEL_API_KEY` optionally
authenticates Parallel. Stored Exa keys remain in private `research-auth.json`. A cloud
server exposes `search_web` only when its owning account has an encrypted Exa key.
Search responses are limited to 512 KiB, fetched pages to 2 MiB and 500,000 characters,
with at most three redirects. Local fetches may reach private and loopback HTTP(S)
destinations; cloud fetches retain DNS-pinned public-destination and metadata-service
blocking on every redirect.

For complex, multi-source, or current-information requests, the parent model can use
the foreground `task` tool. Magi records that work as a durable research branch in the
same conversation, using the parent's selected model and a fixed web-only profile.
Open the dedicated **Research agent** card to enter its read-only transcript, including
reasoning, searches, page reads, duration, errors, evidence, and source links. The parent
conversation remains selected and is available from the transcript breadcrumb and Back link.
Research branches cannot be prompted or retried independently and do not run in the
background. A paused child resumes under its parent rather than creating another branch. Independent web calls in one
provider batch may run concurrently after their complete checkpoint is durable. The
last bounded model step has no tools and synthesizes available evidence instead of
discarding partial work when the step or tool budget is reached.

## Long-Running And Paused Work

Conversation and research runs have no aggregate elapsed-time deadline. Each provider
invocation instead pauses if it produces no event for five minutes. A completely silent
invocation is retried once; an invocation that already streamed output is never retried
automatically. Existing retryable HTTP-status handling remains separate.

- **Pause** waits for the current provider or already-started read-only tool work to reach a durable boundary.
- **Continue** resumes the same run and reuses settled research results and saved partial output.
- **Stop** cancels immediately.
- **Start over** creates a new attempt and can use a different selected model.

The conversation index marks Working and Paused sessions. The selected conversation
shows queued, provider, response, research, and pausing states. Recoverable provider,
credential, context, tool, and server-restart problems pause with an explanation instead
of discarding completed work. Continue is always explicit; Magi does not automatically
resume paused work after restart.

The first prompt also schedules a separate, bounded AI title request using that prompt's
model. It uses Hena's title prompt without a small output-token cap or forced tool-choice
option. It does not block the response, create transcript messages, or overwrite a title
renamed by the user. Empty or failed title generation keeps the existing title instead of
copying the first question. Retry or Continue can try a failed title again while the branch
still has only its first user message; failed title jobs are not retried automatically on restart.

Attachments are validated by content type and stored outside message rows.
Supported inputs include text/Markdown, PDFs, images for vision-capable models,
and MP4/WebM/MOV videos for video-capable Google Gemini models. Attach up to 16
files using the picker or drag and drop. Paste copied images or screenshots with
Cmd+V / Ctrl+V; ordinary and mixed clipboard text keeps normal paste behavior.
The picker follows the selected model's verified input support. Switching to an
incompatible model retains queued files and explains why they cannot be sent.
Documents are limited to 25 MiB, images to 20 MiB, and extracted text to 8 MiB;
extracted documents are bounded into chunks before model use.
Unsupported or incomplete attachments cannot be submitted.
Unavailable server limits disable attachments while ordinary text chat remains usable.

Attachments upload immediately when selected, dropped, or pasted. Cards show byte
progress (when supported), server processing, readiness, or a retryable failure.
Two transfers can run together while you write. Enter during upload shows an
animated **Waiting for attachments** state and sends once all selected files are
ready. **Cancel send** preserves your text and lets the background upload finish;
removing an attachment aborts its transfer. Failed uploads require explicit retry.
No conversation or model call is created by merely attaching a file. Unsent draft
files, including documents, expire automatically; files are bound transactionally
only when the message is admitted. Gemini provider-side media preparation is also
shown as uploading/processing before model output begins.

Videos default to **20 MB (20,000,000 bytes) per file**. Local and cloud server
operators can set `MAGI_MAX_VIDEO_BYTES` to a positive byte count up to 2 GB
(for example, `100000000` for 100 MB), then restart the server. The browser reads
the selected server's limits from `/api/attachments/policy`; uploads and restores
enforce the same content-detected limits. Existing account storage quotas and
archive aggregate limits still apply. GPT/Claude and compatible image-only
protocols do not accept video files even if an upstream catalog advertises video.

Gemini videos use the provider's Files API, including processing-state checks,
before exactly one generation request. Large combined Gemini image payloads also
use file references. Temporary handles are deleted best-effort after the provider
turn or cancellation, and provider expiry covers interrupted/ambiguous uploads.
Uploads are never automatically retried. Originals remain on the selected Magi
server; provider handles and credentials are never stored in portable archives.
Transcript video previews load only when requested and never autoplay.

Image/video originals are **temporary media**, retained for 24 hours from their
initial upload. Set `MAGI_MEDIA_RETENTION_SECONDS` to a positive integer (at most
31,536,000) to configure another server retention period. Reads, previews, and
deduplicated reuse do not extend a cached file's deadline. Re-uploading expired
content creates a new attachment and deadline. Originals restored explicitly from
an archive receive a fresh deadline on the target server.

Magi removes expired originals from its private attachment directory at startup
and every five minutes. Cloud maintenance also visits inactive accounts. Model
runs pin their referenced media while pending/running; upload/read locks and shared
blob references prevent deletion races. Once pins are released, eligible files
are physically removed. Failed deletions remain queued for retry and continue to
count toward cloud stored-byte quotas. A stopped local server cleans on its next
start. Downloads become unavailable at the deadline even while an active run is
protected. Expired metadata, conversation text, and generated answers remain;
the UI labels the original expired. Ordinary text chat can continue, while retrying
a prompt that requires an expired original asks for a new upload before any model
call. Archives include available originals and expiration markers, not deleted bytes.

The text limit counts UTF-8 bytes, including Korean text. Text PDFs support at most
1,000 pages; scanned PDFs remain unsupported. Two uploads may be processed at once.
Body receipt and isolated extraction each have a 30-second deadline. Extraction
workers are terminated on timeout or cancellation.

Long documents use deterministic passage selection. Specific questions rank text
matches, including Korean terms; overview requests sample across the document.
The model receives bounded excerpts with chunk/offset and PDF page references.
The transcript reports partial coverage and when no query terms matched. Up to
16 recent visible attachments share the budget; hidden/reverted messages do not
introduce document sources. Original PDF bytes are not read for text-only requests.

## Export And Restore

Import a conversation from **Import conversation** in the conversation index, or
from **Settings → Import & export**. To export an open conversation, use its
**⋮ → Export conversation** menu or **Settings → Import & export**.

- **Export Markdown** downloads visible history for reading and sharing.
- **Export JSON** downloads structured history, including hidden records.
- **Export archive** downloads a `.magi` file containing recovery history and
  attachment originals, including undo boundaries.
- **Restore archive** validates a `.magi` file and opens the restored local conversation.

Archives exclude saved provider/search credentials, diagnostic logs and opaque
provider continuation metadata. Conversation text and tool data are still private
user content. Restored conversations use your separately configured local providers.
Pending, running, and paused execution checkpoints are exported as interrupted because
execution state belongs to its original server. After restore, start a new retry instead
of continuing an imported checkpoint.

Portable archives preserve IDs. Exact import retries are idempotent; conflicting
existing records are rejected, and re-importing a deleted restored conversation
cannot resurrect it. Restore into a fresh `MAGI_DATA_DIR` for a separate recovery
installation. JSON and Markdown exports are reading formats, not restore files.

Archive v1 uses gzip-compressed JSON with inline base64 originals and no filesystem
paths. Limits: 64 MiB compressed, 96 MiB expanded, 64 attachments, 48 MiB total
original files, and 32 MiB aggregate extracted text during restore. Unsupported
versions, corrupted hashes, malformed references and invalid files are rejected.

### Cold Backup Of The Entire Local Database

1. Stop every Magi process and wait for shutdown to finish. Do not copy an active
   SQLite database and its attachments independently.
2. Copy `magi.db`, any remaining `magi.db-wal`/`magi.db-shm` files, and `attachments/`
   together to a private backup directory. Preserve permissions. Keep any WAL files
   with their matching database; never restore them from different backup times.
3. Store `auth.json` and `research-auth.json` separately if you also want credential
   recovery. They are secret files, unlike portable conversation archives which
   exclude configured credentials. Diagnostics are not required for restoration.
4. To recover, copy the data set into a new, empty private directory and set
   `MAGI_DATA_DIR` to that directory before `pnpm start:built`.
5. Verify saved conversations and attachment downloads before using the restored
   installation. Keep the original backup until recovery is confirmed.

Magi holds OS-backed locks in `.magi-owner.sqlite` files in its database and
attachment directories. A second process fails before migration/GC even on another
port. Never delete lock files to unlock a running instance. Locks are released by
process exit, including a crash; stale files alone do not mean the directory is locked.

## Local Data

The local server creates `magi.db` in the platform data directory:

- macOS and Linux: `${XDG_DATA_HOME:-~/.local/share}/magi/magi.db`
- Windows: `%LOCALAPPDATA%\Magi\magi.db`
- Windows fallback: `~\.local\share\magi\magi.db`

Set `MAGI_DATA_DIR` to override the containing directory. SQLite WAL files are
created beside the database. Provider API keys and OpenAI OAuth tokens are stored
in a private `auth.json` file with mode `0600`, never in the conversation database.
ChatGPT OAuth model choices come from the connected account's Codex model list;
API-key OpenAI connections retain the public OpenAI catalog. The list refreshes
when opening model selection or returning to the app, and periodically while the
app is visible. The picker shows refresh failures and provides a refresh action.

Run the complete workspace check with:

```sh
pnpm check
pnpm format:check
```

## Model Switching and Diagnostics

Press **Cmd+'** on macOS or **Ctrl+'** on Windows/Linux to open model selection,
including while typing a message. Search, choose with the arrow keys and Enter,
or dismiss with Escape; focus and the draft cursor return to the composer.

After updating, stop the old development processes and start again with `pnpm dev`.
The LLM build and watcher share all public entrypoints; building only the root
entrypoint can create incompatible schema classes in stale provider exports.
The regression test exercises a production build followed by two watch builds.

Each turn looks up the selected provider/model's context and output limits from
the cached catalog. Context selection uses a conservative UTF-8 byte estimate,
not a provider tokenizer, with protocol overhead and output reservations. It
keeps recent complete user/assistant groups, never changes saved history, and
reports omitted messages in the transcript. Output uses the model's known maximum,
bounded by its remaining context space, without an application-default token cap.
Unknown limits are left to the provider rather than replaced with invented limits.
A latest prompt that does not fit
fails before HTTP; provider-reported context overflow is shown explicitly and
is not automatically retried. Automatic summarization is not implemented.

Provider failures are logged as JSON to server stderr by default, including in production Cloud deployments.
No diagnostic environment variable is required. Look for `provider-http-failure`, `provider-turn-failure`, and
`run-failure`, correlated by `runId`. Logs include HTTP status/request ID, provider error code and redacted message,
stream event counts/timing, media type/size, error causes/stack frames, and run pause/checkpoint details.
Preparation and tool failures are logged even when no provider request was made. Request prompts, credentials,
attachment contents/names, and successful response bodies are excluded. Existing failures cannot be reconstructed
retroactively; reproduce after deploying this version to capture their diagnostic details.

Local HTTP diagnostics are written to `diagnostics/llm-http.jsonl` under the
Magi data directory (or `MAGI_LLM_DIAGNOSTICS_DIR`). Records correlate requests
with their run ID and include provider, model, protocol, sanitized endpoint,
HTTP status and request ID. `request-start` without a later response can mean
cancellation or interruption before headers; HTTP 200 alone does not mean the
model turn completed. Consult the durable run status for the final outcome.
Preparation failures have no HTTP request and are recorded as run errors such
as `model_resolution_failed` or `request_preparation_failed`.

Development web and unpackaged desktop builds also expose **Run diagnostics**
from a conversation's action menu. The inspector captures the exact serialized
JSON body passed to each HTTP execution attempt, including transport retries, or
the exact JSON message accepted by a WebSocket send. This is the provider-native
payload, not a reconstruction from saved messages, settings, or admission
snapshots. It can therefore contain system instructions, user and assistant text,
selected history, tool definitions, tool inputs/results, provider metadata, and
attachment data. Authentication headers, cookies, URLs, and URL credentials are
not captured. Treat inspector output as private conversation data.

The inspector presents each captured request as an ordered prompt transcript,
with tool definitions and request options in separate disclosures. The exact
provider JSON remains available as supporting evidence. Runs created before wire
capture was available are not reconstructed from saved conversation data.

One payload is limited to 1 MiB. Larger payloads are omitted whole with their byte
count rather than truncated or approximated. Local and desktop development save
captures in private `diagnostics/runs` files under the Magi data directory so a
restart does not erase them. Retention is limited to 128 runs, 32 requests per run,
and 2 MiB per run file. Cloud development keeps owner-scoped captures in memory,
so a cloud restart clears them. Runs with no retained capture say that no record is
available rather than claiming no request was sent. Production web builds omit the
control and production servers do not register the endpoint. Cloud development
requires the additional `MAGI_RUN_DIAGNOSTICS=1` opt-in.

Request/response **bodies are disabled by default**. To inspect the actual
provider JSON and bounded SSE bodies locally:

```sh
MAGI_LLM_LOG_BODIES=1 pnpm dev
```

Body logs contain conversation text and should be treated as private data, even
after authentication-value redaction. Do not share raw diagnostic files. Bodies
over 16 KiB, incomplete bodies, or bodies that cannot be safely parsed are
omitted with a capture status. Authorization, cookies, custom credential
headers, URL credentials/query parameters, sensitive JSON fields, and known
credential echoes are excluded or redacted. Diagnostic directories use `0700`
and files use `0600`; files rotate at 5 MiB with three previous files retained.
They are not served through the browser API or included in conversation archives.
Stop the server and delete this diagnostics directory to clear records; unset
`MAGI_LLM_LOG_BODIES` to stop recording bodies on the next start. Log write
failures do not fail or retry model calls.

Routine tests use loopback HTTP/SSE fixtures, not live model accounts. They
verify serialized requests, response parsing, model switches, context limits,
interruption, and persistence; they do not establish live model availability
or account entitlement.

## Offline Acceptance And CI

```sh
pnpm --filter @magi/local exec playwright install chromium
pnpm test:e2e
pnpm test:startup
pnpm test:install
```

E2E runs the built web UI, real SQLite, provider HTTP/SSE adapters and local research
fixtures. It never calls live model or search services. The application uses port
`4122` (`MAGI_E2E_PORT`) and the fixture listener `4123` (`MAGI_E2E_FIXTURE_PORT`);
both fail on conflicts and use temporary local data. `test:startup` exercises the
actual production entrypoint, second-process rejection, forced restart and shutdown.
`test:install` stages source without Git metadata, dependencies or build output,
performs frozen installation from the populated pnpm cache, and runs the full
workspace checks and production startup smoke in that isolated directory.

For WebKit coverage, install it with Playwright and set `MAGI_E2E_WEBKIT=1` for
`pnpm test:e2e`. GitHub Actions runs the interaction suite in Chromium and WebKit.
Run the full suite, startup and clean installation checks locally before merging.
Live provider/search verification is performed separately by the user.

## Single-VM Cloud Startup

The cloud entrypoint uses Firebase Authentication, owner-scoped PostgreSQL storage,
AES-256-GCM encrypted provider/search credentials, and a persistent VM attachment
volume. Local startup remains account-free and does not use these cloud credentials.
The cloud process listens on port `4124` by default and runs independently of the
local process. `Dockerfile` and `disco.json` deploy this cloud application to Disco.
Cloud OpenAI setup supports an API key or ChatGPT Pro/Plus headless device login. The
headless flow opens OpenAI in the user's browser and asks for the displayed confirmation
code. Loopback browser login is local-only because its `localhost:1455` callback cannot
reach a remote cloud process.

Before startup:

1. Create a Firebase web application and enable the desired Google and/or
   email-password sign-in providers.
2. Download a Firebase Admin service-account JSON file. Store it in a private path for
   Compose, or in Disco as the `MAGI_FIREBASE_SERVICE_ACCOUNT_JSON` environment value.
3. Create the private environment file and replace every placeholder:

```sh
cp deploy/cloud.env.example deploy/cloud.env
openssl rand -hex 24
openssl rand -base64 32
chmod 600 deploy/cloud.env
```

Use the hex value as `MAGI_POSTGRES_PASSWORD` and the base64 value as
`MAGI_CLOUD_CREDENTIAL_KEY`. Keep the credential key in a separate encrypted backup;
losing or changing it makes saved cloud provider credentials unreadable. Set the four
`MAGI_FIREBASE_*` web values from Firebase project settings. For local Compose, point
`MAGI_FIREBASE_CREDENTIALS_PATH` at the service-account JSON file. In Disco, paste its
complete one-line JSON into `MAGI_FIREBASE_SERVICE_ACCOUNT_JSON` instead.

Build and start the application and PostgreSQL:

```sh
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml up -d --build
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml ps
```

The Compose file publishes Magi only at `127.0.0.1:4124`. Put an HTTPS reverse proxy
on the VM in front of it, preserve the public `Host`, disable response buffering for
event streams, and allow long-lived responses. Runs have no fixed total duration.
`MAGI_CLOUD_ORIGIN` must exactly match the public HTTPS origin. The application fails
closed when required database, encryption, attachment, origin, or Firebase settings
are missing. `MAGI_CLOUD_MAX_RUNTIMES` defaults to 16 and idle owner runtimes expire
after 900 seconds; active runs and SSE connections are not evicted.

The target official deployment uses `MAGI_CLOUD_ORIGIN=https://cloud.magi.bvlt.run`. When changing
its domain, add the new hostname to Firebase Authentication's Authorized domains
before switching traffic. Keep the Firebase project and hosted `authDomain`, database
and schema, attachment volume, and credential encryption key unchanged. Verify that
`/api/auth/config` and `/.well-known/oauth-authorization-server` advertise only the
new origin for the server identity and Magi OAuth endpoints.

Users of the previous origin must choose the new server and sign in again. If the
previous host redirects browser visits, do not redirect API, OAuth, or discovery
requests, or forward authorization query parameters. Keep the previous domain and
its Firebase authorization available until the change has been verified and the
rollback window has passed.

Cloud work is bounded for the initial single-process VM deployment. Defaults are 128
concurrent authenticated requests server-wide and 32 per user, 8 active runs server-wide
and 2 per user, 8 research tool calls server-wide and 2 per user, and 4 large storage
operations server-wide and 2 per user. Run, tool, and storage work waits in a cancellable
queue; excess HTTP dispatch is rejected with `429`. Per-user cloud attachments are
limited to 512 ready records and 2 GiB of unique original bytes. Configure these with:

```text
MAGI_CLOUD_MAX_CONCURRENT_REQUESTS
MAGI_CLOUD_MAX_CONCURRENT_REQUESTS_PER_USER
MAGI_CLOUD_MAX_CONCURRENT_RUNS
MAGI_CLOUD_MAX_CONCURRENT_RUNS_PER_USER
MAGI_CLOUD_MAX_CONCURRENT_TOOLS
MAGI_CLOUD_MAX_CONCURRENT_TOOLS_PER_USER
MAGI_CLOUD_MAX_CONCURRENT_STORAGE
MAGI_CLOUD_MAX_CONCURRENT_STORAGE_PER_USER
MAGI_CLOUD_MAX_ATTACHMENT_BYTES_PER_USER
MAGI_CLOUD_MAX_ATTACHMENTS_PER_USER
```

These concurrency limits are process-local by design and therefore assume the documented
single-process deployment. Before horizontal scaling, replace them with distributed
leases along with replacing VM attachment storage.

Cloud recovery requires a consistent PostgreSQL dump, the `magi-attachments` volume,
the exact credential encryption key, and the Firebase service-account configuration.
Stop the Magi service before taking the database and attachment snapshots together;
PostgreSQL itself may remain running for `pg_dump`. Restore those artifacts as one set
before restarting Magi, and verify account isolation, attachment downloads, and
credential status before removing the previous backup. Provider keys are intentionally
not present in conversation archives.
