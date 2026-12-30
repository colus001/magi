# Magi MVP TODO

This is the delivery checklist for the MVP defined in [DESIGN.md](DESIGN.md).
Follow [AGENTS.md](AGENTS.md) when implementing or extracting code.

The iOS-first React Native + Expo follow-on is tracked in
[MOBILE_TODO.md](MOBILE_TODO.md), including mobile provider setup and later Android delivery.

Check an item only after its implementation and relevant verification are complete.
Update this document as work lands; record architectural decisions in `DESIGN.md`.

## MVP Goal

A user can run Magi locally without an account, connect personal provider
credentials, and switch models within one conversation. The agent can
search the web, read pages, and analyze PDF, image, and text attachments. The user
can also select a Magi cloud server and continue server-hosted conversations from
web or mobile while the local computer is offline.

The local product is the first usable milestone. The full MVP includes cloud
execution, explicit server selection, and archive portability.

### End-to-end acceptance scenario

- [ ] Start Magi locally without signing in and connect provider credentials.
- [ ] Ask Gemini to analyze an attached document and research a related question.
- [ ] Switch to GPT, then Claude, and continue using the same document, sources,
      and normalized tool results.
- [ ] Restart Magi and reopen the saved conversation.
- [ ] Export the local conversation archive and restore it to a selected Magi cloud server.
- [ ] Sign in to Magi and configure cloud provider keys.
- [ ] Turn off the local computer and continue the restored conversation from mobile.
- [ ] Reopen the original local server and verify that server switching did not copy,
      merge, or duplicate messages or model calls.

## Planning Baseline

- [x] Define the lightweight, non-coding product scope in `DESIGN.md`.
- [x] Document the copy-first Hena reuse inventory and extraction phases.
- [x] Add engineering and extraction guidance in `AGENTS.md`.
- [x] Establish this MVP delivery checklist.

## Phase 0: Extract the LLM Foundation

**Goal:** A tested, independent `@magi/llm` package with provider-neutral protocols and incrementally verified Hena provider integrations.

### Repository and provenance

- [x] Set up the Node.js, pnpm, and Turborepo monorepo, package scripts,
      TypeScript configuration, and dependency lockfile.
- [x] Create `UPSTREAM.md` and record repository URL, source commit, dirty-worktree
      state, source/destination paths, source hashes, and copied tests.
- [x] Create `THIRD_PARTY_NOTICES.md` with the Hena MIT copyright and license notice.
- [x] Resolve the complete import closure for the selected LLM modules, including
      shared schema helpers, dependency versions, and required upstream patches.

### Implementation extraction

- [x] Copy canonical schemas, route execution, authentication, framing, and the
      shared helpers required by the selected protocols.
- [x] Copy OpenAI Chat/Responses, Anthropic Messages, and Gemini protocols and
      provider facades into `@magi/llm`.
- [x] Adapt the small `@hena/schema/llm` dependency into Magi-owned schemas.
- [x] Copy tool definitions, one-call dispatch, caching, and provider-error handling.
- [x] Restrict package exports and runtime dependencies to the selected closure.
- [x] Port relevant upstream tests; review any recorded fixtures before copying.
- [x] Add the small model resolver using explicit configured provider/model values.
- [x] Add the minimal server adapter for the Effect-native execution boundary.

### Acceptance

- [x] Package tests and type checks pass using fixtures without live provider calls.
- [x] Verify request preparation and normalized streaming for the initial three providers.
- [x] Verify one provider call per low-level stream invocation and typed tool dispatch.
- [x] Verify the extracted package installs, builds, and tests without the Hena checkout.
- [x] Review provenance, dependency closure, and extraction changes before starting
      intentional Magi behavior changes.

## Phase 1: Local Multi-model Chat

**Goal:** A usable local chat application with durable history and model switching.

### Conversation engine and storage

- [x] Define browser-safe HTTP contracts and durable conversation, branch, message,
      part, and run records using globally unique, time-sortable IDs.
- [x] Implement SQLite persistence and explicit transaction boundaries for prompt
      admission, idempotency recording, run creation, and event publication.
- [x] Implement a bounded runner with one active run per conversation branch.
- [x] Persist tool calls before dispatch and results before continuation; reload
      durable projected history before each provider turn.
- [x] Resolve model selection at every provider-turn boundary and preserve the
      actual provider, model, usage, and completion state on generated responses.
- [x] Adapt cross-provider history conversion and continuation-metadata handling.
- [x] Add bounded context selection for smaller-context models, explicit overflow
      errors, and visible notices when earlier messages are not sent.
- [x] Add deterministic bounded extractive compaction beyond recent complete
      conversation groups; this is not model-generated summarization.
- [x] Implement Hena-style private local provider-key storage and redacted settings APIs.
- [x] Add the Hena-style `models.dev` provider/model catalog and connect the first
      expanded native provider slices, including Cloudflare and custom OpenAI-compatible
      endpoints; persist and restore every executable provider selection across restart.
- [x] Port OpenAI ChatGPT browser and headless OAuth, API-key method selection,
      private token storage, refresh deduplication, and Codex request authentication.
- [ ] Provider parity follow-on: connect native API-key selected providers from the
      inventory, including credential validation, model resolution, transport, and fixtures.
- [ ] Provider parity follow-on: add AWS Bedrock credentials, region/runtime settings,
      model resolution, transport, and fixture coverage.
- [ ] Provider parity follow-on: add Google Vertex credentials/project settings,
      model resolution, transport, and fixture coverage.
- [ ] Provider parity follow-on: add reusable non-OpenAI OAuth/device authorization,
      callback, refresh, and fixture coverage for the applicable inventory providers.
- [ ] Provider parity follow-on: add xAI OAuth authorization, refresh, and fixture coverage.
- [ ] Provider parity follow-on: add GitHub Copilot device/login, token refresh,
      model resolution, transport, and fixture coverage.
- [ ] Provider parity follow-on: add DigitalOcean credential and endpoint settings,
      model resolution, transport, and fixture coverage.
- [ ] Provider parity follow-on: add Snowflake credential, account/endpoint settings,
      model resolution, transport, and fixture coverage.
- [ ] Provider parity follow-on: decide GitLab scope before implementation, then add
      the authorized slice or explicitly record its exclusion.
      These are parity follow-ons and do not block the initial Gemini/GPT/Claude local
      research milestone; none is complete or promoted beyond MVP without authority.
- [x] Bind the local server to loopback and protect its API against unauthorized
      cross-origin access.

### Web interface and streaming

- [x] Build the transcript, Markdown, reasoning, composer, model picker, and drafts
      with AI Elements and the repository's React conventions.
- [x] Connect conversation creation, listing, opening, renaming, and deletion.
- [x] Implement streaming, explicit stop, error display, and deliberate retry.
- [x] Adapt snapshot/reconnect handling and stable-ID optimistic reconciliation.
- [x] Recover run status and active progress after a client disconnect without
      resubmitting the prompt or rescheduling provider execution.
- [x] Mark interrupted execution after server restart; do not automatically repeat
      an ambiguously completed provider call.
- [x] Provide one local startup command serving the API and shared web interface.

### Acceptance

- [x] Continue one conversation through Gemini -> GPT -> Claude with fixtures.
- [x] Verify real HTTP/SSE serialization across all six directed initial-provider
      switches, Responses/Chat changes, and Azure/xAI protocol restoration.
- [x] Verify production and watch builds share provider-neutral schema identity.
- [x] Record bounded private HTTP diagnostics with opt-in redacted bodies; test
      body limits, secret echoes, rotation, and log-write failure isolation.
- [x] Verify model changes apply at the next provider turn without mutating an
      in-flight call, including after a tool result.
- [x] Verify smaller-context transitions and incompatible continuation metadata.
- [x] Verify persistence across restart, idempotent prompt retries, cancellation,
      reconnect, and optimistic-to-authoritative reconciliation (`apps/local/test/app.test.ts`,
      `packages/api/test/runner.test.ts`, `apps/web/src/conversation-state.test.ts`).
- [x] Verify local operation requires no Magi account and uploads no conversation
      data to Magi cloud (`apps/local/test/app.test.ts`, structural local-only route and
      local attachment-path assertions; no network-negative claim).
- [x] Verify desktop/mobile layout, keyboard operation, focus, and accessible labels.

## Phase 2: Research and Attachments

**Goal:** Research and document analysis remain usable across model switches.

- [x] Select the first search provider and settle its credential/cost policy in
      `DESIGN.md` before implementing the integration.
- [x] Adapt Hena's search, page-reading, and bounded HTTP response helpers.
- [x] Expose local Hena-derived anonymous Exa/Parallel `search_web` with deterministic
      provider selection and optional credentials; keep cloud search account-credential-only.
- [x] Add fixed foreground research delegation with durable child branches, inherited
      model selection, web-only tools, cancellation propagation, restart interruption,
      archive validation, and detailed live/saved transcript UI.
- [x] Normalize search results, page content, and citations into durable tool results.
- [x] Display research progress and source links in the transcript (`apps/web/src/research-view.test.ts`; acceptance history coverage in `apps/local/test/phase2-acceptance.test.ts`).
- [x] Enforce bounded HTTP(S) fetching and deployment-specific destination policy:
      local may reach private destinations, while cloud revalidates and DNS-pins public
      addresses after every redirect.
- [x] Define supported MIME types, file limits, extracted-text limits, and retention.
- [x] Implement local attachment ingestion, content validation, hashes, metadata,
      storage references, and deletion lifecycle.
- [x] Extract text and page references from PDFs; support text/Markdown and images.
- [x] Define scanned-PDF handling and provide a clear unsupported-input response
      when the selected model cannot process an attachment.
- [x] Implement bounded document chunking and context selection.
- [x] Adapt attachment input, preview, progress, and failure states in the UI (`apps/web/src/attachments.test.ts`; upload-state rendering in `apps/web/src/app.tsx`).

### Acceptance

- [x] Research answers retain usable citations after a provider switch (`apps/local/test/phase2-acceptance.test.ts`).
- [x] PDF, image, and text follow-up questions work across supported models (`apps/local/test/phase2-acceptance.test.ts`).
- [x] Test malformed, oversized, and unsupported files and oversized extracted text (`apps/local/test/phase2-acceptance.test.ts`).
- [x] Test page-fetch redirects, private-network destinations, MIME handling, and
      response/time limits using local fixtures (`apps/local/test/research-request.test.ts`;
      real HTTP response streams with injected DNS/socket endpoints, no live external calls).
- [x] Test redacted research settings GET/PUT/DELETE, private persistence, and
      environment-key fallback (`apps/local/test/research-settings.test.ts`).
- [x] Verify retrieved content stays in untrusted message/tool channels; reject files
      and credential-bearing URLs everywhere and internal destinations in cloud policy.
      URL validation, cloud-style internal-destination rejection, and the research-specific
      runner/provider-history assertion are covered by
      `apps/local/test/research-request.test.ts` and
      `apps/local/test/phase2-acceptance.test.ts`.
- [x] Verify research-child admission idempotency, SQLite/PostgreSQL parity, bounded
      execution, signed provider continuation, cancellation, source projection, reload,
      and reused tool-call IDs (`packages/storage/test/research-behavior.ts`,
      `packages/api/test/research-execution.test.ts`, `apps/web/src/research-task.test.tsx`).

## Milestone A: Local Product Acceptance

Scope agreed on 2026-09-12: finish local product acceptance. Live model/search checks
are performed by the user. The subsequent cloud stack uses Node, Firebase
Authentication, PostgreSQL, and a persistent volume on the initial Docker VM.

- [x] Add offline real-browser research, attachment, model-switch and recovery E2E.
- [x] Enforce exclusive database/attachment directory ownership before migration and GC.
- [x] Bound concurrent uploads, UTF-8 extraction, PDF pages and worker lifetime.
- [x] Retrieve stable document passages under the selected model's input budget.
- [x] Preserve passage/page provenance and explain partial document coverage.
- [x] Export Markdown/JSON and restore versioned archives into a fresh local store.
- [x] Validate archive contents and references; prevent collisions and automatic run replay.
- [x] Verify clean installation, production startup and browser acceptance.
- [x] Record final checks and cold backup/restore verification (`packages/storage/test/archive.test.ts`).

Acceptance commands (2026-09-12, Node 24.15.0 / pnpm 10.33.4):

- `pnpm format:check`: passed across the repository.
- `pnpm check`: 20/20 tasks; 585 unit/integration tests (LLM 230, chat 43,
  storage 52, server 234, web 26).
- `MAGI_E2E_WEBKIT=1 pnpm --filter @magi/local e2e`: 10/10 browser scenarios
  across Chromium and WebKit, against the production web build. Includes long
  Markdown, an 80-page PDF, PNG, two consecutive research tool steps, all three
  initial providers, reload/cancellation, lost admission responses, archive download,
  fresh-store restore, follow-up requests, rename/delete and mobile focus restoration.
- `pnpm test:install`: source-only frozen/offline installation without existing
  node_modules, dist, .git or an upstream checkout; full checks and production startup
  smoke passed. Also available separately as `pnpm test:startup`.

The GitHub Actions workflow is added; hosted CI results require pushing the change.
Live account entitlement and answer quality are verified separately by the user.

Migration follow-up (2026-09-12): a valid v4 database was repeatedly routed through
v3 repair, leaving attachments uninstalled when startup GC ran. Corrected the v4
branch, explicit-column message copying, and the v5 entity-table rebuild/return.
Startup now requires the latest schema before GC. Legacy fixtures remove later
tables instead of changing only `user_version`; six populated v3/v4/v5 cases verify
history, idempotency, foreign keys and attachment use across reopen. The production
startup smoke now starts from a pre-attachment v4 database. `pnpm check` passed all
20 tasks and 591 tests (storage 58); formatting and the legacy startup smoke passed.

UI scroll follow-up (2026-09-12): question navigation now exposes only `Jump to`.
Conversation-keyed initial layout and instant resize anchoring remove visible
restoration scrolling. The Markdown renderer now loads before the transcript's first
render, so saved responses never appear briefly as raw Markdown source. Matching
initial snapshots bypass deferred-render gaps; user scrolling and question jumps
escape bottom tracking. Web lint/typecheck/build and 26 unit tests passed.
Chromium/WebKit E2E passed 18/18 scenarios, including desktop/mobile refresh and chat
switching, absence of raw Markdown fallback DOM, keyboard question jumps and streamed
growth while reading above the bottom.

## Phase 3: Magi Cloud and Mobile Access

**Goal:** An authenticated user can chat and research while the PC is offline.

- [x] Choose the initial hosting boundary: one Docker VM with a 120-second bounded
      runner; SSE disconnects do not automatically cancel or retry provider work.
- [x] Integrate Magi account sign-in/sign-out using Firebase Authentication.
- [x] Implement PostgreSQL storage with the same behavioral contract as SQLite.
- [x] Implement user-scoped persistent-VM attachment storage with bounded upload/download;
      defer object storage until multi-host deployment is required.
- [x] Implement encrypted cloud provider-key storage, update, and deletion.
- [x] Connect cloud ChatGPT headless OAuth with encrypted per-user token persistence;
      keep loopback browser OAuth local-only.
- [x] Keep cloud credential setup explicit and separate from local credentials and archives.
- [x] Enforce user authorization inside database, credential, and attachment boundaries.
- [x] Deploy the shared chat engine with bounded concurrent runs and per-user
      request, tool, and storage limits.
- [x] Ensure client disconnects do not start duplicate work; make failed or
      interrupted server-side execution visible without ambiguous automatic retries.
- [x] Make execution location and selected provider clear in the interface.
- [x] Add server identity and safe in-app server selection without forwarding provider credentials.
- [x] Add cloud-owned OAuth Authorization Code + PKCE connections with a private local
      credential broker and system-browser desktop authorization.
- [x] Add PWA installation metadata and suitable static-asset caching; keep secrets
      and authenticated API responses out of shared caches.
- [x] Implement user data export and cloud conversation/attachment deletion.

### Acceptance

- [ ] Use the responsive web/PWA on mobile to chat, search, and analyze an uploaded
      file while the local computer is offline.
- [x] Run shared storage behavior tests against SQLite and PostgreSQL.
- [x] Test cross-user isolation for records, streams, credentials, and attachment objects.
- [x] Verify credentials never appear in logs, telemetry, model messages, tool output,
      or browser-readable settings responses.

Cloud foundation verification (2026-09-13, Node 24.15.0 / pnpm 10.33.4):

- `pnpm check`: all 20 lint, typecheck, test, and build tasks passed with 623
  default offline tests.
- PostgreSQL-enabled storage and server suites passed 86/86 and 261/261 tests,
  including owner isolation, encrypted credentials, runtime routing, attachments,
  events, archives, idempotency, and lifecycle behavior.
- Local Chromium E2E passed 9/9 scenarios and the production startup, forced-restart,
  exclusive-ownership, migration, and graceful-shutdown smoke passed.
- The production Docker image built successfully, ran as the non-root `node` user,
  reached healthy status, served the cloud authentication UI without browser console
  errors, and exposed only redacted Firebase web configuration. Compose configuration
  validated with the example environment contract. No live Firebase login, provider,
  or search account was used.

## Phase 4: Server Selection And Portability

**Goal:** A browser can safely select a complete Magi server, and conversations can be
explicitly moved between servers without implicit replication.

- [x] Expose a browser-safe server identity from local and cloud applications.
- [x] Show the current server and replace the server-bound API client with another
      validated HTTP(S) Magi server origin while the application URL remains stable.
- [x] Keep each cloud account login isolated by server origin while provider credentials,
      conversations, drafts, streams, and optimistic state remain scoped to the selected server.
- [x] Keep local mode account-free and open sign-in controls only in a selected
      cloud-origin popup after an explicit connection action.
- [x] Export and restore versioned conversation archives with attachment originals.
- [x] Keep provider and search credentials outside archives.
- [x] Interrupt ambiguous imported runs and never execute them automatically.
- [x] Verify cloud archive export, restore, conversation deletion, attachment deletion,
      and storage reclamation under the authenticated owner boundary.
- [x] Document that mobile localhost is device-local and that a PC server needs a
      separately reachable trusted origin.

### Acceptance

- [ ] Switch between a local server and cloud server without forwarding credentials or
      replaying an active request.
- [ ] Open one cloud conversation from desktop and mobile and observe the same durable state.
- [ ] Move a local conversation with attachments by explicit archive export and restore.
- [x] Verify server switching resets a conversation route and never recreates that
      conversation on the target server.
- [ ] Verify local-only conversations and attachments remain absent from cloud storage
      unless explicitly restored there.
- [ ] Complete the end-to-end MVP acceptance scenario above.

Cloud operations and server-selection verification (2026-09-13, Node 24.15.0 / pnpm 10.33.4):

- `pnpm check`: all 28 lint, typecheck, test, and build tasks passed with 650
  default fixture/offline tests.
- PostgreSQL-enabled storage and cloud suites passed 92/92 and 35/35 tests,
  including capacity limits, quotas, authenticated archive transfer and deletion,
  owner isolation, and shutdown blob reclamation.
- `MAGI_E2E_WEBKIT=1 pnpm --filter @magi/local e2e`: 20/20 browser scenarios
  passed across Chromium and WebKit, including server identity, validated server
  selection, PWA installation metadata, API-safe caching, and mobile focus recovery.
- `pnpm test:startup` passed, and the production cloud Compose configuration
  validated with `deploy/cloud.env.example`. No live Firebase, provider, search,
  deployed mobile, or cross-origin server-switch test was performed.

In-app server-selection correction verification (2026-09-14):

- `pnpm check` passed all 28 lint, typecheck, test, and build tasks, and
  `pnpm test:startup` passed the production migration, restart, ownership, and
  graceful-shutdown smoke.
- `MAGI_E2E_WEBKIT=1 pnpm --filter @magi/local e2e` passed 24/24 scenarios across
  Chromium and WebKit. The browser origin remained fixed while two independent
  Magi stores were selected, and switching away from an active run did not replay it.
- Cloud tests cover revocation-checked Firebase bearer authentication, cookie-only
  CSRF enforcement, authorization-header CORS, owner routing, and removal of browser
  authentication headers before dispatch into an owner runtime. Live Firebase login
  and a deployed cross-origin cloud server were not exercised.

Cloud-origin connection correction verification (2026-09-14):

- `CI=1 pnpm check` passed all 28 lint, typecheck, test, and build tasks with 667
  default fixture/offline tests; `pnpm format:check` also passed.
- `MAGI_E2E_WEBKIT=1 pnpm --filter @magi/local e2e` passed 26/26 scenarios across
  Chromium and WebKit. The flow kept the local shell account-free, opened sign-in only
  at each selected cloud origin, restored isolated cloud sessions, and ignored a stale
  connection completion after a server switch.
- Cloud tests cover two-minute single-use grants, exact return-origin binding, bounded
  grant requests, CSRF-protected cookie issuance, bearer issuance, and rejection of
  unregistered local origins. Live Firebase and a deployed cloud were not exercised.
- The cloud dispatch regression sends an authenticated request from the default local
  `http://127.0.0.1:4121` origin and verifies that browser origin and credentials are removed
  only after cloud ingress accepts them, preventing duplicate rejection by the owner runtime.

## MVP Release Gate

CI recovery (2026-09-13): repeated Actions failures stopped at the LLM watch-build
test's 15-second declaration wait, after JavaScript bundling succeeded. The wait
now uses the same 60-second budget as a production build, with a 240-second total
test limit; identity and declaration assertions remain unchanged. Turbo now includes
`MAGI_TEST_POSTGRES_URL` in test environments and cache keys so the CI PostgreSQL
service is actually exercised instead of silently skipping its suites. Local
`CI=1 MAGI_TEST_POSTGRES_URL=... pnpm check` passed all 28 tasks and 687 tests,
including storage 92/92 and cloud 35/35. Hosted verification is pending.

Latest focused verification (2026-09-12): `pnpm check` passed all 20 tasks,
including 591 fixture/offline tests (LLM 230, chat 43, storage 58, server 234,
web 26). Model-switch coverage reaches actual loopback HTTP requests and SSE
parsing; Phase 1 and Phase 2 acceptance covers durable tool continuation,
extractive compaction, restart recovery, research, and attachment workflows. This
does not establish live provider or external search availability.

- [ ] All phase acceptance checks pass; record the test commands and results.
- [ ] Run an explicitly enabled live smoke check with user-provided keys for each
      provider; keep routine tests fixture-backed.
- [ ] Review copied-code provenance and required license notices.
- [x] Verify a clean installation without access to the original Hena workspace.
- [ ] Document local startup, provider setup, cloud deployment, server selection, export,
      deletion, and recovery in the project README.
- [ ] Document operational backup/restore for the cloud database, attachment storage,
      and credential-encryption key.
- [ ] Review desktop and mobile behavior and resolve release-blocking issues.

## Deferred Beyond MVP

These are not prerequisites for the checklist above:

- Native mobile apps and a desktop application shell.
- Additional model and search providers.
- General MCP integrations and scheduled tasks.
- Team collaboration and Magi-managed model billing.
- Automatic local/cloud multiwriter synchronization and optional end-to-end-encrypted
  sync, with an explicit design for their relationship to server-side model execution.

Coding-agent functionality remains outside Magi's product scope.
