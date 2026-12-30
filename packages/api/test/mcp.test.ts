import { createHash } from "node:crypto"
import { ConversationRunner, createEntityId, type ProviderTurn } from "@magi/chat"
import { createMcpSettings } from "@magi/client/conversation-api"
import { LLMResponse, Message } from "@magi/llm"
import { SqliteConversationStore } from "@magi/storage"
import { expect, test, onTestFinished, vi } from "vitest"
import { createMobileApi } from "../../../apps/mobile/src/mobile-api"
import { createApp } from "../src/app"
import { McpService } from "../src/mcp"
import { type McpRequest } from "../src/mcp-transport"
import { OpenFolioOAuth } from "../src/openfolio"

const origin = "http://127.0.0.1:4121"
const signal = new AbortController().signal
function fixture() {
  const store = new SqliteConversationStore(":memory:")
  onTestFinished(() => store.close())
  let stored: string | undefined
  const calls: { name: string; arguments: Record<string, unknown> }[] = []
  const forms: URLSearchParams[] = []
  let previewError = false
  let interruptedRefresh = false
  const send: McpRequest = async (url, options) => {
    const json = (value: unknown) => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    })
    if (url.pathname === "/oauth/register") {
      expect(JSON.parse(options.body!)).toMatchObject({
        token_endpoint_auth_method: "none",
        redirect_uris: [`${origin}/api/mcp/openfolio/callback`],
      })
      return json({ client_id: "public-client" })
    }
    if (url.pathname === "/oauth/token") {
      const form = new URLSearchParams(options.body)
      forms.push(form)
      if (interruptedRefresh && form.get("grant_type") === "refresh_token") throw new Error("Lost response")
      return json({
        access_token: "fixture-private-value",
        token_type: "Bearer",
        expires_in: forms.length === 1 ? 45 : 3600,
        refresh_token: `fixture-refresh-${forms.length}`,
      })
    }
    if (url.pathname === "/oauth/revoke") return json({})
    expect(options.headers.authorization).toBe("Bearer fixture-private-value")
    if (options.method === "DELETE") return json({})
    const { id, method, params } = JSON.parse(options.body!)
    const envelope = (result: unknown) => json({ jsonrpc: "2.0", id, result })
    if (method === "initialize")
      return { ...envelope({ protocolVersion: "2025-06-18" }), headers: { "mcp-session-id": "session" } }
    expect(options.headers["mcp-session-id"]).toBe("session")
    expect(options.headers["mcp-protocol-version"]).toBe("2025-06-18")
    if (method === "notifications/initialized") return { status: 202, body: "", headers: {} }
    if (method === "tools/list")
      return envelope({
        tools: ["list_reports", "publish_report", "save_handoff"].map((name) => ({
          name,
          description: "sample",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: name !== "save_handoff" },
        })),
      })
    expect(method).toBe("tools/call")
    calls.push(params)
    const text = params.arguments.preview ? "Report preview" : "Success"
    return {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: `: hello\n\ndata: ${
        envelope({
          content: [{ type: "text", text }],
          isError: previewError,
        }).body
      }\n\n`,
    }
  }
  const oauth = new OpenFolioOAuth(() => origin, send)
  const service = () =>
    new McpService({
      owner: "local",
      oauth,
      stored,
      save: (value) => {
        stored = value
      },
      send,
    })
  const mcp = service()
  const app = createApp(store, { mcp, openFolio: oauth })
  const api = createMobileApi({ mode: "local", origin }, async (url, init) => app.fetch(new Request(url, init)))
  const settings = createMcpSettings(api)
  async function authorize() {
    expect(await settings.start(() => {})).toBe(true)
    const { url, state } = settings.snapshot().attempt!
    const authorization = new URL(url)
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256")
    const callback = new URL(authorization.searchParams.get("redirect_uri")!)
    callback.search = new URLSearchParams({ state, code: "sample-code", iss: "https://of.bvlt.run" }).toString()
    const receipt = await app.fetch(new Request(callback))
    expect(receipt.status).toBe(200)
    const pin = (await receipt.text()).match(/\d{8}/)![0]
    await expect(oauth.finish("other", state, pin)).rejects.toThrow()
    expect(await settings.finish(pin)).toBe(true)
    expect((await app.fetch(new Request(callback))).status).toBe(400)
    expect(createHash("sha256").update(forms[0]!.get("code_verifier")!).digest("base64url")).toBe(
      authorization.searchParams.get("code_challenge"),
    )
    expect(JSON.stringify(settings.snapshot())).not.toContain("fixture-")
    return mcp.servers()[0]!
  }
  return {
    settings,
    store,
    mcp,
    service,
    calls,
    authorize,
    forms,
    api,
    interruptRefresh: () => {
      interruptedRefresh = true
    },
    failPreview: () => {
      previewError = true
    },
  }
}

test("mobile OAuth, schema lookup, automatic reads, token rotation and failed preview", async () => {
  const f = fixture()
  const server = await f.authorize()
  const mcp = f.service()
  vi.useFakeTimers({ toFake: ["Date"] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(Date.now() + 20000)
  expect(mcp.servers()).toEqual([server])
  const input = { server, tool: "list_reports", arguments: "{}" }
  expect(await mcp.prepare("mcp_tools", input, signal)).toMatchObject({
    result: { catalog: expect.stringContaining("list_reports") },
  })
  expect(await mcp.prepare("mcp_call", input, signal)).toMatchObject({ result: { text: "Success" } })
  expect(f.forms).toHaveLength(2)
  expect(f.forms[1]?.get("refresh_token")).toBe("fixture-refresh-1")
  f.failPreview()
  expect(await mcp.prepare("mcp_call", { ...input, tool: "publish_report" }, signal)).toMatchObject({
    result: { error: "mcp_preview_failed" },
  })
  expect(f.calls).toEqual([
    { name: "list_reports", arguments: {} },
    { name: "publish_report", arguments: { preview: true } },
  ])
  expect(await mcp.prepare("mcp_call", { ...input, tool: "save_handoff" }, signal)).toHaveProperty("approval")
  await f.settings.disconnect(server)
  expect(f.service().servers()).toEqual([])
})

test("a lost refresh response cannot replay the grant after restart", async () => {
  const f = fixture()
  const server = await f.authorize()
  f.interruptRefresh()
  vi.useFakeTimers({ toFake: ["Date"] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(Date.now() + 20000)
  const read = () => f.service().prepare("mcp_call", { server, tool: "list_reports", arguments: "{}" }, signal)
  expect(await read()).toMatchObject({ result: { error: "mcp_unavailable" } })
  expect(await read()).toMatchObject({ result: { error: "mcp_unavailable" } })
  expect(f.forms).toHaveLength(2)
  expect(f.calls).toEqual([])
})

test("custom MCP refuses private destinations and auto-runs only explicitly trusted read tools", async () => {
  const f = fixture()
  const connect = {
    action: "connect" as const,
    endpoint: "https://example.test/mcp",
    token: "fixture-private-value",
    trustReads: false,
  }
  const [connection] = await f.api.updateMcp(connect)
  expect(JSON.stringify(await f.api.listMcp())).not.toContain(connect.token)
  const input = { server: connection!.id, tool: "list_reports", arguments: "{}" }
  const pending = await f.mcp.prepare("mcp_call", input, signal)
  if (!("approval" in pending)) throw new Error("Expected approval")
  await f.settings.disconnect(connection!.id)
  const [next] = await f.api.updateMcp({ ...connect, trustReads: true })
  expect(await f.mcp.execute(pending.approval, signal)).toEqual({ error: "mcp_connection_changed" })
  expect(f.calls).toEqual([])
  expect(await f.mcp.prepare("mcp_call", { ...input, server: next!.id }, signal)).toMatchObject({
    result: { text: "Success" },
  })
  expect(
    await f.mcp.prepare("mcp_call", { ...input, server: next!.id, tool: "publish_report" }, signal),
  ).toHaveProperty("approval")
  const direct = new McpService({ owner: "local", oauth: new OpenFolioOAuth(() => origin), save: () => {} })
  for (const url of [
    "http://127.0.0.1",
    "https://127.0.0.1",
    "https://[::1]",
    "https://169.254.169.254",
    "https://user:pass@example.test",
    "https://example.test?token=x",
  ])
    await expect(direct.manage({ ...connect, endpoint: url }, signal)).rejects.toThrow()
})

test.each(["approve", "reject", "interrupted"])(
  "OpenFolio validates before a durable single-use decision: %s",
  async (decision) => {
    const { store, calls, authorize, service } = fixture()
    const server = await authorize()
    const { conversation, branch } = store.createConversation({})
    const { run } = store.admitPrompt("local", {
      conversationId: conversation.id,
      branchId: branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "openai", model: "gpt-5" },
      text: "Publish this report",
    })
    const requests: Parameters<ProviderTurn>[0][] = []
    const runner = () =>
      new ConversationRunner({
        persistence: store,
        mcp: service(),
        supportsToolCalling: () => true,
        dispatchTool: async () => {
          throw new Error("Incorrect dispatcher")
        },
        providerTurn: async (request) => {
          requests.push(request)
          if (requests.length > 1)
            return new LLMResponse({ message: Message.assistant("Done"), finishReason: "stop", events: [] })
          return new LLMResponse({
            message: Message.assistant([
              {
                type: "tool-call",
                name: "mcp_call",
                id: "publish",
                input: {
                  server,
                  tool: "publish_report",
                  arguments: JSON.stringify({ title: "Report" }),
                },
              },
            ]),
            finishReason: "tool-calls",
            events: [],
          })
        },
      })
    const paused = await runner().execute(conversation.id, run.id)
    expect(paused.checkpoint?.question?.approval).toMatchObject({
      preview: "Report preview",
      arguments: '{"title":"Report","preview":false}',
    })
    expect(calls).toEqual([{ name: "publish_report", arguments: { title: "Report", preview: true } }])
    const resume = {
      runId: run.id,
      expectedCheckpointRevision: paused.checkpointRevision,
      idempotencyKey: createEntityId(),
    }
    for (const answers of [[null], [["yes"]], [["approve", "reject"]]])
      expect(() =>
        store.resumeRun("local", { ...resume, questionResponse: { toolCallId: "publish", answers } }),
      ).toThrow()
    const answer = {
      ...resume,
      questionResponse: { toolCallId: "publish", answers: [[decision === "reject" ? "reject" : "approve"]] },
    }
    expect(store.resumeRun("local", answer).outcome).toBe("applied")
    expect(store.resumeRun("local", answer).outcome).toBe("exact-retry")
    if (decision === "interrupted") {
      const current = store.claimRun(run.id).run
      const question = current.checkpoint!.question!
      store.saveRunCheckpoint(run.id, {
        expectedExecutionGeneration: current.executionGeneration,
        expectedCheckpointRevision: current.checkpointRevision,
        checkpoint: {
          ...current.checkpoint!,
          question: { ...question, approval: { ...question.approval!, started: true } },
        },
      })
      store.interruptRunningRuns()
      store.resumeRun("local", {
        ...resume,
        idempotencyKey: createEntityId(),
        expectedCheckpointRevision: store.getRun(run.id)!.checkpointRevision,
      })
    }
    expect((await runner().execute(conversation.id, run.id)).status).toBe("completed")
    expect(calls).toHaveLength(decision === "approve" ? 2 : 1)
    if (decision === "approve")
      expect(calls[1]).toEqual({ name: "publish_report", arguments: { title: "Report", preview: false } })
    expect(requests[1]?.messages.at(-1)?.content[0]).toMatchObject({
      result: {
        value:
          decision === "approve"
            ? { text: "Success" }
            : { error: decision === "reject" ? "mcp_rejected" : "mcp_interrupted_outcome_unknown" },
      },
    })
    expect(JSON.stringify(requests)).not.toContain("fixture-private-value")
    expect(new TextDecoder().decode(await store.exportConversation(conversation.id, "json"))).not.toContain(
      "fixture-private-value",
    )
  },
)
