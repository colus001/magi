# Getting started

Send your first message, then try a follow-up with another model in the same chat. Have an AI provider account or API key handy.

## Choose where to start

- **On your computer:** [Download the desktop app](#download). You can keep chats and files on this computer without a Magi account.
- **Across devices:** [Open Magi Cloud](https://cloud.magi.bvlt.run/) and sign in. Use the same account on the same cloud server to pick up your chat even when your computer is off.

> A remote AI provider processes what you send even when you store chats locally. Check the server in the lower left before attaching files.

## Connect a model

1. Open **Settings → Providers** in the lower left.
2. Choose **Connect** beside a provider such as Google, Anthropic or OpenAI.
3. Enter your API key or complete the sign-in flow. Look for **Connected**, then close Settings.

See [Connecting providers](#providers) for login options and billing.

## Send your first message

Open **New chat** and select a model below the message box. Try asking Gemini:

```text
Plan a quiet three-day trip to Kyoto in autumn. Keep each day to one neighborhood.
```

![New chat with Settings in the sidebar and the model picker below the message box](../public/guides/start-en.webp)

Once the reply arrives, choose another model in the same chat and ask “Where should I go if it rains on day two?” The new model can use the earlier itinerary. If you only have one model, continue with it.

# Connecting providers

Signing in to Magi selects your chat account. To get replies, connect a model provider on the server you plan to use.

## Connect with an API key

In **Settings → Providers**, search for the provider by name. Select **Connect**, paste a key from the provider into the API key field and complete the connection.

- GPT: [OpenAI Platform](https://platform.openai.com/api-keys)
- Claude: [Anthropic Console](https://console.anthropic.com/settings/keys)
- Gemini: [Google AI Studio](https://aistudio.google.com/apikey)

![Provider settings showing the default model, web research and model providers](../public/guides/providers-en.webp)

> Treat a key like a password. Keep it out of chats and bug reports. If exposed, revoke it with the provider and reconnect with a new key.

## Sign in with ChatGPT

Choose an available method in the OpenAI connection window. Complete local browser login on the computer running Magi. On cloud or mobile, use device authorization and enter the code Magi shows on the OpenAI authorization page.

## Defaults and costs

Choose a **Default model** and click **Save default model**. New chats use this choice. Existing chats keep their last model.

Account login and API keys can have different model lists and billing rules. Check usage limits with each provider. Title generation, search and MAGI reviews may incur additional charges.

# Chats and files

Switch models to get another perspective. Previous messages, files and citations stay in the conversation.

## Change models

Click the model name in the message box or press `⌘ + '` on Mac or `Ctrl + '` on Windows and Linux. Search, then use the arrow keys and Enter. A call already in progress finishes on the original model. Your choice applies to the next call.

In long conversations, earlier messages may fall outside a model’s context limit. They remain in your saved history.

## Ask about a file

Use the attachment button or drag in up to 16 files. You can also paste images. Files start uploading to the selected server immediately. Check their status before sending.

- Text, Markdown and text-based PDFs can be up to 25 MiB each. Run text recognition on scanned PDFs first.
- Vision models accept images up to 20 MiB. Supported Gemini models accept videos up to 20 MB by default.
- Original images and videos expire after 24 hours by default. Keep a separate copy.

## Move a conversation

In **Settings → Import & export**, choose **Export archive**. Switch to the destination server, select **Restore archive** and open the `.magi` file. Connect providers separately on that server. Markdown and JSON exports are for reading.

# MAGI review

Before acting on an answer, ask three agents to examine its evidence, practical impact and alternatives.

## Set up the council

Below a completed reply, choose **Review with MAGI → Set up MAGI**, or open **Settings → Magi**. Assign a model to each role and choose **Save council**. All three can use the same model.

## Three perspectives

- **MELCHIOR** checks evidence and logic. Is the suggested bus timetable current?
- **BALTHASAR** considers your goals and the consequences. Is there too much travel for a quiet holiday?
- **CASPER** looks for assumptions and alternatives. What indoor stops could work on a rainy day?

## Read the result

Choose **Review with MAGI** under the answer. If everyone agrees, the answer stays as written. If an agent raises a material concern, Magi attempts one revision and reviews it again. You can see the original and any remaining disagreements.

> Reviews make additional model calls. Even a unanimous vote can be wrong. Verify details like prices and timetables with the original source.

# Web research

Paste a link when you know which page to read. To discover sources, ask Magi to search and compare them.

## Prepare search

Local search works without a separate key. On cloud, connect your own search API key under **Settings → Providers → Exa**. Reading a public page by URL works without a search key.

## Request a comparison

```text
Find weekend buses from central Kyoto to Ōhara. Compare the operator’s notices
with the tourism guide. Include each source link and its last update date.
```

If a **Research agent** card appears, open it to inspect queries, pages, errors and citations. This transcript is read-only. Return to the original chat to ask follow-up questions.

## Check sources

Open citation links to verify dates and scope. Search services receive queries. Websites see the IP address of the machine reading them, which may be a desktop connected to your cloud account.

# Instructions and memory

Write recurring instructions explicitly. Review the preferences Magi has learned and remove any that no longer fit.

## Write instructions

Open **Settings → Instructions**. Write a reusable request such as “Show journey times and costs in a table” and choose **Save instructions**. Put details specific to this trip, such as dates, in the chat.

## Pause automatic memory

**Automatic memory** is on by default. Turning it off pauses both saving and using preferences. Entries stay on the server.

## Remove a preference

Choose **Forget** beside the entry and confirm. This leaves past messages and earlier transmissions to providers unchanged. Check each server separately.

# MCP connections

MCP lets Magi use tools from other services. Tool arguments go to the service and results go to the model you select.

## Connect OpenFolio

Choose **Settings → MCP → OpenFolio → Connect**. Review the project and permissions in your browser. After authorization, enter the eight-digit code in Magi’s confirmation field. Authorized reads run automatically.

## Add another service

Under **Remote MCP server**, enter the service’s HTTPS endpoint. Use the dedicated field for a bearer token if needed. Enable automatic use only if you trust the server to identify read-only tools correctly. Check **Tools** after connecting.

## Approve or disconnect

Read the destination and outgoing content before approving an edit or publication. Previews and automatic reads can send data before approval. **Disconnect** stops future access but leaves data already sent to the service in place.

# Desktop and mobile

To see the same conversations on two devices, match both the server address and the signed-in account.

## Install on desktop

On the [download page](#download), choose Apple Silicon or Intel based on About This Mac. Use the x64 installer for Windows. On Linux x64, make the AppImage executable or install the Debian package.

## Trouble installing?

- **macOS can’t open Magi.** Check the chip or processor under **Apple menu → About This Mac**. Choose the Apple Silicon DMG for an Apple M-series chip or the Intel DMG for an Intel processor. Open the DMG and drag Magi to **Applications** before launching it. If macOS says the file is damaged, delete it and [download a fresh copy](#download).
- **Windows SmartScreen blocks the installer.** Cancel the installation. In PowerShell, type `Get-FileHash` followed by a space, drag the installer into the window and press Enter. Compare the SHA-256 result with the entry for the same filename in `SHA256SUMS` on [your version’s GitHub release](https://github.com/colus001/magi/releases). Delete the installer if the values differ.
- **Linux reports “Permission denied” for the AppImage.** Right-click the file, open **Properties → Permissions** and allow it to run as a program. If you see a FUSE error on Debian x64, install the DEB package.

If a security warning persists, leave protections on and [use Magi on the web](https://cloud.magi.bvlt.run/). On a work or school device, ask your administrator to install Magi.

## Continue on your phone

1. On desktop, use **Switch Magi server** to choose a cloud address and sign in.
2. Open that address on your phone with the same account. On iPhone, you can add the site to your Home Screen from Safari’s Share menu.
3. [Transfer a local conversation](#chat) if needed. Switching servers never uploads it automatically.

## Reconnect from the old address

If you used `magi.bvlt.run`, select `https://cloud.magi.bvlt.run` on desktop or mobile and sign in with the same account. Your cloud chats and attachments stay on the server. You can skip archive restoration.

If you installed the web app, open the new address in your browser and add it to your Home Screen again. Check your conversations before removing the old shortcut.

## Work away from your computer

On a phone, `localhost` means the phone itself. Use a cloud conversation when your computer is off. For the native iOS client, see the [development guide](https://github.com/colus001/magi/tree/main/apps/mobile).

# Self-hosting

Start with Docker for one person. Add Tailscale to read the same chats on your phone. Choose Cloud when each person needs separate conversations and credentials.

## Choose a setup

To delegate the installation, copy one of the [AI agent prompts](#agent-setup). For a manual install, choose one of these paths:

- **Personal Docker** needs Git and Docker Compose. A dedicated volume holds SQLite and your files.
- **Run locally** with Node.js and pnpm to use the same data as the desktop app.
- **Cloud** needs an always-on server, a domain and Firebase. Budget for hosting and storage.

> Anyone who can reach a personal server can use its chats and provider connections. Keep it off the public internet. Model fees apply separately in all modes.

Download the source once. Run the remaining commands from the `magi` directory.

```sh
git clone https://github.com/colus001/magi.git
cd magi
```

## Personal Docker

Use Docker Engine 28+ and current Compose. Confirm `compose.yaml` exists in this folder and port 4121 is free. The first build from source can take several minutes.

```sh
docker compose version
docker compose up -d --wait
docker compose ps
curl --fail http://127.0.0.1:4121/api/health
```

When `personal` is `healthy` and you see `{"status":"ok"}`, open `http://127.0.0.1:4121`. [Connect a provider](#providers) yourself with a key or supported device login. You can skip Firebase and PostgreSQL.

Chats, attachments and credential files persist in `magi-personal_data` by default. Transfer desktop chats using an [archive](#chat). Use `docker compose stop` and `docker compose start` to pause and resume. `down -v` deletes the data.

## Run locally

Install Node.js 24.15.0 and pnpm 10.33.4. Quit the desktop app first if it uses the same data directory.

```sh
pnpm install --frozen-lockfile
pnpm start
```

Open `http://127.0.0.1:4121`. To change the [default storage directory](#privacy), set `MAGI_DATA_DIR` before startup.

## Connect a phone with Tailscale

For personal Docker, join both devices to the same tailnet. Restrict access to your devices first. Replace the example with your computer's actual Tailscale HTTPS origin.

```sh
MAGI_LOCAL_ORIGIN=https://your-host.your-tailnet.ts.net docker compose up -d --wait
tailscale serve --bg http://127.0.0.1:4121
tailscale serve status
```

Check that the displayed URL matches your setting and open it in your phone's browser. Keep `MAGI_LOCAL_ORIGIN` in the repository root `.env` for subsequent starts. Leave the computer on. Avoid public Funnel exposure.

## Prepare a cloud server

1. Point your DNS name at the server. Replace `chat.example.com` below.
2. Register a web app under **Project settings → General** in Firebase. Under **Authentication → Sign-in method**, enable Google or email/password. Add the hostname under **Settings → Authorized domains**.
3. Under **Project settings → Service accounts**, download the Admin JSON. Keep it private outside the checkout and readable by the container user (UID 1000).
4. Create the environment file on first install only.

```sh
test -e deploy/cloud.env || (umask 077 && cp deploy/cloud.env.example deploy/cloud.env)
```

Enter these required values in `deploy/cloud.env` yourself. Run each random generator once in a private terminal.

- `MAGI_CLOUD_ORIGIN`: your exact HTTPS origin without a path.
- `MAGI_FIREBASE_API_KEY`, `MAGI_FIREBASE_AUTH_DOMAIN`, `MAGI_FIREBASE_PROJECT_ID`, `MAGI_FIREBASE_APP_ID`: copy the web app's `apiKey`, `authDomain`, `projectId` and `appId`, respectively.
- `MAGI_FIREBASE_CREDENTIALS_PATH`: absolute path to the Admin JSON. Compose ignores `MAGI_FIREBASE_SERVICE_ACCOUNT_JSON`.
- `MAGI_POSTGRES_PASSWORD`: output of `openssl rand -hex 24`. Compose builds the database URL.
- `MAGI_CLOUD_CREDENTIAL_KEY`: output of `openssl rand -base64 32`. Keep a separate encrypted backup. Replacing it makes saved provider credentials unreadable.

## Start and verify

```sh
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml config --quiet
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml up -d --build --wait
curl --fail http://127.0.0.1:4124/api/health
```

After `{"status":"ok"}`, add this block to the Caddyfile on the same host. Substitute your domain. Expose only web ports 80 and 443. Keep PostgreSQL and port 4124 private.

```caddy
chat.example.com {
    reverse_proxy 127.0.0.1:4124 {
        flush_interval -1
    }
}
```

Validate and reload Caddy. Check `server.origin` at `https://chat.example.com/api/auth/config` against your real URL. Sign in on [desktop and mobile](#devices). Verify that replies stream progressively, attachments open and a second account cannot see your chats.

## Updates and recovery

- **Personal**: stop the server and back up the entire volume on encrypted storage. Run `docker compose up -d --build --wait` from the approved new version. Restore with the original version and an empty volume.
- **Cloud**: stop the app before taking a database dump and attachment snapshot together. Recover with the same Firebase project and encryption key.

See [backup and restore commands and Nginx configuration](https://github.com/colus001/magi/blob/main/docs/self-hosting.md) and the [source offer checklist](https://github.com/colus001/magi/blob/main/docs/licensing.md).

## Connection problems

- **Port in use**: desktop and personal servers share a default port. To keep desktop running, set `MAGI_API_PORT=4130` in `.env`, rerun Compose and change the browser and proxy ports accordingly.
- **403**: preserve the original `Host` and match `MAGI_LOCAL_ORIGIN` or `MAGI_CLOUD_ORIGIN` to the browser address.
- **Login fails**: check Firebase authorized domains and providers. **Responses arrive all at once**: disable SSE buffering at the proxy.

# Setup with an AI agent

Copy one prompt into an external AI agent with terminal access on the target machine. Magi chat cannot run installation commands.

## First install on my computer

Start here for personal use. Review the proposed directory and port before approving.

```prompt
Install personal Magi on this computer. Check Git, Docker Compose, local Docker Engine 28+, port 4121 and existing Magi installs and volumes. Stop and ask if anything conflicts.

Clone https://github.com/colus001/magi.git into a new folder. Review docs/self-hosting.md and compose.yaml. Stop if either is missing. Show me the location, revision, port and storage before asking for approval to run it.

After approval start only personal with docker compose up -d --wait. Verify the host binding is 127.0.0.1 only, /api/health returns {"status":"ok"} and the home page loads. Report the URL and stop and restart commands.

Do not elevate privileges or change existing files, services or firewall rules. Never request, read or print secrets. I will connect my provider.
```

## Access from my phone

Use this once the personal server works on your computer. Sign in to Tailscale yourself.

```prompt
Help me access my existing personal Magi from my phone. Follow docs/self-hosting.md. Check the local port and existing Tailscale Serve configuration read-only. Show me how to restrict access to my devices and propose MAGI_LOCAL_ORIGIN for the real HTTPS URL.

Wait for approval before changing settings or restarting. Stop if a route is already in use. Never use Funnel, publish ports, change the firewall, read secret files or request credentials. Explain how to verify on my phone and undo the changes.
```

## Plan a multi-user cloud

Replace the example with your public address. Approve costs and public exposure separately.

```prompt
Plan a Magi Cloud installation with separate accounts at https://chat.example.com. Review docs/self-hosting.md, compose.cloud.yaml and deploy/cloud.env.example in https://github.com/colus001/magi. List the server, DNS, HTTPS and Firebase steps. Never expose the personal server.

Plan only for now. I will enter secrets privately. Never read or print real environment files, Admin JSON or credentials. Validate with config --quiet only. Ask separately before changing DNS, incurring costs, deploying or restarting.

Include database and attachment backups, separate encryption key storage and recovery. After deployment you can check /api/health and the origin in /api/auth/config. Leave two-account isolation and streaming checks to me.
```

## Diagnose a failed installation

Add the step that failed. Omit raw logs and configuration files.

```prompt
Diagnose my Magi installation read-only. Identify personal or Cloud first. Check the matching Compose service status, ports, /api/health response and proxy route. Never read or print secrets, conversations or raw logs. Do not restart, reinstall, delete volumes or regenerate keys. Separate observations from possible causes. Propose the smallest fix, a verification step and a rollback.
```

Finish the [self-hosting checks](#self-hosting) and [connect your provider](#providers) yourself.

# Privacy and storage

Before sharing sensitive material, check the current server, the model and any connected tools. Each handles different information.

## Where data lives

Local chats use SQLite and attachments live in a separate folder. The default data directory is `~/.local/share/magi` on macOS and Linux or `%LOCALAPPDATA%\Magi` on Windows. Use disk encryption because Magi does not encrypt local credential files.

Cloud chats are account-scoped and are not end-to-end encrypted. The operator controls the server and backups. Provider credentials are encrypted at rest and decrypted on the server when needed.

## What models and tools receive

Relevant history, files, instructions, memories and tool results may reach the selected model. Switching models can send previous context to a different provider. This includes results from searching your past chats.

## Deletion and backups

Delete chats and memories separately on each server. Archives exclude configured credentials but can contain conversations and original files. Store them privately. Ask the server operator about account deletion and backup retention.

# Troubleshooting

Check the server name in the lower left and your account first. Each server has its own chats and provider connections.

## The model list is empty

Check **Settings → Providers** and refresh the model list. Reconnect if the provider rejected your credentials. Verify account usage limits and billing.

## A reply has stopped

Read the pause reason, resolve it and choose **Continue** to resume from saved progress. **Stop** cancels execution. Before starting over, check whether any external changes already went through.

## A file will not send

Check the file type, size and model capabilities. Queued files stay attached when you change models. Retry failed uploads explicitly. Attach a new copy if the original expired.

## Magi will not open

Desktop and the local server cannot open the same data directory at once. Quit the other instance and leave lock files in place. In a [bug report](https://github.com/colus001/magi/issues), include the OS and steps to reproduce. Omit keys, raw logs and conversation files.
