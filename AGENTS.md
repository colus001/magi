# Magi Engineering Guide

## Product Boundary

Magi is a lightweight, local-first personal chat agent that can also use a selected Magi cloud server for account-scoped storage and execution. It supports the Hena-derived provider catalog through explicitly verified integrations, plus web search, webpage reading, and PDF, image, and text analysis.

Magi is not a coding agent. Do not add repository analysis, source editing, shell execution, Git, terminals, workspaces, remote-computer control, coding sandboxes, or compatibility abstractions for those features.

## Design Authority

- Read `DESIGN.md` before making architectural or product-scope changes.
- Preserve the provider-neutral conversation model and per-turn model selection.
- Keep local-only use account-free. A browser app selects one complete server origin without leaving the app; moving a conversation between servers is an explicit archive export and restore.
- Keep model credentials outside archives and server selection data.
- Add only the smallest complete layer needed for the current delivery phase.
- Document a changed invariant in `DESIGN.md` in the same change as its implementation.

## Toolchain

- Use Node.js 24 LTS, pnpm 10, and Turborepo. Keep the pinned versions in root toolchain files and `package.json` aligned.
- Run package scripts through pnpm. Do not introduce Bun-only runtime or test dependencies.
- Keep dependency versions centralized in the pnpm workspace catalog when shared by multiple packages.
- Run focused tasks with `pnpm --filter <package> <script>` and workspace tasks through the root Turbo scripts.
- A package must expose its own `build`, `lint`, `typecheck`, and `test` scripts before participating in those Turbo tasks.

## Development Ports

Use stable, uncommon defaults so Magi can run beside other local applications. Do not select a new random port on every launch because clients need predictable connection targets.

- Frontend development and preview servers use `3000-3999`.
- HTTP, REST, and SSE API servers use `4000-4999`.
- gRPC servers use `5000-5999`.
- Every listener must support an environment-variable override and use `strictPort` or fail clearly instead of silently moving to another port.
- Register a new default here before adding a listener. Do not reuse another app's port.
- Deployment-assigned ports may override these local defaults when required by the hosting platform.
- Provider-mandated loopback callback ports may sit outside the application ranges when an external OAuth client registration requires an exact redirect URI.

Current registry:

| Listener                                            |         Default | Override                                |
| --------------------------------------------------- | --------------: | --------------------------------------- |
| `apps/web` development                              |          `3436` | `MAGI_WEB_PORT`                         |
| `apps/web` preview                                  |          `3437` | `MAGI_WEB_PREVIEW_PORT`                 |
| `apps/mobile` Metro development                     |          `3438` | `MAGI_MOBILE_PORT`                      |
| `apps/site` development                             |          `3439` | `MAGI_SITE_PORT`                        |
| `apps/site` preview                                 |          `3440` | `MAGI_SITE_PREVIEW_PORT`                |
| `apps/local` HTTP/SSE API, including `apps/desktop` |          `4121` | `MAGI_API_PORT`                         |
| `apps/cloud` HTTP/SSE API                           |          `4124` | `MAGI_CLOUD_PORT`, then platform `PORT` |
| OpenAI OAuth callback                               |          `1455` | `MAGI_OPENAI_OAUTH_PORT`                |
| Offline E2E application                             |          `4122` | `MAGI_E2E_PORT`                         |
| Offline E2E fixtures                                |          `4123` | `MAGI_E2E_FIXTURE_PORT`                 |
| Offline E2E second server                           |          `4125` | `MAGI_E2E_SECONDARY_PORT`               |
| Offline E2E cloud API                               |          `4126` | `MAGI_E2E_CLOUD_PORT`                   |
| First future gRPC service                           | `5875` reserved | `MAGI_GRPC_PORT`                        |

The web development server reaches the API through `MAGI_API_URL`, defaulting to `http://127.0.0.1:4121`.

## Hena Extraction

Hena source is available from `https://github.com/hena-agent/workspace.git` to authorized maintainers. Magi copies selected implementations; it must never require that checkout at build time or runtime.

Before copying Hena code:

1. Read the nearest applicable Hena `AGENTS.md` files.
2. Inspect the full import closure and exclude unrelated providers and coding-agent modules.
3. Record source repository, commit, dirty-worktree state, source path, destination path, and source-file hash in `UPSTREAM.md`.
4. Retain the Hena MIT notice in `THIRD_PARTY_NOTICES.md`.
5. Copy relevant tests with the implementation.

During extraction:

- First preserve upstream behavior. Limit initial changes to package names, imports, and the smallest dependency-boundary adaptations.
- Make intentional Magi behavior changes separately so extraction defects are distinguishable from product changes.
- Do not copy generated files when Magi can regenerate them from an authoritative schema.
- Do not copy recorded HTTP fixtures until they have been checked for credentials and private data.
- Do not modify the Hena source workspace as part of Magi work.
- The Hena worktree may be dirty. Never assume `HEAD` alone identifies copied contents; record hashes of the actual source files.

Reuse classifications are defined in `DESIGN.md`: Copy, Adapt, Reference, and Exclude. Update the reuse inventory when a source or classification changes.

## Architecture

Keep runtime dependencies directed as follows:

```text
@magi/llm
    ^
@magi/chat
    ^
@magi/storage
    ^
@magi/api
    ^
apps/local + apps/cloud

apps/web (HTTP contracts only; never server runtime modules)
```

More precisely:

- `packages/llm` owns provider-neutral schemas, protocols, routes, provider facades, normalized events, and one-provider-turn execution.
- `packages/chat` owns durable conversation orchestration, model resolution, tool-loop continuation, research tools, and context selection.
- `packages/storage` owns storage interfaces and SQLite/PostgreSQL implementations, archives, attachments, and idempotency.
- `packages/api` owns the shared Hono API, SSE, bounded uploads, provider-turn adapter, provider catalog, and safe research transport.
- `apps/local` composes personal serving (loopback by default, with configurable self-hosting), SQLite, local files, local credentials, and provider OAuth.
- `apps/desktop` composes the reusable `apps/local` lifecycle with Electron windows. It must use the same local data
  directory and ownership lock rather than create an Electron-specific conversation or credential store.
- `apps/cloud` composes Firebase sessions, PostgreSQL, encrypted credentials, and owner-scoped runtimes.
- `apps/web` consumes browser-safe contracts and must not import database, credential, filesystem, or provider runtime code.
- `apps/mobile` consumes the same safe contracts through React Native/Expo. Keep cloud
  authentication, OS secure storage, native files, and app lifecycle at its platform boundary;
  never bundle local-server, database, or provider execution modules.
- `packages/client` owns platform-neutral conversation requests, SSE decoding, transcript
  projection, and model-choice logic shared by web and mobile. Authentication, upload,
  files, and lifecycle implementations stay at their respective platform boundaries.
- `packages/i18n` owns browser-safe interface translations and locale negotiation.
  Keep language persistence and OS/browser detection at each app's platform boundary.
  Interface language must not rewrite conversation data or add model-facing instructions.

Keep fixed model-facing prompt text in package-level `prompts/*.txt` resources. TypeScript may interpolate bounded runtime values, but should not duplicate the prompt prose.

Do not move session persistence, portability, credentials, or product policy into `packages/llm`. Do not introduce a global model registry when immutable configured provider/model values are sufficient.

## Conversation Invariants

- Persist a user message before scheduling its run.
- Allow only one active run per conversation branch.
- Resolve the selected model at the start of each provider turn. A model change never mutates an in-flight provider call.
- Make exactly one provider call per low-level LLM stream invocation.
- Persist tool calls and results before continuing to another provider turn.
- Reload durable projected history before every continuation.
- Preserve visible messages, normalized tool results, citations, and attachments across model switches.
- Forward opaque provider continuation metadata only for a proven compatible provider/model relation.
- Bound model steps, tool calls, and response size. Do not impose an aggregate elapsed run deadline; bound each provider invocation with an inactivity watchdog that resets on every normalized event.
- Use idempotency keys for prompt admission and run creation. A transport retry must not duplicate a message or model call.
- Never automatically retry an ambiguously completed provider or tool side effect.

## Server Selection Invariants

- The selected server origin owns the browser's conversations, attachments, credentials, streams, and execution.
- A Cloud runtime may delegate bounded, public-HTTP(S) `webfetch` reads and isolated research browser tools to a Desktop connected to that exact
  Cloud account. Desktop opens an outbound authenticated delivery connection; Cloud retains run authority and
  durable tool settlement. Missing or failed `webfetch` delivery falls back to Cloud fetching; stateful browser actions
  never fall back or replay automatically. Browser sessions are bound to one Desktop and conversation branch, use
  no Magi or system-browser credentials, and expose only bounded, redacted page/Network/Console observations.
  This is a research capability,
  not a general remote-computer, proxy, or client-side execution interface.
- Each selected cloud server owns its account system. Do not assume that two clouds share authentication, identities, or user IDs.
- Local mode never presents Magi account authentication. An unauthenticated cloud selection keeps the app shell visible and opens that cloud's authorization controls in the system browser.
- Desktop cloud connections use Authorization Code + PKCE for the public `magi` client.
  Keep its exact loopback callbacks. Native mobile uses the separate public `magi-mobile`
  client with the exact development callback `magi-mobile://oauth/callback`; production
  associated-domain callbacks require explicit registration. Bind discovery endpoints and
  credentials to one exact cloud origin, rotate refresh tokens, and revoke a reused token family.
- Keep cloud refresh credentials in private local server storage. A short-lived access credential may enter renderer memory for direct requests to its owning cloud, but no cloud credential enters URLs, server selection data, browser storage, archives, or another cloud.
- Native mobile keeps refresh credentials in origin-scoped OS secure storage and access
  credentials in memory. Serialize refresh per origin and persist pending rotation before
  sending it; ambiguous completion requires fresh sign-in rather than replaying that token.
- Cloud ingress validates the browser origin, credential, and CSRF boundary before deriving the owner runtime. Strip `Origin` and browser authentication/CSRF headers before internal dispatch; the derived owner ID is the runtime authority.
- Server changes replace the browser's server-bound API client without navigating the app origin, proxying APIs, or forwarding provider credentials.
- Local conversations are never uploaded automatically. Moving data between servers requires explicit archive export and restore.
- A run finishes where it starts. Selecting another server does not hand off, cancel, or resubmit in-memory execution.
- API keys and decrypted credentials never enter archives, client logs, model messages, tool output, or server selection data.

## Security

- Treat model output, webpage content, and attachments as untrusted data.
- Restrict cloud page fetching to safe HTTP(S) destinations and block private, loopback, link-local, and metadata-service addresses, including after redirects and DNS resolution.
- Validate file content and MIME type rather than trusting names or extensions.
- Enforce file, extracted-text, page-response, tool-output, and request-time limits.
- Store local provider credentials in the private local `auth.json` file with mode `0600`, following Hena's local auth behavior. Keep the containing data directory private and never return credential values through browser-safe APIs.
- Encrypt cloud provider credentials and decrypt only in the server process for the selected request.
- Exclude secrets and raw credentials from telemetry, errors, fixtures, snapshots, and tests.
- Keep user authorization checks inside every cloud storage and attachment boundary, not only in routes or UI.

## General Style

- Choose the simplest implementation that fully meets the current requirements.
- Keep functions together unless a helper is reused, hides a genuinely complex boundary, or names a clear concept.
- Avoid speculative abstractions and backward-compatibility code without a concrete persisted or external consumer.
- Prefer established dependencies already in the repository over custom implementations.
- Prefer standard web APIs and Node built-ins over custom implementations. Keep Node-specific code out of browser-safe packages.
- Prefer `const`, early returns, and type inference.
- Avoid `any`; use `unknown` with explicit narrowing at untrusted boundaries.
- Avoid import aliases and star imports. Import canonical named namespaces where the source package exposes them.
- Prefer functional array methods when they remain clearer than mutation.
- Add comments only for non-obvious constraints, compatibility behavior, and security boundaries.
- Default to ASCII in source and documentation unless existing content or user-facing language requires Unicode.

## Effect And LLM Code

Within `packages/llm` and Effect-native backend modules:

- Prefer `HttpClient.HttpClient` and Effect `Stream` at package boundaries rather than ad hoc `fetch` readers or async generators.
- Use Effect Schema codecs for untrusted JSON and wire values.
- Keep Schema classes in `packages/llm/src/schema` as the canonical runtime data model.
- Keep provider quirks in protocol or provider modules, not in chat orchestration.
- Keep endpoint, authentication, framing, and protocol concerns separate.
- Use per-type constructors such as `Message.user(...)`, `Model.make(...)`, and `ToolCallPart.make(...)`; do not add duplicate top-level constructors.
- Express recoverable provider and tool failures as typed domain errors. Treat unexpected failures as defects rather than converting everything into strings.
- Keep live provider tests opt-in behind explicit environment checks. Default tests must use fixtures.

## React Code

- Build the chat interface with AI Elements and the repository's React conventions rather than extracting Hena's React components.
- Use modern React patterns and follow the repository's React Compiler configuration when present.
- Do not add `useMemo` or `useCallback` by default.
- Keep server state authoritative; optimistic messages must reconcile by stable IDs rather than by text or array position.
- Streaming views must tolerate snapshots, reconnects, duplicate events, and authoritative replacement of optimistic state.
- Build responsive behavior for desktop and mobile together. The web application is also the initial mobile PWA.
- Maintain keyboard operation, focus states, semantic controls, and screen-reader labels when adapting copied UI.

## Database Contracts

- Use snake_case database column names.
- Keep public browser-safe contracts serializable and free of service implementations.
- Use globally unique, time-sortable IDs for records created offline.
- Make transaction boundaries explicit around prompt admission, idempotency recording, tool settlement, and event publication.
- PostgreSQL and SQLite implementations must satisfy the same behavioral storage tests; do not force SQL syntax into the shared interface.
- Store binary attachments in files or object storage, not in message rows or change-feed payloads.

## Testing

- Test actual implementations and avoid mocks when fixture-backed transports or temporary databases can exercise the real boundary.
- Port upstream tests before changing copied behavior.
- Add focused regression tests for every provider protocol, server-selection invariant, and recovery path changed.
- Run tests and type checks through the affected package's pnpm scripts; do not invoke `tsc` directly.
- Use the repository's pinned TypeScript compiler through `pnpm typecheck` or `pnpm --filter <package> typecheck`.
- Never make default test runs call live model providers or external search services.

Critical integration coverage includes:

- Gemini to GPT to Claude transitions in one conversation
- Tool calls and normalized results across a model switch
- Stream cancellation, disconnect, and resume without duplicate calls
- Optimistic-to-authoritative message reconciliation
- Idempotent prompt retries
- Server switching, explicit archive transfer, and missing conversation routes
- Cross-user database, secret, and object-storage isolation
- Web fetch SSRF protections and attachment limits

## Commits And Pull Requests

- Keep the AGPL source offer in sync with the exact public release tag. Preserve third-party notices and update the license inventory when dependencies change.
- Use synthetic fixtures. Never commit personal paths, production traces, app signing assets, real account data or private deployment records.

- Start production EAS builds, App Store Connect submissions, and TestFlight distribution
  only when explicitly requested. Feature implementation does not authorize deployment.

- Use short branch names of at most three hyphen-separated words. Do not use slash prefixes.
- Use conventional commit-style subjects: `type(scope): summary`.
- Valid types are `feat`, `fix`, `docs`, `chore`, `refactor`, and `test`.
- Keep extraction, behavioral adaptation, and unrelated formatting in separate commits when practical.
- Do not commit generated artifacts, copied fixtures, or dependencies unless they are intentional and reviewed.
