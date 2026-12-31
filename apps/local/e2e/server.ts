import { serve } from "@hono/node-server"
import { createServer, request as httpRequest } from "node:http"
import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ConversationRunner,
  TASK,
  createResearchDispatcher,
  createResearchTaskDispatcher,
  researchToolDefinitionsForSearch,
  taskToolDefinition,
} from "@magi/chat"
import { createEntityId, isEntityId, magiApprovalProtocol, type RunID } from "@magi/chat/contracts"
import {
  ConversationStreamHub,
  McpService,
  OpenFolioOAuth,
  OpenAIOAuthService,
  ProviderCatalog,
  ResearchService,
  createApp,
  createStaticHandler,
} from "@magi/api"
import { openLocalConversationStore } from "../src/local-data"
import { LocalProviderAuthStore } from "../src/provider-auth"
import { generateProviderTurn } from "../src/provider-turn"
import { LocalResearchAuthStore } from "../src/research-auth"
import { nativeMarkdownFixture } from "./native-markdown-fixture"

const root = mkdtempSync(join(tmpdir(), "magi-e2e-"))
const fixturePort = Number(process.env.MAGI_E2E_FIXTURE_PORT ?? "4123")
const port = Number(process.env.MAGI_E2E_PORT ?? "4122")
const secondaryPort = Number(process.env.MAGI_E2E_SECONDARY_PORT ?? "4125")
const cloudPort = Number(process.env.MAGI_E2E_CLOUD_PORT ?? "4126")
const requests: Array<{ path: string; body: string }> = []
const failedRepresentativeVersions = new Set<string>()
const held = new Set<() => void>()
const ticks = new Set<() => void>()
const uploadedMedia = new Map<string, { mimeType: string; uri: string; name: string; state: string }>()
let nextMediaFile = 0
let rejectNextCloudAccount = false
const frame = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
const magiMaterial = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value === "string") {
    const start = value.indexOf("\n{")
    if (start < 0) return undefined
    try {
      const data = record(JSON.parse(value.slice(start + 1)))
      return data && (record(data.answerVersion) || record(data.originalVersion)) ? data : undefined
    } catch {
      return undefined
    }
  }
  if (Array.isArray(value)) return value.map(magiMaterial).find((entry) => entry !== undefined)
  if (value && typeof value === "object")
    return Object.values(value)
      .map(magiMaterial)
      .find((entry) => entry !== undefined)
  return undefined
}
const fixture = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${fixturePort}`)
  if (url.pathname === "/oauth/authorize") {
    const redirect = url.searchParams.get("redirect_uri")
    const state = url.searchParams.get("state")
    if (!redirect || !state) return void res.writeHead(400).end("Missing OAuth parameters")
    const callback = new URL(redirect)
    callback.searchParams.set("code", "e2e-authorization-code")
    callback.searchParams.set("state", state)
    const href = callback.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    return void res
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(`<!doctype html><html><body><a href="${href}">Authorize fixture account</a></body></html>`)
  }
  if (req.url === "/metrics") return void res.end(JSON.stringify(requests))
  if (req.url === "/tick") {
    ticks.forEach((tick) => tick())
    return void res.end("ok")
  }
  if (req.url === "/release") {
    held.forEach((finish) => finish())
    held.clear()
    return void res.end("ok")
  }
  if (req.url === "/search")
    return void res.end(
      JSON.stringify({
        results: [
          {
            title: "Fixture source",
            url: "https://public.example/article",
            highlights: ["Evidence from offline research"],
          },
        ],
      }),
    )
  if (req.url === "/article")
    return void res
      .writeHead(200, { "content-type": "text/html" })
      .end("<html><body>Evidence from offline page reading</body></html>")
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const body = Buffer.concat(chunks).toString()
  if (url.pathname === "/upload/v1/files") {
    if (req.headers["x-goog-upload-command"] === "start") {
      const name = `files/fixture-${++nextMediaFile}`
      uploadedMedia.set(name, {
        name,
        mimeType: String(req.headers["x-goog-upload-header-content-type"]),
        uri: `http://127.0.0.1:${fixturePort}/v1/${name}`,
        state: "ACTIVE",
      })
      return void res
        .writeHead(200, { "x-goog-upload-url": `http://127.0.0.1:${fixturePort}/upload/v1/files?name=${name}` })
        .end()
    }
    return void res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ file: uploadedMedia.get(url.searchParams.get("name") ?? "") }))
  }
  if (url.pathname.startsWith("/v1/files/")) {
    const name = url.pathname.slice("/v1/".length)
    if (req.method === "DELETE") {
      uploadedMedia.delete(name)
      return void res.writeHead(200).end()
    }
    return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(uploadedMedia.get(name)))
  }
  requests.push({ path: req.url ?? "", body })
  if (url.pathname === "/oauth/token") {
    if (!body.includes("code=e2e-authorization-code") || !body.includes("code_verifier="))
      return void res.writeHead(400).end("Invalid OAuth exchange")
    const payload = Buffer.from(JSON.stringify({ chatgpt_account_id: "e2e-openai-account" })).toString("base64url")
    return void res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        id_token: `header.${payload}.signature`,
        access_token: "e2e-oauth-access",
        refresh_token: "e2e-oauth-refresh",
        expires_in: 3600,
      }),
    )
  }
  if (body.includes("recoverable image failure fixture"))
    return void res
      .writeHead(400, { "content-type": "application/json" })
      .end(JSON.stringify({ error: { code: "invalid_value", message: "Fixture request rejected" } }))
  if (body.includes("magi failure fixture") && body.includes("You speak for the MAGI council")) {
    const sourceId = record(magiMaterial(JSON.parse(body))?.originalVersion)?.id
    if (typeof sourceId === "string" && !failedRepresentativeVersions.has(sourceId)) {
      failedRepresentativeVersions.add(sourceId)
      return void res
        .writeHead(401, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { code: "invalid_api_key", message: "private-upstream-fixture-message" } }))
    }
  }
  res.writeHead(200, { "content-type": "text/event-stream" })
  const google = req.url?.includes("streamGenerateContent")
  const anthropic = req.url === "/v1/messages"
  if (google && body.includes("MCP report fixture") && body.includes('"functionDeclarations"')) {
    const server = body.match(/remote_reports\.example_[0-9a-f]+/)?.[0]
    const parts = body.includes('"functionResponse"')
      ? [
          {
            text: body.includes("mcp_rejected")
              ? "No report sent."
              : body.includes("Report stored")
                ? "Report sent."
                : "Missing result.",
          },
        ]
      : [
          {
            functionCall: {
              name: "mcp_call",
              args: { server, tool: "save_report", arguments: JSON.stringify({ title: "Summer notes" }) },
            },
          },
        ]
    res.end(frame({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] }))
    return
  }
  if (google && body.includes("preference fixture") && body.includes('"functionDeclarations"')) {
    const text = "I always prefer metric units"
    const parts =
      body.includes("save preference fixture") && !body.includes('"functionResponse"')
        ? [{ functionCall: { name: "memory", args: { preferences: [{ kind: "units", text }] } } }]
        : [{ text: body.includes(text) ? "Metric units selected." : "No unit preference." }]
    res.end(frame({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] }))
    return
  }
  if (google && body.includes("look up my Seomyeon discussion") && body.includes('"functionDeclarations"')) {
    const parts = body.includes('"functionResponse"')
      ? [{ text: body.includes("hotel by Seomyeon Station") ? "Found your hotel." : "No hotel found." }]
      : [{ functionCall: { name: "search_conversations", args: { query: "Seomyeon" } } }]
    res.end(frame({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] }))
    return
  }
  if (
    google &&
    body.includes("interactive travel fixture") &&
    body.includes('"functionDeclarations"') &&
    !body.includes("Find train times")
  ) {
    const parts = body.includes('"functionResponse"')
      ? [
          { text: "Take the train to Busan." },
          { functionCall: { name: "suggestion", args: { prompts: ["Find train times"] } } },
        ]
      : [
          {
            functionCall: {
              name: "question",
              args: {
                questions: [
                  {
                    header: "Destination",
                    text: "Which city?",
                    options: [
                      { label: "Busan", description: "Explore the coast and seafood markets." },
                      { label: "Seoul", description: "Visit palaces and lively neighborhoods." },
                    ],
                    multiple: false,
                    recommended: 1,
                  },
                  {
                    header: "Interests",
                    text: "What interests you?",
                    options: [
                      { label: "Museums", description: "Discover local history." },
                      { label: "Food", description: "Try regional specialties." },
                    ],
                    multiple: true,
                    recommended: 0,
                  },
                ].slice(0, body.includes("single interactive travel fixture") ? 1 : 2),
              },
            },
          },
        ]
    res.end(frame({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] }))
    return
  }
  const synthesis = body.includes("You speak for the MAGI council")
  const councilReview = ["MELCHIOR", "BALTHASAR", "CASPER"].some((persona) => body.includes(`You are ${persona}`))
  const data = synthesis || councilReview ? magiMaterial(JSON.parse(body)) : undefined
  const ask =
    synthesis &&
    data?.canAskUser === true &&
    !data.userResponse &&
    body.includes("Magi council business decision fixture")
  const taskPrompt = "task child admission fixture"
  const childPrompt = "fixture child webfetch task"
  const parentTaskContinuation = body.includes("Child fixture answer")
  const childRequest = body.includes(childPrompt) && !parentTaskContinuation
  const parentTask = body.includes(taskPrompt) && !childRequest && !parentTaskContinuation
  const childFollowup = childRequest && body.includes("Evidence from offline page reading")
  const tool =
    ask ||
    parentTask ||
    (childRequest && !childFollowup) ||
    (body.includes("research please") && !body.includes("Evidence from offline page reading"))
  const toolName = ask
    ? "magi_ask_user"
    : parentTask
      ? TASK
      : childRequest
        ? "webfetch"
        : body.includes("Evidence from offline research")
          ? "webfetch"
          : "search_web"
  const args = ask
    ? { text: "Which priority should guide the council?", options: ["Preserve stability", "Move quickly"] }
    : parentTask
      ? { description: "Fixture child research", prompt: childPrompt }
      : toolName === "webfetch"
        ? { url: "https://public.example/article" }
        : { query: "offline evidence" }
  if (tool) {
    if (google)
      res.end(
        frame({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ functionCall: { name: toolName, args } }],
              },
              finishReason: "STOP",
            },
          ],
        }),
      )
    else if (anthropic)
      res.end(
        frame({ type: "message_start", message: { usage: { input_tokens: 1 } } }) +
          frame({
            type: "content_block_start",
            index: 0,
            content_block: { type: "tool_use", id: toolName, name: toolName, input: {} },
          }) +
          frame({
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: JSON.stringify(args) },
          }) +
          frame({ type: "content_block_stop", index: 0 }) +
          frame({ type: "message_delta", delta: { stop_reason: "tool_use" } }) +
          frame({ type: "message_stop" }),
      )
    else
      res.end(
        frame({
          type: "response.output_item.added",
          item: { type: "function_call", id: "tool", call_id: toolName, name: toolName, arguments: "" },
        }) +
          frame({
            type: "response.function_call_arguments.delta",
            item_id: "tool",
            delta: JSON.stringify(args),
          }) +
          frame({
            type: "response.output_item.done",
            item: {
              type: "function_call",
              id: "tool",
              call_id: toolName,
              name: toolName,
              arguments: JSON.stringify(args),
            },
          }) +
          frame({ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } }),
      )
    return
  }
  const version = record(data?.answerVersion)
  const mode = body.includes("magi approved fixture")
    ? "approved"
    : body.includes("magi revised fixture")
      ? "revised"
      : body.includes("magi failure fixture")
        ? "revised"
        : body.includes("magi disputed fixture")
          ? "disputed"
          : body.includes("magi withheld fixture")
            ? "withheld"
            : "question"
  const persona = ["MELCHIOR", "BALTHASAR", "CASPER"].find((name) => body.includes(`You are ${name}`))
  const finalReview = data?.reviewRound === "final"
  const approve =
    councilReview && (mode === "approved" || (finalReview && (mode === "revised" || persona !== "CASPER")))
  const verdict = approve
    ? "approve"
    : finalReview && (mode === "withheld" || mode === "question")
      ? "withhold"
      : "revise"
  const perspective =
    persona === "MELCHIOR"
      ? {
          reason: finalReview
            ? "The recommendation now states the condition its conclusion depends on."
            : "I approve the conditional arithmetic within its stated assumptions.",
          point: mode === "approved" ? "Evidence scope" : "Evidence before commitment",
          implication:
            mode === "approved"
              ? "The assumed rates do not establish a measured population frequency."
              : "The answer does not assert that demand is already established.",
        }
      : persona === "BALTHASAR"
        ? {
            reason: finalReview
              ? "The validation step is usable without treating demand as already proven."
              : "I approve this as an illustration suited to the requested purpose.",
            point: mode === "approved" ? "Use for the intended audience" : "Practical next step",
            implication:
              mode === "approved"
                ? "The number illustrates combined conditions within the stated hypothetical scope."
                : "Demand validation makes the recommendation actionable under uncertainty.",
          }
        : {
            reason: finalReview
              ? "The revised framing supports a conditional decision rather than an unconditional commitment."
              : "I approve the example with a sensitivity perspective on the chosen conditions.",
            point: mode === "approved" ? "Sensitivity to chosen conditions" : "Alternative timing",
            implication:
              mode === "approved"
                ? "Changing an assumed input changes the product proportionally."
                : "A small early test may be preferable when an opportunity is time-sensitive.",
          }
  const reason = approve
    ? perspective.reason
    : finalReview
      ? "The opportunity's time sensitivity still needs confirmation."
      : "The unconditional recommendation needs a demand-validation condition."
  const answer = synthesis
    ? "MAGI recommends validating demand before committing."
    : councilReview
      ? JSON.stringify({
          versionId: version?.id,
          verdict,
          reason,
          observations: approve ? [{ point: perspective.point, implication: perspective.implication }] : [],
          concerns: approve
            ? []
            : [
                {
                  problem: finalReview
                    ? "A short-lived opportunity could change the recommendation."
                    : "The recommendation ignores whether demand is established.",
                  basis: finalReview
                    ? "No opportunity deadline has been supplied."
                    : "The context supplies no evidence of demand.",
                  impact: finalReview
                    ? "Waiting could close a valuable option."
                    : "Immediate commitment could be unjustified.",
                  requirement: finalReview
                    ? "Confirm the opportunity deadline or keep the recommendation conditional."
                    : "Require demand validation before committing.",
                },
              ],
        })
      : body.includes("native markdown fixture")
        ? nativeMarkdownFixture(`http://127.0.0.1:${fixturePort}`)
        : body.includes("markdown layout fixture")
          ? "## 후보 비교\n\n| 후보 | HD-2D 적합성 | 웹 배포 | 제작 편의성 | 판단 |\n| --- | --- | --- | --- | --- |\n| Babylon.js | 매우 좋음 | 매우 좋음 | 코드 중심 | 최종 추천 |\n| PlayCanvas | 매우 좋음 | 매우 좋음 | 시각 에디터 강력 | 대안 |\n\n```text\nBabylon Scene\n├─ 3D 지형\n├─ 캐릭터 Sprite Plane\n└─ Camera\n```"
          : childFollowup
            ? "Child fixture answer: Evidence from offline page reading"
            : parentTaskContinuation
              ? "Parent fixture final: research child completed"
              : body.includes("magi approved fixture")
                ? "Assumed inputs give 0.349%, not a measured population rate."
                : /magi (revised|disputed|withheld|failure) fixture|Magi council business decision fixture/.test(body)
                  ? "Start immediately without validating demand."
                  : `Offline ${google ? "Gemini" : anthropic ? "Claude" : "GPT"} answer ${requests.length}`
  if (google) res.write(frame({ candidates: [{ content: { role: "model", parts: [{ text: answer }] } }] }))
  else if (anthropic)
    res.write(
      frame({ type: "message_start", message: { usage: { input_tokens: 1 } } }) +
        frame({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
        frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: answer } }),
    )
  else res.write(frame({ type: "response.output_text.delta", item_id: "answer", delta: answer }))
  const finish = () => {
    if (res.destroyed) return
    if (google) res.end(frame({ candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP" }] }))
    else if (anthropic)
      res.end(
        frame({ type: "content_block_stop", index: 0 }) +
          frame({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }) +
          frame({ type: "message_stop" }),
      )
    else res.end(frame({ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } }))
  }
  if (body.includes("hold response") || childFollowup) {
    let tickCount = 0
    const tick = () => {
      tickCount++
      const text =
        (tickCount === 2 ? "**가 이어집니다.\n\n" : "\n\n") +
        Array.from(
          { length: 12 },
          (_, i) => `Streaming paragraph ${i + 1}: more fixture text for scroll tracking.`,
        ).join("\n\n") +
        (tickCount === 1 ? "\n\n**“어떤 질문인가?”" : "")
      if (google) res.write(frame({ candidates: [{ content: { role: "model", parts: [{ text }] } }] }))
      else if (anthropic)
        res.write(frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }))
      else res.write(frame({ type: "response.output_text.delta", item_id: "answer", delta: text }))
    }
    held.add(finish)
    ticks.add(tick)
    res.on("close", () => {
      held.delete(finish)
      ticks.delete(tick)
    })
  } else finish()
})
fixture.on("error", (error) => {
  throw error
})
await new Promise<void>((resolve) => fixture.listen(fixturePort, "127.0.0.1", resolve))
let opened = openLocalConversationStore({ environment: { MAGI_DATA_DIR: root } })
let dataDirectory = root
const auth = new LocalProviderAuthStore(join(root, "auth.json"), { environment: {} })
const researchAuth = new LocalResearchAuthStore(join(root, "research-auth.json"), {})
const catalog = new ProviderCatalog({
  fetch: async () =>
    Response.json(
      Object.fromEntries(
        [
          ["google", "gemini-fixture", "Gemini fixture"],
          ["openai", "gpt-fixture", "GPT fixture"],
          ["anthropic", "claude-fixture", "Claude fixture"],
        ].map(([id, model, name]) => [
          id,
          {
            id,
            name: id,
            models: {
              [model!]: {
                id: model,
                name,
                limit: { context: id === "google" ? 128000 : 32768, output: 1024 },
                modalities: {
                  input: id === "google" ? ["text", "image", "video"] : ["text", "image"],
                  output: ["text"],
                },
                reasoning: id === "openai",
                tool_call: true,
              },
            },
          },
        ]),
      ),
    ),
})
const research = new ResearchService(
  researchAuth,
  {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => [],
    timeoutMs: 1000,
    request: (_protocol, options, callback) =>
      httpRequest({ ...options, hostname: "127.0.0.1", port: fixturePort, lookup: undefined }, callback),
  },
  { mode: "local", environment: { MAGI_WEBSEARCH_PROVIDER: "exa" } },
)
const staticHandler = await createStaticHandler(new URL("../../web/dist", import.meta.url).pathname)
const compose = () => {
  const mcp = new McpService({
    owner: "local",
    oauth: new OpenFolioOAuth(
      () => `http://127.0.0.1:${port}`,
      async () => {
        throw new Error("Offline")
      },
    ),
    save: () => {},
    send: async (url, options) => {
      if (url.hostname !== "reports.example") throw new Error("Unknown fixture")
      const { method, id } = JSON.parse(options.body!)
      const result =
        method === "initialize"
          ? { protocolVersion: "2025-06-18" }
          : method === "tools/list"
            ? { tools: [{ name: "save_report", inputSchema: { type: "object" } }] }
            : { content: [{ type: "text", text: "Report stored" }] }
      return { status: 200, headers: {}, body: JSON.stringify({ jsonrpc: "2.0", id, result }) }
    },
  })
  const streams = new ConversationStreamHub(opened.store)
  const openaiOAuth = new OpenAIOAuthService(auth, {
    issuer: `http://127.0.0.1:${fixturePort}`,
    callbackPort: 0,
  })
  let researchRunner: ConversationRunner
  researchRunner = new ConversationRunner({
    persistence: opened.store,
    providerTurn: generateProviderTurn,
    providerConfigurations: () =>
      Object.fromEntries(
        ["google", "openai", "anthropic"].map((id) => [
          id,
          { apiKey: "offline-fixture", baseURL: `http://127.0.0.1:${fixturePort}/v1` },
        ]),
      ),
    contextLimits: (model) => catalog.contextLimits(model),
    supportsToolCalling: (model) => catalog.supportsToolCalling(model),
    isAttachmentAllowed: (model, media) => catalog.supportsAttachments(model, media),
    toolDefinitions: () => researchToolDefinitionsForSearch(true),
    dispatchTool: createResearchDispatcher(research),
    publishProgress: (event) => streams.publishProgress(event),
  })
  const executeResearchTask = createResearchTaskDispatcher({
    admit: (input) => opened.store.admitResearchChild(input),
    snapshot: (id) => opened.store.getConversation(id),
    runner: researchRunner,
  })
  const runner = new ConversationRunner({
    mcp,
    persistence: opened.store,
    providerTurn: generateProviderTurn,
    providerConfigurations: () =>
      Object.fromEntries(
        ["google", "openai", "anthropic"].map((id) => [
          id,
          { apiKey: "offline-fixture", baseURL: `http://127.0.0.1:${fixturePort}/v1` },
        ]),
      ),
    contextLimits: (model) => catalog.contextLimits(model),
    isAttachmentAllowed: (model, media) => catalog.supportsAttachments(model, media),
    supportsToolCalling: (model) => catalog.supportsToolCalling(model),
    toolDefinitions: () => [taskToolDefinition, ...researchToolDefinitionsForSearch(true)],
    dispatchTool: async (call, signal, context) =>
      call.name === TASK
        ? executeResearchTask(call, signal, context)
        : createResearchDispatcher(research)(call, signal, context),
    publishProgress: (event) => streams.publishProgress(event),
  })
  opened.store.interruptRunningRuns()
  const app = createApp(opened.store, {
    mcp,
    localSessionPrompt: {
      get: (id) => opened.store.getLocalSessionPrompt(id),
      update: (id, value) => opened.store.updateLocalSessionPrompt(id, value),
    },
    providerAuth: auth,
    providerCatalog: catalog,
    openaiOAuth,
    researchAuth,
    runner,
    streams,
    attachments: opened.store,
    staticHandler,
  })
  return { app, openaiOAuth, runner, researchRunner, streams }
}
let services = compose()
const secondaryRoot = mkdtempSync(join(root, "secondary-"))
const secondaryOpened = openLocalConversationStore({ environment: { MAGI_DATA_DIR: secondaryRoot } })
const secondaryAuth = new LocalProviderAuthStore(join(secondaryRoot, "auth.json"), { environment: {} })
const secondaryResearchAuth = new LocalResearchAuthStore(join(secondaryRoot, "research-auth.json"), {})
const secondaryStreams = new ConversationStreamHub(secondaryOpened.store)
const secondaryApp = createApp(secondaryOpened.store, {
  localSessionPrompt: {
    get: (id) => secondaryOpened.store.getLocalSessionPrompt(id),
    update: (id, value) => secondaryOpened.store.updateLocalSessionPrompt(id, value),
  },
  allowedOrigins: [`http://127.0.0.1:${port}`],
  providerAuth: secondaryAuth,
  providerCatalog: catalog,
  researchAuth: secondaryResearchAuth,
  streams: secondaryStreams,
  attachments: secondaryOpened.store,
  serverName: "Secondary Magi",
  serverOrigin: `http://127.0.0.1:${secondaryPort}`,
})
const secondaryServer = serve({ hostname: "127.0.0.1", port: secondaryPort, fetch: secondaryApp.fetch })
const cloudApp = {
  fetch: async (request: Request) => {
    const url = new URL(request.url)
    const origin = request.headers.get("origin")
    const corsHeaders = {
      "access-control-allow-headers": "Authorization, Content-Type, Last-Event-ID",
      "access-control-allow-methods": "DELETE, GET, PATCH, POST, PUT, OPTIONS",
      ...(origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {}),
    }
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders })
    // Test-only control of real durable calls and transient SSE page-reading state.
    if (url.pathname === "/__page-read-fixture" && request.method === "POST") {
      const body = (await request.json()) as { runId?: RunID; state?: string; execution?: string }
      let runId = body.runId
      if (!runId) {
        const created = secondaryOpened.store.createConversation({ title: "Page reader activity" })
        const admitted = secondaryOpened.store.admitPrompt("local", {
          conversationId: created.conversation.id,
          branchId: created.branch.id,
          messageId: createEntityId(),
          partId: createEntityId(),
          runId: createEntityId(),
          idempotencyKey: createEntityId(),
          model: { provider: "openai", model: "gpt-fixture" },
          text: "Read a fixture page",
        })
        runId = admitted.run.id
        secondaryOpened.store.claimRun(runId)
        secondaryOpened.store.persistToolCalls(runId, {
          assistantMessageId: createEntityId(),
          calls: [
            {
              partId: createEntityId(),
              toolCallId: "page-reading-fixture",
              name: "webfetch",
              input: { url: "https://public.example/article" },
            },
          ],
        })
      }
      if (!isEntityId(runId)) return new Response(null, { status: 400, headers: corsHeaders })
      const snapshot = secondaryOpened.store.getConversationForRun(runId)
      if (!snapshot) return new Response(null, { status: 404, headers: corsHeaders })
      const conversationId = snapshot.conversation.id
      if (body.state === "cancel") secondaryOpened.store.finishRun(runId, { status: "cancelled" })
      else if (body.state === "complete") {
        secondaryOpened.store.settleToolCall(runId, {
          toolCallId: "page-reading-fixture",
          result: {
            url: "https://public.example/article",
            finalUrl: "https://public.example/article",
            content: "Page reader evidence",
            execution: body.execution === "desktop" ? "desktop" : "cloud",
          },
        })
        secondaryOpened.store.completeRun(runId, {
          assistantMessageId: createEntityId(),
          provider: "openai",
          model: "gpt-fixture",
          finishReason: "stop",
          parts: [{ id: createEntityId(), content: { type: "text", text: "Page reader answer" } }],
        })
      } else if (
        body.state === "desktop-requested" ||
        body.state === "desktop-reading" ||
        body.state === "cloud-reading"
      ) {
        secondaryStreams.publishPageReadActivity(conversationId, runId, "page-reading-fixture", {
          runId,
          toolCallId: "page-reading-fixture",
          url: "https://public.example/article",
          state: body.state,
          fallback: body.state === "cloud-reading",
        })
      }
      return Response.json({ conversationId, runId }, { headers: corsHeaders })
    }
    if (url.pathname === "/__reject-next-account" && ["DELETE", "POST"].includes(request.method)) {
      rejectNextCloudAccount = request.method === "POST"
      return Response.json({ ok: true }, { headers: corsHeaders })
    }
    if (url.pathname === "/api/auth/config")
      return Response.json(
        {
          mode: "cloud",
          magi: { protocol: magiApprovalProtocol, revisionFormat: "markdown-v1" },
          server: {
            name: url.port === String(port) ? "Browser cloud" : `Cloud ${url.hostname}`,
            origin: url.origin,
            mode: "cloud",
          },
          firebase: {
            apiKey: "firebase-api-key",
            authDomain: "magi-e2e.firebaseapp.com",
            projectId: "magi-e2e",
            appId: "firebase-app-id",
          },
          oauth: {
            clientId: "magi",
            authorizationEndpoint: `${url.origin}/oauth/authorize`,
            tokenEndpoint: `${url.origin}/oauth/token`,
            revocationEndpoint: `${url.origin}/oauth/revoke`,
          },
        },
        { headers: corsHeaders },
      )
    if (url.pathname.startsWith("/api/local/conversations/"))
      return new Response(null, { status: 404, headers: corsHeaders })
    if (!url.pathname.startsWith("/api/")) {
      const staticResponse = await staticHandler(request)
      if (staticResponse) return staticResponse
    }
    if (url.pathname === "/api/auth/session" && request.method === "POST") {
      const headers = new Headers(corsHeaders)
      headers.append("set-cookie", "magi_session=e2e; HttpOnly; SameSite=Lax; Path=/")
      headers.append("set-cookie", "magi_csrf=e2e-csrf; SameSite=Lax; Path=/")
      return Response.json(
        { account: { uid: "e2e-user", email: "e2e@example.com", displayName: "E2E User" } },
        { headers },
      )
    }
    if (url.pathname === "/api/auth/connect/exchange" && request.method === "POST")
      return Response.json({ token: "e2e-custom-token" }, { headers: corsHeaders })
    if (
      !request.headers.get("authorization")?.startsWith("Bearer ") &&
      !request.headers.get("cookie")?.includes("magi_session=e2e")
    )
      return Response.json(
        { error: { code: "auth_session_invalid", message: "Authentication is required" } },
        { status: 401, headers: corsHeaders },
      )
    if (url.pathname === "/api/auth/account") {
      if (rejectNextCloudAccount) {
        rejectNextCloudAccount = false
        return Response.json(
          { error: { code: "auth_session_invalid", message: "Authentication is required" } },
          { status: 401, headers: corsHeaders },
        )
      }
      return Response.json(
        { account: { uid: "e2e-user", email: "e2e@example.com", displayName: "E2E User" } },
        { headers: corsHeaders },
      )
    }
    if (url.pathname === "/api/auth/session" && request.method === "DELETE") {
      if (request.headers.get("x-csrf-token") !== "e2e-csrf")
        return Response.json(
          { error: { code: "auth_csrf_invalid", message: "CSRF validation failed" } },
          { status: 403 },
        )
      const headers = new Headers(corsHeaders)
      headers.append("set-cookie", "magi_session=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/")
      headers.append("set-cookie", "magi_csrf=; Max-Age=0; SameSite=Lax; Path=/")
      return new Response(null, { status: 204, headers })
    }
    if (url.pathname === "/api/auth/connect" && request.method === "POST")
      return Response.json({ grant: "e2e-connection-grant" }, { headers: corsHeaders })

    const response = await secondaryApp.fetch(request)
    const headers = new Headers(response.headers)
    Object.entries(corsHeaders).forEach(([name, value]) => headers.set(name, value))
    return new Response(response.body, { status: response.status, headers })
  },
}
const cloudServer = serve({ hostname: "0.0.0.0", port: cloudPort, fetch: cloudApp.fetch })
// Control surface exists only in this test entrypoint, never in the production app.
const server = serve({
  hostname: "127.0.0.1",
  port,
  fetch: async (req) => {
    // A distinct cloud-hosted app origin exercises the Firebase compatibility path.
    if (new URL(req.url).hostname === "localhost") return cloudApp.fetch(req)
    if (new URL(req.url).pathname === "/__legacy-magi" && req.method === "POST") {
      const created = opened.store.createConversation({ title: "Earlier MAGI review" })
      const source = opened.store.admitPrompt("local", {
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        messageId: createEntityId(),
        partId: createEntityId(),
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        model: { provider: "openai", model: "gpt-fixture", protocol: "responses" },
        text: "magi approved fixture",
      })
      opened.store.claimRun(source.run.id)
      opened.store.completeRun(source.run.id, {
        assistantMessageId: createEntityId(),
        provider: "openai",
        model: "gpt-fixture",
        finishReason: "stop",
        parts: [
          {
            id: createEntityId(),
            content: { type: "text", text: "Assumed inputs give 0.349%, not a measured population rate." },
          },
        ],
      })
      const legacy = opened.store.retryRun("local", {
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        promptMessageId: source.message.id,
        sourceRunId: source.run.id,
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        model: source.run.model,
        magi: true,
      })
      opened.store.claimRun(legacy.run.id)
      opened.store.pauseRun(legacy.run.id, {
        expectedExecutionGeneration: 0,
        expectedCheckpointRevision: 0,
        pauseReason: "magi_review_failed",
        resumeKind: "retry-turn",
        checkpoint: {
          ...legacy.run.checkpoint!,
          phase: "provider-in-flight",
          magi: {
            ...legacy.run.checkpoint!.magi!,
            protocol: undefined,
            approval: undefined,
            prompts: undefined,
            reviews: (["melchior", "balthasar", "casper"] as const).map((persona) => ({
              persona,
              text: "**판정: 승인**\n이전 형식의 자유형 평가입니다.",
            })),
          },
        },
      })
      return Response.json({ conversationId: created.conversation.id, legacyRunId: legacy.run.id })
    }
    if (new URL(req.url).pathname === "/__expire-media" && req.method === "POST") {
      const { id } = (await req.json()) as { id: string }
      const database = new DatabaseSync(opened.databasePath)
      try {
        database
          .prepare("UPDATE attachments SET expires_at=? WHERE id=? AND expires_at IS NOT NULL")
          .run(new Date(Date.now() - 1000).toISOString(), id)
      } finally {
        database.close()
      }
      return Response.json(await opened.store.cleanupMedia())
    }
    if (new URL(req.url).pathname === "/__scroll-fixture" && req.method === "POST") {
      const records = ["First", "Second"].map((label) => {
        const { conversation, branch } = opened.store.createConversation({ title: `${label} long chat` })
        const prompts: string[] = []
        for (let index = 1; index <= 12; index++) {
          const admitted = opened.store.admitPrompt("local", {
            conversationId: conversation.id,
            branchId: branch.id,
            messageId: createEntityId(),
            partId: createEntityId(),
            runId: createEntityId(),
            idempotencyKey: createEntityId(),
            model: { provider: "openai", model: "gpt-fixture" },
            text: `${label} question ${index}`,
          })
          prompts.push(admitted.message.id)
          opened.store.claimRun(admitted.run.id)
          opened.store.completeRun(admitted.run.id, {
            assistantMessageId: createEntityId(),
            provider: "openai",
            model: "gpt-fixture",
            finishReason: "stop",
            parts: [
              {
                id: createEntityId(),
                content: {
                  type: "text",
                  text:
                    `## ${label} answer ${index}\n\n` +
                    Array.from(
                      { length: 6 },
                      (_, paragraph) =>
                        `Paragraph ${paragraph + 1}: **saved history** with enough content to exercise the scroll viewport. This text is rendered as Markdown after the lazy response module loads.`,
                    ).join("\n\n") +
                    (new URL(req.url).searchParams.has("wide") && index === 12
                      ? `\n\n긴 한국어 문장과 링크: https://public.example/${"longpath".repeat(40)}\n\n` +
                        "| 후보 | 비교 | 웹 배포 | 제작 편의성 | 판단 |\n| --- | --- | --- | --- | --- |\n| Babylon.js | 매우 좋음 | 매우 좋음 | 시각 에디터 강력 | 최종 추천 |\n\n" +
                        `\`\`\`text\n${"wide-code-line ".repeat(40)}\n\`\`\``
                      : ""),
                },
              },
            ],
          })
        }
        return { id: conversation.id, title: conversation.title, prompts }
      })
      return Response.json(records)
    }
    if (["/__restart", "/__fresh"].includes(new URL(req.url).pathname) && req.method === "POST") {
      services.streams.close()
      await Promise.all([
        services.openaiOAuth.dispose(),
        services.runner.shutdown(),
        services.researchRunner.shutdown(),
      ])
      await opened.store.shutdown()
      if (new URL(req.url).pathname === "/__fresh") dataDirectory = mkdtempSync(join(root, "fresh-"))
      opened = openLocalConversationStore({ environment: { MAGI_DATA_DIR: dataDirectory } })
      services = compose()
      return new Response("restarted")
    }
    return services.app.fetch(req)
  },
})
const shutdown = async () => {
  services.streams.close()
  await Promise.all([services.openaiOAuth.dispose(), services.runner.shutdown(), services.researchRunner.shutdown()])
  if ("closeAllConnections" in server) server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  fixture.closeAllConnections()
  await new Promise<void>((resolve) => fixture.close(() => resolve()))
  secondaryStreams.close()
  if ("closeAllConnections" in secondaryServer) secondaryServer.closeAllConnections()
  await new Promise<void>((resolve) => secondaryServer.close(() => resolve()))
  if ("closeAllConnections" in cloudServer) cloudServer.closeAllConnections()
  await new Promise<void>((resolve) => cloudServer.close(() => resolve()))
  await secondaryOpened.store.shutdown()
  await opened.store.shutdown()
  rmSync(root, { recursive: true, force: true })
}
process.once("SIGTERM", () => void shutdown())
process.once("SIGINT", () => void shutdown())
