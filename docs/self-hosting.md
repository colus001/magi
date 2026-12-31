# Self-hosting Magi

| Goal                                         | Start here                                        | Storage and access                                          |
| -------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| My own server on one computer                | [Personal Docker](#personal-docker)               | Dedicated SQLite volume, no login                           |
| Open my existing desktop data                | [Node.js and pnpm](../README.md#local-startup)    | Desktop data directory, one process at a time               |
| Use my phone away from home                  | [Tailscale Serve](#private-access-with-tailscale) | Same personal server, restricted to your devices            |
| Keep users and provider connections separate | [Cloud](#multi-user-cloud)                        | Firebase login, PostgreSQL and a separate attachment volume |

The computer running Magi must stay on. Budget for model usage and, if applicable,
hosting, storage and a domain. A personal server grants **everyone who can reach it**
the same access to conversations and configured providers. Use a trusted machine
and Docker daemon. Never expose the personal port to the internet.

## Delegate setup to an AI agent

Use a trusted external agent with terminal access on the target host. Magi itself
cannot run these commands. Review the proposed version, location and ports before
approving. Grant only the permissions needed for the current step. Docker access
can confer administrator-level privileges. Enter secrets directly in your own
terminal or in Magi. Never paste credentials or unredacted logs into chat.

```text
Set up personal Magi on this computer. Check Git, local Docker and Compose,
port 4121, and existing Magi containers, projects and volumes first.
Stop on conflicts. Clone https://github.com/colus001/magi.git into a new folder.
Read docs/self-hosting.md and compose.yaml. Show me the source revision,
target directory, loopback binding and data volume. Wait for approval.
Then run docker compose up -d --wait for personal only. Check the published
address, GET /api/health and the web page. Report the URL, storage location,
how to stop and restart, and anything you could not verify.
Do not elevate privileges, open ports externally, modify existing services,
read secrets, connect providers, delete data or make paid requests.
```

For [private phone access, Cloud planning or read-only diagnosis](../apps/site/docs/en.md#setup-with-an-ai-agent),
choose the matching prompt. For Cloud, first review only `compose.cloud.yaml`
and `deploy/cloud.env.example`. Have the operator prepare secrets, check backups
and approve costs, DNS changes, deployment and restarts independently. Use
`config --quiet` to validate the file without printing resolved values.

## Personal Docker

Use Git, Docker Engine 28+ with BuildKit and current Docker Compose v2 or later.
Older Docker releases can expose loopback-published ports on the same LAN.
Run these shell examples from a new checkout on the Docker host. If you already
have a checkout, skip cloning. Confirm that `compose.yaml` exists in your chosen
revision. Keep private files and backups outside the build context.

```sh
git clone https://github.com/colus001/magi.git
cd magi
docker compose version
docker compose config --quiet
docker compose up -d --wait
docker compose ps
docker compose port personal 4121
curl --fail http://127.0.0.1:4121/api/health
```

Expect `healthy`, `127.0.0.1:4121` and `{"status":"ok"}`. The first run builds
from source and may take several minutes. Open <http://127.0.0.1:4121> on the
same machine. Connect a provider in Settings. For OpenAI use an API key or device
login; the browser callback on port 1455 is unavailable in this container.

```text
Browser -> host 127.0.0.1:4121 -> personal (web + API) -> chosen model provider
                                     |
                                     +-> /var/lib/magi (SQLite, files, credentials)
```

| Optional root `.env` setting | Default                  | When to set it                                                                                             |
| ---------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `MAGI_API_PORT`              | `4121`                   | Use a free port such as `4130` if Desktop is running. Change the port in all checks and proxy targets too. |
| `MAGI_LOCAL_ORIGIN`          | Validated request origin | Set the exact browser-facing scheme, host and optional port for a proxy. No path or wildcard.              |

Run `docker compose up -d --wait` again after changing `.env`. `0.0.0.0` in
the **container** log is normal. Verify the **host** binding with `compose port`.
Do not attach untrusted containers to the project network. The default project
`magi-personal` owns the `magi-personal_data` volume. Keep the project name stable.
Changing it can select a new empty volume. The host's desktop data stays separate;
use [conversation archives](../README.md#export-and-restore)
to transfer chats, then reconnect providers yourself.

Use `docker compose stop` to stop and `docker compose start` to resume.
`docker compose down` retains named volumes. **Never use `down -v` or prune
volumes** when keeping data. Local credentials are private files without
application-level encryption. Use disk encryption.

## Private access with Tailscale

Install Tailscale on both devices and restrict your tailnet policy to the intended
devices first. Check `tailscale serve status` for existing routes. On an unused
HTTPS endpoint, put `MAGI_LOCAL_ORIGIN=https://your-host.your-tailnet.ts.net`
in the root `.env`, substituting the host's real HTTPS origin. Then run:

```sh
docker compose up -d --wait
tailscale serve --bg http://127.0.0.1:4121
tailscale serve status
```

Confirm the reported URL exactly matches `MAGI_LOCAL_ORIGIN`. Open it in the
phone's browser with Tailscale connected. `localhost` on the phone refers to the
phone. Never enable public Funnel access. To undo this new default HTTPS route,
run `tailscale serve --https=443 off` only if that listener is yours alone.
Restore the prior `.env` setting and reapply Compose. See [other private network
and authenticated proxy options](../README.md#personal-self-hosting-tailscale-lan-or-reverse-proxy).

## Multi-user Cloud

Use the explicit `compose.cloud.yaml` file on a single VM. The plain Compose
command above selects the personal app. Use a separate checkout for Cloud and
keep its project name and data volumes stable across updates.

```text
Browsers and apps -> HTTPS proxy -> 127.0.0.1:4124 -> magi -> Firebase Auth
                                                       |-> postgres (private)
                                                       |-> magi-attachments
                                                       +-> model providers
```

1. Point a hostname you control at the VM. Use `chat.example.com` below as a placeholder.
2. In Firebase **Project settings → General**, register a web app. Under **Authentication**,
   enable Google or email/password and add the hostname to **Settings → Authorized domains**.
   Review who may register before opening access.
3. Under **Project settings → Service accounts**, download an Admin JSON for that
   project. Keep it outside the checkout. Bind-mounted file secrets may retain host
   ownership; grant the container user (UID 1000) read access without making it public.
4. On first install only, create a private file and edit it yourself:

```sh
test -e deploy/cloud.env || (umask 077 && cp deploy/cloud.env.example deploy/cloud.env)
chmod 600 deploy/cloud.env
```

| Required in `deploy/cloud.env`   | Value                                                        |
| -------------------------------- | ------------------------------------------------------------ |
| `MAGI_CLOUD_ORIGIN`              | Public HTTPS origin, e.g. `https://chat.example.com`         |
| `MAGI_FIREBASE_API_KEY`          | Firebase web `apiKey`                                        |
| `MAGI_FIREBASE_AUTH_DOMAIN`      | Firebase web `authDomain`, usually `PROJECT.firebaseapp.com` |
| `MAGI_FIREBASE_PROJECT_ID`       | Firebase web `projectId`                                     |
| `MAGI_FIREBASE_APP_ID`           | Firebase web `appId`                                         |
| `MAGI_FIREBASE_CREDENTIALS_PATH` | Absolute host path to the Admin JSON                         |
| `MAGI_POSTGRES_PASSWORD`         | Generate once privately with `openssl rand -hex 24`          |
| `MAGI_CLOUD_CREDENTIAL_KEY`      | Independently generate once with `openssl rand -base64 32`   |

Compose constructs `MAGI_CLOUD_POSTGRES_URL`, mounts the attachment directory
and uses the JSON file instead of `MAGI_FIREBASE_SERVICE_ACCOUNT_JSON`. Remove
unused placeholders. Back up the encryption key separately. Changing it prevents
decryption of existing credentials. Changing the password in the file alone does
not reset a previously initialized PostgreSQL user. See [runtime limits and
defaults](../README.md#single-vm-cloud-startup). Never commit `deploy/cloud.env`.

Run this helper definition in each new shell from the checkout root:

```sh
cloud() { docker compose --env-file deploy/cloud.env -f compose.cloud.yaml "$@"; }
cloud config --quiet
cloud up -d --build --wait
cloud ps
curl --fail http://127.0.0.1:4124/api/health
```

Expect both services to be healthy and `{"status":"ok"}`. Configuration validation
checks Compose syntax and required variables; it cannot verify credentials.

### HTTPS and streaming

Choose one proxy on the same host. Allow public web traffic only on ports 80
and 443. Keep PostgreSQL and port 4124 private. Preserve `Host` and allow
long-lived server-sent events (SSE). Substitute your domain before applying.

**Caddy** handles HTTPS automatically when DNS and the challenge ports are ready.
Add this site to the Caddyfile, validate with `caddy validate --config /etc/caddy/Caddyfile`,
then reload your Caddy service.

```caddy
chat.example.com {
    reverse_proxy 127.0.0.1:4124 {
        flush_interval -1
    }
}
```

**Nginx**: use this location in an existing HTTPS server block with a valid
certificate for your domain. Check `nginx -t` before reloading. Adjust the request
size limit to fit your attachment policy.

```nginx
location / {
    proxy_pass http://127.0.0.1:4124;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 1h;
    client_max_body_size 32m;
}
```

### Verify before inviting anyone

- Check `/api/health` over HTTPS. At `/api/auth/config`, verify `mode` is `cloud`
  and `server.origin` matches the browser origin. Check `issuer` at
  `/.well-known/oauth-authorization-server` too.
- Open a private window. `/api/conversations` must return 401 before sign-in.
- Sign in with a test account. Send a non-sensitive message, check incremental
  output and download a test attachment. Confirm another account cannot see it.
- In the desktop or mobile server switcher, select the same HTTPS origin and
  sign in again. Earlier local conversations stay on their original server.
- Test recovery and check the [source offer](licensing.md) for modified versions.

## Backup and recovery

Wait for active conversations to finish. For each backup, use a **new private
directory on encrypted storage outside the checkout**. The archives below are
not encrypted by `tar` or `pg_dump`. Use a POSIX shell; stop at any error. Record
the revision and project name. Keep a separate off-host copy.

```sh
umask 077
backup=$(mktemp -d "$HOME/magi-backup.XXXXXXXX")
git rev-parse HEAD > "$backup/revision"
```

### Personal volume

The volume contains credentials as well as SQLite, its journal files and attachments.
For a shareable copy of a chat, use the app's archive export instead.

```sh
docker compose stop personal
docker compose run --rm --no-deps -T personal tar -C /var/lib/magi -czf - . > "$backup/personal.tar.gz"
tar -tzf "$backup/personal.tar.gz" > /dev/null
docker compose start personal
```

Restore only your own trusted archive on an isolated host with the recorded
revision, an unused Compose project and **empty** storage. Set `backup` to the
backup directory. Do not start the server before extracting.

```sh
docker compose build personal
docker compose run --rm --no-deps -T personal sh -ec 'cd /var/lib/magi && test -z "$(ls -A)" && tar -xzf -' < "$backup/personal.tar.gz"
docker compose up -d --wait
```

### Cloud database and attachments

Define `cloud` as above. Stop only the app so PostgreSQL stays available. Protect
the Firebase configuration, private environment and original credential encryption
key separately from the snapshots.

```sh
cloud stop magi
cloud exec -T postgres pg_dump -U magi -d magi -Fc > "$backup/magi.dump"
cloud run --rm --no-deps -T magi tar -C /var/lib/magi/attachments -czf - . > "$backup/attachments.tar.gz"
cloud exec -T postgres pg_restore --list < "$backup/magi.dump" > /dev/null
tar -tzf "$backup/attachments.tar.gz" > /dev/null
cloud start magi
```

On a separate recovery host, prepare the matching revision, Firebase project,
private settings and key. Use **fresh** database and attachment volumes, with no
public ingress. Define `cloud` again and set `backup` to your backup directory.

```sh
cloud build magi
cloud up -d --wait postgres
cloud exec -T postgres pg_restore --exit-on-error --single-transaction -U magi -d magi < "$backup/magi.dump"
cloud run --rm --no-deps -T magi sh -ec 'cd /var/lib/magi/attachments && test -z "$(ls -A)" && tar -xzf -' < "$backup/attachments.tar.gz"
cloud up -d --wait
```

Listing an archive is only an integrity check. Verify the restored app, chats,
attachment downloads and provider status before switching traffic or retiring
the old installation. Recheck account isolation on Cloud.

## Updates and troubleshooting

Take a tested backup. Review the target release and switch to its exact revision
with a clean checkout. Keep the same project name. Run `docker compose up -d --build --wait`
for personal or `cloud up -d --build --wait` for Cloud. Repeat the checks above.
If recovery is needed after a schema change, restore the matching backup and old
revision into empty storage. Preserve the failed instance for investigation.

| Symptom                      | First check                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Address already in use       | Check Desktop and existing projects. Change the personal port or stop the conflicting service only with its owner's permission. |
| Empty chat list after update | Check the selected origin, account, Compose project and volume names before writing new data.                                   |
| 403                          | Match the exact origin and forwarded `Host`. Avoid wildcard trust.                                                              |
| Login fails                  | Check Firebase authorized domains, enabled providers and the mounted JSON's read permissions.                                   |
| Responses arrive together    | Disable proxy buffering and check idle timeouts at each hop.                                                                    |
| Health check fails           | Inspect `docker compose ps` or `cloud ps`. Review recent logs privately and redact any sensitive details before sharing.        |
