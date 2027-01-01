# Magi Product and Technical Design

## 1. Overview

Magi is a lightweight personal AI agent that can run locally or on a selected cloud server. It provides one continuous conversation across supported model providers and allows the user to change models at any time.

Magi is not a coding agent. It focuses on general conversation, web research, webpage reading, and file analysis. Removing code execution, terminals, Git integration, and workspace management keeps both the local application and cloud service small.

`apps/site` serves the introduction, downloads and guides at `https://magi.bvlt.run` through
Cloudflare Workers Static Assets. Its sample
conversations run entirely in the page, without authentication, application data or model
requests. The hosted app and API share `https://cloud.magi.bvlt.run`; its root opens a
new conversation. The site redirects only recognized legacy conversation and topic bookmarks
to the new app, stripping query and fragment. It never proxies or redirects API, OAuth or
discovery requests. The former app service worker retires its shell cache and unregisters.
GitHub Actions publishes a public version and signing status file on the `desktop-downloads`
branch when desktop releases change. The site's `/download/` routes cache it for five minutes.
They prefer the highest complete stable `desktop-vX.Y.Z` release, falling back to a complete
preview when needed. Installer, checksums, release notes and desktop source links resolve to
that release. Only fixed GitHub destinations are allowed. Site source stays pinned to its own tag.

The product should work in two modes:

- **Local-only:** Run without an account and keep conversations and files on the user's computer.
- **Server-hosted:** Open a Magi cloud server, sign in, and use conversations owned by that server through the web or mobile PWA, even while the user's computer is offline.

The browser always connects directly to one selected Magi server. That server owns the displayed conversations, attachments, credentials, model calls, research orchestration, and file analysis. A cloud runtime may ask a Desktop connected to the same cloud account to perform a bounded public webpage read or isolated research browser operation; the cloud remains authoritative for the run and stores the result. Switching servers replaces the app's server-bound API client while the application URL stays in place; the browser never forwards provider credentials or proxies one server through another.

## 2. Product Principles

### Local first

Magi must remain useful without an account or cloud connection. Local conversations are never uploaded automatically; moving one to another server requires explicit archive export and restore.

### Provider neutral

Conversation history belongs to the user, not to a model provider. Messages, attachments, citations, and tool results use a common internal format and are converted to each provider's format only when a request is made.

### Model switching is ordinary

Changing from Gemini to GPT or from GPT to Claude should not create a new conversation. The selected model applies at the next model call, while prior visible messages and reusable tool results remain available.

### Cloud is optional

The cloud adds account-based access and remote execution. It is not required for local use. Local data is never copied to a cloud server automatically; explicit archive export and restore is the initial transfer mechanism.

### User-owned model accounts

The first version uses user-owned provider credentials. Users pay model providers directly. Magi does not initially provide credits, usage billing, or a model subscription.

OpenCode Go is an API-key provider using the OpenAI-compatible Chat Completions
endpoint at `https://opencode.ai/inference/go/openai/v1`. Its model list and limits
come from the `opencode-go` entry in models.dev through the shared catalog. Requests
identify Magi with its own User-Agent and use the durable conversation ID as
`x-opencode-session`, including tool continuations, title generation, and MAGI
deliberation. Go credentials follow the same private local/cloud storage boundaries
as other provider keys.

### Copy before rebuilding

Magi should copy proven, relevant Hena modules and their tests before implementing equivalent behavior from scratch. Copied code retains its original copyright and MIT notice with recorded upstream provenance; Magi does not depend on a Hena checkout at build time or runtime.

Copying is selective rather than wholesale. Preserve provider, streaming, and UI behavior that matches Magi's domain, adapt narrow integration boundaries, and exclude coding-agent concepts instead of carrying them forward behind feature flags.

## 3. Initial Scope

### Included

- Streaming chat responses
- The provider catalog, connection methods, and model choices supported by Hena, excluding coding-agent execution features
- Model selection per conversation turn
- Local conversation persistence
- Magi account authentication
- Explicit Magi server selection
- Cloud execution while the local computer is offline
- Web search with citations
- Webpage reading
- PDF, image, video, and plain-text attachments
- Responsive web application and installable mobile PWA
- macOS, Windows and Linux desktop applications using the shared web interface and local runtime
- Response cancellation and recovery after a dropped connection
- Per-response model and usage metadata
- Opt-in MAGI deliberation on an existing answer, with three configurable personas and preserved minority reports

### Excluded

- Source-code editing or repository analysis
- Shell, terminal, or arbitrary code execution
- Git integration
- Local workspace or project management
- Remote control of the user's computer
- Multi-user workspaces or team collaboration
- Magi-managed model credits and billing
- Native iOS and Android applications in the first version
- Scheduled or background jobs
- Local MCP processes, arbitrary execution and computer-control integrations

### Mobile application follow-on

After the initial web/PWA scope, Magi plans a React Native + Expo application,
released on iOS first and Android afterward. Delivery is tracked in
[MOBILE_TODO.md](MOBILE_TODO.md); these are planned capabilities, not current support.
The mobile app connects directly to a selected Magi Cloud server or a reachable
account-free Device Hub. An embedded selected-server web connection manager allows
onboarding without opening a separate web application. Cloud conversations, attachments, credentials,
and execution are account-scoped and do not require the user's computer to remain
running. A Device Hub owns its local data and must stay running while connected.
The mobile app does not embed the desktop local runtime. An iOS simulator on the
same Mac can use that Mac's loopback API; physical phones require a reachable origin.
The mobile development client now has a cloud sign-in implementation; physical-device
acceptance and production callback provisioning remain delivery gates. The desktop
loopback contract remains unchanged.

The initial `apps/mobile` foundation uses Expo Router and generated native projects
configured through Expo app configuration/plugins. Its production build task exports
an iOS JavaScript bundle; signing and distribution remain separate delivery work.
Mobile's React 19.3 and TypeScript 6.0.3 are pinned in a named workspace catalog to
meet Expo SDK 58 requirements without changing the existing web toolchain.

`pnpm dev:mobile` starts the local Device Hub API, shared web connection UI, and Expo together, keeps the
repository's Turbo TUI, and watches shared dependencies.
Its persistent, interactive mobile task runs the standard `expo start --ios` CLI.
Turbo forwards input when the task is selected for interaction; Expo owns the QR
code, keyboard shortcuts, simulator opening, and Metro Fast Refresh on the registered
port. There is no custom Expo process wrapper. Native compilation uses the separate
standard `expo run:ios` command when needed.

The native OAuth public client is `magi-mobile`, bound only to the exact development
callback `magi-mobile://oauth/callback`. Native and desktop clients use the same OAuth
endpoint configuration; platform-specific capability fields are not required for sign-in.
The native app supplies its registered client ID and callback in the authorization
request, and Cloud validates that pair. The desktop/browser `magi` client cannot use that scheme, and the
mobile client cannot use desktop loopback or browser callbacks. Production Universal
Links and associated-domain provisioning remain separate work; neither client accepts
arbitrary redirect destinations. Cloud-hosted approval pages validate the matching
client/callback pair and the full returned callback protocol and host, including for
custom schemes whose URL origin is `null`.

The iOS app discovers the selected HTTPS cloud's exact origin and expected OAuth
endpoints, creates PKCE S256 and state in memory, and opens approval in the system
authentication browser. Refresh credentials are stored by a SHA-256 origin key in
OS secure storage with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`; access credentials remain in
memory. Requests omit cookies and reject redirects. One session owner per origin
serializes login, refresh, and logout across screen remounts. Before rotating refresh,
the app durably marks that credential pending. A lost response or process death leaves
it requiring explicit fresh sign-in, never an automatic replay of the old refresh token.
Remote revocation precedes local credential deletion. A cold-start callback without its
in-memory login attempt opens an interrupted-login screen without exchanging the code.

`packages/client` shares conversation endpoint definitions, SSE decoding and validation,
transcript/optimistic projection, and model selection between web and native clients.
It imports only the safe chat contracts, never chat execution or server runtime modules.
Web retains cookie/CSRF and browser upload behavior; native supplies authenticated
`expo/fetch` transport and OS lifecycle events. Native record IDs use the canonical
time-sortable constructor with exactly 80 bits from Expo's secure random source rather
than assuming a browser-global crypto implementation.

The first native chat slice lists and creates conversations, selects connected models,
streams text, displays durable part types, and exposes explicit Stop. Disconnecting a
view, backgrounding, changing conversations, and signing out close only subscriptions.
Foreground recovery requests an authoritative recent transcript window. Within a mounted conversation,
an uncertain prompt retains its original IDs, selected model, and idempotency key for
explicit same-request retry; it is never resubmitted by stream recovery. Definitive
admission rejection restores editing rather than leaving a stuck optimistic prompt.
Receipts and drafts are currently in memory; cold starts reload the server's conversation
list without submitting anything. Durable draft/receipt persistence and complete run
controls remain subsequent mobile work.
The native stream's 45-second inactivity watchdog resets on every SSE frame, including
heartbeats, and reconnects only the view. It imposes no elapsed limit on server execution.
Unmounting a conversation releases its cached transcript unless an unresolved prompt receipt
must be retained for exact-request recovery. Re-entry reloads authoritative history; drafts
remain separate. Authoritative completed runs discard their transient progress buffers and
ignore late progress events so completed text is not retained a second time in memory.

Native photo attachments use the system photo picker, without requesting broad photo-library
access. The picker requests the original representation where available. Unsupported image formats,
including HEIC, and JPEG photos over the byte limit or a 4096-pixel long edge are re-encoded
as JPEG at the native boundary. Re-encoded images are resized to that long-edge limit.
Selection starts at most two owner/origin-scoped draft uploads through the selected server's
authenticated multipart API, without creating a conversation. The composer keeps removable
local previews and explicit upload retry, checks the server's count/byte policy and the selected
model's attachment modalities, and enables Send only when every attachment is ready and unexpired.
The client stops waiting for an upload after 70 seconds even if the native transport does not
settle on cancellation. A timeout is an unconfirmed upload and exposes manual retry, never
automatic resubmission. The server validates attachment bytes without converting them and
returns stable error codes. Mobile maps known codes to localized messages on the affected draft
attachment; unsupported or unreadable files and oversized uploads must be replaced before sending.
The same queue accepts PDF, text, Markdown, images, and supported video from the native file
picker. Picker MIME/extension hints are used for admission feedback; the server still validates
actual content. Documents use the document byte limit and can be sent alone or mixed with photos.
File-only prompts use the same durable admission and stable attachment IDs as text prompts.
Ambiguous admission retains the exact draft until an authoritative snapshot or explicit
same-request retry settles it; consuming an admitted photo never deletes its durable attachment.
Server/account replacement disposes uploads and ignores stale completion. Temporary picker
files are released on removal/consumption/disposal. Transcript image previews use bounded,
authenticated API reads into unique app-cache files, never credentials in image URLs; those
files are removed when their view leaves its selected-server scope. Native drafts remain in memory.
Other transcript files download only on an explicit tap, bounded by the server's type limit
and a 64 MiB native preview cap, and open using OS file preview with view-scoped cache cleanup.

The native composer's attachment, model, and reasoning-variant controls form a left-aligned,
wrapping group, with Send/Stop at the right. Variants come from the shared model capability
contract. Each draft retains an explicit model/variant choice, including Default overriding
a previous run's level. Conversation re-entry restores the latest compatible choice; model
fallbacks never inherit another model's variant. Prompt admission captures the variant alongside
model and attachment IDs so retries preserve that exact request.

Native assistant prose uses `react-native-enriched-markdown` for direct range selection
across consecutive paragraphs. A private Marked tokenizer keeps code, math, tables,
images, literal HTML, reference definitions and punctuation-sensitive CJK emphasis
on the custom `react-native-marked` rendering path. Selection cannot span separate
native views. iOS user text uses an inline read-only multiline native text view.
Message copy uses original text, excluding reasoning, tools and attachment metadata.
Only adjacent text parts in the same assistant message are joined for presentation;
reasoning, tools, citations, attachments, and errors preserve their original ordering.
User messages and tool JSON remain plain text. Headings, emphasis, lists, quotes,
links, code, and GFM tables use the app's native theme and selectable text. Code blocks
and wide tables scroll horizontally. Native math uses local base TeX converted to SVG,
with display equations scaled to the available width and source fallback for unsupported input.
Incomplete streaming syntax is tolerated, and
unexpected rendering failures fall back to visible source text rather than losing an
answer. Raw HTML stays text. Markdown image syntax presents an explicit safe link
instead of fetching arbitrary model-provided URLs; authenticated attachments retain
their separate server-owned path. Markdown and citation links share the HTTP(S)-only,
credential-free external-opening boundary.

Native navigation uses a left drawer for searchable Conversations, expandable Topics,
unsent drafts, selected-server identity, and settings. Empty Topics remain navigable.
New chat creates only an in-memory draft; the first explicit Send creates its server
conversation. Switching views preserves each draft's text and next-turn model within
the selected connection. Late creation/snapshot responses cannot replace a newer route
or overwrite a completed rename. Cached conversation views retain uncertain admission
receipts across navigation without automatically replaying them.

Each explicit native conversation selection, including selecting the current
conversation again, aligns to the end of the latest response. Alignment follows
the measured native content/viewport extent as virtualized rows and Markdown settle;
initial layout or programmatic scroll events must not turn off following. User
scrolling into older history pauses following and enables visible-position
preservation. Returning to the bottom or choosing Jump to latest resumes following.
Snapshot reloads and foreground recovery retain that reading intent rather than
acting as a new navigation. These scroll preferences stay in the mounted view, not
conversation data or archives.

The native interface uses SF Symbols and Liquid Glass for navigation and composer
controls, with opaque surfaces when glass is unavailable or Reduce Transparency is on.
Reading surfaces remain opaque. System/light/dark appearance is stored on the device
and also applied to native sheets. Settings save the default model through the selected
server's existing chat-settings API; appearance is not a server or archive preference.

Native Settings manages global instructions and the three MAGI members' models,
reasoning variants, and additional instructions through the selected server's existing APIs.
Topic instructions are available in the current Topic context, and Device Hub
conversation context exposes its local-only session instructions. The corresponding
conversation and Topic menus link directly to these editors.

Provider and Exa connections use the shared web provider components at
`/connect/providers`, embedded in an ephemeral native WebView. Provider-specific
forms and authentication methods are deployed with the owning server's web UI;
native chat and its model picker consume authoritative server catalogs and status.
Client model selections carry opaque provider IDs; clients do not filter connected
executable catalog entries against their bundled server provider registry. The
server catalog also supplies model reasoning variants. Admission and provider
execution still validate against the selected server's own verified integrations.
Closing the manager reloads the owning native workspace's connected models.
No provider keys or Magi access/refresh credentials cross a WebView message bridge.
External HTTP(S) authorization links open in the system browser; the embedded
manager excludes the desktop loopback OAuth method and uses advertised device login.

Cloud issues a random, single-use, origin/account-bound ticket through authenticated
`POST /api/provider-management`. The native WebView submits the ticket in a form
POST to that exact origin's `/api/provider-management/session`, never in a URL.
Tickets expire after 60 seconds. Exchange requires the exact Origin and rejects
cross-site forms, then redirects to the fixed management page and sets a 10-minute
HttpOnly, Secure, SameSite=Strict management cookie plus a separate CSRF cookie.
The bounded in-memory management session can dispatch only allowlisted catalog,
provider credential, research credential, and OpenAI authorization APIs under
`/api/provider-management/*`; it cannot access conversations, attachments, account,
or ordinary browser sessions. Ingress derives the owning account and strips browser
authentication/CSRF headers before the existing owner-runtime dispatch. Restart or
expiry requires explicitly reopening the manager; tickets are not replayed.
Device Hub opens the same manager without account authentication. API-only loopback
development may advertise the separate web listener with the exact selected API
origin as nonsecret metadata; other deployments serve the page on the selected origin.
WebView navigation is restricted to the manager and initial exchange endpoint, and
cookies are not shared with the system browser or another server.
The manager receives only the native interface locale as a bounded, nonsecret
display hint; it does not change conversation language or model-facing instructions.

Settings is a full-screen Expo Router stack destination with native Back and iOS
back-swipe navigation. Language, appearance, default model, and selected-server
information/actions are directly on its first screen. Only provider management,
instructions, MAGI, and archive operations have detail screens. Provider credential
editors live inside the shared web manager. Short language/model choices retain selection
sheets. The drawer's server shortcut opens the server section of the same settings
screen rather than adding another menu. Connection ownership and the selected
server's workspace live above the stack; pushing settings leaves the conversation
screen mounted so drafts, selected models, uncertain receipts, and reading position
survive Back. Late provider saves refresh their owning workspace but cannot pop a
screen after its editor has lost focus.

Native import/export uses an explicit system file picker and share sheet for the
same conversation archive, Markdown/JSON, and Topic archive APIs as web. Binary
requests retain the selected origin's authentication boundary, exports and imports
are limited to 64 MiB, and temporary files are removed after use. Restore preserves
archive IDs and the server's conflict behavior; it never transfers global settings
or provider credentials, nor automatically changes the current conversation.

Native server selection first reads `/api/auth/config` without credentials and rejects
redirects. Cloud identity must match the selected origin. Device Hub may advertise
its separate web UI/public origin; that metadata never replaces the user's API origin.
A `local` response
opens an account-free Device Hub connection without initializing Cloud OAuth or reading
Cloud refresh credentials. Local REST and SSE omit authorization and cookies. Only
`cloud` mode uses the origin-scoped Cloud session and requires an access credential;
missing credentials never fall back to anonymous Cloud requests. HTTPS server origins
are supported in either mode; plain HTTP is limited to loopback for simulator access,
and Cloud authentication still requires HTTPS. Native app configuration enables local
networking without enabling arbitrary insecure loads. Local Disconnect clears the
saved selection without revoking Cloud sessions or cancelling server execution.

The mobile first-connection screen recommends Magi Cloud at
`https://cloud.magi.bvlt.run` as a public-service UI preset. Public service access
does not make conversations public; storage and execution remain account-scoped.
Only an explicit Continue action starts discovery and sign-in. The recommendation
is not saved or contacted when no selection exists, and is never used as a fallback
for a failed restoration.
Changing the public-service preset never replaces a saved origin or transfers its
credentials. Users of the former official origin must choose the new origin and sign in.
Startup shows a minimal themed loading screen while reading private server-selection
storage, discovering the saved server, and restoring its session. Successful restore
opens chat directly without displaying onboarding controls. Only a confirmed missing
selection shows first-connection onboarding; secure-storage or connection failures
show a separate recovery screen with the saved origin and explicit Retry/Sign in
or Choose another server actions. Failed or cancelled recovery preserves the saved
selection, never starts browser sign-in automatically, and never falls back to a
different server. Other servers and the simulator's account-free Device Hub remain
available in onboarding's expandable alternative-server section after an explicit
server change. Cloud sign-out revokes its session before clearing the saved selection.

## 4. User Experience

### Visual identity

The shared web, PWA, and desktop interface defaults to the Soft treatment, the M Counter symbol, the Regular
sans-serif wordmark, and navy `#2C4F86`. Page surfaces stay white with neutral-gray supporting surfaces. User messages
remain right-aligned bubbles, assistant answers remain left-aligned, and existing control locations are preserved.
The composer retains its original `0.9rem` outer corner radius while using the Soft surface and shadow treatment.
Its toolbar remains transparent and unboxed, with the original model controls and flat circular send button.
The sidebar groups are labeled Topics and Conversations. The Topics heading appears only when at least one topic
exists; created topics remain visible and navigable even when they contain no conversations.
Group headings use compact sentence-case labels; topic and conversation names are navigation rows with shared
selection styling. Topic titles retain their original case, and only groups receive section-sized spacing.
Selection and status emphasis use backgrounds, text weight, and explicit labels rather than decorative left-edge
borders or inset accent rails, including in settings, diagnostics, notices, response quotes, and appearance previews.
Topic actions appear on hover or keyboard focus on desktop and remain visible on touch and narrow screens.
Context menus size to their content, keep action labels on one line, and stay within the viewport.
Escape closes an active menu before the mobile sidebar and restores focus to that menu's trigger.
Browser and PWA icons use `apps/web/public/icons/magi.svg`; the packaged desktop icon is generated from that artwork.
The `/design` configurator provides isolated fixture-backed visual comparisons; its selections are independent
and shareable by URL. Its preview client never dispatches real model calls or storage mutations.

### Interface language

Web, Desktop's shared renderer, and native mobile share `packages/i18n` resources
through i18next and react-i18next. Supported interface locales are English (`en`),
Korean (`ko`), Japanese (`ja`), and Simplified Chinese (`zh-Hans`). The default follows
the ordered browser/OS language preferences, falling back to English. Traditional
Chinese is not silently treated as Simplified Chinese.

Language is a device preference, separate from selected-server data, account settings,
and archives. Web/Desktop save `magi.language` in browser storage; native saves the
same preference in device storage. Language changes update the existing component
tree without changing conversation clients, streams, drafts, or prompt admission.
Interface language adds no automatic instruction to model-facing prompts. User messages, model output,
conversation/topic titles, file names, provider/model names, source excerpts, and
upstream error details retain their original text. Translate application-owned labels
and status text only; never translate arbitrary rendered content by DOM mutation.

Cloud account/authorization windows may receive an allowlisted `ui_locales` display
hint. It is separate from OAuth state, callback validation, and credentials and does
not persist a preference on the selected cloud. Desktop startup failure dialogs use
the OS language before the renderer preference is available. Number/date formatting
uses the selected locale at presentation boundaries. Translation keys and required
interpolation names are type-checked; catalog tests verify all language variants.

### Local use

1. The user starts Magi locally.
2. Magi opens the shared web interface in a browser.
3. The user connects one or more provider credentials.
4. Conversations and attachments are stored locally.
5. No account is required, and local mode never presents Magi account sign-in controls.

The local runtime is also a personal self-hosted server. Local describes account-free
SQLite/file storage and single-owner execution, not a mandatory network boundary.
It listens on loopback by default; users may bind a reachable interface for Tailscale,
LAN, or container deployments, or keep loopback behind an HTTPS reverse proxy.
This mode continues to use the same data and credentials without Firebase or PostgreSQL.
All reachable clients share the same personal server authority; access control belongs
to the chosen private network or authenticating proxy. The host must remain running.

The default `compose.yaml` builds the personal target. It publishes only on host
loopback, with a dedicated volume for the complete local data directory, separate
from Desktop. The default Dockerfile target and `compose.cloud.yaml` remain Cloud.
Installation prompts in the documentation are for external agents; Magi does not
execute setup commands.

`MAGI_API_HOST` selects the listener. `MAGI_LOCAL_ORIGIN` optionally declares the exact
browser-facing HTTP(S) origin and adds its hostname and browser Origin to the trusted
sets. `MAGI_LOCAL_ALLOWED_HOSTS` adds exact hostnames/IPs, while
`MAGI_LOCAL_ALLOWED_ORIGINS` adds trusted browser app origins. A wildcard listener
never implies wildcard Host or Origin acceptance. Specific listen hostnames and
loopback hostnames are accepted automatically. Proxied deployments declare their
external origin explicitly rather than trusting forwarded headers. A combined web/API
server without an explicit origin reports the validated request origin, so clients do
not receive an unusable loopback or wildcard address. The API-only development path
retains its separate web-port origin unless an external origin is configured.

When non-loopback access is configured, OpenAI setup offers the existing headless
device authorization and API-key methods instead of browser-loopback authorization.
Saved provider credentials are unchanged. The Magi Cloud connection broker retains
its exact loopback callback contract: new connections require a browser on the server
machine and a listener reachable over loopback, not a browser on another device.

The macOS, Windows and Linux desktop application embeds the same account-free local runtime and loads the shared web build from its
loopback origin. It opens the existing local database, attachments, and credential files in place rather than copying
or migrating them to Electron's application data directory. The desktop app and command-line local server therefore
use the same exclusive data ownership lock and cannot run against that data simultaneously. Electron-owned browser
storage, window state, and caches remain separate from local conversations and credentials.

Desktop releases are independent of Cloud deployments. A `desktop-vX.Y.Z` tag on a commit in `main` must
match the desktop package version. Native builds for macOS arm64 and x64, Windows x64 and Linux x64
must pass their package smoke tests before publishing together to GitHub Releases.
Only macOS release jobs on `desktop-v*` tags select the `macos-release` environment.
They require Developer ID signing, notarization and stapled tickets for the app
and DMG. PR builds use ad hoc signing. macOS signing credentials are scoped to
the packaging step. The installed client has no GitHub credential or automatic update channel.

Magi is licensed under AGPL-3.0-only. Web, desktop and mobile settings offer the versioned
Corresponding Source, including the server and build scripts, without authentication. Modified
network deployments must publish their matching source and update the offer. Public contributions
and release jobs have no access to the hosted service's deployment configuration or user data.

### Server-hosted use

1. The user signs in with a Magi account.
2. The user creates or opens a conversation on the selected Magi cloud server.
3. The server stores that conversation and its attachments under the authenticated account.
4. The user opens the same server from another browser or the mobile PWA.
5. The server continues the conversation even if the local computer is offline.

### Server selection

1. The interface shows the current server identity and whether it is local or cloud-hosted.
2. The user may add another HTTP(S) Magi server origin and select it without leaving the current application URL.
3. Selection replaces the API, attachment, and stream client as one unit, restores that server's isolated account session when available, then loads its conversations, model catalog, credentials, and execution state.
4. An active run finishes on the server that admitted it. Changing the browser's selected server closes only that view's stream and never transfers, cancels, or resubmits the run.
5. Conversation navigation resets when the server changes so an ID from one server is never queried or silently recreated on another.
6. If a selected cloud server does not have an accepted account session, the app keeps its shell and server switcher visible while presenting an explicit connection action. A local or desktop app starts that cloud's OAuth authorization in the system browser; account controls remain served by the selected cloud, never by the local app.

Server origins are direct API destinations, not proxy targets. The browser stores only validated server identity metadata and the selected origin. Each cloud owns its account system and exposes a provider-neutral OAuth Authorization Code facade for the public `magi` client. The local server discovers only authorization, token, and revocation endpoints on that exact cloud origin, creates PKCE S256 and state values, receives the code at an exact loopback callback, and stores opaque access and rotating refresh credentials by cloud origin in private `cloud-auth.json`. Refresh credentials never enter the renderer; short-lived access credentials are returned on demand, kept in memory, sent only to their owning cloud, and never written to URLs, server selection data, archives, or browser storage. Authorization codes expire after 60 seconds, access credentials after 10 minutes, and refresh credentials after 30 days; refresh reuse revokes the token family. Disconnect revokes the remote refresh family before deleting local credentials.

A cloud-hosted browser app uses its selected cloud's same-origin Secure, HttpOnly account session. Until an HTTPS browser callback client is implemented, selecting a different cloud from a cloud-hosted web app retains the constrained Firebase popup and origin-bound single-use grant as a compatibility path; it is not used by local or desktop OAuth connections. Provider credentials are never read or forwarded by the browser, and only HTTP(S) origins without embedded credentials, paths, queries, or fragments may be registered. Cloud CORS permits public server discovery and authorization-bearing requests from a browser app while rejecting unlisted cross-origin cookie requests; personal servers default to loopback, permit explicitly configured self-hosting, and expose local data cross-origin only to configured trusted app origins. Localhost on a mobile device refers to that mobile device; reaching a PC-hosted personal server requires a reachable, trusted origin.

Cloud browser sign-out clears both the selected origin's Firebase session and, when that cloud is the application origin,
its HttpOnly account session with a same-origin cookie/CSRF request. A bearer-only sign-out must not leave a valid cookie
that silently restores the account after reload. Cloud sign-in and OAuth approval pages expose explicit sign-out controls
for resetting an incomplete session; Google sign-in explicitly requests account selection.
If Firebase reports popup closure while its token exchange is still in flight, the browser waits at most ten additional
seconds for a new Firebase user event in that scope. It never accepts the pre-existing session or starts another sign-in
automatically. Successful sign-in uses the fresh SDK token without a redundant forced refresh.

Firebase application names are `magi-${encodeURIComponent(serverOrigin)}` and never contain colons. Firebase's hosted
popup helper splits its `apiKey:appName` storage key on colons to locate the opener's auth iframe. A colon inside the
application name prevents direct auth-event delivery and forces a storage fallback that can fail under Chrome storage
partitioning. Existing `magi:${serverOrigin}` browser-session users are transferred through Firebase's public
`updateCurrentUser` API into the new application of the same origin and configuration; the old session is cleared only
after the transfer succeeds. Legacy restoration has no popup resolver and never starts a provider sign-in.
An already-restored new session takes precedence over a stale legacy user; that legacy user is cleared so a later
sign-out and reload cannot resurrect it.

Browser Firebase sessions use SDK-managed local persistence scoped to the selected cloud origin, so closing a tab
or restarting the browser does not end sign-in. The SDK transfers existing tab-session state when switching persistence
and refreshes ID tokens on demand. Explicit sign-out clears the persisted Firebase user and the same-origin account
cookie. This Firebase persistence is separate from server selection data and never stores Magi OAuth refresh credentials.

Browser authentication emits production console diagnostics with a per-window attempt ID, operation, stage, elapsed
time, allowlisted Firebase/API error codes, HTTP status, and boolean session/environment flags. A pending stage reports
waiting at most three times, without cancelling or retrying authentication. Timers are cleared on settlement. Diagnostics
never include tokens, grants, OAuth state, credentials, account identifiers, full URLs, or raw error objects, and console
observer failures do not alter authentication.

### Model switching

The Providers settings include an optional default model, persisted in the selected server's chat settings
(owner-scoped on Cloud). New conversations use it unless the user explicitly chooses another model. Existing
conversations retain their latest run's model. Model resolution prefers the explicit session choice, then the
conversation's latest model, then the configured default, then the first available connected model. An unavailable
default remains saved; the UI explains the temporary fallback. Automatic clears the saved default. Changing this
setting never changes an admitted run, and server/account changes load only that scope's setting.

1. A conversation may begin with any supported model.
2. The user selects another model before the next response.
3. Magi sends the common conversation history to the newly selected model.
4. The response records the provider and model that produced it.

If a response is already being generated, a model change applies to the next request. Continue resumes a paused run with its recorded model; retry creates a new attempt with the newly selected model. Stop cancels immediately, while Pause waits for the current provider or already-started tool work to reach a durable boundary.

Cmd+apostrophe on macOS and Ctrl+apostrophe on other platforms opens the searchable model picker,
including while the composer is focused. Search receives focus; selection or dismissal restores the
invoking control and the composer's selection range. The shortcut does not interrupt IME composition
or open another picker over an existing dialog.

Each run stores its selected reasoning variant independently of the model selection. The absent variant is the provider default; reasoning variants are validated against the provider/model family and lowered at the chat boundary to the provider's reasoning-effort or thinking-budget option. A retry creates another run for the same durable user message, never another user message, and is rejected while the branch has pending or running work. A paused ordinary run may be retried as a new attempt, while Continue moves that same run back to pending with a higher execution generation. Provider history after that prompt includes only the current run's tool checkpoints, tool results, and checkpointed partial responses. A new attempt starts at the prompt without carrying over the previous attempt's output.

Discovered reasoning choices control selection and admission for that exact model. OpenAI-style reasoning-effort
options include `max`; when the model advertises it, selection, saved settings, and request lowering preserve it as
`max` rather than silently remapping it to `xhigh` or another effort.

Undo and redo are durable staged projection operations scoped to a conversation branch. Undo records a boundary at a user prompt and excludes that prompt and later items from model context while retaining their records for restoration. Redo clears one staged boundary. Sending a new prompt while a boundary is staged commits the hidden range by marking those records hidden; later prompts remain visible and the hidden records cannot reappear after restart. Revert operations are denied while a branch has an active run.

Paused-run recovery controls are scoped to visible prompts. A staged or committed hidden prompt cannot be resumed;
Redo restores recovery for a staged prompt. Undo restores text and attachment references to the composer. Restored
attachments reuse the owning server's existing records, and removing one from the draft never deletes the file needed
by the saved message or Redo. Failed restoration remains visible for explicit retry or removal; expired media requires
reattachment. Network failures during ChatGPT credential loading or refresh are transport failures rather than proof of
invalid credentials; they retain the stored connection and require explicit response recovery.

The model picker exposes model-specific context, input, and output limits from models.dev, keyed by exact provider and
model ID. ChatGPT discovery controls account model availability, modalities, and reasoning choices; its working-window
metadata never overrides an existing models.dev limit. For missing catalog context limits only, discovery supplies a
valid `max_context_window`, falling back to `context_window`. No limit is shared across unrelated models or providers.
Conversation usage follows the latest visible assistant response with reported usage. Its context count is the normalized
provider-reported total, or input plus output when both are available, divided by that response's own model context limit.
Normalized input already includes cached tokens, and normalized output already includes reasoning; neither is added again.
Changing the next-turn model does not change the measured response or its denominator. Missing usage or model limits are
unknown, never replaced by a saved-history byte estimate or cumulative usage. Undo restores the preceding visible measurement.
Cumulative reported usage includes saved attempts and research even when Undo hides their messages. Cost is a current
catalog-price API estimate only for reported uncached input/output with known prices; subscription, missing-price, and
cached-token usage remains unpriced, with partial estimates labeled explicitly.

Each provider turn resolves the selected provider/model's context, input, and output limits from the cached catalog before transport. Magi retains a conservative UTF-8 byte admission estimate with 16 tokens per message and 128 tokens of protocol overhead rather than claiming tokenizer accuracy. This server-only estimate is not displayed as measured context usage. Built-in and user-authored system instructions reserve input context under the same estimate. Input history is selected against known context and separate input limits, leaving room for output. The output request uses the model's known output limit, bounded by remaining known context after selected messages, instructions, and protocol overhead. There is no default server output token ceiling or fixed context fraction. Explicit caller-supplied output limits remain supported. Missing catalog limits are unknown, not replaced with invented context or output values; an unknown output limit is omitted so the provider applies its defaults. Protocols that require an explicit output limit, such as Anthropic Messages, require a configured model limit or explicit caller value and report a typed request error when neither is available. Document selection uses the same known input constraints. The latest user prompt and recent complete context groups are retained; each tool-call checkpoint and its result messages form one atomic context group so older research rounds can be omitted without orphaning a call or result. A latest prompt or most recent atomic group that cannot fit is rejected instead of truncated. If an older complete group cannot fit, the remaining budget may contain one deterministic, bounded extractive user-channel message with clearly delimited untrusted text/reasoning excerpts and normalized tool, citation, and attachment references. It never contains media bytes or opaque provider metadata, never displaces the latest prompt or retained groups, and is omitted when its delimiters cannot fit. This is extractive compaction, not model-generated summarization. Original durable history is never trimmed, and completed responses record omitted, compacted-message, compacted-source, and missing-limit indicators, which the transcript explains. Provider-reported overflow pauses with an action-required reason and is not automatically retried.

Prompt admission may carry `sentAt` as a UTC ISO 8601 instant ending in `Z` and `timeZone` as a validated IANA name.
Web and native capture these at the send action, before uploads or new-conversation creation can delay admission, and
reuse the exact values on transport retries. They are stored separately from the server's `createdAt` receipt time and
included in the idempotency fingerprint. Neither client time nor zone controls ordering, authentication, attachment
expiry, or execution limits. SQLite stores them in optional `sent_at` and `time_zone` columns; PostgreSQL preserves them
in the owner-scoped conversation state. Archives and message retries preserve the original metadata. Older messages
and callers remain valid without it; no send time or user zone is invented for historical records.

Model-facing history adds a bounded timing text part to each user message at projection time, leaving durable text and
the visible transcript unchanged. Every ordinary or research provider turn and every MAGI invocation also receives a
fresh server UTC `currentTime` system context, with the prompt's recorded user zone when known. Research children
inherit that zone through their parent run; a MAGI clarification records its own send time and zone and supplies them
with the persisted response. Relative dates in older messages refer to those messages' times, not the new invocation
clock. The zone is never inferred from interface language or server location. UTC instants and IANA names allow the
model to apply daylight-saving rules without storing a fixed offset. Runtime clock context is not frozen into run
instruction snapshots or archives, is included in context admission estimates, and needs no extra model or tool call.

Webpage text is extracted before it is bounded and returned to a model in explicit, resumable character ranges rather than as one potentially context-filling tool result. Each result records the returned range, known readable length, whether another range remains, and whether the source exceeded the server extraction ceiling. Every resumed request repeats destination and redirect validation. Durable results retain these ranges, while research task settlement separately records pages successfully read, links only discovered through search or citations, and a bounded set of untrusted evidence excerpts so a failed child can return useful work without promoting search snippets to read-source status.

### MAGI deliberation

Ordinary conversation remains a single-model experience. An explicit **Review with MAGI** action on a visible completed
answer creates an idempotent deliberation attempt for the same durable user prompt, preserving the original answer.
Each ordinary answer can have at most one completed council review. Pending or paused work is continued under its
existing run, and a synthesized council answer is never another summon target. Both stores enforce this inside the
admission transaction after exact-idempotency replay. A cancelled, failed, or interrupted review may be explicitly
restarted against the original answer; the UI labels that action as a review retry rather than a new summon.
Settings > Magi assigns one explicit provider/model selection to each persona: MELCHIOR (evidence and logic),
BALTHASAR (user goals, people, and consequences), and CASPER (assumptions, alternatives, and opportunities).
All three may use the same model and connection. Different models are optional; agreement is not factual verification.
Before configuration, the answer action is Review with MAGI and opens a short introduction explaining the three
perspectives, unchanged-answer approval, bounded revision, preserved disagreement, and additional model calls. Its
Set up MAGI action opens Settings > Magi, which also retains this explanation. Loading settings disables the action
with Checking MAGI; saving all three model selections enables starting a review with that same answer action.
The original answer stays visible with its existing MAGI result under the model/copy footer. The result links to
the saved review even when no text changed. Disputed results retain vote counts, brief remaining concerns,
and the editable Revise with feedback action. A changed answer also appears as a separate assistant reply in
saved order with a short revision label; an unchanged answer is not repeated. In-progress and paused reviews
retain their three-member progress and recovery controls. The web review panel uses the same header and
detail link across progress, paused, and completed states.
Each persona also stores its own optional reasoning variant. The picker uses that exact model's catalog or authenticated
discovery metadata; selecting another model resets an unsupported variant to its provider default. Settings admission
validates variants against the server catalog, and each review lowers its frozen variant to the provider-specific
request options independently, even when all personas share a model. Archives preserve these persona variants.
Optional additional persona instructions supplement package-owned default prompts. Configuration belongs to the
selected server and, on Cloud, its authenticated owner. Model credentials never enter these settings.

Settings > Magi exposes approval strictness per persona: lenient, balanced (the default when absent), or strict.
This changes each persona's acceptance threshold, not provider sampling temperature or the three-approval rule.
Lenient accepts a sound, useful core despite tolerable weaknesses; balanced requires adequately supported key
premises and conclusions; strict tests the strongest grounded counterargument and blocks approval on consequential
unresolved alternatives or evidence gaps. All levels respect the task's hypothetical, creative, or preference-based
scope and prohibit invented objections or vote quotas. The selected level and its package-owned criteria are frozen
at review admission and used in both rounds, including recovery; changing settings affects only new reviews.
Archives preserve each member's optional level and frozen prompts. Earlier reviews retain their saved criteria and judgments.
Earlier settings with one council-wide level supply the fallback for members without their own level. Web and mobile
show the effective value per persona; selecting a level updates only that member, and model changes preserve it.

New `approval-v1` runs are approval deliberations, not edit-audit jobs. The original answer has a stable version ID
equal to its saved assistant message ID. The three personas independently judge that exact version in parallel, without
seeing one another's judgments. Each returns approve, revise, or withhold and a concise public reason. An approval
has no blocking concerns; revision requests and withheld judgments contain up to three genuinely material concerns,
each with its grounds, impact on the conclusion or user's decision, and the condition needed for approval. There is
no concern quota. Cosmetic wording, equivalent rounding, optional elaboration, and qualifications already present do
not block approval. Explicitly hypothetical calculations are judged as such rather than as imagined empirical surveys.
Approval does not mean the persona has no independent opinion. Its public reason evaluates its own lens before the
verdict, and optional non-blocking observations record a point, its implication, and an optional suggestion. Observations
can accompany approval without becoming revision demands. They have no quota and must add useful perspective rather
than cosmetic edits or duplicate arithmetic checks. A consequential blocker belongs in concerns, not hidden in an
approving observation. MELCHIOR examines evidential scope, BALTHASAR practical purpose and interpretation, and CASPER
assumptions, sensitivity, and alternatives. The shared format precedes the persona-specific instructions so the common
approval rules do not erase those priorities. Optional observations extend `approval-v1` without invalidating earlier
version-bound judgments. Final opinions remain in snapshots, archives, persona detail views, and model context.

Three original approvals adopt the original verbatim after three calls, with no representative rewrite. New reviews freeze
`revisionFormat: markdown-v1` and a Markdown improvement prompt. Otherwise the original answer's recorded model and
reasoning variant read the three judgments and prepare one complete answer directly in Markdown. The answer is not a
JSON string, and neither a change summary nor a per-concern resolution table is required to save it. Server-owned version
IDs and source links never need to be echoed by the model. Final review opinions supply the result summary; absent
resolution reports remain absent rather than being filled with invented addressed/not-adopted statuses. Rewriting is
free: no edit lists, verbatim preservation, quote deletion, or sentence reconstruction is imposed. A changed answer
receives a new version ID; a retained original keeps its ID.
All three personas then independently judge the candidate again in a separate final round, including reviewers who
approved the original. Original approvals never transfer to a changed version or replace final-round judgments.

The server derives the final result from three explicit judgments on one version and round: approved for an original,
approved-after-revision for a changed answer, or disputed if any persona still requests revision or withholds judgment.
The representative cannot confer approval, a user's clarification is not approval, and two approvals cannot suppress
one material objection. Disputed is a completed deliberation, not a transport failure or an automatic invitation to
rewrite again. There is at most one automatic revision and one final review round: three calls for direct approval,
seven for revision plus re-review, and at most one additional representative call for a user clarification. Explicit
recovery may retry unfinished calls, but no automatic consensus loop or ambiguous-call replay is introduced.

The improvement call may offer only the bounded `magi_ask_user` tool when the selected model's catalog explicitly
supports tool calling and no clarification has already been requested. There is no separate planning invocation.
Without tool support the original model improves the answer with explicit assumptions and uncertainty. Reviewers have
no tools. A valid question tool call is saved atomically in the checkpoint as its call ID, validated question arguments,
and host-assigned question ID before pausing. The recorded user response settles it before another provider call; the
continuation reconstructs the matching assistant call and tool result for that same original model. Its frozen tool
definition remains available for history, but tool choice is none after clarification. Additional, unknown, malformed,
or repeated tool calls fail explicitly without side effects. Text emitted alongside a question is not saved as an
improved answer. Only complete, nonempty Markdown is adopted as a candidate for the three final reviews.

Judgments, answer versions, model/instruction snapshots, usage, concern responses, user clarification, and the result
are durable checkpoints. Reviewers receive available original citations and normalized tool evidence as untrusted data,
but cannot perform new research or claim newly verified sources. Every invocation reloads authoritative history and
applies that model's context, output, attachment, and inactivity limits. Failed execution pauses without inventing a
withheld vote. Successful stages survive recovery and are not called again. Reported usage from validation-rejected
output remains aggregated by its exact model; cumulative usage includes both judgment rounds and all representative
calls. The final answer's context count follows the original generation when that version is retained, or the revision
generation when changed, rather than summing reviewers' contexts.
Failures record the actual initial-review, representative, final-review, or finalization stage, its persona/model and
version when applicable, and bounded allowlisted error/status details. Raw upstream bodies, arbitrary error messages,
credentials, and URLs do not enter this diagnostic record. A finalization failure after three approvals retries publishing
without repeating model calls. The UI distinguishes execution failure, user pause, and clarification waits, labels
failed-step recovery as an explicit retry, and explains that completed steps remain saved. Reviewer judgments and older
JSON revisions accept only complete JSON, optionally inside one Markdown fence; new Markdown answers are never JSON
decoded. Invalid legacy revision fields are identified by schema-owned field names, and server diagnostics retain output length and
normalized finish reason without recording response prose. Token-limited, filtered, or errored responses cannot confer
approval even when their partial text parses. Earlier-format pauses are identified from their stored protocol,
even when their old generic pause reason lacks diagnostics. An explicit restart cancels the earlier run then admits an
idempotent fresh review against its eligible original; earlier assessments remain saved and are not promoted to votes.
Completed JSON-format reviews and their summaries/resolution reports remain readable and portable. Explicit continuation
of an unfinished approval-v1 JSON revision switches only the unsaved improvement step to Markdown, preserving settings,
reviewer prompts, completed judgments, user question/response, and usage. The prior improvement prompt is retained in
`previousRevisionPrompt`; the new prompt and question-tool definition are frozen at that conversion boundary. The web
UI explains this transition before continuation. A saved candidate or completed result is never rewritten by this upgrade.

Local and Cloud discovery advertise the supported MAGI protocol and `revisionFormat: markdown-v1` in public `/api/auth/config` metadata. The selected
server's browser-safe client checks it afresh before configuring, admitting, restarting, or resuming a MAGI review.
An absent or incompatible protocol or revision format prevents new review work and explains that the local API or selected Cloud needs
the matching build, while ordinary conversation and server selection remain available. Restart preserves the existing
data directory and credentials; it does not move work or data between origins.

While a review is in progress or paused, the conversation shows a linked council card with three persona summaries,
each with a semantic status icon, persona name, and short judgment label.
Approval, requested revision, and withheld judgment have distinct icons;
pending, running, paused, and failed execution are separate from judgments. Icons supplement accessible text and
never confer approval on an unfinished or earlier-format review. Opening the card shows all three personas together
in one read-only review page at `/s/:conversationId/magi/:runId`, following the research-agent navigation pattern.
The personas appear as consecutive readable sections, not separate destinations or narrow opinion columns. It reads the selected
server's existing conversation snapshot and live updates without creating another run or model call. The latest
version-bound judgment, public reason, observations, and concerns appear once in that page; earlier rounds and
representative revision context are expandable; the shared revision context appears once. Model and variant metadata belong in the detail page. The parent
retains council questions, recovery actions, and completed results, while full opinions and minority-report
prose are not repeated there. Both MAGI and research detail headers retain a breadcrumb from the optional topic to
the owning conversation and current view title. Parent entries are links; returning to the conversation preserves
the saved transcript scroll position and originating-link focus. On narrow screens the current title uses a second
line so the parent conversation remains reachable. A simple arrow-and-text
Back to conversation link follows the detail content inside its scrolling region, with a minimum 44-pixel hit height.
The MAGI viewport is constrained to the transcript's available height so long reviews scroll inside it instead of
expanding into a clipped ancestor. Recovery paths for missing reviews retain the same return link. Returning restores
the parent scroll position and originating card-link keyboard focus.
Conversation settings constrain each form to the dialog width. Action buttons wrap inside the dialog, including
the longer session-instruction actions; shorter viewports scroll vertically without clipping fields or actions.
Original answers remain visible without an expandable comparison. Approval is adoption within
the reviewed question and assumptions, not an assertion that agreement proves factual truth. Earlier completed records
remain readable but never acquire retrospective approvals; their old edit audits are archival data only.

Provider history still uses the reviewed answer at the original answer's logical position, including reviews requested
after later prompts. The transcript instead displays the original and any changed answer at their saved positions.
Original records and physical sequences remain unchanged. Staged or committed hidden records are excluded;
Redo restores the same saved result.
Follow-up models receive the final answer, its version-specific approval status and counts, key decisions, and remaining
concerns rather than both conflicting answer versions. Retry projections still end at their own user prompt.
Unfinished earlier-format runs require explicit cancellation and restart rather than mixing incompatible formats or
silently replaying calls. Archives preserve earlier records plus new versions, judgments, responses, counts, and usage.
Restoration validates persona/round uniqueness, version binding, concern coverage, displayed dissent, and derived
approval counts against the archived original, without executing models or inferring approval from legacy fields.

Only the representative may ask the user a question before final review, and only when user-only information or priorities materially affect
the conclusion. A persisted question has a stable ID and bounded choices plus free text. It pauses the same run with
`magi_question`, releases execution capacity, and performs no provider calls until explicit input. Prompt admission,
independent retry, and revert are blocked on that branch while the question awaits a response. Other conversations
remain usable. Answering or choosing to finish with current information transactionally records the response and
resumes that run using checkpoint-revision validation and idempotency. There is at most one question round: after
the response, the representative prepares a suitably conditional candidate and the three personas re-review it rather
than asking again. Final disagreement is reported without starting another question/revision cycle. Cancellation
is available while waiting; closing the app never supplies an answer or restarts execution.

Completed persona assessments survive interruption and are not repeated on Continue. Failed or ambiguously completed
calls are never retried automatically; explicit Continue may retry the unfinished step. A failed council is visibly
paused rather than represented as three successful reviews. Archives retain council records and minority reports,
but restored unfinished deliberations are interrupted and cannot resume automatically. Context usage represents the
answer version's original or revision generation on its own model; cumulative usage includes both judgment rounds and
representative calls. Reviewing an older answer does not replace the usage measurement of a later logical response.

## 5. System Architecture

```text
             Shared React Web Interface
   Local Browser / Electron / Web / Mobile PWA
                         |
              Selected Magi Server Origin
                         |
          +--------------+--------------+
          |                             |
     Local Server                  Cloud Server
     SQLite                       PostgreSQL
     Local files                  VM file volume
     Local secrets                Encrypted secrets
          |                             |
          +------ Shared Chat Engine ---+
                         |
       Models / Web Search / Page Reader / Files
```

The local and cloud servers expose the same chat API and run the same chat engine. They are separate deployable applications: `apps/local` owns personal server startup (loopback by default, with configurable self-hosting), private local state, and the cloud OAuth credential broker, while `apps/cloud` owns account-authenticated startup, the OAuth authorization facade, and owner-scoped cloud state. `apps/desktop` starts the reusable `apps/local` server lifecycle inside Electron's main process, serves the existing `apps/web` build over the same loopback HTTP origin, and owns native window, link, application lifecycle and isolated Chromium research behavior. OAuth authorization links follow the existing HTTP(S)-only external-link policy into the system browser; no renderer bridge receives credentials. The browser constructs one origin-bound client for the selected server and sends API, fetch-SSE, archive, and attachment requests directly to it. The local broker supplies that client with a short-lived access credential but never proxies selected-cloud APIs. `packages/api` contains the shared HTTP, streaming, provider-turn, research, and local OAuth broker transport boundary; it receives storage and credential capabilities from either application rather than selecting an environment itself.

Fixed model-facing instructions, tool descriptions, and untrusted-content delimiters are authoritative `prompts/*.txt` resources in the package that owns the behavior. Runtime values may be interpolated by TypeScript, but prompt prose is not duplicated in application entrypoints.
Backend packages load an immutable prompt set at process startup; admissions snapshot the resources needed by their
workflow. Development runs use Turbo watch to rebuild shared dependencies, including prompt changes, before restarting
interruptible API/Electron tasks. Backends do not run a competing nested source watcher, and Vite retains its own HMR.

Research delegation is a durable child branch inside the same conversation, never a listed conversation or background job. A child has one fixed `research` profile, is admitted transactionally after its parent task checkpoint, inherits the parent model selection and reasoning variant, and may use only the web research tools available at each provider turn. The parent waits in the foreground and settles its task checkpoint only after the child completes; parent cancellation and pause requests propagate to active children. A paused child is resumed under its original branch and run before the parent's unsettled task checkpoint continues. Research branches reject ordinary prompt and independent retry admission. They are excluded from the main transcript, where one dedicated agent card links to a read-only child route under the owning conversation. That route reuses the conversation snapshot and stream to show durable and live child activity, a parent breadcrumb, and recovered evidence without listing the child as a conversation. Startup converts ambiguous running parent and child work to paused checkpoints and never executes it without an explicit Continue.

The cloud uses one shared application service. Coding sandboxes, per-user containers, persistent agent processes, and remote desktop connections are unnecessary.

## 6. Recommended Technology

| Area                       | Technology                                   |
| -------------------------- | -------------------------------------------- |
| Runtime                    | Node.js 24 LTS                               |
| Package manager            | pnpm 10                                      |
| Workspace orchestration    | Turborepo                                    |
| Web UI                     | React, Vite, Tailwind CSS, AI Elements       |
| macOS, Windows, Linux      | Electron                                     |
| HTTP API                   | Hono                                         |
| Model and tool integration | Extracted Hena LLM core, renamed `@magi/llm` |
| LLM runtime model          | Effect and Effect Schema inside `@magi/llm`  |
| Local database             | SQLite                                       |
| Cloud database             | PostgreSQL                                   |
| Cloud authentication       | Firebase Authentication                      |
| Initial cloud file storage | VM-backed persistent volume                  |
| Streaming transport        | Server-Sent Events                           |
| Mobile access              | Responsive PWA                               |

Hena provides working implementations for provider-neutral messages, model protocols, streaming, tool dispatch, chat rendering, reconnecting clients, idempotency, and server change feeds. Magi should copy the applicable implementation and tests rather than use the full Hena runtime as a dependency. Coding-specific workspace, terminal, Git, permission, and process services remain excluded.

The initial LLM extraction deliberately retains Effect while adapting its host runtime from Bun to Node.js. Replacing the copied Effect runtime with AI SDK or a Promise-only implementation would turn extraction into a rewrite and discard tested protocol behavior. Magi may expose a small Promise or HTTP adapter outside `@magi/llm`, but provider and protocol internals remain Effect-native unless a later measured need justifies migration.

Node-specific behavior belongs at application boundaries. Shared packages should use standard web APIs or Effect platform services where possible, while the server may use Node APIs for process lifecycle, local files, SQLite, and operating-system credential integration.

Listeners use stable uncommon ports rather than common framework defaults or runtime-random ports. Frontend servers use the `3xxx` range, HTTP/SSE APIs use `4xxx`, and future gRPC services use `5xxx`. Defaults are registered in `AGENTS.md`, are environment-overridable, and fail on collision rather than silently selecting a different port. The initial defaults are web `3436`, web preview `3437`, local API `4121`, cloud API `4124`, and reserved gRPC `5875`.

The production-like local startup path builds the workspace once and runs the personal API on port `4121`, listening on loopback by default. That server serves the trusted `apps/web/dist` build from the same origin, with no-cache `index.html`, immutable hashed assets, and extensionless SPA fallback for browser routes. API paths and missing extension-bearing assets remain 404s. Static requests are limited to `GET` and `HEAD`, and path resolution must remain within the real web root.

## 7. Hena Code Reuse

### Source and license

The reviewed Hena source is documented in [UPSTREAM.md](UPSTREAM.md). The repository is MIT licensed with copyright held by `opencode` in 2025. Copies or substantial portions must retain the copyright and MIT permission notice.

The source worktree may contain uncommitted changes. Every extraction must record:

- Hena repository URL
- Source commit
- Whether the source worktree was dirty
- Source and destination path for each copied unit
- Hash of each source file as copied
- Intentional changes made during adaptation
- Upstream tests copied with the implementation

Store this information in `UPSTREAM.md` and retain the MIT notice in `THIRD_PARTY_NOTICES.md`. Third-party package licenses remain governed by their respective dependencies.

### Reuse classifications

Each imported unit has one of four classifications:

- **Copy:** Preserve implementation and behavior, changing package names and imports only as required.
- **Adapt:** Retain the useful algorithm or component while replacing Hena domain dependencies.
- **Reference:** Use as design guidance without copying a substantial implementation.
- **Exclude:** Do not import because it belongs to the coding-agent runtime or creates unnecessary coupling.

Copy implementation and tests in the same change. First make the extracted code pass with behavior equivalent to its source; product changes follow in separate changes so extraction defects are distinguishable from intentional behavior changes.

### LLM core

Copy the provider-neutral protocol closure and supported native provider facades from Hena's `packages/llm` into `packages/llm` in Magi:

| Hena source                                            | Classification | Magi use                                                                            |
| ------------------------------------------------------ | -------------- | ----------------------------------------------------------------------------------- |
| `packages/llm/src/schema/`                             | Copy           | Canonical request, message, media, tool, event, usage, and error model              |
| `packages/llm/src/route/`                              | Copy           | Protocol, endpoint, authentication, framing, transport, and request execution       |
| `packages/llm/src/protocols/shared.ts`                 | Adapt          | Shared provider-lowering helpers with typed native-file rejection                   |
| `packages/llm/src/protocols/openai-chat.ts`            | Copy           | OpenAI-compatible chat protocol                                                     |
| `packages/llm/src/protocols/openai-compatible-chat.ts` | Copy           | Generic OpenAI-compatible chat route                                                |
| `packages/llm/src/protocols/openai-responses.ts`       | Adapt          | OpenAI Responses protocol without coding, computer-control, or general MCP tools    |
| `packages/llm/src/protocols/anthropic-messages.ts`     | Adapt          | Claude protocol without provider-hosted code execution                              |
| `packages/llm/src/protocols/gemini.ts`                 | Adapt          | Gemini protocol with origin-validated scoped media file references                  |
| Selected `packages/llm/src/protocols/utils/`           | Copy           | Authentication, media, cache, and tool-stream helpers reached by selected protocols |
| `packages/llm/src/providers/openai.ts`                 | Copy           | OpenAI model construction                                                           |
| `packages/llm/src/providers/anthropic.ts`              | Copy           | Anthropic model construction                                                        |
| `packages/llm/src/providers/google.ts`                 | Copy           | Gemini model construction                                                           |
| `packages/llm/src/providers/openai-compatible.ts`      | Copy           | Custom endpoints and compatible provider families                                   |
| `packages/llm/src/providers/openrouter.ts`             | Copy           | OpenRouter model construction and options                                           |
| `packages/llm/src/providers/xai.ts`                    | Copy           | xAI Responses and Chat model construction                                           |
| `packages/llm/src/providers/azure.ts`                  | Copy           | Azure resource, endpoint, and API-version handling                                  |
| `packages/llm/src/providers/cloudflare.ts`             | Copy           | Cloudflare AI Gateway and Workers AI endpoint and authentication handling           |
| `packages/llm/src/llm.ts`                              | Copy           | Provider-neutral request helpers                                                    |
| `packages/llm/src/tool.ts`                             | Copy           | Typed tool definitions                                                              |
| `packages/llm/src/tool-runtime.ts`                     | Copy           | One-call local tool dispatch                                                        |
| `packages/llm/src/cache-policy.ts`                     | Copy           | Provider-aware prompt caching                                                       |
| `packages/llm/src/provider-error.ts`                   | Copy           | Normalized provider failures                                                        |
| `packages/schema/src/llm.ts`                           | Adapt          | Move the small shared metadata and tool-content contracts into `@magi/llm`          |

Provider parity is delivered in complete vertical slices. A provider is marked executable only after its credential requirements, model resolver, transport, normalized events, and fixture-backed tests are connected. Catalog-only entries remain visible but cannot accept credentials or be selected for execution. The expanded native slices add Azure, Cloudflare AI Gateway, Cloudflare Workers AI, OpenRouter, xAI, generic OpenAI-compatible endpoints, and the Baseten, Cerebras, DeepInfra, DeepSeek, Fireworks, Groq, and Together AI compatible profiles. OpenAI also includes ChatGPT browser and headless OAuth as a complete authentication slice. Remaining Hena SDK-backed providers, AWS credential chains, and other OAuth or device-login integrations require their corresponding runtime and authentication slices rather than a fake compatibility flag.

The copied LLM package performs exactly one provider turn per `LLM.stream` call. Durable conversation history, tool-loop continuation, portability policy, and execution leases belong outside `packages/llm`.

### Chat orchestration

Adapt, but do not copy wholesale:

| Hena source                                                      | Classification | Magi use                                                    |
| ---------------------------------------------------------------- | -------------- | ----------------------------------------------------------- |
| `packages/core/src/session/runner/to-llm-message.ts`             | Adapt          | Cross-provider history and continuation-metadata projection |
| `packages/core/src/session/runner/llm.ts`                        | Reference      | Persist-before-execute and reload-before-continuation flow  |
| `packages/core/src/session/runner/publish-llm-event.ts`          | Adapt          | Normalize streamed events into durable message parts        |
| `packages/core/src/session/run-coordinator.ts`                   | Adapt          | Serialize runs per conversation branch                      |
| `packages/core/src/session/history.ts`                           | Reference      | Ordered durable history loading                             |
| `packages/core/src/plugin/models-dev.ts`                         | Reference      | Preserve per-model context, input, and output limits        |
| `packages/hena/src/session/overflow.ts`                          | Reference      | Distinguish model input and total-context budgets           |
| `packages/app/src/components/session/session-context-metrics.ts` | Reference      | Latest reported response usage and its own model limit      |

The Hena runner is coupled to agents, locations, workspaces, snapshots, permissions, skills, references, and coding tools. Magi should implement a smaller runner around its own conversation store rather than preserve those dependencies.

### Research and attachments

| Hena source                           | Classification        | Magi use                                                  |
| ------------------------------------- | --------------------- | --------------------------------------------------------- |
| `packages/core/src/tool/websearch.ts` | Adapt                 | Search provider invocation and bounded normalized results |
| `packages/core/src/tool/webfetch.ts`  | Adapt                 | Page fetch and readable text extraction                   |
| `packages/core/src/tool/http-body.ts` | Copy or lightly adapt | Response collection with explicit size limits             |
| `packages/hena/src/util/media.ts`     | Adapt                 | MIME detection and media classification                   |
| `packages/core/src/image.ts`          | Reference             | Optional image resizing if provider limits require it     |

Remove permission, location, installation, and coding-tool registry dependencies. Web fetching must add Magi's cloud SSRF policy. PDF extraction, durable binary uploads, and cross-provider file capability checks require Magi-specific implementation.

### Web interface

Build the React chat interface with AI Elements rather than extracting Hena's application components. Magi owns its conversation list, transcript projection, model selection, drafts, optimistic reconciliation, and SSE connection state. AI Elements supplies the accessible chat presentation primitives; coding-agent, terminal, workspace, permission, and todo interfaces remain excluded.

| Hena source                                                            | Classification | Magi use                                    |
| ---------------------------------------------------------------------- | -------------- | ------------------------------------------- |
| `packages/app-v3/src/features/session/composer/composer.tsx` and tests | Reference      | Unified picker/drop/paste attachment checks |

### Server storage and streams

| Hena source                                     | Classification | Magi use                                          |
| ----------------------------------------------- | -------------- | ------------------------------------------------- |
| `packages/server-v3/src/storage/idempotency.ts` | Adapt          | Exact-retry handling for message and run creation |
| `packages/server-v3/src/storage/fingerprint.ts` | Copy           | Stable request fingerprinting                     |
| `packages/server-v3/src/storage/content.ts`     | Adapt          | Paging large extracted text and research output   |
| `packages/server-v3/src/storage/changes.ts`     | Adapt          | Authoritative server change feed                  |
| `packages/server-v3/src/stream/`                | Adapt          | SSE framing, snapshots, and live updates          |
| `packages/schema/src/sync.ts`                   | Reference      | Cursor and change-contract design                 |

These modules provide useful reference behavior for one authoritative server's event feed. Magi does not use them to proxy or replicate between selected servers; explicit archive transfer and PostgreSQL persistence are separate Magi boundaries.

### Tests to preserve

At minimum, extract the tests covering:

- OpenAI Chat and Responses request preparation and streams
- Anthropic Messages request preparation and streams
- Gemini request preparation and streams
- Media lowering and continuation metadata
- Tool runtime dispatch and failures
- Cache policy and provider errors
- Web search and page-fetch size and content-type limits
- SSE parsing, snapshot/live handoff, cursors, and reconnect behavior
- Optimistic message reconciliation
- Composer keyboard and attachment limits
- Idempotency, change feeds, content paging, and stream recovery

Recorded provider fixtures may be copied only after checking that they contain no credentials or private request data. Live provider calls remain opt-in and must require explicit environment variables.

## 8. Code Organization

```text
apps/
  local/            # Account-free loopback server and private local state
  cloud/            # Firebase-authenticated cloud server and owner runtimes
  web/              # Shared chat interface and PWA

packages/
  api/              # Shared HTTP, SSE, provider-turn, and research boundary
  llm/              # Extracted provider-neutral Hena LLM core
  chat/             # Durable conversations, tools, and agent loop
  storage/          # SQLite, PostgreSQL, attachments, and archives

UPSTREAM.md          # Per-file Hena provenance and adaptation notes
THIRD_PARTY_NOTICES.md
```

The first implementation should remain a small monorepo. New packages should be introduced only when a boundary is used by both the local and cloud applications.

pnpm workspaces own dependency installation and version catalogs. Turborepo orchestrates package-level `dev`, `build`, `lint`, `typecheck`, and `test` scripts; package scripts remain independently runnable for focused verification.

## 9. Chat Engine

### Canonical conversation format

Magi stores provider-independent conversation events. The minimum event types are:

- User message
- Assistant message
- Tool call
- Tool result
- Attachment reference
- Citation
- Error or interruption

Every generated response records:

- Provider ID
- Model ID
- Creation time
- Completion state
- Token usage when available
- Provider-specific continuation metadata when needed

Provider-specific fields must not become required to render or continue a conversation.

### Request flow

1. Accept and persist the user message.
2. Acquire the conversation branch's execution lease.
3. Resolve the selected provider and model.
4. Load the conversation and relevant attachments.
5. Convert canonical messages into the selected provider's format.
6. Stream one model step.
7. Persist requested tool calls before dispatch or a user-input wait.
8. Persist tool results before continuing.
9. Continue until the model returns a final response or reaches a step limit.
10. Persist completion and release the execution lease.

The agent loop must have explicit limits for model steps, search requests, page reads, tool output, and response size. It has no aggregate elapsed-time deadline. Each provider invocation instead has a five-minute inactivity watchdog that resets on every normalized provider event.

Provider SSE framing bounds pending decoder state and completed event data to 10,485,760 string code units each.
An oversized event becomes `InvalidProviderOutput` without copying its payload into the error.

### Model compatibility

Visible text, reasoning, citations, attachment material, and normalized tool calls/results carry across providers. Durable assistant continuation metadata is stored as `{provider:{metadata,native,parts}}` and restored only when both the stored provider and stored model exactly match the target provider turn. Any provider or model change omits the opaque message/native metadata and aligned per-part metadata; context-selection bookkeeping is never forwarded as provider metadata. Attachment ingestion parses PDFs from an owned byte copy because PDF parsers may detach their input buffer; the original bytes remain the durable download and image/provider material.

When changing models:

- Preserve visible conversation history.
- Preserve normalized tool results and citations.
- Omit incompatible opaque continuation metadata.
- Check the new model's context and attachment capabilities.
- Use deterministic extractive compaction when older history exceeds the model's context limit; do not treat it as model-generated summarization.
- Explain unsupported attachment types before starting the request.

## 10. Tools

### Questions and suggested prompts

Ordinary conversations on tool-capable models can use `question` once per run to gather
one to four clarifications in the user's language. A standalone valid call pauses the run
with `question`, releases capacity and blocks new prompts, retries and reverts on its branch.
The web, Desktop and native clients offer single or multiple selection, a recommended choice,
free text and explicit delegation. The composer shows one question at a time, with a short
header, labeled options and descriptions. Navigation preserves drafts; only an explicit
final submission sends all answers together. Selected options return their labels; older
string options remain valid. Checkpoints keep string labels and optional parallel
descriptions so older clients can still answer. Delegation is a null answer and grants no authorization.
Resume binds the answers to the saved call ID and checkpoint revision with an idempotency key.
The runner settles the recorded answers as a tool result before requesting another turn.
Closing the client leaves a question pending. Cancellation releases the branch and excludes
the unanswered call from subsequent model history. MAGI reviews use their separate protocol.

`suggestion` offers up to three optional prompts. A call accompanying final text becomes
display metadata on that answer without a continuation. If the model calls it before writing
the answer, the ordinary tool loop continues to obtain the text. Suggestions never pause
execution. With an empty composer, tapping a suggestion sends its visible text as a fresh
user prompt. Neither interaction is offered to research children or final synthesis turns.

### Remote MCP and OpenFolio

Settings > MCP connects up to five trusted HTTPS Streamable HTTP endpoints per
local data directory or cloud account. Custom endpoints may use a Bearer token.
Use a public service URL without embedded credentials, query or fragment. Hosts
are resolved and pinned through the public research transport; redirects are
rejected. Magi supports bounded JSON and SSE responses to client requests. It
does not launch local processes, service server-initiated requests or install
remote instructions. Only connect services intended for personal chat tasks.

The OpenFolio preset uses `https://of.bvlt.run/mcp` and its same-origin OAuth
public client endpoints. Dynamic registration binds the exact Magi callback;
the code flow uses state and PKCE S256. The user selects the project and subset
of requested scopes in OpenFolio. The system browser returns to
`/api/mcp/openfolio/callback` on the selected server. The callback can only
record a pending authorization code. The initiating account must finish in
Magi with the one-use eight-digit code from the callback page. Attempts expire
after ten minutes or on server restart. A self-hosted installation needs an
externally reachable HTTPS origin for cross-device callbacks.

The local private `mcp-auth.json` file (0600) and encrypted cloud credential
store hold connections and tokens. Refresh is serialized and consumes the
previous refresh token durably before exchange. Ambiguous rotation requires
reconnection. Disconnect removes the grant locally and attempts remote
revocation. Connection settings and credentials stay out of archives.

Only ordinary tool-capable main runs expose `mcp_tools` and `mcp_call`. Remote
metadata and results are untrusted data. A server ID changes on reconnection.
OpenFolio reads run automatically. Custom reads require explicit trust, a
read-only annotation and a recognized read operation. Other actions pause the
run for a single approve/reject decision bound to the pending call, server,
arguments and checkpoint revision. `publish_report` must pass `preview:true`
before Magi asks to send the report with `preview:false`. The UI renders the
preview and outgoing data as plain text. The runner persists consumption of an
approval before dispatch. Interrupted actions with uncertain outcomes are
never replayed. Tool arguments and bounded results remain in conversation
history, including explicit exports, and can reach the selected model.

### Automatic preference memory

Memory is on by default for each local data directory or cloud owner. On the first
tool-capable turn of an ordinary chat, `memory` can save up to four short preferences
quoted verbatim from the current user message. The model selects stable preferences;
the server checks provenance, size, category and common sensitive patterns. A preference
for language, tone, detail, format or units replaces the previous one of its kind.
Other tastes coexist. The server retains at most 20 entries of at most 160 characters.

The preference update and its tool result commit together. A stale settings revision
cannot overwrite a user change. An unsettled memory call is never replayed on recovery.
Preferences are optional, untrusted personalization data separate from the immutable
instruction snapshot. Each ordinary provider turn reads the current enabled preferences
and budgets them as context. Research children, title generation and MAGI reviews do not
receive this additional context. The preference store stays outside archives; original
messages and tool records remain in their source chats.

Settings > Instructions on web, Desktop and native mobile shows saved entries and allows
individual deletion. Disabling memory suspends both saving and use without deleting entries.
Deleting a preference does not rewrite earlier messages or change in-flight provider calls.

### Conversation search

Tool-capable main conversations can call `search_conversations` to recall a past discussion.
The selected server searches only the current owner's other, non-deleted conversations.
A literal keyword or phrase matches the title or a visible, complete user or assistant text
part. Research branches, reverted messages, reasoning, tool payloads, attachment material
and settings are outside the search. The five most recently updated matching conversations
each contribute a title, date, ID and, when text matches, one short excerpt.

These private excerpts are untrusted evidence. Like other tool results, they become part
of the requesting conversation, including its model history and explicit archives.
Web, Desktop and native clients open a result by conversation ID on the selected server.
The query never selects an owner, server or external destination.

### Web search

```text
search_web(query) -> search results with title, URL, and snippet
```

Search results are stored as bounded provider text plus normalized title, URL, and snippet records so another model can use them later. Local execution follows the Hena-derived targeted-search behavior: `search_web` is always available, an explicit `MAGI_WEBSEARCH_PROVIDER` override may select Exa or Parallel, and otherwise the conversation ID selects one provider deterministically. The local adapters may use the providers' anonymous MCP endpoints; an optional Exa API key continues to use the direct Exa API with header authentication, and an optional Parallel key uses bearer authentication. A provider failure never silently retries through the other provider. Cloud execution exposes targeted search only when the selected cloud account has an encrypted Exa credential and does not use anonymous provider access. Credentials never enter URLs, normalized results, browser status responses, logs, or archives.

### Webpage reader

```text
webfetch(url, format?) -> extracted content, metadata, and source URL
```

The reader enforces HTTP(S) URL validation, credential rejection, response size limits, content-type restrictions, redirect limits, and timeouts in both deployments. It sends format-specific accept headers and a browser user agent, and retries exactly one explicit Cloudflare `403` challenge with an honest Magi user agent. Local execution may resolve and connect to private and loopback destinations because the local server executes on the user's machine. Cloud execution manually resolves and DNS-checks every redirect; all resolved IPv4 and IPv6 loopback, private, link-local, multicast, unspecified, and metadata destinations are rejected. The cloud Node transport connects to the checked address while preserving the requested host for TLS and HTTP, reducing DNS rebinding risk. Retrieved search and page content is untrusted tool data and is never promoted to system instructions. The legacy normalized `read_page` name remains readable and dispatchable for durable history, but new provider turns expose `webfetch`.

#### Desktop-assisted cloud page reading

The Electron composition enables an HTTP page-reading worker in its shared local runtime. After the app selects
and authenticates one cloud origin, the worker connects outward to that origin using the existing local OAuth
credential broker. Refresh credentials stay in private local storage; access credentials travel only in
Authorization headers to their owning cloud, with redirects rejected. The renderer supplies only the selected
origin, not jobs, results, or credentials. The worker remains available while the Desktop runtime is running,
including when its conversation view or macOS window is closed. Logout and server selection changes end the
old connection and cancel its reads; the cloud run itself continues at its owning server.

Within the single-process cloud deployment, each authenticated owner runtime has a bounded, transient delivery
broker. Up to four connected Desktops may register, each executing at most two reads. The broker chooses an
available Desktop for both parent and research-child `webfetch` calls, regardless of whether the prompt came
from Desktop, web, or mobile. Search continues through the cloud account's Exa integration. Delivery uses the
existing API listener and authenticated POST long polling: 20 seconds when idle and at most one second with
active reads. Connections expire after 30 seconds without a poll. Unclaimed reads fall back after two seconds;
claimed reads fall back after 20 seconds. The worker bounds its complete page read at 18 seconds. An unavailable
or saturated Desktop uses cloud fetching immediately. These are per-tool delivery bounds, not run deadlines.

Only URL, format, and character-range input crosses to the Desktop. Remote requests use the same DNS-pinned
public-destination policy, redirect checks, size limits, and extraction as cloud reads, never the permissive
local-network policy, user browser cookies, or local provider credentials. The initial worker uses Node HTTP,
so it changes the network egress location without rendering JavaScript. Cloud validates and normalizes returned
ranges, URLs, output size, and allowlisted error codes. A normal page error is a Desktop tool result; delivery
loss, invalid output, or broker timeout falls back to the cloud reader. Successful reads and errors record
`execution: desktop | cloud`, and the research UI shows both live availability and actual execution location.

The chat header shows a green, icon-only Desktop indicator only while a Desktop is connected to the selected
cloud account, independently of the conversation stream's Live indicator. The badge is hidden in local mode,
without a connected Desktop, while sign-in is required, and while the conversation stream is reconnecting.
Default page-reader routing is not shown in the header; actual reading progress and execution location remain
in the research tool activity. Availability polling indicates connection, never reading. A worker
acknowledges a claimed job at the authenticated `/started` endpoint before fetching; only that acknowledgment
advances activity from Desktop requested to Desktop reading. Cloud fallback publishes its own reading state.
These updates use a separate, revisioned conversation SSE activity snapshot, independent of model progress and
durable event cursors. Fresh connections and cursor reconnects replace the full activity state (at most 128
entries), including an empty replacement after server restart. Concurrent parent and research-child reads are
bound to their run and tool-call IDs. Completion, cancellation, tool settlement, and paused/terminal run events
clear activity; the browser also excludes settled or non-running records from live displays. This transient UI
metadata is never model input or archive execution authority; historical execution labels come only from durable
tool results.

Durable tool calls are persisted before delivery and only the cloud runner settles their results. Every delivery
has a fresh opaque job ID bound to one owner broker and one connected worker. Cancellation, timeout, disconnect,
and shutdown remove the pending job before a late result can be accepted. POST result acknowledgment is delivery
acceptance, not a claim of durable settlement. Network loss can cause two read-only HTTP requests when cloud
fallback follows an ambiguously completed Desktop read, but only one normalized result is settled. Broker state
is not persisted or archived: cloud restart pauses running work under existing recovery rules, and explicit
Continue reuses durable results and redispatches only unresolved calls. Runtime eviction and shutdown close the
broker; this process-local connection mechanism follows the same single-process deployment boundary as run
coordination and capacity limits.

The cloud reader also rejects reserved/documentation IPv4 ranges and conservatively permits only IPv6 global unicast outside special-purpose, documentation, and 6to4 ranges. IPv4-mapped IPv6 destinations are rejected in both dotted and hexadecimal forms. Cancellation and the per-request timeout cover DNS resolution as well as response streaming; late DNS completion must not open a socket. Fixture tests replace DNS and the socket endpoint, not URL policy, redirect processing, or response collection; cloud production retains its DNS-pinned HTTP(S) transport.

#### Desktop Chromium research tools

Desktop adds agent-only `browser_open`, `browser_snapshot`, `browser_click`, `browser_fill`, `browser_scroll`,
`browser_network_requests`, `browser_network_request`, `browser_console_messages` and `browser_close` tools.
Local Desktop conversations use the same backend directly. Cloud advertises these tools only while a browser-capable
worker is connected; the existing authenticated outbound delivery channel carries browser commands and results.
Each page is pinned to one worker and conversation branch. Desktop prefixes Cloud scopes with their exact origin.
No browser operation falls back to Cloud, transfers to another Desktop or automatically retries. Recovered unresolved
browser checkpoints settle as interrupted rather than replaying an action against an unknown temporary session.

Electron owns hidden, sandboxed Chromium windows in separate in-memory partitions, with no account cookies or
Magi renderer session. Fixed internal scripts in an isolated world produce viewport text and revision-bound element
refs; models cannot supply scripts, selectors, request replay or DevTools protocol commands. Click/fill/scroll return
a fresh snapshot. Input refuses password, file and identifiable credential fields. Research snapshots contribute
read-source URLs and evidence to child settlement; visible links remain discovered rather than read sources.

CDP interception is enabled before opening external pages. Every resource uses the existing DNS-pinned public
HTTP(S) transport, including redirects and subresources. A nonfunctional Chromium proxy fails closed for traffic
that escapes interception. Workers, child frames, plugins, media, permissions and downloads are disabled. Requests
are limited to GET/HEAD and bounded POST for research interactions; authentication headers and cookies are stripped,
and Set-Cookie is not installed. This supports public JS pages and search interactions, not logged-in browsing or
general remote-computer control. Existing HTTP-only `webfetch` and its Cloud fallback are unchanged.

Network capture starts before navigation and retains a bounded request history, status, type, elapsed time and
text/JSON request/response details. Binary bodies are omitted from tool output. Console retains bounded messages
and exceptions. Sensitive field names, credential headers, sensitive URL parameters, bearer values and JWT-shaped
strings are redacted before transmission, model context and durable settlement. All observations remain untrusted.
There is no user-facing Network or Console panel.

Each Desktop holds at most eight pages and four per scope. Pages expire after five minutes of inactivity and close
on cancellation, action failure or shutdown; Cloud pages also close on delivery disconnect or server switch.
Closing clears their browser storage.
Each operation has an 18-second bound. Each page admits at most 256 resources and 20 MiB of resource data, with
2 MiB per resource, six concurrent resource reads, 128 retained requests, 64 list entries, 64 Console messages and 12,000-character text excerpts.
Tool results are redacted and bounded to 48,000 UTF-8 bytes, within the existing 96 KiB delivery envelope.
Browser state is temporary and is never archived; only settled tool observations belong to conversation history.

### Attachment analysis

The initial supported types are:

- PDF
- Common image formats
- MP4, WebM, and MOV videos for video-capable Google Gemini models
- Plain text and Markdown

Text and text-based PDFs are extracted once and reused. Images may be sent to a vision-capable model. Scanned PDFs are explicitly unsupported in the local milestone. Long documents are divided into stable chunks and only relevant chunks are added to model context.

The composer accepts up to 16 mixed attachments through selection, file drop,
or clipboard image paste. Clipboard text retains native insertion and selection
behavior, including when images are also present. Draft media previews use
revocable object URLs. Model catalog modalities are intersected with verified
protocol support: current image routes support images, while only the Google
Gemini integration supports native video. Unknown media capabilities fail closed.
Unavailable policy metadata disables attachments without blocking ordinary text chat.
Model changes preserve queued files and show incompatibility before admission;
admission and every continuation repeat server-side capability checks.

Selecting, dropping, or pasting a file starts an owner/origin-scoped background
upload immediately. `POST /api/attachments` stores a ready attachment without a
conversation (`conversation_id IS NULL`); attaching alone never creates a listed
empty conversation or schedules a model. All unclaimed drafts, including documents,
receive the media retention deadline and are collected for inactive cloud accounts.
Prompt admission claims only ready, unexpired drafts belonging to that owner inside
the same transaction as user-message/idempotency/run publication. Already-bound
files must belong to the admitted conversation. Claimed documents become durable;
media keeps its initial deadline. Drafts are excluded from conversation archives.
Ready binary deduplication is independent of draft reference IDs so removing one
draft does not delete another. Existing bound-upload deduplication remains serialized.

The browser queue starts at most two transfers per selected server. Cookie-safe
XHR uploads report actual multipart byte progress and distinguish uploaded bytes
from server processing; same-origin bearer requests use fetch to preserve cookie
omission and show indeterminate transfer progress. Both transports use the existing
origin-bound Authorization/CSRF contract, cancellation, and safe error decoding.
Queue disposal aborts transfers and ignores stale completions across server changes.
Upload failure requires explicit retry and retains successful siblings.

Enter records one pending send intent, displays an animated attachment-wait/sending
status immediately, and reserves stable message/run/idempotency IDs. When uploads
are ready it creates the conversation if needed and submits exactly once. Cancelling
the wait preserves text/files and lets background uploads finish; removing a file
cancels its transfer and any waiting intent. The composer is read-only during the
captured submission and restores focus on cancellation. Authoritative snapshots
or an admission acknowledgment reconcile and clear that exact intent by message ID,
including a lost HTTP response, without clearing a later draft. Preparation activity
from Google Files uses a bounded transient run-progress stage, never model reasoning
or durable message text; reconnect snapshots restore it and first normalized model
output clears it.

Documents have a 25 MiB limit, images a 20 MiB limit, and videos default to
20,000,000 bytes per file. `MAGI_MAX_VIDEO_BYTES` configures the video limit for
either local or cloud compositions, accepts positive integers up to 2,000,000,000 bytes, and
fails startup for invalid values. The selected server publishes its policy through
the authenticated attachment API. HTTP receipt has a bounded multipart envelope
based on the largest allowed file plus 1 MiB overhead; detected content determines
the tighter per-type limit before extraction, deduplication reuse, and restoration.
Account storage quotas and bounded archive aggregate limits remain authoritative.

Gemini videos are uploaded through the provider Files API before generation;
combined inline image payloads above a conservative 19 MB base64 budget also use
that path. File transfer uses the configured route authentication in headers,
rejects redirects and cross-origin upload destinations, bounds metadata responses
to 1 MiB, each HTTP call to 30 seconds, and media preparation to 180 seconds.
Processing is polled explicitly without retrying uploads. Temporary file handles
are scoped to one provider turn, deleted best-effort within five seconds each on
completion or cancellation, and expire provider-side if cleanup or an ambiguous
upload cannot be confirmed. A typed, origin-validated media file reference is
lowered only by Gemini; other protocols reject it as a typed request error.
Preparation remains outside the one-generation-call LLM stream boundary. Durable
history and archives retain original attachment IDs and bytes, never provider file
handles. Transcript video playback loads the owning server's authenticated blob
on explicit Preview and never autoplays.

Image/video originals have a server-owned temporary retention deadline, defaulting
to 86,400 seconds. `MAGI_MEDIA_RETENTION_SECONDS` accepts positive integers up to
31,536,000. The private attachment directory is a managed media cache: an OS
temporary-directory name or reboot is not its deletion mechanism. Original
publication sets `expires_at`; migration backfills existing media from `created_at`.
Reads and ready deduplication never extend deadlines. Expired re-uploads create
new IDs. Explicit archive restoration starts a fresh target deadline for available
originals; expired originals retain their marker without bytes. Archive v1 adds
optional `expiresAt`/`expiredAt` metadata and continues using `deleted` for expired
records, so existing archives remain readable and no new status enum is required.

Media run pins identify the at-most-16 visible attachment references admitted to
each active run. Pins are private storage authority, not archives or client input,
and carry the single cloud process identity; stale process pins cannot retain
files after restart. Pending/running turns may materialize pinned originals after
their public deadline. Pausing, finishing, and explicit resume/retry update pins;
expired originals are never revived by a resumed attempt. Public metadata and
downloads apply the deadline immediately, returning HTTP 410 for expired originals
with private/no-store caching. Visible media loads metadata lazily, revokes preview
URLs when it expires, and shows an expired-original label. Historical expired media
lowers to a fixed user-channel unavailable-source marker, allowing text-only model
switches and normal conversation. An attempt whose own prompt requires expired
media fails with `attachment_expired` before transport and permits a fresh upload.

Maintenance runs at server startup and every five minutes. Cloud uses a bounded,
server-wide owner scan independent of authenticated/idle account runtimes, then an
owner-scoped store for every mutation. Each batch handles at most 128 blob hashes.
Local run settlement also requests cleanup. Expiration is committed before actual
unlink/removal; private `purged_at` records retirement and failed deletion remains
retryable. Failed physical deletions retain their cloud stored-byte accounting.
Shared hashes survive until no ready or actively pinned reference needs them.
SQLite serializes publication, materialization, and removal with process-local
hash locks under its exclusive data ownership. PostgreSQL uses owner advisory
locks and nonblocking hash locks for cleanup, exclusive hash locks spanning upload
publication, and shared hash locks for reads. Cleanup skips busy files rather than
deadlocking with owner transactions, and serializes with archive operations.

Context estimation excludes binary serialization. Each image reserves 4,096 tokens
and each video 32,768 tokens as conservative fixed media budgets, not an exact
provider tokenizer or a duration estimate. Text still uses the UTF-8 byte estimate.
Provider context overflow follows the existing action-required pause path.

Document requests reserve up to half the input budget for attachment excerpts after
preserving the latest user/tool group. The remaining history is selected before
document binaries are read. At most the 16 most recently referenced visible attachments
are considered; hidden or reverted messages cannot introduce attachments. Documents
load extracted text without original binaries. Stable chunk/character-offset passages
are ranked by bounded Unicode terms (including Korean bigrams), with evenly spaced
overview sampling when requested or when no terms match. Each document receives a
share of the remaining budget. Final serialization is checked against the model limit.
Response bookkeeping records selected passage/page identifiers, mode, and coverage;
the UI labels excerpts as partial and reports unmatched overview sampling. This is
deterministic retrieval, not exhaustive document understanding or model summarization.

An attachment can be used only on the server that owns it and only after its upload is complete. Restoring an archive publishes its validated attachments before the restored conversation can be used.

Local downloads return available original file bytes; provider projection uses extracted text for documents and available or run-pinned media bytes for images and videos. Deduplication applies only to ready, publicly unexpired attachments within a conversation. Re-uploading deleted or expired content creates a new attachment ID without reviving the deleted reference, and a shared blob remains until no ready/pinned attachment references its hash. Repeated copies of one blob in a composer reconcile to one durable prompt reference.

User-directed attachment deletion is a logical operation. Media housekeeping performs safe runtime physical removal as described above; document and abandoned-publication garbage collection also runs synchronously at eligible SQLite startup. Ready references preserve shared blobs. Publication rechecks ready deduplication under the file lock after writes. User-directed attachment/conversation deletion retains its conservative active-run restriction. Rejected deletion leaves metadata, chunks, and bytes unchanged; deletion may be retried after runs settle. Missing/deleted attachment deletion is idempotent. SQLite requires one exclusive store instance/process per database and attachment directory, with uploads, reads, archives, and maintenance drained before close/reopen.

## 11. Storage Model

Local persistent stores acquire exclusive OS-backed SQLite transactions in private
`.magi-owner.sqlite` files in the canonical database and attachment directories before
migration or GC. Lock files are never unlinked; process exit releases ownership.
Startup failures release acquired locks. Shutdown aborts and drains extraction workers
before closing SQLite and releasing ownership. At most two uploads are admitted at the
HTTP and storage boundaries; body receipt and extraction each have a 30-second limit.
Extraction runs in terminable workers, processes at most 1,000 PDF pages, and counts
the 8 MiB text limit in UTF-8 bytes. Original bytes are never transferred to a parser.

The minimum durable entities are:

| Entity              | Purpose                                               |
| ------------------- | ----------------------------------------------------- |
| User                | Cloud account identity                                |
| Topic               | Optional grouping and shared instructions for chats   |
| Conversation        | Title, server-local mode, and timestamps              |
| Branch              | An ordered line of conversation events                |
| Message             | User or assistant content                             |
| Part                | Text, attachment, citation, tool call, or tool result |
| Attachment          | Metadata, hash, upload state, and storage reference   |
| Run                 | One agent execution and its completion state          |
| Provider credential | Encrypted cloud credential metadata                   |
| Conversation event  | Ordered mutation used for streams and recovery        |

Use globally unique, time-sortable IDs so archives can move records without central ID allocation or silent collisions.

Browser-safe conversation records and request/response contracts live in the dedicated `@magi/chat/contracts` entrypoint. They contain only JSON-serializable values and Web Platform ID generation; Node-specific database code remains in `@magi/storage` and is never imported by the web application.

A topic is an optional server-owned container for zero or more conversations. The conversation index lists topics without expanding their member conversations; a topic's navigable home lists those conversations instead. A prompt started from a topic home creates the conversation inside that topic, while the general new-conversation view creates nothing until its first prompt. A conversation belongs to at most one topic and may be moved into, between, or out of topics only while it has no nonterminal run. Empty topics are valid. Every newly admitted provider run receives Magi's fixed built-in system prompt first. User-authored model instructions have three ordered scopes: the selected server account's global instructions, the conversation's topic instructions when present, and optional local-only session instructions for one conversation. Session instructions are appended after global and topic instructions rather than replacing either; clearing them leaves those earlier layers intact. Cloud servers do not expose or apply session instructions. Non-empty scopes are sent to providers in `Built-in -> Global -> Topic -> Session` order. Prompt admission snapshots all effective instruction layers, including the built-in application resource, for the new run; continuations and research children retain that immutable snapshot, while retry and later prompts capture current settings. Runs created before an instruction layer was snapshotted retain its absence during continuation, and development diagnostics omit the unrecorded layer rather than inferring a historical value. Title generation uses only its dedicated fixed prompt and does not inherit the built-in chat prompt or user instructions. Global settings and local session instructions are server-owned and never enter archives.

Topic creation accepts optional shared instructions and persists the normalized title and instructions in one
transaction. Creation uses the same 16 KiB instruction limit as updates, and blank instructions are stored as absent.
The browser exposes instructions in both creation and editing, with a viewport-bounded scrollable dialog.

Local conversation rename and deletion are serialized storage mutations. Rename accepts a trimmed, non-empty title of at most 200 characters, marks title ownership manual, updates recency, and records a globally identified durable event. A new untitled conversation starts as `New conversation`; its first prompt transaction creates one durable automatic title job. A separate serialized provider call uses the prompt's selected model, no tools, a 30-second timeout, at most 8,000 source characters, and at most 32,000 normalized text/reasoning characters. Title requests follow Hena's dedicated prompt and user-message preamble without forcing `toolChoice: none` or a small output-token limit; OpenAI requests retain the owning conversation's session header. The prompt requests at most 50 characters, and normalization selects the first non-empty line with a defensive 100-character cap. Completion updates the title only while ownership is still automatic. Empty output or provider failure retains the existing title, records a failed job, and emits only sanitized failure diagnostics rather than treating the first prompt as a successful title. An explicit Retry or Continue can reschedule a failed title while that branch still has only its first user message; transport replays and startup recovery do not automatically retry failed jobs. Title work never changes the admitted conversation run. Deletion is a tombstone: it is rejected while any store run is pending or running, publishes its deletion event before hiding the conversation, and marks its attachments deleted. Unreferenced content-addressed blobs are reclaimed only by the startup attachment GC described above. Deleted conversations are excluded from reads, streams, startup scheduling, prompt admission, and retry.

The initial SQLite schema uses Node.js's built-in SQLite driver with foreign-key enforcement and WAL journaling. Prompt admission runs in one `BEGIN IMMEDIATE` transaction that writes the user message and zero or one text part plus ready attachment-reference parts, creates the pending run, records a fingerprint of all attachment IDs, schedules the first automatic title job when eligible, advances the conversation timestamp, and publishes the durable conversation event. Attachment ownership and readiness are checked in that same transaction; binaries live only in content-addressed private files and extracted text lives in bounded SQLite chunks. Idempotency is scoped by principal, operation, and caller-provided key; an exact request retry returns the original records, while reuse with a different canonical request fingerprint fails. A partial unique index permits only one pending or running run per branch. Snapshot projections use a read transaction so their conversation, branch, message, part, and run records come from one database state.

The runner atomically claims a pending run before calling a provider, reloads its durable branch history before every provider turn, resolves the selected provider and model at every turn boundary, and atomically persists the completed assistant message, parts, usage, provider metadata, run state, and completion event. Durable checkpoints record execution generation, revision, phase, counters, synthesis state, and partial message IDs. Tool-call assistant messages, including compatible provider continuation metadata, are committed before dispatch; each normalized tool result is committed as a `tool`-role message before another provider turn. Continue uses compare-and-set generation and revision checks, reuses settled tool results, and dispatches only unresolved built-in read-only calls. A stale worker cannot settle a newer execution generation. Pending conversation runs are safe to schedule after startup; running runs and pending or running research children become paused and require explicit Continue.

Durable execution chronology is authoritative: generated assistant and tool messages record their owning run, and tool-call checkpoints retain visible text and reasoning in original response content order alongside normalized calls. Run progress sequences are monotonic across provider turns; turn-scoped part identities and a durable sequence anchor place continuation output after tool settlement and replace pre-tool progress with its checkpoint. Transcript projection pairs calls and results at the call position within their owning run, without a second result card or hiding mixed checkpoint content. The browser groups only contiguous entries with explicit matching run ownership into one assistant flow; unknown ownership, user boundaries, retries, and branches remain separate. Consecutive web operations use one compact disclosure while preserving their ordered details. A parent `task` checkpoint renders one native-link agent card; its child route projects only the bound research branch and never opens child activity inline in the parent transcript. Archive validation binds each research child to the exact parent run's durable `task` checkpoint.

The runner provides a narrow typed tool-dispatch boundary. Every parent model turn receives the fixed `task` delegation tool and provider-neutral `webfetch`; local turns always receive `search_web`, while cloud turns receive it only when the owning account has an Exa credential. A research child receives only the same deployment-appropriate web tools, so it cannot delegate recursively. The server supplies their dispatchers while `packages/chat` owns validation and normalized JSON contracts. Tool availability is resolved at every provider turn so credential changes apply without restarting an active conversation. The runner executes exactly one provider call per low-level provider invocation and continues only from durable projected history. A zero-event inactivity timeout may abort that invocation and issue exactly one fresh invocation with the same prepared request; existing retryable HTTP-status handling remains an independent transport policy. Any event makes the invocation ineligible for automatic runner retry. The configured final model step has no tools and must synthesize the best available answer; exhausting the aggregate tool budget advances to that final step instead of discarding all partial evidence. Batches containing only `search_web`, `webfetch`, or legacy `read_page` calls may execute with bounded concurrency after the complete assistant checkpoint is durable; mixed or side-effecting batches remain sequential, and every successful result is settled before continuation.

Local and cloud parent and research-child runs have no aggregate deadline. Both use a five-minute per-provider inactivity watchdog. Local keeps larger bounded step and tool-call counts; cloud keeps lower counts plus per-owner run and tool capacity. In both deployments the final step is reserved for text-only synthesis. Stop is terminal cancellation; recoverable provider, tool, context, credential, and restart conditions pause instead of silently starting unbounded work.

LLM build and development watch output must share one bundle graph for every public export so schema classes have identical runtime identity across the root, provider, and route entrypoints. Application development tasks wait only for dependency builds, not their own production builds. Shared-package watchers start after their own initial build so two tasks never write the same `dist` concurrently, then emit refreshed declarations on rebuilds.

Local HTTP diagnostics are a scoped optional LLM observer composed by the server, not conversation state or a global request registry. The local entrypoint enables metadata-only records by default. Actual JSON/SSE bodies require `MAGI_LLM_LOG_BODIES=1`, are bounded to 16 KiB, and are omitted when incomplete or unsafe to parse. The private server-only log rotates at 5 MiB with three previous files, excludes credential headers and URL secrets, redacts known credential echoes, and never enters browser APIs, archives, or navigation data. Diagnostic write failures cannot change execution or cause retries. HTTP records distinguish request start, headers, body completion, and transport errors; only the durable run status establishes model-turn completion.

The run inspector is a separate development-only browser diagnostic. Production compositions do not register its API route, and production web builds do not render its entrypoint. Local web development and unpackaged desktop development enable it automatically; cloud development additionally requires `MAGI_RUN_DIAGNOSTICS=1`. Its owner-scoped, non-cacheable response contains bounded exact wire-payload captures plus run outcome. The browser interprets each provider-native payload as an ordered readable transcript and separates tool definitions and request options, while retaining the exact JSON as the source of truth. It never reconstructs an unavailable provider request from conversation history, admission snapshots, or current settings. HTTP capture occurs at every `HttpClient.execute` attempt, so transport retries produce distinct records containing the exact serialized request body. WebSocket capture occurs only after `sendText` succeeds and stores that exact message. A request that fails during preparation has no record. Authentication headers, cookies, URLs, and URL credentials are outside the capture, but the provider body itself is intentionally unredacted and may include instructions, user/assistant text, selected history, tool definitions, tool inputs/results, opaque provider metadata, and attachment data. One payload is limited to 1 MiB; larger payloads are omitted whole with their byte count rather than truncated or approximated. Local and desktop development retain captures across restarts in private `diagnostics/runs` files under the shared local data directory, outside conversation storage and archives: at most 128 runs, 32 requests per run, and 2 MiB per run file, with oldest records evicted first and files mode `0600`. Cloud development keeps owner-scoped in-memory records only. An unavailable record is not evidence that no request was sent; the UI labels counts as captured records and refreshes while a run is active. Diagnostic read/write failures cannot fail or retry execution. Captures never enter SSE, archives, ordinary logs, or telemetry.

The runner consumes each provider invocation's normalized event stream exactly once. Text and reasoning deltas are bounded during consumption and published through an in-memory progress hub. If an invocation stops after emitting output, the bounded partial assistant segment is persisted as interrupted before the run pauses. The conversation SSE endpoint sends an atomic snapshot when no valid cursor is supplied, replays committed events after `Last-Event-ID` on reconnect, and includes accumulated progress for an active run. Disconnecting or reconnecting an SSE client never schedules or retries provider execution; after a process restart, transient deltas are discarded and the durable paused checkpoint is authoritative. These cursors are private to one server and are never used as cross-server replication authority.

The browser projects durable snapshots, transient progress, and at most one optimistic prompt into the transcript. Optimistic records use the same message and run IDs submitted to the server and disappear only when an authoritative snapshot contains those IDs. Pending and running work, or paused work for a visible prompt, blocks another prompt on that branch. The sidebar reconciles execution status from the server-owned conversation list, while the selected conversation stream remains authoritative for transcript detail. Only the latest attempt for each visible main-branch prompt participates in status selection. Active work takes precedence; otherwise the most recently created attempt determines status, including terminal attempts. A terminal retry or newer terminal prompt therefore supersedes an older paused attempt without rewriting durable history, and research-child status cannot leave the parent conversation marked paused. A list request predating an accepted conversation snapshot or recovery mutation cannot overwrite its execution status. Paused runs show their durable partial output, actionable reason, checkpoint recovery when allowed, message editing, and new-attempt retry. Resume idempotency keys are scoped to the run and checkpoint revision so another pause admits a distinct explicit recovery. Conversation navigation invalidates stale fetches and pending view updates so late responses cannot replace the selected conversation.

Streamed assistant turns retain their allocated message and text/reasoning part IDs when
persisted. Part identity follows the canonical LLM event reducer's block-to-content mapping,
including empty blocks and interleaved tool calls. The web transcript uses those same IDs
during streaming and settlement. Completion notifications trigger a snapshot refresh without
clearing visible progress; terminal progress cleanup and authoritative snapshot replacement
commit together, including full SSE recovery snapshots.

Browser JSON data reads retry transient transport failures silently after 1, 3, and 8 seconds.
Only a failure of the third retry exposes a connection banner with an immediate retry action;
pending reads continue at 30-second intervals and wake immediately on network or window-focus recovery.
The banner clears when all reported reads settle. Authentication discovery and account/session reads
retain their explicit authentication flow; HTTP authorization and validation failures are not retried.
Mutations, prompt admission, and provider execution are never replayed by this read recovery layer.

Conversation scroll state is scoped to the conversation ID. The first matching
snapshot is rendered without waiting for deferred transcript updates. Opening or
refreshing a conversation positions its viewport at the bottom before paint, with
instant resize corrections for late media layout while bottom tracking is active.
Native scroll clamping from composer or viewport height changes does not escape
bottom tracking; deliberate upward wheel, touch, and question navigation still do.
Saved response Markdown is available before the transcript's first render rather
than appearing first as raw source and changing after a renderer chunk loads.
Response and reasoning Markdown use Streamdown's official CJK parser plugin for
emphasis next to East Asian punctuation and autolink punctuation boundaries. This
is a rendering rule; persisted message text remains the original provider output.
Scrolling upward or selecting a question escapes bottom tracking. Question navigation
lists loaded questions newest first in a single `Jump to` menu. Selecting an entry moves keyboard focus to that
question and closes the menu.

The local server stores this database at `${XDG_DATA_HOME}/magi/magi.db` on macOS and Linux, falling back to `~/.local/share/magi/magi.db`. Windows uses `%LOCALAPPDATA%\Magi\magi.db`, with the same home-directory fallback when LocalAppData is unavailable. `MAGI_DATA_DIR` overrides the containing directory on every platform. The database is opened and migrated before the API begins listening and closed during graceful shutdown.

Local provider credentials follow Hena's file-backed auth behavior. Magi stores API-key entries and OpenAI ChatGPT OAuth access/refresh credentials in `auth.json` beside the local database, writes the file with mode `0600`, and lets stored credentials override provider environment variables. OpenAI browser authorization uses PKCE, a random state value, and a scoped callback listener on `localhost:1455`; `MAGI_OPENAI_OAUTH_PORT` overrides that provider-registered default for controlled environments. Headless authorization uses OpenAI's device flow. The server performs token exchange and polling, never the browser. Expired OpenAI tokens are refreshed once across concurrent requests, persisted before use, and sent only to the ChatGPT Codex endpoint with the associated account ID. API-key OpenAI requests continue to use the public OpenAI API endpoint. Credentials are resolved again at each provider-turn boundary so settings changes apply to the next call. Browser APIs expose authorization methods and redacted status only; they never return access tokens, refresh tokens, or API keys. This local mechanism is independent of future cloud credential storage.

OpenAI model availability is authentication-specific. API-key connections retain the public OpenAI catalog.
ChatGPT OAuth connections discover account-specific choices server-side from
`https://chatgpt.com/backend-api/codex/models?client_version=0.171.0`, using the owning auth store's refreshed
access credential and optional account header. This observed backend contract is referenced from official
Codex commit `ccf9be8cc458bd6b8336fe84d68d8893f2691a5e`, specifically
`codex-rs/codex-api/src/endpoint/models.rs` and `codex-rs/protocol/src/openai_models.rs`; the client version
matches the reviewed published Codex release. Catalog visibility depends on the client version; for example,
the release's `codex-rs/models-manager/models.json` sets `0.166.0` as the minimum for `gpt-6.2-sol`.
No upstream implementation, prompts, or coding capabilities
are imported. Only `visibility: list` choices, supported Magi reasoning levels, context limits, and input
modalities enter the browser-safe catalog. `supported_in_api` is not an OAuth eligibility requirement.
Discovered IDs replace public OpenAI choices, including IDs not yet present on models.dev; model names or
numeric versions never grant OAuth eligibility. Prompt and retry admission and the runner's pre-provider
check use the same discovered IDs. Discovery is a bounded, 10-second, 4-MiB GET with redirects disabled,
cached for five minutes with single-flight refresh and a 30-second failure backoff. A transient failure
retains only that connection's last successful list, marked stale; a first failure exposes no guessed
choices and blocks admission with `model_catalog_unavailable`. Authentication rejection discards the list.
Credential replacement or removal invalidates cached and in-flight results; token rotation within the same
connection preserves its scope. Cloud discovery caches belong to individual owner auth stores and never
the process-wide public metadata cache. OpenAI requests include the opaque conversation ID as the Codex
`session-id`; no credential value enters the request model, archives, or navigation data.

The browser provider catalog is sourced from a bounded, cached `models.dev` response and merged with Magi's verified executable-provider capabilities. Catalog metadata never grants execution by itself. The UI derives provider and model choices from this contract, permits credentials only for executable integrations, and may expose configured custom model IDs without exposing keys or endpoint credentials.

The model picker and prompt selection use only executable providers whose server-reported credential status is configured. Provider settings still expose unconnected integrations for setup. Missing catalog or connection status never introduces fallback model choices; if the selected provider is disconnected, the next prompt uses a remaining connected model or is blocked when none remain.

The picker includes only text-input, text-only-output models with tool calling, excluding deprecated,
embedding, image-generation, and realtime/audio choices unsupported by the chat transport. Public model
choices are ordered by release date within a provider; OAuth choices preserve discovered priority.
The browser refreshes connection status and catalog together when opening the picker, returning to the
app, changing a provider connection, and every five visible minutes. Overlapping refreshes are coalesced;
obsolete responses cannot replace newer state or a different server's client. Transport failure retains
the last successful pair and the picker exposes staleness and an explicit refresh action. Catalog and
provider-status HTTP responses are `no-store`; caches remain explicit server-owned boundaries.

Conversation events have both globally unique IDs and database-assigned cursors. IDs preserve collision safety in portable archives, while cursors support efficient server-local snapshot and reconnect reads without treating a cursor as portable ordering authority.

## 12. Server Selection And Portability

### Local portability

Milestone A delivers local operation only. The initial cloud composition is a
containerized Node service with Firebase Authentication, PostgreSQL, and a persistent
VM attachment volume. Object storage is deferred until multi-host operation creates a
concrete need; cloud implementation and live-provider verification remain separate
from the local milestone.

The local UI offers Markdown and JSON reading exports and a `.magi` portable archive.
Archive v1 is a gzip-compressed, schema-validated JSON envelope, not a filesystem
archive: it contains normalized snapshots and base64 originals, never extraction
paths, symlinks, credentials, diagnostic logs, or opaque provider continuation data.
Hidden history and staged undo state remain in recovery archives; Markdown exports
only visible history. Limits are 64 MiB compressed, 96 MiB expanded, 64 attachments,
48 MiB aggregate original bytes and 32 MiB aggregate re-extracted text at restore.

Export captures one durable metadata view and retains store ownership through file
reads. Restore verifies IDs, ownership links, branch ancestry, run references, hashes,
and actual file content before one transaction publishes records and its local event.
Original IDs are preserved, conflicting records are never overwritten, exact archive
retries are recorded in SQLite v9, and previously deleted imports cannot be resurrected.
Temporary/unreferenced blobs from failed publication use startup GC. Restored runs
that were pending/running become interrupted and never schedule execution. Local
stream cursors and admission keys are not portable execution authority. Tool calls and
results remain normalized historical parts; opaque provider metadata is omitted.
Restored conversations are local-only and credentials must be configured separately.

An individual conversation archive restores without topic membership or instructions. A topic archive preserves the topic, its instructions, all member conversations, and their attachment originals as one bounded, atomically restored unit. Execution instruction snapshots are server-owned run state and are excluded from both archive forms.

Stream-local tool IDs can repeat between provider turns. The runner assigns a new
durable ID when it encounters a collision with prior history and uses that ID for both
the persisted call and its result; this does not re-execute an old checkpoint.

### Server ownership

- Conversations created on the local server remain local-only by default.
- Conversations created on a cloud server belong to the authenticated account on that server.
- The selected server is authoritative for conversation history, attachments, credentials, streams, and execution.
- Switching servers replaces the active client and does not copy or merge records.
- Provider credentials never move between servers through conversation export or server selection.

### Portability

Conversation export is available directly from the conversation action menu, with
separate archive, Markdown, and JSON choices. The conversation index exposes import
without requiring an open conversation. Import completion from this shortcut never
changes navigation after its dialog is dismissed or the user has moved to another view.

Markdown and JSON remain reading exports. A `.magi` archive is the explicit mechanism for moving or copying a conversation to another server. Resume checkpoints and execution leases are server-owned and are not portable. Export normalizes paused, pending, and running work to interrupted; restore validates all records and attachments, excludes credentials and provider continuation metadata, and never automatically executes an imported run.

Import preserves globally unique entity IDs. Exact retries are idempotent and conflicting IDs are rejected, so moving data explicitly does not weaken the existing collision or resurrection protections. Deleting the source after a verified import is a separate user action.

### Execution location

Magi does not move a running process between servers. Each run is orchestrated and persisted on the server that admits it. Desktop-assisted cloud webpage reads are a narrow read-only capability of that owning cloud run, not a run handoff. Selecting another server neither hands off an in-memory run nor submits it again. Returning to the original server reconnects to that server's durable run state.

Automatic local/cloud multiwriter replication, offline mutation queues, device cursors, and conflict merging are deferred. They may be designed later if explicit server ownership and archive portability prove insufficient.

## 13. Streaming and Recovery

Web, Desktop and native chat subscribe with `history=recent`. The atomic SSE snapshot and
older REST pages include three visible main-branch prompts each, with all associated attempts,
tool records and research branches. An exclusive `before` prompt sequence pages backward;
the preceding prompt ID detects gaps during recovery. An older retry or linked detail can
bring its source turn into the window. Durable updates can request `history=latest` for a
single turn. Older pages never supersede newer metadata or progress. Clients fill a short
viewport on demand, preserve the reading position on prepend and release distant answer views.
Unpaged reads, archives and provider context selection retain the complete durable history.

Server error diagnostics are enabled by default in production and development, independently of request-payload
capture flags. Cloud conversation, research-child, and title provider turns emit bounded JSON errors to stderr;
local provider turns use the same failure reporter alongside their private HTTP diagnostics. Records correlate
run ID, provider/model/protocol, HTTP status/request ID, provider error code/parameter/message, elapsed time,
normalized event count and last event, media MIME/byte counts, and sanitized error causes/stack frames.
Cloud HTTP failures also record safe transport metadata. Runner preparation, tool, and execution failures and
non-user pauses are reported, including checkpoint phase/generation and counters for pauses. Shared API and
Cloud ingress exceptions include the matched route template rather than request URLs. Error observers must
not change settlement, retry calls, or replace the original failure. Logs exclude credentials, request
prompts, attachment content/names, arbitrary response fields, and successful response bodies. Provider error
prose is bounded and redacted against sent credentials and request content; malformed stream events expose
field/type shapes rather than raw content. These server-only diagnostics never enter archives or browser APIs.

Each run has a durable ID and status:

- Pending
- Running
- Paused
- Completed
- Failed
- Cancelled
- Interrupted

Stream fragments may be transient, but completed message parts, interrupted partial output, tool checkpoints, and tool results are persisted at safe boundaries. Pause records a generation-fenced checkpoint; Continue returns the same run to pending, while Retry creates a new attempt. If a client disconnects, it can fetch the current run state and resume receiving events without starting another model call.

An idempotency key on message submission prevents retries from creating duplicate messages or duplicate runs.

## 14. Authentication and Secrets

### Local

- No account is required.
- Provider API keys and OpenAI OAuth tokens are stored in the private local `auth.json` file with mode `0600`, following Hena's local behavior.
- OpenAI, Anthropic, and Google environment variables remain supported; a stored credential takes precedence.
- Provider settings APIs expose only redacted configuration status, never credential values.
- Conversation content and attachments remain in the local application data directory.

### Cloud

- Magi account authentication identifies the user.
- Every PostgreSQL operation includes the authenticated owner ID and rejects globally
  conflicting entity IDs, including records belonging to another account.
- Provider API keys are encrypted before database storage.
- Decryption is available only to the server process during a model request.
- Secrets are excluded from logs, analytics, archives, navigation data, and model-visible tool context.

A cloud browser exchanges a recently authenticated, revocation-checked Firebase ID token
for a Secure, HttpOnly, SameSite=Lax session cookie. When another Magi origin selects that
cloud, a server-origin popup restores or creates this session and requests a two-minute,
single-use grant bound to the opener origin. It transfers the grant only with exact-origin,
nonce-bound `postMessage`; the opener redeems it directly with that cloud for a Firebase
custom token and exchanges the token into a session scoped to that cloud origin. The
selected server verifies its cookie or refreshed bearer credential on every authenticated
request and derives the owner ID from the verified token. After this ingress check, it removes
the browser `Origin`, authentication, and CSRF headers before dispatching under that owner ID;
the owner runtime does not receive browser credentials or repeat the external origin decision.
Unsafe cookie requests require a constant-time double-submit CSRF token; bearer requests do not
use ambient credentials and therefore do not use CSRF tokens. Account tokens and
connection grants never enter URLs, server metadata, application local storage, logs,
archives, or model-visible content.

One process keeps a bounded cache of owner-scoped runtimes so a runner and its live SSE
state are never shared between accounts. Runtime creation is deduplicated per owner,
idle runtimes without active runs or streams are evicted, and process shutdown stops
new admission before draining every runtime. PostgreSQL remains authoritative; these
in-memory runtimes are execution coordination, not persistent user processes.

The initial single-process cloud deployment bounds authenticated request dispatch,
complete runs, research tools, and large attachment/archive operations both server-wide
and per owner. Run, tool, and storage slots wait in abortable FIFO queues so admitted
work remains pending rather than failing merely because another owner is active; owner
capacity is acquired before global capacity so one owner's queue cannot reserve all
server slots. Excess concurrent HTTP dispatch is rejected immediately. Defaults are
128/32 server/user requests, 8/2 runs, 8/2 tools, and 4/2 storage operations. Ready cloud
attachments are also bounded per owner to 512 records and 2 GiB of unique original bytes.
All values are explicit environment configuration. These process-local limits are valid
only for the documented single-process VM boundary; horizontal deployment requires
distributed leases and authorized object storage.

Cloud provider and research credentials are independently configured per account and
stored as AES-256-GCM ciphertext. OpenAI supports API keys and ChatGPT headless device
authorization in cloud runtimes. It does not expose loopback browser authorization,
because a `localhost` callback from a remote deployment targets the user's device rather
than the cloud process. A headless authorization keeps its owner runtime active and is
reported complete only after its refresh credential has been encrypted and persisted.
The authenticated owner and credential kind are authenticated encryption context. The
32-byte master key is deployment configuration, must be backed up separately from
PostgreSQL, and must never be changed or lost without an explicit credential migration
because existing ciphertext would become unreadable.

Initial cloud attachment originals use a persistent VM volume with a derived
owner-specific directory; filenames and request-supplied paths never select that
directory. Metadata and extracted chunks remain owner-scoped in PostgreSQL. Database,
attachment-volume, and encryption-key backups form one recovery set. A multi-host
deployment must replace this volume with authorized object storage before scaling the
application horizontally.

PostgreSQL blob garbage collection is opt-in for the exclusive owner runtime lifecycle,
not for arbitrary store instances. The single cloud runtime manager enables it before
exposing a new owner runtime and after that store's operations drain at shutdown.
Ordinary PostgreSQL peers do not collect blobs: another store may have published a file
whose ready metadata has not committed yet. Deletion during runtime remains logical;
ready references retain shared originals until a safe lifecycle collection.

The installable PWA caches only its same-origin application shell and static assets.
All API paths, unsafe methods, and cross-origin requests bypass Cache Storage. An offline
shell may explain that its selected server is unavailable, but it never substitutes
cached authenticated conversations, credentials, attachments, or SSE responses.

Local and cloud credentials are independent. A user who wants cloud execution must explicitly add provider keys to the cloud account, even if those keys already exist locally.

## 15. Privacy and Security

- Show the selected server and whether it is local or cloud-hosted.
- Make server changes explicit in-app client replacement without changing the application origin.
- Show the selected model provider before sending a request.
- Validate attachment types using file content, not only file extensions.
- Limit attachment size, extracted text size, and retention.
- Scan cloud uploads before processing.
- Treat web content and attachments as untrusted model input.
- Prevent tools from following instructions embedded in retrieved content unless they match the user's request.
- Restrict webpage fetching against private networks and unsafe protocols.
- Apply per-user request, storage, and tool limits even when users provide their own API keys.
- Provide explicit export and deletion controls.

## 16. Cloud Simplicity

Because Magi does not execute code, the initial cloud deployment needs only:

- One stateless API and agent service
- One PostgreSQL database
- One persistent attachment volume for the initial single-VM deployment
- Authentication
- Encrypted secret storage
- A web application deployment

It does not need:

- Sandboxed virtual machines
- Per-user containers
- Persistent terminal processes
- Repository volumes
- Remote computer agents
- Distributed process migration

Long model responses can initially run within the API service. A queue and worker process should be added only when request duration or deployment limits demonstrate a concrete need.

## 17. Delivery Plan

### Phase 0: Hena extraction

Build:

- `@magi/llm` from the minimal OpenAI, Anthropic, and Gemini Hena closure
- Extracted provider and tool-runtime tests
- Hena provenance and license records
- Small Magi model resolver using explicit provider configuration
- Minimal HTTP adapter around the Effect-native LLM boundary

Completion criteria:

- Magi builds and tests without the Hena workspace present.
- Copied provider tests pass without intentional behavior changes.
- One smoke test streams a response shape for each supported provider using fixtures.
- `UPSTREAM.md` maps every copied source path to its destination and source hash.
- No Bedrock, coding-runtime, workspace, terminal, Git, or Hena session dependency enters the closure.

### Phase 1: Local multi-model chat

Build:

- Shared web interface
- Local Hono server
- SQLite persistence
- Secure local API key storage
- Extracted and verified the initial Gemini, GPT, and Claude adapters
- Streaming, cancellation, retry, and model switching

Completion criteria:

- The user can continue one conversation while switching among verified executable providers.
- Conversations survive application restarts.
- A cancelled or disconnected request does not create a duplicate response.

### Phase 2: Research and attachments

Build:

- Web search
- Webpage reader
- Citations
- PDF, image, and text attachments
- Text extraction, chunking, and limits

Completion criteria:

- A model can research a question and cite its sources.
- A user can upload a supported file and ask follow-up questions.
- Another provider can use the stored search results and extracted content after a model switch.

### Phase 3: Magi cloud

Build:

- Account authentication
- PostgreSQL and an owner-isolated attachment store
- Encrypted cloud API keys
- Cloud model and tool execution
- Responsive PWA

Completion criteria:

- A user can start or continue a cloud conversation from mobile while the local computer is offline.
- User data and secrets remain isolated between accounts.

### Phase 4: Server selection and portability

Build:

- Browser-safe local/cloud server identity
- Validated persistent in-app server selection
- Cloud-origin account connection with server-scoped login, credentials, streams, and client state
- Explicit archive transfer with attachment originals
- Installable PWA with API-safe caching

Completion criteria:

- Changing servers never forwards credentials or resubmits an active run.
- Local-only records remain absent from cloud storage unless explicitly restored.
- A missing conversation route on another server is never silently recreated.

## 18. Quality Gates

The release test matrix must cover:

- Gemini to GPT to Claude transitions in one conversation
- Tool calls before and after a model change
- Attachments supported by one model but not another
- Context compaction when switching to a smaller-context model
- Stream cancellation and browser reconnection
- Duplicate message submissions
- Local-only conversations remaining absent from the cloud
- In-app server switching during an active run and reconnection to its original server
- Explicit local-to-cloud archive transfer and missing-route behavior
- Cross-user database and object-storage isolation
- Secret removal from logs and telemetry
- Web reader protection against private-network access
- Extracted code building without the source Hena checkout
- Provenance records matching the hashes of copied upstream files
- Copied Hena tests remaining behaviorally equivalent before Magi adaptations

## 19. Deferred Decisions

The following decisions should be made when their implementation phase begins:

- Search provider selection and whether search keys are user-provided
- Exact cloud hosting platform
- Maximum attachment sizes and retention policy
- Whether automatic multiwriter synchronization is justified beyond explicit server ownership and archives
- Whether local packaging uses a desktop shell or a background server plus browser
- When native mobile applications are justified beyond the PWA
- Whether and how often selected Hena fixes are imported after the initial extraction

## 20. Success Criteria

Magi succeeds when a user can:

1. Run it locally without creating an account.
2. Connect one or more supported personal provider credentials.
3. Switch models without losing the conversation or research results.
4. Search the web and analyze documents from the same chat.
5. Select a Magi cloud server without forwarding local credentials or data.
6. Continue a server-hosted conversation from web or mobile while the local computer is offline.
7. Clearly understand where data is stored, where a request executes, and which provider receives it.
