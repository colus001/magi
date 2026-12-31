# Magi Mobile TODO

Delivery plan for a React Native + Expo application, with iOS released first.
Android follows after the iOS release is stable. Follow [AGENTS.md](AGENTS.md)
and preserve the product boundaries in [DESIGN.md](DESIGN.md).

This document records planned work, not implemented capabilities. Check an item
only after implementation and relevant verification are complete. Update changed
architectural invariants in `DESIGN.md` with their implementation.

## Product Decisions

- Use React Native, Expo development builds, and Expo Router.
- Ship iOS through TestFlight, then the App Store; schedule Android afterward.
- Connect directly to a selected Magi Cloud server or reachable Device Hub.
  Conversations, attachments, provider credentials, and execution belong to the
  selected server; Cloud data is account-scoped and Device Hub is account-free.
- Cloud use does not require the user's computer to be running. A Device Hub must
  remain running. An iOS simulator on the same Mac can reach its loopback API;
  physical phones require a reachable server origin. Mobile does not embed Node.
- Provide provider connection management inside the app using the selected server's
  shared web UI. Users can register a key without opening a separate web application;
  native chat consumes connected models rather than maintaining provider-specific forms.
- Reuse provider connections already stored under the same cloud account. Never
  copy desktop-local credentials or local conversations automatically.
- Keep server state authoritative. Backgrounding or terminating the app does not
  cancel, transfer, or resubmit an admitted run.
- Preserve the existing Soft visual treatment and navy brand while using mobile
  navigation, input, accessibility, and platform interaction patterns.

## First iOS Beta Scope

- Cloud sign-in, sign-out, session restoration, and explicit server selection.
- Provider connection management, API-key entry, model catalog, and default model.
- Conversation list, creation, rename, deletion, and per-turn model selection.
- Streaming chat, Markdown, citations, normalized tool results, and research status.
- Stop, pause, continue, and retry with the existing server semantics.
- Image, PDF, and plain-text attachments with authenticated previews/downloads.
- Network recovery and authoritative reconciliation after app suspension or restart.

Share-sheet intake and completion notifications follow the core beta. Full offline
conversation replication, offline prompt queues, on-device inference, mobile-hosted
execution, and automatic Device Hub discovery/pairing are outside this first delivery.

## Existing Implementation and Intended Boundaries

| Location                              | Intended use                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `apps/mobile`                         | Native screens, navigation, authentication callbacks, secure storage, files, and app lifecycle       |
| `packages/client`                     | Shared conversation requests, stream decoding, and conversation projection used by web and mobile    |
| `packages/chat` contracts export      | Existing browser-safe conversation and API contracts                                                 |
| `apps/web/src/api.ts`                 | Source for extracting shared requests and decoding; separate cookie/CSRF and browser upload behavior |
| `apps/web/src/conversation-state.ts`  | Source for shared optimistic reconciliation and transcript projection                                |
| `apps/web/src/connection-recovery.ts` | Source for shared recovery; platform adapters supply foreground/network signals                      |
| `apps/cloud/src/cloud-oauth.ts`       | Extend the current OAuth boundary for explicitly registered mobile callbacks                         |

The mobile app must not import server runtime entrypoints from `@magi/api`,
`@magi/storage`, `@magi/chat`, or provider execution modules. Use the safe contracts
export rather than the chat runtime. Existing DOM/AI Elements views are references
for behavior and information structure, not reusable React Native components.

## Phase 0: iOS Feasibility Slice

**Goal:** On a physical iPhone, authenticate, send one prompt, observe streaming,
and recover its authoritative result after leaving the app.

- [x] Verify Expo SDK, React Native, React, Metro, pnpm workspace, and Node 24
      compatibility; record selected versions and centralize shared dependencies.
- [x] Create `apps/mobile` with Expo Router and a development build, preserving
      the current web/desktop React Compiler configuration.
- [x] Add package build, lint, typecheck, and test scripts before joining Turbo tasks.
- [x] Register a stable Metro development port and override in `AGENTS.md` before
      adding the listener; use the existing frontend port range and fail on collision.
- [ ] Establish iOS bundle identifier, signing, device provisioning, and build profiles.
- [ ] Prove system-browser authentication and app return against a development cloud.
- [ ] Prove authenticated incremental SSE, UTF-8 chunk handling, and cancellation
      using the selected native transport; do not assume browser stream support.
- [ ] Test screen lock, background/foreground, and Wi-Fi/cellular transitions on iPhone.
- [ ] Record actual device results and resolve blockers before expanding the UI.

**Exit:** One authenticated conversation survives a connection interruption and
app return without creating another user message or provider call.

### Foundation verification (2026-11-09)

- `pnpm dev:mobile` starts the local Device Hub API and Expo together while retaining
  Turbo's TUI and dependency watch. The persistent,
  interactive mobile task runs standard Expo `start --ios` on `3438`; select it
  and press `i` to forward keyboard input to Expo. The custom launcher has been
  removed. Native compilation uses standard `expo run:ios` when needed.
- Expo SDK 58.0.23 / React Native 0.88.1 / Router 58.0.30; mobile catalog uses
  React 19.3.0 and TypeScript 6.0.3 while web versions remain unchanged.
- pnpm 10.33.4 runs Node 24.15.0 through `.npmrc`; isolated installation, Expo
  dependency validation, typecheck, lint, and iOS Hermes bundle export pass.
- Xcode 27.2/CocoaPods 1.16.2 compiled the development client successfully and
  installed it on the iPhone 18 Pro / iOS 27.0 simulator. The Expo install command
  exceeded its timeout after installation; installation was independently confirmed
  with `simctl get_app_container`. This is not a physical-device acceptance result.
- Metro starts at `3438` with watching enabled and rejects an occupied port;
  the simulator opens the installed development launcher. Opening the bundle URL
  presents an iOS confirmation dialog; app-screen rendering remains unverified.
- Production signing/provisioning, cloud authentication, SSE, and lifecycle recovery
  remain open. See [native setup](apps/mobile/README.md) for commands and identifiers.

## Phase 1: Mobile Cloud Authentication

**Goal:** Reliable, origin-bound authentication without a local-server broker.

- [x] Define a mobile OAuth public-client registration and exact callback policy;
      preserve existing desktop loopback validation and client behavior.
- [ ] Select production Universal Links/app-link handling where feasible and an
      explicit development callback; provision domain association files as required.
- [x] Use the shared OAuth endpoint configuration and extend authorization, exchange,
      and revocation for the registered mobile client, with exact redirect validation
      and PKCE S256.
- [x] Open the selected cloud's account pages in the system browser; validate state,
      callback, issuer origin, and the pending login attempt before code exchange.
- [ ] Handle cancelled login, expired codes, duplicate callbacks, cold starts, and
      process termination during authorization without automatic resubmission.
- [x] Store rotating refresh credentials in OS secure storage, partitioned by exact
      cloud origin; keep short-lived access credentials in memory.
- [x] Serialize refresh per session and prevent stale refresh/account responses from
      replacing the current session; retain server token-family reuse protections.
- [ ] Implement session restoration, expiry UI, account switching, remote revocation,
      and sign-out without retaining another account's visible state or credentials.
- [x] Keep tokens out of navigation URLs, ordinary app storage, logs, and crash reports;
      OAuth callbacks carry only the short-lived code/state needed for exchange.
- [x] Add fixture-backed cloud regressions for mobile callbacks, PKCE, client binding,
      refresh/revocation, and unchanged desktop authentication.

**Exit:** Install, sign in, restart, refresh an expired access credential, sign out,
and change servers without cross-origin or cross-account credential reuse.

### Authentication implementation status

- The server connection screen discovers `local` or `cloud` before authentication.
  Device Hub connects/restores without OAuth or Cloud credential access, including
  simulator HTTP loopback. Local REST/SSE carry no bearer token or cookies. Cloud
  still requires HTTPS and its scoped access token; failed discovery cannot select
  an anonymous mode. Local Disconnect clears only the saved server selection.
- Regression coverage includes local/Cloud selection and restoration, HTTP Cloud
  rejection, invalid discovery, credential-free local REST/SSE, and real API/SQLite
  native-client conversation recovery in both local and Cloud transport modes.
- `magi-mobile` uses only `magi-mobile://oauth/callback` for the development build.
  Desktop callback rules are unchanged; production associated domains are still open.
- Native and desktop share the existing OAuth endpoint configuration. Sign-in does
  not require a platform-specific discovery field; the app sends its registered
  client/callback pair directly and Cloud validates it.
- The native connection screen uses system-browser PKCE approval and device-only
  secure refresh storage. Restoring an existing session rotates its refresh token.
  Pending rotation is durable so an ambiguous result requires explicit reconnection.
- Fixture integration exercises the actual mobile session code against the real
  in-process Cloud authorization/token/account/revocation routes. Secure storage and
  browser approval are fixture boundaries; live iOS/Firebase acceptance is not claimed.
- Cancelled or foreign callbacks do not exchange a code. A cold-start callback without
  its in-memory attempt shows interruption UI; full lifecycle/device verification,
  server-switching UX, signing, and streaming remain incomplete.
- Verification: affected chat/cloud/web/mobile lint, type checks, and builds pass;
  chat has 86 passing tests, Cloud 60 (4 PostgreSQL-dependent tests skipped), web
  220, and the focused desktop/local cloud-auth suite 11. Mobile iOS bundle export
  and Expo native-plugin configuration pass; device browser/Keychain behavior is pending.

## Phase 2: Shared Client Extraction

**Goal:** Share proven client behavior while keeping platform boundaries explicit.

- [x] Extract the required HTTP requests, event parsing, and pure conversation state
      functions into `packages/client`, carrying their relevant existing tests.
- [ ] Separate browser cookies/CSRF, native bearer authentication, file upload, and
      lifecycle/network subscriptions at the smallest necessary boundaries.
- [x] Move the web client to the shared implementation and verify existing behavior.
- [x] Preserve snapshot replacement, stable-ID optimistic reconciliation, cursor and
      sequence handling, duplicate events, and authoritative progress replacement.
- [x] Scope requests and subscriptions to server/account/conversation; ignore stale
      responses after switching scope and abort the old view's subscription.
- [x] Preserve idempotency keys across ambiguous prompt admission and reconcile
      before recovery; never blindly replay provider or tool side effects.
- [x] Run affected package tests, type checks, lint, and builds through pnpm scripts.

**Exit:** Web remains functional and native uses the same tested projection and
event interpretation, with no server-runtime imports in either client bundle.

### First streaming slice

- Hermes compatibility: shared contract projection uses supported array operations
  instead of ES2023 `toSorted`/`toReversed`. A regression runs completed MAGI review
  projection and attachment ordering with both methods unavailable, and verifies
  that durable snapshot records remain unchanged.
- Shared extraction carries the original 29 projection/model-choice/session tests;
  web keeps platform authentication, upload, and read-recovery behavior.
- Native now lists/creates conversations, selects/searches connected models, admits
  prompts, streams incremental output, stops active responses explicitly, and reloads
  authoritative state after foregrounding. Background disconnect does not stop a run.
- Prompt recovery retains an in-memory receipt with the exact original IDs/model/key;
  no stream/lifecycle action retries a write. Definitive rejections keep text editable.
- Fixture tests cover UTF-8 chunking, idle-reader cancellation, duplicate/foreign
  progress, progress replacement, stale JSON responses, and explicit admission retry.
  An integration test exercises native client code against the actual API, SQLite
  store, runner, and SSE hub using a fixture provider, including a model switch.
- Current rendering preserves text, reasoning, errors, citations, attachment names,
  and expandable tool parts. Markdown formatting, full MAGI cards, provider setup,
  attachment operations, durable drafts, and pause/continue/retry controls are still open.
- The Phase 0 physical-iPhone authentication/streaming/lifecycle gate remains unchecked.
- Verification: `pnpm check` passes all 40 workspace tasks, including iOS bundle
  export. Shared client tests pass 32 cases, native conversation fixtures 5, API
  tests 191 (including the real native-client integration), and web tests 191;
  the original 29 web cases now run in the shared package. PostgreSQL opt-in tests
  remain skipped without their test database configuration.

## Phase 3: iOS Chat Experience

**Goal:** Complete the everyday multi-model chat workflow on iPhone.

- [ ] Build the signed-out shell, selected-cloud identity, connection action, and
      explicit add/select/remove cloud controls with origin validation.
- [ ] Build conversation navigation, creation, rename, deletion, and empty/error states.
- [ ] Build a safe-area/keyboard-aware composer with multiline input, draft recovery
      scoped by server/account/conversation, attachment controls, and send state.
- [ ] Add searchable model selection, reasoning choices, unavailable-model feedback,
      and correct per-turn selection semantics.
- [ ] Render streaming text, Markdown, code blocks, selectable text, copy actions,
      citations, normalized tool results, and research progress safely.
- [ ] Render existing MAGI deliberation responses and other stored message variants
      without dropping content when a conversation originated on web or desktop.
- [ ] Expose stop, pause, continue, retry, and errors using the existing run semantics.
- [ ] Virtualize long conversations; preserve position while reading older messages
      and follow new output only when appropriate.
- [ ] Add Dynamic Type, VoiceOver labels and reading order, touch targets, contrast,
      light/dark appearance, and reduced-motion behavior.

**Exit:** Start a conversation on web, continue on iOS, and switch Gemini to GPT to
Claude while retaining messages, citations, attachments, and tool results.

### Drawer and composer implementation (2026-11-10)

- Implemented a left drawer with conversation/Topic search, expandable Topics,
  empty Topic pages, in-memory drafts, selected-server identity, and settings.
  Conversation rename/move/delete and Topic create/rename/delete use existing APIs.
- New chat focuses a local draft and creates no server record until Send. Draft text
  and next-turn model survive navigation within the connection. Cached views retain
  ambiguous admission receipts; delayed creation cannot steal the current route.
- Added SF Symbols, Liquid Glass controls with Reduce Transparency/unavailable
  fallbacks, opaque reading surfaces, a searchable model sheet, and
  System/Light/Dark appearance applied to both React and native surfaces.
- Settings include the selected server's saved default model, server information,
  reload, change server, and disconnect/sign-out. The simulator connection screen
  offers a Device Hub quick-connect card. Provider-credential settings remain open.
- Real API/SQLite menu tests cover first-send creation, draft/model retention,
  stale routes/snapshots, Topic navigation/search/mutations, and HTTP 204 responses.
- Verification: Expo dependency validation and `pnpm check` pass all 40 workspace
  lint/typecheck/test/build tasks, including the iOS Hermes export. Mobile has 14
  passing fixture tests; API has 200, including 8 menu and 2 mobile-client tests.
  PostgreSQL-dependent tests remain opt-in and were skipped without configuration.
- Expo Go on iPhone 18 Pro / iOS 27.0 rendered connection/chat/drawer screens and
  Settings in light/dark modes; inspector-driven actions exercised new chat and model
  search. Native gestures, VoiceOver, large text, and physical-device checks remain open.
- A fresh development-client build is currently blocked by Expo Swift module
  compilation under local Xcode 27.2. Temporary compiler/build-property experiments
  were removed. Earlier foundation installation does not establish that the updated
  native dependencies build successfully; Expo Go checks are recorded separately.
- The phase remains incomplete: drafts/receipts are process-memory only, Markdown
  and full MAGI cards are pending, and attachment operations, reasoning controls,
  provider setup, and full pause/continue/retry controls are not delivered here.

### Interface localization (2026-11-10)

- [x] Share English, Korean, Japanese, and Simplified Chinese UI messages with web
      and Desktop through `packages/i18n`; detect the device language and persist
      an explicit device-local override.
- [x] Add language selection to Settings and update the existing interface without
      replacing the server client, stream, or draft workspace.
- [x] Localize chat navigation, composer/model picker, Topics, Settings, connection,
      callback guidance, accessibility labels, and native action-sheet controls.
- [x] Carry a display-only locale hint to Cloud authorization without changing
      callback validation, account scope, or provider credentials.
- Physical-device language/Dynamic Type/VoiceOver acceptance remains open alongside
  the existing native development-client compilation gate.

### TestFlight infrastructure status (2026-11-11)

- EAS uses remote app-version/build-number management. `eas.json` defines development,
  internal preview and production profiles; commands are in `apps/mobile/README.md`. The
  production profile avoids EAS Update channels because `expo-updates` is not used.
- A 1024×1024 iOS icon was rendered from the shared Magi SVG. Expo config declares
  the four supported iOS localizations and the standard-encryption export answer.
  The icon has an opaque white background and no alpha channel.
- The EAS post-install hook builds the mobile workspace dependencies before Metro.
  Production Node and pnpm match the repository pins. Build `3` was cancelled before
  completion so the replacement could include the opaque icon.
- Internal TestFlight uploads succeeded. Physical-device acceptance remains open.
- Production OAuth still uses the exact registered `magi-mobile://oauth/callback`
  scheme. Universal Link/associated-domain setup and App Review acceptance remain
  explicit launch checks; no callback relaxation or external TestFlight submission
  is claimed.
- Verification: all 44 `pnpm check` tasks pass, including web/Desktop builds and
  iOS Hermes export. Three language E2E scenarios pass in both Chromium and WebKit
  (6 total): live switching/draft preservation, server switching, and system/hinted
  locale negotiation. Expo Go simulator checks confirm Korean/Japanese/Chinese
  settings, preserved input through language changes, and a saved language after
  restarting the app. Inspector-driven actions do not establish VoiceOver acceptance.

### Public Cloud onboarding (2026-11-11)

- The mobile first-connection screen recommends Magi Cloud at
  `https://cloud.magi.bvlt.run`, with one explicit Continue action. Custom server
  entry and simulator Device Hub access are under Use another server.
- No recommended-server discovery, sign-in, or persistence occurs without a tap.
  Saved selections restore first; failed custom restoration never falls back to
  the public service. Custom-server controls open for that recovery path and for
  an explicit change-server action. Login cancellation leaves selection untouched.
- New copy is translated into all four interface languages. Fixture tests cover
  cancelled public-cloud sign-in and failed custom-server restoration, without live
  provider/search calls.
- Verification: `pnpm check` passes all 44 workspace tasks, including 16 mobile
  fixture tests and the iOS bundle export. Expo Go renders the new recommendation
  after a cold launch without a saved server, and alternative-server expansion
  and account-free Device Hub reconnection were checked in the simulator.

### Native Markdown rendering (2026-11-11)

- Assistant text uses a maintained native element renderer without nesting another
  vertical FlatList. Adjacent assistant text parts are joined only for display;
  user messages, reasoning, tool JSON, citations, attachments, and errors retain
  their roles, ordering, and stored source.
- Added headings, emphasis/strikethrough, lists, blockquotes, safe links, inline code,
  horizontally scrolling fenced code, and tables. CJK-aware tokenization fixes
  punctuation-adjacent emphasis without inserting hidden characters into text.
- Raw HTML remains text; Markdown images do not trigger automatic network requests.
  Link opening shares the citation HTTP(S)/no-credentials policy. A render boundary
  keeps the original answer visible if Markdown parsing/rendering unexpectedly fails.
- Local fixture-backed simulator checks exercised mixed formatting, wide tables/code,
  streaming incomplete/closed emphasis, completion, dark mode, and larger Dynamic Type.
  Inspector checks confirmed unsafe links were not actionable, script text was not
  executed, and image syntax caused no network request. Full VoiceOver acceptance
  remains pending. No remote build, upload, or distribution is part of this change.
- Verification: all 44 `pnpm check` tasks pass, including 46 mobile tests and the
  local iOS Hermes bundle export. Parser regressions cover CJK punctuation-adjacent
  emphasis, incomplete streaming fences, GFM structures, and private tokenizer scope;
  presentation tests cover immutable part grouping and the link-opening boundary.

### Conversation entry and following (2026-11-11)

- Explicit conversation selection aligns to the measured end of the latest response,
  including same-conversation re-selection. Layout/programmatic events no longer
  disable following while virtualized rows and Markdown finish measurement.
- User drags, momentum, and stable-geometry accessibility scrolling can pause
  following. Visible-position anchoring is enabled only while reading older history.
  Jump to latest and manual return to the bottom resume following; snapshots and
  foreground recovery do not reset reading intent.
- Regression coverage exercises layout ordering, delayed geometry, cancellation,
  user/programmatic momentum, viewport resizing, re-entry, and cached route identity.
  Fixture-backed simulator checks opened two long histories with a final answer
  taller than the viewport, preserved an older position during streaming and app
  background/foreground, and returned to the bottom on explicit re-selection/jump.
  Native measurements reported a bottom gap below 1px. No remote build or deployment
  is part of this change.
- Verification: all 44 `pnpm check` tasks pass, including 54 mobile tests, 9 native
  menu/workspace integration tests, type checks, lint, and the local iOS JS export.

## Phase 4: Provider Settings, Attachments, and Recovery

**Goal:** Make iOS independently usable and resilient to mobile interruptions.

- [x] Implement account-scoped provider status, API-key registration/replacement/removal,
      model availability, and default-model settings through existing server APIs.
- [x] Inventory provider OAuth/device flows usable from mobile; implement supported
      remote flows and clearly explain unavailable methods rather than opening a
      desktop-loopback callback on the phone.

- [ ] Verify that a newly signed-in user can connect a provider and send their first
      prompt entirely from iOS; never return saved provider secrets to the app.
- [ ] Add photo/file selection, permission-denial UI, upload cancellation, processing
      status, and server attachment-policy feedback.
- [x] Add native photo-library selection, HEIC-to-JPEG conversion, removable previews,
      bounded draft uploads, explicit retry, policy/model checks, and photo-only admission.
- [ ] Add authenticated attachment previews, downloads, and explicit system sharing;
      clean up temporary files and isolate cached files by server/account.
- [x] Add authenticated image previews with bounded reads and view-scoped cache cleanup.
- [x] Extend the composer to mixed PDF/text/Markdown/media files, with native file selection,
      type-specific limits, file-only prompts, and authenticated OS document previews.
- [x] Left-align attachment/model controls and add per-turn, model-specific variant selection,
      explicit Default, compatible conversation restoration, and immutable retry requests.
- [ ] Preserve server attachment references across draft restoration; removing a
      draft item must not delete an attachment used by durable history.
- [ ] Reconcile snapshots and running state on foreground/network recovery; retain
      unsent drafts without introducing an automatic offline submission queue.
- [ ] Ensure backgrounding, switching servers, and closing a view do not cancel the
      server run; keep explicit Stop distinct from stream disconnection.
- [ ] Implement actionable offline, expired-session, failed-upload, and recovery UI.

**Exit:** A user can connect a provider, attach a document, ask a question, leave
the app, and return to the correct result without web setup or duplicate work.

### Native photo attachments (2026-11-16)

- The composer opens the system photo picker, previews selected images, and uploads
  through the existing selected-server draft attachment API before a conversation exists.
  Unsupported photo formats are converted to JPEG; server size/count limits and model
  image capability gate sending. Photos can be sent without accompanying text.
- At most two uploads run concurrently. Removal aborts a transfer; failures require an
  explicit retry. Navigating between drafts retains photos; server/account replacement
  disposes the queue. Admission receipts retain attachment IDs on uncertain completion,
  and authoritative reconciliation consumes previews without deleting stored history.
- Transcript images load through the authenticated API into unique temporary files with
  a 20 MiB read limit; leaving the view removes them. Tapping opens a larger native preview.
- Fixture regressions cover upload concurrency/cancellation/disposal, explicit retry,
  policy/modality/expiry gates, local and bearer transport, actual API/SQLite draft claim,
  image-only messages, and response-loss recovery without duplicate admission.
- Verification: 71 mobile tests, 197 web tests, 17 focused native API integrations,
  and 3 i18n tests pass. Affected package typechecks/lints, web build, and iOS Hermes
  export pass. The native development client builds and installs on the iPhone 18 Pro
  simulator with the new image picker/manipulator modules. Expo's dependency checker
  reports newer patch recommendations for existing pinned SDK packages; native compilation
  and bundle export succeed with the current pins.
- Photo-library interaction and HEIC conversion still require physical-device acceptance.
  General attachment sharing and durable draft restoration remain open. PDF/text intake
  is implemented in the follow-on below.

### Mixed files and composer variants (2026-11-17)

- Photo and file selection feed one draft-scoped upload queue, retaining its two-transfer
  bound, explicit retry, cancellation, and owner/origin isolation. Documents show filenames
  and sizes and use the server's document limit. Video uses model capability checks.
- PDF/text/media files can be sent without text or alongside images. Transcript file taps
  perform bounded authenticated downloads into view-scoped cache files and open OS preview.
- Attachment/model/variant controls wrap as one left-aligned group, with Send/Stop at the
  right. Variant choices use shared capability metadata and propagate into admission,
  latest-run restoration, and exact-request retries. Explicit Default clears a prior level.
- Regressions exercise mixed PDF/photo ingestion using actual API/SQLite storage, PDF-only
  text-model admission, document/video limits, model compatibility, reasoning persistence,
  explicit Default/fallback selection, and immutable retry variants. Native picker/preview
  interaction and large-text layout still require device acceptance.
- Verification: 78 mobile tests, 20 focused native API integrations, and 3 i18n tests
  pass. Affected package typechecks/lints and the iOS Hermes bundle export pass.

### Native memory lifecycle investigation (2026-11-17)

- Repeated native Markdown/table/code streaming and virtualized scrolling ran in the
  iOS simulator without reproducing process termination. TestFlight's crash-feedback
  API returned no reports at investigation time, so the reported device crash cause
  is not yet confirmed.
- Closed conversation views no longer retain every previously opened transcript.
  Unresolved admission receipts remain cached for exact-request recovery; releasing
  a view does not cancel the server run or discard its separate composer draft.
- Authoritative completion releases transient progress text, and late delta/snapshot
  frames cannot repopulate completed-run buffers. Regressions cover JSON snapshot
  settlement, late events, view release/re-entry, draft retention, and pending receipts.
- Verification: 78 mobile tests and 22 focused native API integrations pass, along with
  affected typechecks/lints and the iOS Hermes export. These verify the memory-lifecycle
  fixes, not the cause of the tester's unobserved process termination.

### Native settings parity (2026-11-11)

- Added provider search/status, API-key and metadata entry, replacement/removal,
  Exa management, and refreshed model availability through shared client requests.
- OpenAI offers server-advertised device authorization only; pending attempts have
  foreground observation, explicit browser opening/check/cancel, and cleanup when
  leaving the editor, including a start response arriving after close.
- Added global, current-Topic, and local Device Hub session instruction editors,
  plus MAGI member models, supported reasoning variants, and extra instructions.
  Conversation/Topic menus open the matching instruction context.
- Added explicit conversation archive/Markdown/JSON and Topic archive exports via
  native sharing, plus file-picked archive restoration. Both directions enforce
  64 MiB; cache files are removed. Archives retain IDs and existing conflict rules.
- Added fixture regressions for provider authorization cancellation/recovery,
  origin-bound binary transport and output limits, plus actual API/SQLite settings
  and cross-server conversation/Topic archive round-trips. Physical-device provider
  sign-in, first-prompt onboarding, file-picker/share-sheet acceptance remain open.
- Verification: `pnpm check` passes all 44 workspace tasks, including 60 mobile
  tests, 204 API tests, 194 web tests, and the local iOS Hermes export. Expo SDK
  dependency validation passes. Expo Go simulator checks cover the settings hub,
  provider search and metadata fields, global instruction and MAGI editor entry.

## Phase 5: TestFlight and First App Store Release

### Full-screen settings and startup recovery (2026-11-11)

- Settings and complex provider/instruction/MAGI/archive editors now use the native
  navigation stack, with Back/back-swipe instead of a page-sheet modal. Language,
  appearance, default model, and server information/actions stay on the first screen;
  short language/model choices still use selection sheets.
- Connection ownership and the server-scoped workspace sit above the stack, retaining
  the mounted conversation, reading state, draft/model choices, and uncertain receipts
  during settings navigation. Late provider saves cannot navigate away from a newer view.
- Cold starts show only minimal loading while secure selection/discovery/auth restoration
  are pending. Missing selection opens onboarding; failed storage/discovery/auth restore
  opens explicit recovery, preserving the saved origin and requiring explicit sign-in.
  Failed Cloud revocation preserves the selected connection for retry.
- Fixture regressions cover delayed startup, missing selection, offline retry, missing
  credentials, cancelled approval, storage failure, stale responses, revocation ordering,
  and durable selection before entering chat. Expo Go simulator checks verified inline
  settings controls, native stack navigation, draft retention, saved Device Hub cold-start
  restoration, and delayed/offline recovery without onboarding controls.
- Verification: `pnpm check` passes all 44 workspace tasks, including 68 mobile
  tests, native type checks/lint, and the iOS Hermes bundle export. Physical-device
  back gestures, VoiceOver, and Cloud sign-in return remain device acceptance work.

- [ ] Add native interaction coverage for sign-in return, conversation navigation,
      model selection, attachment intake, and explicit response recovery.
- [ ] Verify send-then-terminate, background completion, Wi-Fi/cellular handoff,
      concurrent token expiry, server/account switching, and revoked-session behavior.
- [ ] Verify multi-model/tool-history continuity, long transcripts, large responses,
      attachment limits, expired media, and all message variants used by fixtures.
- [ ] Verify VoiceOver, large text, small/large iPhones, keyboard layout changes,
      and memory/performance during long streaming responses on physical devices.
- [ ] Configure reproducible development, preview, and production builds plus CI;
      document EAS or local build ownership, signing, and release steps.
- [ ] Prepare icons, launch assets, permission descriptions, privacy declarations,
      support/privacy URLs, and a review-access path for account-based functionality.
- [ ] Review App Store requirements for the chosen sign-in methods, account deletion,
      user-provided model access, and the actual release feature set; implement gaps.
- [ ] Validate production callback/domain configuration and logout/account deletion
      from an installed release build, not only a development build.
- [ ] Distribute TestFlight, triage issues, and meet all preceding phase exit criteria.
- [ ] Submit the first iOS release and record the release/build and remaining issues.

## Phase 6: Mobile Integrations After Core Beta

### Share-sheet intake

- [ ] Add an iOS share extension for bounded text, links, and supported files.
- [ ] Stage shared content safely across extension/app lifecycles with temporary-file
      cleanup; select destination server/conversation before upload.
- [ ] Open an editable draft and require explicit Send; sharing is not prompt admission.

### Completion notifications

- [ ] Design owner/device-scoped push registration, permission UX, logout revocation,
      and delivery cleanup; keep push credentials server-side.
- [ ] Deliver completion notifications from durable run settlement with deduplication,
      bounded retries, and no provider-call replay.
- [ ] Default to generic notification text without prompt/answer content.
- [ ] Bind notification navigation to the owning cloud/account/conversation and reload
      authoritative state; handle deleted conversations and signed-out accounts.
- [ ] Verify denied permissions, dropped/duplicate delivery, and background completion.

## Phase 7: Android Follow-on

- [ ] Validate the shared app on physical Android devices and resolve native differences.
- [ ] Implement production App Links, secure storage, file/permission behavior,
      keyboard/back navigation, accessibility, sharing, and notification integration.
- [ ] Repeat the authentication, isolation, recovery, and multi-model acceptance suite.
- [ ] Prepare signing, Play internal testing, store declarations, and release assets.
- [ ] Ship Android after iOS stabilization and record platform-specific limitations.

## Milestone Order and Planning Estimate

1. iPhone authentication + one streamed response + foreground recovery.
2. Shared client with web regressions passing.
3. Complete iOS chat, provider settings, and attachment workflow.
4. TestFlight stabilization, then the first App Store release.
5. Share-sheet/push integrations and Android follow-on.

Initial planning allowance for one full-time engineer and a stable existing cloud:
roughly 5-8 weeks to an internal iOS beta, to be re-estimated after Phase 0.
Store review, account/domain provisioning, and subsequent integrations are separate
dependencies, not guaranteed delivery dates.
