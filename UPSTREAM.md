# Hena Upstream Record

This record covers the extracted `@magi/llm` implementation, adapted storage
idempotency and local provider-auth helpers, and their ported tests. Paths are relative to the relevant repository root. Hashes are SHA-256
of the actual current Hena source files, not of `HEAD` versions. Build output,
`node_modules`, `.turbo`, and other generated files are not part of the
destination inventory.

## Source Snapshot

- Extraction review date: 2026-09-09
- Source repository: Hena workspace (independent checkout)
- Remote (`origin`): `https://github.com/hena-agent/workspace.git`
- Branch: `managed-chat-ui`
- Exact `HEAD`: `3e67bb92872fc14519bbe8402a1df15860247671`
- Worktree state: dirty; 977 paths reported by `git status --porcelain --untracked-files=all` at extraction review time. The selected extraction closure has one modified tracked file and no selected untracked files.
- Selected dirty source file: `packages/llm/src/protocols/openai-responses.ts` (`M`)
- All other source files listed below: clean at review time.
- No recorded HTTP fixtures were copied.

The source file state and hashes above describe the selected Hena files as they
exist now. In particular, the dirty OpenAI Responses source contains both the
generic instructions fix and an unrelated coding-specific Codex route. Magi
retains the generic fix and excludes that route implementation; the separately
reviewed clean OpenAI auth plugin now configures the same Codex HTTP endpoint for
ChatGPT OAuth without importing coding-agent tools or WebSocket session machinery.

## Adaptations

- Context accounting was reviewed on 2026-10-15 against Hena `HEAD` `abaca66726e6f22aa30d4ee94d68d284185405e4` (`https://github.com/hena-agent/workspace.git`). The worktree had one unrelated untracked specification; all three selected sources were clean. Reference inputs: `packages/core/src/plugin/models-dev.ts` (SHA-256 `00e548dea98167d905253a0e714f43f95cd3c7286d7500e7841afcd5506c11e1`) for Magi's provider catalog, `packages/hena/src/session/overflow.ts` (`153a9512ef67c5c2991dddc80c00a0b3f168675a711091382bbc86090ade0879`) for separate input/context admission budgets, and `packages/app/src/components/session/session-context-metrics.ts` (`e28ce935df21626a7957ea58f7f5b8d866f638f3099d1081d91c186f354a70c6`) for `apps/web/src/conversation-usage.ts`. No Hena implementation or tests were copied. Magi retains its own conservative server admission estimate and uses its inclusive normalized usage contracts to avoid counting cache and reasoning twice.

- The 2026-10-06 media delivery change extends the already-extracted canonical `MediaPart` schema with a typed file source. Magi-owned API preparation uploads video and large combined Gemini image inputs through Google Files, while the adapted Gemini protocol validates and lowers scoped file references and shared lowering rejects those references for other protocols. Source hashes retain the original extraction provenance; no additional Hena implementation was copied for video delivery.

- Clipboard attachments were reviewed on 2026-10-06 against Hena `HEAD` `abaca66726e6f22aa30d4ee94d68d284185405e4`, repository `https://github.com/hena-agent/workspace.git`. The worktree had one unrelated untracked specification, `specs/v2/agent-skill-authoring.md`; both reviewed sources were clean. `packages/app-v3/src/features/session/composer/composer.tsx` (SHA-256 `e9e817d1e86d9a9c549fd8fb939ff81106aa2402e4e71ab2234ef2ed423c1ae8`) and `composer.test.tsx` (SHA-256 `8cedae8e8ccd62008e92c143a56986466e73f2445f0c5c0496a6a6fdc2f07505`) are Reference inputs for `apps/web/src/attachments.ts`, `app.tsx`, `attachments.test.ts`, and `apps/local/e2e/local.spec.ts`. Magi independently implements one validation path for picker/drop/paste, native mixed-text insertion, model/protocol capability checks, revocable previews, and server-owned limits. No Hena source, component, test, or recorded fixture was copied. The black-frame video fixture was generated locally with FFmpeg.

- Research implementation reviewed on 2026-09-11 against Hena `HEAD` `16c88e55d4e00ab4adff74b286b4b2385280cdbd`; the Hena worktree was dirty overall, while the selected research files were clean. `websearch.ts` and `webfetch.ts` were Adapt/Reference inputs for Magi-owned transport and normalized contracts. The implementation was reviewed again on 2026-09-16 against clean selected files at Hena `HEAD` `abaca66726e6f22aa30d4ee94d68d284185405e4` on branch `develop`; the Hena worktree had two unrelated dirty paths. Magi now adapts Hena's local anonymous Exa/Parallel MCP selection, bounded direct/SSE parsing, browser request headers, exact Cloudflare challenge retry, tools-disabled final synthesis, and parallel settlement of independent tools. Magi retains header-only Exa credentials, provider-neutral durable results, bounded execution, and cloud-only DNS-pinned SSRF enforcement. Hena's Effect location and coding-agent permission framework remain Reference only. No Hena tests or fixtures were copied because Magi tests its independently authored storage, transport, runner, and UI boundaries.

- Research delegation and `webfetch` prompts were reviewed again on 2026-09-15 against clean Hena `HEAD` `abaca66726e6f22aa30d4ee94d68d284185405e4` on branch `develop`. Magi adapts Hena's general `task` concept into one fixed, foreground, web-only research child with durable branch/run admission, inherited model selection, cancellation propagation, bounded execution, archive relationships, and no background, coding, permission, workspace, or dynamic-agent behavior. Hena's configurable agent catalog was Reference only. No Hena tests or fixtures were copied or adapted for this work; Magi's tests exercise its independently authored storage, runner, HTTP, and UI boundaries.

- Pause/resume, execution-status, reasoning and tool activity presentation, and title generation were reviewed on 2026-09-17 against Hena `HEAD` `abaca66726e6f22aa30d4ee94d68d284185405e4` on branch `develop`. The Hena worktree had one unrelated untracked file, `specs/v2/agent-skill-authoring.md`; every selected file below was clean. Magi adapts the separate title-call concept and fixed title prompt into a durable, account-scoped title job with manual-rename ownership. Hena's process-local coordination, interrupted tool settlement, retry status, compact title/subtitle/metadata tool rows, muted reasoning summaries, and sidebar activity are Reference inputs only. Magi independently implements database-backed checkpoints, generation fencing, explicit safe-boundary Pause/Continue, server-restart recovery, React UI, grouped provider-neutral reasoning, and research-specific evidence details. No Hena tests, UI components, coding-session behavior, or background subagent machinery were copied.

- Research-agent navigation was reviewed on 2026-09-17 against the same Hena commit and against OpenCode `HEAD` `62e4641235d7847dadc60da37cca8a023dd54fc1` on branch `dev`. Hena had the unrelated untracked specification above; OpenCode had an unrelated untracked `.playwright-mcp/` directory. Every selected source file was clean. Magi references the native-link task card, child-session route, parent breadcrumb, and read-only child composer behavior, while retaining its fixed web-only research profile and same-conversation branch/SSE model. No UI implementation was copied.

- The 2026-09-10 diagnostics review referenced Hena `packages/llm/src/route/executor.ts`,
  `packages/llm/src/route/transport/http.ts`, and `packages/llm/test/executor.test.ts`
  at `d9c48f912f11d725bf8d44992f751a4e5da6ed36` in the dirty Hena worktree.
  No new Hena files or recorded HTTP fixtures were copied. Magi's existing
  extracted executor was adapted with bounded error-body collection and a scoped
  observer. `packages/llm/src/route/diagnostics.ts`, its new tests, the build-identity
  regression, and the server's private rotating sink are Magi-owned implementations.
  Hena error-context redaction was a reference, not a successful req/res file logger.

- Hena `@hena` package names and imports were removed or renamed for Magi's local package boundaries.
- Hena schema contracts from `packages/schema/src/llm.ts` were moved into Magi's local `packages/llm/src/schema/messages.ts`; `ToolFileContent` retains omit-undefined encoding behavior.
- Bun tests were ported to Vitest and Node-compatible APIs.
- Broad Hena barrels were narrowed to the Magi-supported closure.
- Bedrock and Copilot remain outside the current extraction. Azure, Cloudflare, OpenRouter, xAI, and generic OpenAI-compatible provider facades are now included with their focused tests.
- The Bedrock-only cache route ID and its endpoint test example were removed.
- The dirty OpenAI Responses file's generic `instructions !== undefined` fix was retained; its dirty coding-specific Codex protocol/route was not copied.
- Provider-hosted web search and page reading remain supported, while hosted shell, code execution, computer control, general MCP, file search, and image generation events are excluded from Magi's protocol surface.
- Hena's canonical request serialization and idempotency behavior were adapted to Node.js `crypto` and Magi's SQLite prompt-admission transaction. Bun-specific database APIs, generic collection storage, and server-v3 change batching were not copied.
- Hena's local credential behavior was adapted into a Node.js `auth.json` store and narrow Magi HTTP routes. The native provider slices accept API credentials for OpenAI, Anthropic, Google, Azure, Cloudflare AI Gateway, Cloudflare Workers AI, OpenRouter, xAI, generic OpenAI-compatible endpoints, and selected compatible families. OpenAI additionally supports Hena's browser and headless ChatGPT OAuth methods, durable refresh tokens, refresh deduplication, Codex bearer/account headers, OAuth model eligibility, and the opaque conversation `session-id`. Magi uses its local data path, resolves credentials and eligibility at each provider turn, and returns redacted status rather than Hena's secret-bearing provider objects.

## Source-to-Destination Mapping

`Copy` means the implementation was preserved apart from package/import and
boundary naming changes. `Adapt` means the implementation or test was changed
for an intentional Magi boundary or product decision. Every extracted TypeScript
file in `packages/llm/src` and `packages/llm/test` is listed; the
Magi-owned additions are identified in Adaptations above. No build artifact
is represented.

### Implementation

| Classification | Hena source -> Magi destination                                                                                        | Source SHA-256                                                     | Source state |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/llm/src/cache-policy.ts` -> `packages/llm/src/cache-policy.ts`                                               | `ad5d88575b9d5bff6f2896c9737e241b8c9e4caa39761c69947d5ee9acb7eaa7` | clean        |
| Adapt          | `packages/llm/src/index.ts` -> `packages/llm/src/index.ts`                                                             | `b2b0eefea32ad99361cbbee31d38d0fbd9ab5cc0ebbbbd78bf4d48dd93ea4f5a` | clean        |
| Copy           | `packages/llm/src/llm.ts` -> `packages/llm/src/llm.ts`                                                                 | `974e8bbab37e712bc58df24f76db9f3d66faf00929ad0782d3ca16db4451c2a7` | clean        |
| Adapt          | `packages/llm/src/protocols/anthropic-messages.ts` -> `packages/llm/src/protocols/anthropic-messages.ts`               | `7f9480cf92848569c0825726490582e1d627810fa46a58c3c474828cc65d0dd6` | clean        |
| Adapt          | `packages/llm/src/protocols/gemini.ts` -> `packages/llm/src/protocols/gemini.ts`                                       | `0ada1f355f7aee0e7cf684aaf362b638cf1d9a5847b38f627461885dc45d7692` | clean        |
| Adapt          | `packages/llm/src/protocols/index.ts` -> `packages/llm/src/protocols/index.ts`                                         | `3fa14b40e7267c675761f00bcb6c821b28baa04336fa068a244bb0134623b8e2` | clean        |
| Copy           | `packages/llm/src/protocols/openai-chat.ts` -> `packages/llm/src/protocols/openai-chat.ts`                             | `dd086d7ae33596a876256507dede7f5b9705aafb7cd4502155e9209bfdcc9148` | clean        |
| Copy           | `packages/llm/src/protocols/openai-compatible-chat.ts` -> `packages/llm/src/protocols/openai-compatible-chat.ts`       | `b2c679ad7ee0d55a29dda1058e7541a745eae1e4024832fd98c6fee195415803` | clean        |
| Adapt          | `packages/llm/src/protocols/openai-responses.ts` -> `packages/llm/src/protocols/openai-responses.ts`                   | `59234426218564e676ab8c35e593a821779462059317340c873afd94ee90de0c` | modified     |
| Adapt          | `packages/llm/src/protocols/shared.ts` -> `packages/llm/src/protocols/shared.ts`                                       | `54174763abc26da4537ff88a111023f0bf10166e6bda79f3cf9213843d31a712` | clean        |
| Copy           | `packages/llm/src/protocols/utils/cache.ts` -> `packages/llm/src/protocols/utils/cache.ts`                             | `973a78b6ba310a5843a03ea5b4168739c455295f88e6ea0740e859a156576790` | clean        |
| Copy           | `packages/llm/src/protocols/utils/gemini-tool-schema.ts` -> `packages/llm/src/protocols/utils/gemini-tool-schema.ts`   | `ef128d8eb66642b9961803c324fb459027b5585c944eae910e499c34a21c5622` | clean        |
| Copy           | `packages/llm/src/protocols/utils/lifecycle.ts` -> `packages/llm/src/protocols/utils/lifecycle.ts`                     | `14fa0bc933ff3a0010e45484287c0cbf8abf1bf4bc3b47e88b8eeef071cab519` | clean        |
| Adapt          | `packages/llm/src/protocols/utils/openai-options.ts` -> `packages/llm/src/protocols/utils/openai-options.ts`           | `dafb4c08cf29d903e0538faa5de23a477ea8a09733f371c9fc882e82868f91e6` | clean        |
| Copy           | `packages/llm/src/protocols/utils/tool-schema.ts` -> `packages/llm/src/protocols/utils/tool-schema.ts`                 | `3d5a9e8ce244f136af515762c2c48785fe47e8a176290ae15dbe5aeca5ffaafb` | clean        |
| Copy           | `packages/llm/src/protocols/utils/tool-stream.ts` -> `packages/llm/src/protocols/utils/tool-stream.ts`                 | `3ee65a54572840bb59ff46e306a6dd36fae962b4966889ab265521f69c4a9e25` | clean        |
| Copy           | `packages/llm/src/provider-error.ts` -> `packages/llm/src/provider-error.ts`                                           | `652a9bbfa3fa2f5d1699e4ff20dc3361e7f8d2df1e1bf6dc3d2bbe99601494a8` | clean        |
| Adapt          | `packages/llm/src/provider.ts` -> `packages/llm/src/provider.ts`                                                       | `1d1e1e1e18c96d9071d822e8671a85078951c986328d6f05591a0e7d1d80379b` | clean        |
| Copy           | `packages/llm/src/providers/anthropic.ts` -> `packages/llm/src/providers/anthropic.ts`                                 | `fc1ebda9167541ce18cce0160910ab08ec68a166b9c19ad9f62649678e214bf9` | clean        |
| Copy           | `packages/llm/src/providers/azure.ts` -> `packages/llm/src/providers/azure.ts`                                         | `8bf8f96445a42749ad8a856710ad27403afa186f644e554b7b7dc3fb4cae4961` | clean        |
| Copy           | `packages/llm/src/providers/cloudflare.ts` -> `packages/llm/src/providers/cloudflare.ts`                               | `b616e983cac05b2a3d2480a4b1450ecc0a04ed03fe76c0434e6bb7bd89131ae6` | clean        |
| Copy           | `packages/llm/src/providers/google.ts` -> `packages/llm/src/providers/google.ts`                                       | `58996462f9808e775367ec1cabe4158ba42650f4d6ca089ea8b1d7710ee4dc80` | clean        |
| Adapt          | `packages/llm/src/providers/index.ts` -> `packages/llm/src/providers/index.ts`                                         | `767d5a1b52053397e15eec2e548b5b0daef0603da6dc6c3cc0e2e70cf89421b5` | clean        |
| Copy           | `packages/llm/src/providers/openai-options.ts` -> `packages/llm/src/providers/openai-options.ts`                       | `eeeeb49294c9e7cbaf235df28eac0d57ce410a86f79ce273522b2d42f8c7094e` | clean        |
| Copy           | `packages/llm/src/providers/openai-compatible-profile.ts` -> `packages/llm/src/providers/openai-compatible-profile.ts` | `7c4f115fb3286d0684e6ed33df34695a36d0c78ee270465bc4743612c7410c1d` | clean        |
| Copy           | `packages/llm/src/providers/openai-compatible.ts` -> `packages/llm/src/providers/openai-compatible.ts`                 | `03a8b0a113bcf3eac0e27b1409280773e295c9eabb34351e17e10e702edc5022` | clean        |
| Copy           | `packages/llm/src/providers/openai.ts` -> `packages/llm/src/providers/openai.ts`                                       | `ed9056796038052bf3ae53e98071c2cdb3d3bba6a73f877c27561d5e8d297882` | clean        |
| Copy           | `packages/llm/src/providers/openrouter.ts` -> `packages/llm/src/providers/openrouter.ts`                               | `d036cfd496e0b4bac1beeb082f8ca41fa79e5c7d6627381f45824039c4b0989`  | clean        |
| Copy           | `packages/llm/src/providers/xai.ts` -> `packages/llm/src/providers/xai.ts`                                             | `5b4fe747f497d7008b1daaa442458d96af020964531d87f0c33849acfb650b41` | clean        |
| Copy           | `packages/llm/src/route/auth-options.ts` -> `packages/llm/src/route/auth-options.ts`                                   | `623b152e96a7833de5c5ddf0b297461de2ad8990b6aa5e082c4b5376b05522d6` | clean        |
| Copy           | `packages/llm/src/route/auth.ts` -> `packages/llm/src/route/auth.ts`                                                   | `f03c1a8f83737417e928bf18d77ffd97e09708c76bd56e4c4d0497b36bb5f65c` | clean        |
| Copy           | `packages/llm/src/route/client.ts` -> `packages/llm/src/route/client.ts`                                               | `8f4a101483f513e189f3472075dd968469fff7d6fea81d259033cc9bed5e7f7b` | clean        |
| Adapt          | `packages/llm/src/route/endpoint.ts` -> `packages/llm/src/route/endpoint.ts`                                           | `8fd5a184bfea58fed703178ff5d735fbe1cf909925b04c7fea2f41ee53b90229` | clean        |
| Adapt          | `packages/llm/src/route/executor.ts` -> `packages/llm/src/route/executor.ts`                                           | `a267dce122101798f41efbb79b06a66d5f33dd485b75c2eb26f3a7658245262d` | clean        |
| Copy           | `packages/llm/src/route/framing.ts` -> `packages/llm/src/route/framing.ts`                                             | `a8ce133f5f216edf028ef8f7613eb3dfda5a1d9217c166350df9d73a88a151d9` | clean        |
| Adapt          | `packages/llm/src/route/index.ts` -> `packages/llm/src/route/index.ts`                                                 | `ffe5b726c5188cda1655ab4bad7b1dc185d2df791681173bd438d0adc1f95b46` | clean        |
| Copy           | `packages/llm/src/route/protocol.ts` -> `packages/llm/src/route/protocol.ts`                                           | `129570139773ab102329e7208ec8ba513e727a07b4e30d265f1f95a1d21f41ad` | clean        |
| Adapt          | `packages/llm/src/route/transport/http.ts` -> `packages/llm/src/route/transport/http.ts`                               | `7f956da303ff5d0532498901845ee0e64a26fa78dd25697b229d3855c9483dd7` | clean        |
| Copy           | `packages/llm/src/route/transport/index.ts` -> `packages/llm/src/route/transport/index.ts`                             | `037451e37c0cf36a5be4b030370c9a3e749c98cf9f5b3e43f34ffc491c4e75b4` | clean        |
| Copy           | `packages/llm/src/route/transport/websocket.ts` -> `packages/llm/src/route/transport/websocket.ts`                     | `879d59d8956d23c18c4372409893a611b37c054aea476003f6b578d29a1c9203` | clean        |
| Adapt          | `packages/llm/src/schema/errors.ts` -> `packages/llm/src/schema/errors.ts`                                             | `a1b34b20c32343aeece5d0da5e93896f7b1102b7a2cf4e1b65609d982ba5b159` | clean        |
| Adapt          | `packages/llm/src/schema/events.ts` -> `packages/llm/src/schema/events.ts`                                             | `949dc10a3c62b1ad633c1ef784ce3d5c7587b58950215170cd6db87815a13e41` | clean        |
| Adapt          | `packages/llm/src/schema/ids.ts` -> `packages/llm/src/schema/ids.ts`                                                   | `bbb2600d211419729fea42c1e9a8f18df7c93d3531ade1d4f40757f99737d0f6` | clean        |
| Adapt          | `packages/llm/src/schema/index.ts` -> `packages/llm/src/schema/index.ts`                                               | `3bf793fbcabafcfb2ebe9a8487dd4652bdf5ef653bb56b33d85c2ad027208ba8` | clean        |
| Adapt          | `packages/llm/src/schema/messages.ts` -> `packages/llm/src/schema/messages.ts`                                         | `8710197a68ec9e5c124f2139ecf7048a0813bb8e19ad596a5a772577b1d31089` | clean        |
| Adapt          | `packages/schema/src/llm.ts` -> `packages/llm/src/schema/messages.ts`                                                  | `2fe451dc9d1c854d6aeaa64a61a25df3d1c4886de36ac3217a04f99a8d14a527` | clean        |
| Adapt          | `packages/llm/src/schema/options.ts` -> `packages/llm/src/schema/options.ts`                                           | `9ec1576ea68eeba00a85586a7671e3f49003a77af36032d6a3137f317a8103e0` | clean        |
| Copy           | `packages/llm/src/tool-runtime.ts` -> `packages/llm/src/tool-runtime.ts`                                               | `da324a868e54e4f884ca4255ea8d8e34ee080d05daef0afbf11aebe3bdc18e1f` | clean        |
| Copy           | `packages/llm/src/tool.ts` -> `packages/llm/src/tool.ts`                                                               | `5a15723f7efb2d01c49fff1fd510cd72ece0c7544a89b37622f4c6c151ff5103` | clean        |
| Copy           | `packages/llm/src/utils/record.ts` -> `packages/llm/src/utils/record.ts`                                               | `d231e3f27c46bea0337dfaca41704d3729cd12b31f19c3afa0fb8112ec203a30` | clean        |

### Storage Adaptations

| Classification | Hena source -> Magi destination                                                          | Source SHA-256                                                     | Source state |
| -------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/schema/src/sync.ts` (`canonicalJson`) -> `packages/storage/src/fingerprint.ts` | `fd36cf98d20a125bfa1509cd2cac2e27746a2bb168ebfdb5cbef61e439b0c855` | clean        |
| Adapt          | `packages/server-v3/src/storage/fingerprint.ts` -> `packages/storage/src/fingerprint.ts` | `748199bbf3cf40c25d322cd5f8ab15dbfbb7ea965cca8d7c7a03f231252eea52` | clean        |
| Adapt          | `packages/server-v3/src/storage/idempotency.ts` -> `packages/storage/src/sqlite.ts`      | `a72e3112e096ab65480407a56a1917f9435bdcdea438e116db095ddabed322a2` | clean        |

### Local Provider Authentication

Reviewed on 2026-09-10 against source `HEAD` `3e67bb92872fc14519bbe8402a1df15860247671` on branch `managed-chat-ui`. The Hena worktree was dirty, but all selected files below were clean. Well-known remote credentials and secret-bearing public provider objects were excluded.

| Classification | Hena source -> Magi destination                                                                             | Source SHA-256                                                     | Source state |
| -------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/hena/src/auth/index.ts` -> `packages/api/src/provider-auth.ts`, `apps/local/src/provider-auth.ts` | `31528279184f75f6e7b716a10dd80c543daffb73279df611746ae21ecaac9562` | clean        |
| Adapt          | `packages/hena/src/server/routes/instance/httpapi/groups/control.ts` -> `packages/api/src/app.ts`           | `db0cce32967e6f29cee63e62cd61c9a1577275d9c42249d5ece6d56daf7897d8` | clean        |
| Adapt          | `packages/hena/src/server/routes/instance/httpapi/handlers/control.ts` -> `packages/api/src/app.ts`         | `6241964530fec4a8b8c08b0723b5f2ce5b3d5c01282c890ae742e01adeaf0765` | clean        |

### Research Reference Inventory

| Classification | Hena source -> Magi destination                                                                                                    | Source SHA-256                                                     | Source state |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/core/src/tool/websearch.ts` -> `packages/chat/src/research.ts`, `packages/api/src/research.ts`                           | `e6023811019ffcf5fab6b33304aae4e31925119126c98b3902cfa190c088a0b9` | clean        |
| Adapt          | `packages/core/src/tool/webfetch.ts` -> `packages/chat/src/research.ts`, `packages/api/src/research.ts`                            | `dc2e5afb0ebe414278e0871a0fa291ef35f4d3f1ec902d9c60a21839b4ccf0d7` | clean        |
| Reference      | `packages/core/src/tool/http-body.ts` -> `packages/api/src/research.ts`                                                            | `75dcace4c1dc93d0df508d1b021078ad0ce6c60143ff6cd70368aae341a38978` | clean        |
| Adapt          | `packages/hena/src/tool/webfetch.txt` -> `packages/chat/prompts/webfetch.txt`                                                      | `0da3ec7c3f6bc4770650531c522dacb2042d66a4c2bf09368e43ce4a72f3b7dc` | clean        |
| Adapt          | `packages/hena/src/tool/websearch.txt` -> `packages/chat/prompts/search-web.txt`                                                   | `f31c862691e3bb9a90e81766f376b24d69ae7f408eaa9f3bb5507dc75a00e692` | clean        |
| Adapt          | `packages/hena/src/tool/task.ts` -> `packages/chat/src/research.ts`, `apps/local/src/server.ts`, `apps/cloud/src/cloud-runtime.ts` | `84b41174076660419631b0ce22683e49aade198f83ee8d8580da1e27c0c01488` | clean        |
| Adapt          | `packages/hena/src/tool/task.txt` -> `packages/chat/prompts/task-research.txt`                                                     | `220dcf4ad2582dbdaf2b0bbc8b7f5fa78172b1337539ac1c8912f45f2b9e5d46` | clean        |
| Reference      | `packages/hena/src/agent/agent.ts` -> `packages/chat/src/research.ts`                                                              | `f12151a68856a0c2c482beec7b850d095ec0ac3a072a2f631352f820fbf8f400` | clean        |
| Adapt          | `packages/core/src/session/runner/max-steps.ts` -> `packages/chat/prompts/final-synthesis.txt`, `packages/chat/src/runner.ts`      | `02393226c3446c7df0ef22af4ab231cacb4653d70e295f4c59089e109131b4e8` | clean        |
| Adapt          | `packages/core/src/session/runner/llm.ts` -> `packages/chat/src/runner.ts`                                                         | `4e1416f63c8a65cdd04a41e0a5cf3af61dccaa4beb57b752ca78c80c0565b2dc` | clean        |
| Reference      | `packages/hena/src/session/processor.ts` -> `packages/chat/src/runner.ts`                                                          | `b2f61161eea28dc641c150637d8bd784935e6c2161eedb76fa8ae61f0aae3334` | clean        |

Research tests reviewed but not copied: `packages/core/test/tool-webfetch.test.ts`
(`d1322de19e659166a26cda863d5f48186a73f4c8997d5acbe5925239cd365dbf`),
`packages/core/test/tool-websearch.test.ts`
(`03042aaf93f77305d63a7da055ea4e7e5e23e320d6b4a15f88fd772bed514a40`),
`packages/hena/test/tool/webfetch.test.ts`
(`3c886b85c251d58e85bb3081006d37ca90312b8ab2e451a5632d9384badb62a1`),
`packages/hena/test/tool/websearch.test.ts`
(`f6ce27bce703636ce10abb63b3d9812e9130e6dee5953aae61b67798ee25f2b2`), and
`packages/hena/test/tool/task.test.ts`
(`22bb82f18763a55cc8f5800ffce3ba7065dc9753e86e0b489175604cd6d31f60`).

### Research Agent UI Reference Inventory

| Classification | Hena source -> Magi destination                                                                                            | Source SHA-256                                                     | Source state |
| -------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| Reference      | `packages/session-ui/src/components/message-part.tsx` -> `apps/web/src/app.tsx`                                            | `c90a0050530ff0d094061191c3d5f6227a59abc8d539e8dfe18734365ea5516e` | clean        |
| Reference      | `packages/session-ui/src/components/basic-tool.tsx` -> `apps/web/src/app.tsx`                                              | `0bf11689c9225093f28d980af77bddc17a42b44b88b03da52011b0430c09bd1b` | clean        |
| Reference      | `packages/session-ui/src/components/basic-tool.css` -> `apps/web/src/styles.css`                                           | `798f91d4177d71f942b141aa8d6a1170722ad3be1e77e29cde51b2d86b39df7d` | clean        |
| Reference      | `packages/app/src/pages/session/timeline/message-timeline.tsx` -> `apps/web/src/app.tsx`                                   | `da24b92ea301839a26adf405629da56404bb1a7f0569ccddb8e620ee726da23e` | clean        |
| Reference      | `packages/app/src/pages/session/composer/session-composer-region.tsx` -> `apps/web/src/app.tsx`, `apps/web/src/styles.css` | `85d871ac8d64e0a586afa613d66d3b822a298d8eb2f9ce62ffcef52d3f8658fc` | clean        |

The corresponding OpenCode files were Reference only at the commit above: `packages/session-ui/src/components/message-part.tsx` (`5d45e8692aeb3f78e75721e7ebdb07c98f25056c835e9c3201f68d9237f9121d`), `packages/session-ui/src/components/basic-tool.tsx` (`043f4acd052ed774494e428b1952260db504877209f910b92a45cde0ef2b6a21`), `packages/session-ui/src/components/basic-tool.css` (`798f91d4177d71f942b141aa8d6a1170722ad3be1e77e29cde51b2d86b39df7d`), `packages/app/src/pages/session/timeline/message-timeline.tsx` (`adf59256847588f0c2e59a0da21784d5317017ec0c3b1054bb4deaa273d15e86`), and `packages/app/src/pages/session/composer/session-composer-region.tsx` (`85d871ac8d64e0a586afa613d66d3b822a298d8eb2f9ce62ffcef52d3f8658fc`).

### Pause, Recovery, And Title Reference Inventory

Title behavior was re-reviewed on 2026-10-03 against Hena repository
the Hena workspace, `HEAD` `abaca66726e6f22aa30d4ee94d68d284185405e4`
on branch `develop`. The source worktree still has the unrelated untracked
`specs/v2/agent-skill-authoring.md`; all selected sources below are clean. Magi now
adapts Hena's full title prompt (ASCII operators replace its Unicode operators),
user-message preamble, omitted tool choice and output-token overrides, first-line
normalization, and empty-response behavior. The title projection and empty-response
retry cases from `packages/core/test/session-runner.test.ts` are adapted into Magi's
title tests using its own HTTP fixture and durable store. Magi retains durable job
ownership and explicit Retry/Continue scheduling rather than Hena's process-local
provider-loop retries. The Hena MIT notice remains in `THIRD_PARTY_NOTICES.md`.

| Classification | Hena source -> Magi destination                                                                                                                                                          | Source SHA-256                                                     | Source state |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/core/src/session/runner/title.ts` -> `packages/chat/src/title-generator.ts`                                                                                                    | `fcf3c50f28510359e399b3fc476899c117bd0ffefd796b4b9ef780478c1883d4` | clean        |
| Adapt          | `packages/hena/src/agent/prompt/title.txt` -> `packages/chat/prompts/title.txt`                                                                                                          | `e7a6848eba328f28c7e870874cf0591e4edbaf90d7602ad8fdfe90601c6e656f` | clean        |
| Adapt          | `packages/core/src/session/runner/title.ts` -> `packages/chat/prompts/title-request.txt`                                                                                                 | `fcf3c50f28510359e399b3fc476899c117bd0ffefd796b4b9ef780478c1883d4` | clean        |
| Adapt          | `packages/core/test/session-runner.test.ts` (title projection and empty-response retry cases) -> `packages/chat/test/title-generator.test.ts`, `apps/local/test/title-generator.test.ts` | `ec99154669e53983e778ea3532a2741f8456da490cb0e5bf3525c2b6d0dfae18` | clean        |
| Reference      | `packages/core/src/session/run-coordinator.ts` -> `packages/chat/src/runner.ts`                                                                                                          | `c26e2b3795b7334fa26ab670bf9d75f0fcef20cdaf89b092d0bbf000a1c8e64a` | clean        |
| Reference      | `packages/hena/src/session/run-state.ts` -> `packages/chat/src/runner.ts`, `packages/storage/src/sqlite.ts`, `packages/storage/src/postgres.ts`                                          | `a64bd96104e181f2d6e812790674666c691a487054984207ba2e7bdf97ef7304` | clean        |
| Reference      | `packages/core/src/session/runner/llm.ts` -> `packages/chat/src/runner.ts`                                                                                                               | `4e1416f63c8a65cdd04a41e0a5cf3af61dccaa4beb57b752ca78c80c0565b2dc` | clean        |
| Reference      | `packages/hena/src/session/retry.ts` -> `packages/chat/src/runner.ts`, `apps/web/src/app.tsx`                                                                                            | `5965e4fdf0374f9fe56237c7cdf4101db1900d408fa9a9a066ab31b0fd4ab7cb` | clean        |
| Reference      | `packages/session-ui/src/components/session-retry.tsx` -> `apps/web/src/app.tsx`                                                                                                         | `6e9ff3da3251489d4a10ef78a43f6455ee39637ee9e33e02140a7a1caac0c808` | clean        |
| Reference      | `packages/app/src/pages/layout/sidebar-items.tsx` -> `apps/web/src/app.tsx`, `apps/web/src/styles.css`                                                                                   | `207d0281ecdc01b1ce1a03a3abbb820c5fbe1109fd746872534bff67c56f359d` | clean        |
| Reference      | `packages/session-ui/src/components/session-turn.tsx` -> `apps/web/src/app.tsx`                                                                                                          | `3edc05acf3a430c9a8c6c31fe046eb96f876a76507da187b946249ea18225354` | clean        |
| Reference      | `packages/session-ui/src/components/session-turn.css` -> `apps/web/src/styles.css`                                                                                                       | `45e513f3ae05ed73c5a6a063870b4d7b26da248c34506129bb6e1ca7f6e02658` | clean        |
| Reference      | `packages/session-ui/src/components/message-part.tsx` -> `apps/web/src/response-content.tsx`                                                                                             | `c90a0050530ff0d094061191c3d5f6227a59abc8d539e8dfe18734365ea5516e` | clean        |
| Reference      | `packages/session-ui/src/components/message-part.css` -> `apps/web/src/styles.css`                                                                                                       | `65bee2b4f4a03f48f78f550ce59bd53d87a6bf4d3e51dbbfb2cabce82f481865` | clean        |
| Reference      | `packages/session-ui/src/v2/components/basic-tool-v2.tsx` -> `apps/web/src/app.tsx`                                                                                                      | `9fce384e7728d6762e216aef3454e5801b568567e84dcb4af46cdff29a9765b8` | clean        |
| Reference      | `packages/session-ui/src/v2/components/basic-tool-v2.css` -> `apps/web/src/styles.css`                                                                                                   | `b26411fa9b30b3d29489893f9f73f5b84459f8d57c9a3f11905b8cf5794bd6bf` | clean        |

### OpenAI ChatGPT Authentication

Reviewed on 2026-09-10 against the same dirty source snapshot. Every selected OpenAI authentication and UI source below was clean. Magi preserves PKCE/state generation, browser callback validation, device polling, token exchange and refresh, account-ID extraction, the registered `originator`, method labels, Codex HTTP authentication, OAuth model eligibility, and the conversation `session-id`. Hena's plugin host, coding-only session behavior, title hooks, cost rewriting, and WebSocket pool remain excluded. The model predicate is shared by browser projection, prompt admission, and provider-turn validation; API-key OpenAI models remain unfiltered.

| Classification | Hena source -> Magi destination                                                                                                                                                                                                                                                       | Source SHA-256                                                     | Source state |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/core/src/plugin/provider/openai.ts` -> `packages/api/src/openai-oauth.ts`, `packages/llm/src/providers/openai.ts`                                                                                                                                                           | `25917fd2a94582deb6fbfe948f6aba130ef9476fde4331772e597abf559297ff` | clean        |
| Adapt          | `packages/core/src/oauth/page.ts` -> `packages/api/src/oauth-page.ts`                                                                                                                                                                                                                 | `9151f08d26c1fba9b991280cf869e761a1e681bcba506533407f03c312540703` | clean        |
| Adapt          | `packages/hena/src/plugin/openai/codex.ts` -> `packages/api/src/openai-oauth.ts`, `packages/api/src/provider-auth.ts`, `apps/local/src/provider-auth.ts`, `packages/api/src/app.ts`, `apps/web/src/model-options.ts`, `packages/chat/src/contracts.ts`, `packages/chat/src/runner.ts` | `b3472377f88ca5b3d974221b7768f09809e831417e19f53f89a925aa613ffdb2` | clean        |
| Adapt          | `packages/schema/src/credential.ts` -> `packages/chat/src/contracts.ts`                                                                                                                                                                                                               | `141f051d45fbb49d08b72154d5ddc4d398b87f18b106b948e67fa05a72e4bef6` | clean        |
| Reference      | `packages/app/src/components/dialog-connect-provider.tsx` -> `apps/web/src/app.tsx`                                                                                                                                                                                                   | `be837f7746b3e32277bf63fc17820357f6389851ac9bd2b0845253a11e50e61f` | clean        |
| Reference      | `packages/app/src/components/dialog-connect-provider.stories.tsx` -> `apps/web/src/app.tsx`                                                                                                                                                                                           | `402f99bbd2b811c07c470e6cccb286adfc847761f7d7b778b0dff4eba95878bf` | clean        |

### Provider Catalog

Reviewed on 2026-09-10 against the same dirty source snapshot. The selected catalog source files and expanded native provider files were clean.

| Classification | Hena source -> Magi destination                                                | Source SHA-256                                                     | Source state |
| -------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/core/src/models-dev.ts` -> `packages/api/src/provider-catalog.ts`    | `9a7139620fd8f2252f129146146703c4819fade3912166c45241c7fcf4c42252` | clean        |
| Adapt          | `packages/schema/src/models-dev.ts` -> `packages/chat/src/provider-catalog.ts` | `fc63c12f2ae068ffb32a233cf554af7e942725e0dfa77236fe497b8dde76adbd` | clean        |
| Adapt          | `packages/schema/src/catalog.ts` -> `packages/chat/src/contracts.ts`           | `4dd398e781bd2bc9df86c02e7fcca429d16906c30cdea3d08a54842c220213eb` | clean        |

### Ported Tests

| Classification | Hena source -> Magi destination                                                                                                                                                                                                                                                      | Source SHA-256                                                     | Source state |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------ |
| Adapt          | `packages/llm/test/auth.test.ts` -> `packages/llm/test/auth.test.ts`                                                                                                                                                                                                                 | `8b127a58ede28e9da9449d157f04d468038bdb35a3474326fca8feadef650b61` | clean        |
| Adapt          | `packages/llm/test/cache-policy.test.ts` -> `packages/llm/test/cache-policy.test.ts`                                                                                                                                                                                                 | `c57142e969e1bc5edff2bfab01a9e6a22e9015069a532c86bb0edbf0896f0770` | clean        |
| Adapt          | `packages/llm/test/continuation-scenarios.ts` -> `packages/llm/test/continuation-scenarios.ts`                                                                                                                                                                                       | `d17a33fc467569c03bc9a7ae5d732394049921e098505bc68a72f99e6222d6bf` | clean        |
| Adapt          | `packages/llm/test/endpoint.test.ts` -> `packages/llm/test/endpoint.test.ts`                                                                                                                                                                                                         | `7add58e18010a3cc0fa75e6f10edbe5c35d19cde9c214833191aa057991d2338` | clean        |
| Adapt          | `packages/llm/test/executor.test.ts` -> `packages/llm/test/executor.test.ts`                                                                                                                                                                                                         | `bdfd2c5d775f7c4663ae4b146a759842f13b1f245e4619160e5128fd759b2e09` | clean        |
| Adapt          | `packages/llm/test/lib/effect.ts` -> `packages/llm/test/lib/effect.ts`                                                                                                                                                                                                               | `8b7be45b7fcb5ef229e313e789d0ef4629e11d87f3c68e0a1cbfe19c2d5d7b8b` | clean        |
| Adapt          | `packages/llm/test/lib/http.ts` -> `packages/llm/test/lib/http.ts`                                                                                                                                                                                                                   | `db339c9f0bd7a50e78d064b2c7e4c3cf67974a85df511295792b1cf48f31544d` | clean        |
| Adapt          | `packages/llm/test/lib/openai-chunks.ts` -> `packages/llm/test/lib/openai-chunks.ts`                                                                                                                                                                                                 | `dcf2e1ec8cb07279151204dab9fe884f42b10b0c5aaab01fc3c7aefd3915adae` | clean        |
| Adapt          | `packages/llm/test/lib/sse.ts` -> `packages/llm/test/lib/sse.ts`                                                                                                                                                                                                                     | `a16266a53af7766d32bd257c9e21f87e8769a7e42faca7f1caedbd1c8e7daa52` | clean        |
| Adapt          | `packages/llm/test/lib/tool-runtime.ts` -> `packages/llm/test/lib/tool-runtime.ts`                                                                                                                                                                                                   | `f12334688bb300555f04c556dfa3e5704769f5fcb1d81d712f0fd576d2a6bf59` | clean        |
| Adapt          | `packages/llm/test/provider-error.test.ts` -> `packages/llm/test/provider-error.test.ts`                                                                                                                                                                                             | `b09addf8dea3d819351f37ed94dcd7c6087e44a7c47da0d2d1b35087c648029d` | clean        |
| Adapt          | `packages/llm/test/provider/anthropic-messages.test.ts` -> `packages/llm/test/provider/anthropic-messages.test.ts`                                                                                                                                                                   | `8550aa10f4973684da6bcb47e2e90634de3140e1f7f35e91ba650cd7dd0ad840` | clean        |
| Adapt          | `packages/llm/test/provider/cloudflare.test.ts` -> `packages/llm/test/provider/cloudflare.test.ts`                                                                                                                                                                                   | `d59c9907a77a5993a55e79b96d65facd30ce47c6cde34116542f611fe2a83249` | clean        |
| Adapt          | `packages/llm/test/provider/gemini.test.ts` -> `packages/llm/test/provider/gemini.test.ts`                                                                                                                                                                                           | `6ad3e99d5cadd6ae5e85217257c12812b1e4c489e776c1e2dec281c4c1fd8b43` | clean        |
| Adapt          | `packages/llm/test/provider/openai-chat.test.ts` -> `packages/llm/test/provider/openai-chat.test.ts`                                                                                                                                                                                 | `3fe0c6daa24cc0e8f1abfd90c6fe4335b1dd46268d2abb163e7d2f9a6f52d9d1` | clean        |
| Adapt          | `packages/llm/test/provider/openai-compatible-chat.test.ts` -> `packages/llm/test/provider/openai-compatible-chat.test.ts`                                                                                                                                                           | `f4833bfdb05152bc5cacf028ac61d335830c1a5879355867e4fc3b4828fe2e0d` | clean        |
| Adapt          | `packages/llm/test/provider/openai-responses.test.ts` -> `packages/llm/test/provider/openai-responses.test.ts`                                                                                                                                                                       | `5f5b76a715b9b8823c9b74510be304d0cf77a0784af0a96314b73321264cee86` | clean        |
| Adapt          | `packages/llm/test/provider/openrouter.test.ts` -> `packages/llm/test/provider/openrouter.test.ts`                                                                                                                                                                                   | `24f4aabd7f79262a51d629e5dbec4b3fb8a3c9f623486fd30f1b0cd43680de80` | clean        |
| Adapt          | `packages/llm/test/schema.test.ts` -> `packages/llm/test/schema.test.ts`                                                                                                                                                                                                             | `a7a07508f0d99e370f275bdc5c88e16a2708e9dadb92b5c1cd3a596edaa27acd` | clean        |
| Adapt          | `packages/llm/test/tool-runtime.test.ts` -> `packages/llm/test/tool-runtime.test.ts`                                                                                                                                                                                                 | `9273081dbb2e64a5ecea151e79f0eb8be7dc966396147155d7c2ad4c615e5d4f` | clean        |
| Adapt          | `packages/llm/test/tool-schema-projection.test.ts` -> `packages/llm/test/tool-schema-projection.test.ts`                                                                                                                                                                             | `d74d7be2495329694775e18c42031244cb6ac7264e633783d5b60cc2a0010b92` | clean        |
| Adapt          | `packages/server-v3/test/idempotency.test.ts` -> `packages/storage/test/fingerprint.test.ts`, `packages/storage/test/sqlite.test.ts`                                                                                                                                                 | `70078db57cad4ea145347c09aa867dc13aa7562c0a98c9ca1d802e5709449665` | clean        |
| Adapt          | `packages/hena/test/auth/auth.test.ts` -> `apps/local/test/provider-auth.test.ts`                                                                                                                                                                                                    | `84d7030e4d270a1a067fc7dc0eee059db3d2ddeb507923dd8b3657af764bec22` | clean        |
| Adapt          | `packages/hena/test/plugin/codex.test.ts` -> `apps/local/test/openai-oauth.test.ts`, `apps/local/test/provider-auth.test.ts`, `apps/local/test/app.test.ts`, `packages/api/test/runner.test.ts`, `apps/web/src/model-options.test.ts`, `packages/chat/test/provider-catalog.test.ts` | `a4a95c7a5eeed548463d10e05163ce316d95a897f846a69f5241e55563ca1b43` | clean        |

## Provenance Ambiguities

- On 2026-10-02, Magi replaced the adapted Hena Codex model-name eligibility rule with independently authored,
  account-scoped discovery. Reference only: official OpenAI Codex commit
  `cb6da58876afed3ede0ab11084f67dd5394ecb48`, `codex-rs/codex-api/src/endpoint/models.rs` and
  `codex-rs/protocol/src/openai_models.rs`, and published client version `0.160.0`. No Codex source, tests,
  fixtures, instructions, or coding-agent modules were copied. Hena's `mod+'` model command and composer
  focus restoration in `packages/app/src/pages/session/use-composer-commands.tsx` were Reference only;
  Magi implements the shortcut with its existing React/Radix picker and independently authored tests.

- On 2026-11-23, Magi raised its discovery client version to the published Codex `0.171.0` release.
  Reference only: official OpenAI Codex commit `ccf9be8cc458bd6b8336fe84d68d8893f2691a5e`,
  `codex-rs/codex-api/src/endpoint/models.rs`, `codex-rs/protocol/src/openai_models.rs`, and
  `codex-rs/models-manager/models.json` (`gpt-6.2-sol` requires at least `0.166.0`). No files were copied.

- The Hena worktree was dirty and contained many unrelated generated or local files. Only the selected source-file state above was used for provenance; the full dirty count is recorded to avoid implying a clean snapshot.
- `packages/llm/src/schema/messages.ts` combines Hena's LLM message schema with the contracts from `packages/schema/src/llm.ts`, so it intentionally has two source mappings.
- The dirty OpenAI Responses source hash includes the excluded Codex route. The hash identifies the actual source file reviewed, while the Adapt classification and notes identify the deliberate omission.
