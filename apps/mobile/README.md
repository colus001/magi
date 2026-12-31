# Magi iOS development

This is the first native foundation for the [mobile delivery plan](../../MOBILE_TODO.md).
It includes Device Hub connection, cloud sign-in, conversation navigation, connected-model selection,
Topics, in-memory drafts, provider/research connections, instruction and MAGI settings,
archive import/export, appearance/default-model settings, streaming chat, and foreground recovery.
Chat supports photo/file selection, mixed draft uploads, attachment-only messages, model-specific
reasoning variants, and authenticated image/document previews.
Physical-device browser/Keychain/network
acceptance remains pending; current automated checks use fixtures.

## Toolchain

- Run package commands through pnpm, which selects Node 24.15.0 via root `.npmrc`.
- Expo SDK 58.0.23, React Native 0.88.1, Expo Router 58.0.30.
- The `mobile` pnpm catalog pins React/React DOM/types to 19.3.0 and TypeScript
  to 6.0.3, as required by SDK 58. Existing web packages retain their versions.
- Expo's default Metro/autolinking configuration supports pnpm's isolated install;
  no workspace resolver aliases or hoisted node-linker are needed.
- SDK 58 requires iOS 16.4+ and Xcode 26.4+. CocoaPods is needed for local builds.

## Run locally

From the repository root:

```sh
pnpm install
pnpm dev:mobile
```

`dev:mobile` starts the local Device Hub API on `4121`, web connection UI on `3436`, and Expo in the existing
Turbo TUI. No separate API terminal is needed. It runs the standard Expo CLI as its
interactive mobile task: `expo start --ios`. Select `@magi/mobile#dev` in the TUI
and press `i` to interact with Expo; press Escape to return to Turbo navigation.
Expo retains its QR code and keyboard shortcuts:
`i` opens iOS, `r` reloads, `m` opens the developer menu, and `s` switches between
Expo Go and a development build. The iOS simulator opens automatically on startup.
Metro uses port `3438`; override it with `MAGI_MOBILE_PORT`.

Keep this terminal running for Metro Fast Refresh. Turbo watches and rebuilds shared
dependencies while Metro handles app changes. There is no custom Expo launcher.
Native compilation is the separate standard Expo `run:ios`
workflow, needed for the first development build or after native dependency changes:

```sh
pnpm --filter @magi/mobile ios
```

Settings > Providers embeds the selected server's shared web connection manager.
Cloud opens it using a single-use POST ticket and an isolated short-lived setup
cookie, never the native access/refresh token. Device Hub remains account-free.
Closing the manager refreshes native model choices. Provider forms and auth methods
are maintained in web; external authorization opens in the system browser and phone
login uses device authorization instead of the desktop loopback method.
Instruction and MAGI editors remain native. Topic/conversation menus open their context-specific editors.
The manager requires `react-native-webview`; rebuild an existing development client
with `pnpm --filter @magi/mobile ios` after installing this dependency.
Import/export uses `expo-document-picker`, `expo-file-system`, and `expo-sharing`;
an existing development client must be rebuilt to include these native modules.
Archive restoration preserves IDs and can report a conflict on the original server.

Photo attachments use `expo-image-picker` and `expo-image-manipulator`. Rebuild an existing
development client after installing these dependencies; Metro reload cannot add native modules.
The attachment button offers Photo library and Choose files. Photo selection uses the system
picker without requesting broad library access; HEIC and other unsupported photo formats
are converted to JPEG. File selection supports the server's PDF, text, Markdown, image, and
model-compatible video formats. Selected files upload immediately, with up to two transfers
at once; remove a file to cancel or tap its retry control after a failure. Send is enabled
after all files are uploaded and the selected model supports their types. Files can be sent
alone or mixed with photos and stay with their in-memory draft across navigation.
Tap a sent image for a larger preview. Preview downloads use the selected server's authentication
and unique, view-scoped cache files; no credentials are placed in image URLs.
Tap a document or video to download it through the authenticated API and open the OS preview.
Downloads use the server's per-type byte limit with a 64 MiB native preview cap; temporary
preview files are removed when leaving the view. Attachment/model controls stay together on
the left of the composer. Reasoning models expose a variant selector with their supported
levels. Default explicitly resets an earlier level, and uncertain prompt retries retain the
original model, variant, and attachment references.

Generated `ios/`, `android/`, `.expo/`, and `dist/` output is not committed. Keep
native configuration in app config/plugins so prebuild can reproduce it.
`build` exports the production iOS JavaScript/Hermes bundle; it is not a signed IPA.

Native development-client verification (2026-11-11): CocoaPods synchronization and
`expo run:ios` successfully rebuilt and installed Magi on the iPhone 18 Pro / iOS 27.0
simulator, including ExpoLocalization and react-native-webview. The rebuilt app
loads the chat screen and embedded provider manager from Metro on `3438`.
The shared translation hook keeps its function identity stable within a locale so
consumer loading effects do not restart on every render. A client built before these dependencies
were added fails with `Cannot find native module 'ExpoLocalization'`; Metro reload
alone cannot add native modules. Rebuild rather than disabling localization.
For an already-running Metro, use `pnpm --filter @magi/mobile exec expo run:ios
--no-bundler`, then open its registered `3438` development URL (the Expo command
defaults to `8081` when `--no-bundler` is used). This does not replace physical-device
OAuth acceptance.

## Verification

```sh
pnpm --filter @magi/mobile exec expo install --check
pnpm --filter @magi/mobile typecheck
pnpm --filter @magi/mobile lint
pnpm --filter @magi/mobile test
pnpm --filter @magi/mobile build
```

The mobile test command covers conversation streaming/recovery through fixture
transports. Shared projection, model selection, SSE UTF-8, and reader cancellation
tests live in `@magi/client`. Additional integration coverage for
the pure mobile session implementation runs against the real in-process Cloud OAuth
API in `apps/cloud/test/cloud-app.test.ts`:

```sh
pnpm --filter @magi/cloud test test/cloud-app.test.ts test/cloud-oauth.test.ts
pnpm --filter @magi/api test test/mobile-client.test.ts test/mobile-menu.test.ts test/mobile-attachments.test.ts
```

These fixtures cover login, refresh serialization, interrupted rotation, account and
origin isolation, secure-storage failure, and revocation. They use a fixture storage
boundary and browser approval, not the iOS Keychain or a live Firebase account.
Bundle export does not verify physical-device browser/lifecycle behavior.

## First chat workflow

Settings > Language offers System, English, Korean, Japanese, and Simplified Chinese.
The initial language follows the device's ordered preferred languages; unsupported
languages fall back to English. Selection stays on this device across server changes
and restarts. Changing language preserves the current draft and conversation view.
Messages, titles, model names, and filenames remain in their original language.
Cloud account approval receives only a display-language hint, not a changed OAuth
callback or credential boundary. Expo Localization is a native dependency; rebuild
the development client after updating dependencies.

After connecting, use the hamburger drawer to search Conversations and Topics, open
a saved conversation, or choose New chat. New chat opens and focuses a local draft;
the server conversation is created only on the first Send. Switching conversations
or starting another draft retains unsent text and the next-turn model in memory.
Topics support creation, rename, deletion, and conversation moves, including empty
Topic pages. Conversation actions provide rename, move, and deletion.

Selecting a saved conversation opens at the end of its latest response, including
when that response contains a tall Markdown table or code block. Selecting the same
conversation again also goes to the bottom. Scrolling up preserves your reading
position while responses stream or snapshots reload; returning to the bottom or
choosing Jump to latest resumes following. Foreground recovery alone does not reset
your reading position.

The searchable model
picker lists executable text models connected to the selected server and respects
the saved conversation/default selection when available. Changes apply to the next
prompt; an admitted run retains its original model. Provider connections are managed
directly in Settings > Providers.

Settings opens as a full-screen destination with native Back/back-swipe navigation.
Its first screen directly exposes language, System/Light/Dark appearance, the default
model, and server information/actions. Providers, instructions, MAGI, and import/export
use detail screens; language/model selection stays in short selection sheets.
The drawer's server card opens the server section of that same settings screen.
Navigating to settings retains the mounted conversation, draft, and reading position.
Appearance stays on the device; the default model is saved on the selected server.
SF Symbols and native Liquid Glass are used for controls, with opaque fallbacks when
unavailable or Reduce Transparency is enabled. Transcript surfaces remain opaque.

The shared package supplies the same transcript projection and stable-ID optimistic
reconciliation used on web. Cloud transport attaches an in-memory bearer token;
Device Hub requests have no authorization header. Both omit cookies and reject
redirects. Text, reasoning, errors, citations, attachment
names, and expandable tool calls/results are displayed. Assistant answers render
headings, emphasis, nested/numbered lists, quotes, links, inline/fenced code, and
GFM tables as native Markdown. Code and wide tables scroll horizontally, including
at larger text sizes; light/dark colors follow the app theme. Adjacent assistant
text parts are grouped without changing stored text, and incomplete streaming
syntax stays visible. CJK-friendly tokenization handles emphasis next to Korean,
Japanese, and Chinese punctuation. User text and tool JSON remain unformatted.

On iOS, long-press a word in ordinary answer prose or user text and drag the
selection handles. The message copy button copies the original text, including
Markdown syntax. The code button copies only the code. Selection stops at native
view boundaries, including separate math, code and table blocks.

Raw HTML is displayed as text. Markdown images are explicit links rather than
automatic remote downloads; stored attachments retain their authenticated boundary.
Links use the same HTTP(S), no-URL-credentials policy as citations. Math uses
local MathJax SVG. The native `react-native-enriched-markdown` dependency requires
a rebuilt development client. Its optional math, highlighting and video features
are disabled, so its postinstall asset downloads are unnecessary.

Backgrounding or leaving a conversation aborts its subscription, not server execution.
Foregrounding starts with an authoritative snapshot. A 45-second stream inactivity
watchdog resets on each SSE frame/heartbeat and reconnects the view without retrying
the prompt. Only Stop calls the server's cancellation API.

If admission acknowledgement is lost, the in-memory receipt retains the same message,
run, model, and idempotency key. Retry same request is explicit and reuses that receipt;
a durable snapshot settles it by stable IDs. Definitive rejection restores editing.
Drafts/receipts are not yet persisted across process termination; after a cold start,
open the saved conversation to inspect server state. No offline submission queue or
automatic provider/tool replay is introduced.

## Choose a server

On first launch, the app recommends **Magi Cloud** at `https://cloud.magi.bvlt.run`.
After the domain change, users with `https://magi.bvlt.run` saved can choose
**Continue with Magi Cloud** on the recovery screen and sign in again. Older builds
can enter the new origin using **Use another server**.
To use a different origin, choose another server and sign in to that server.
Choose **Continue with Magi Cloud** to explicitly discover and sign in to that server.
Conversations remain private to the account. The app does not contact or save the
recommended server until that action, and an existing server selection restores first.
Startup displays a minimal loading screen until saved-server discovery and session
restoration settle, then opens chat directly. A confirmed missing selection opens
onboarding. A failed restoration instead shows the saved origin and explicit retry,
sign-in (when required), and change-server actions; it preserves the selection and
never automatically opens sign-in or falls back to Magi Cloud. Secure-storage errors
also use this recovery path rather than treating the device as unconfigured.
Expand **Use another server** in onboarding to enter a self-hosted Cloud/Device Hub
address or use the simulator's Device Hub shortcut.

### Connect to Device Hub

Start the local API and simulator app together:

```sh
pnpm dev:mobile
```

In the simulator app, expand **Use another server**, choose the Device Hub card, or enter
`http://127.0.0.1:4121` under Server address and choose Connect.
The app discovers `mode: local`, opens chat without account sign-in, and
uses the Device Hub's existing conversations and provider connections. Use the API
port `4121`, not Vite's web port `3436`.
The development API may advertise `3436` as its web UI origin; the mobile client
keeps using the API address you entered rather than following that metadata.

Local REST/SSE requests contain neither Cloud credentials nor cookies. Disconnect
closes the view and clears the saved selection, without cancelling a server run.
Loopback HTTP is supported for the same-Mac iOS simulator. A physical phone needs
a reachable HTTPS Device Hub origin, such as its existing Tailscale Serve address.
Cloud sign-in still requires HTTPS even when the Cloud server runs on loopback.

## Development cloud sign-in

Rebuild the development client after installing native authentication modules:

```sh
pnpm --filter @magi/mobile ios --device "iPhone 18 Pro"
```

Enter the complete HTTPS cloud origin in the app, choose Connect, and approve in
the system authentication browser. Native and desktop use the same OAuth endpoint
configuration; no platform-specific discovery field is required. The app supplies
the registered public client `magi-mobile` and callback `magi-mobile://oauth/callback`.
The cloud's OAuth client/callback validation and browser approval page must accept
that pair; servers that only accept the desktop client still need those registration
changes. No cloud configuration or provider secret is copied from Desktop.

Refresh credentials stay in device-only secure storage; access credentials stay in
memory. An interrupted refresh is never retried with the old rotating token: reconnect
explicitly. If the app terminates during browser login, its in-memory PKCE attempt is
lost and a returned callback asks the user to start again instead of resubmitting it.

## TestFlight release preparation

Expo and Apple accounts are unnecessary for `pnpm --filter @magi/mobile build`.
For a fork, use your own bundle identifier in `app.json` and run `eas init`
in `apps/mobile` with your own Expo account. Configure the owner, project ID,
distribution credentials, App Store Connect app ID and internal tester groups
for your own app. EAS manages build numbers remotely. Do not reuse another
project's signing credentials or submission settings.

The production worker pins the repository's Node/pnpm versions. Its
`eas-build-post-install` hook builds only the mobile app's workspace dependencies
before Metro resolves their `dist` exports; generated local `dist` and `ios` folders
are intentionally excluded from the uploaded source archive.

```sh
pnpm --filter @magi/mobile build:ios:production
pnpm --filter @magi/mobile submit:ios:testflight
```

Keep Apple passwords, API keys and signing material outside app config and source control.
Before distributing, review the AGPL and all dependency licenses against the terms of
your distribution channel, including any additional restrictions or DRM. A successful
build does not establish permission to distribute through an app store.

The native OAuth client currently uses the exact callback
`magi-mobile://oauth/callback`. The Cloud authorization service accepts this registered
callback, but it uses a custom URL scheme rather than a Universal Link. Confirm Apple
review and the production Cloud origin's callback policy before external TestFlight;
do not change callback validation to accept arbitrary redirects.

The iOS icon is rendered from the shared Magi artwork in
`apps/web/public/icons/magi.svg` at 1024×1024. The app uses standard platform transport
and OS-provided credential-storage encryption; `ITSAppUsesNonExemptEncryption` is
set to `false`. Reconfirm this export-compliance answer if custom encryption or other
cryptographic functionality is added.

## Before public release

Configure production Universal Links and associated-domain provisioning if required
for the release callback policy. Complete App Store privacy, support, screenshots,
age-rating, export-compliance, and review metadata before submitting the build for
external testing. Linking the EAS project does not establish that an iOS binary has
compiled or passed physical-device acceptance.
