import { serve } from "@hono/node-server"
import { createServer, request } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Hono } from "hono"
import { afterEach, expect, test } from "vitest"
import { DesktopWebfetchBroker, ResearchService, createDesktopWebfetchRoutes, generateProviderTurn } from "@magi/api"
import { ConversationRunner, researchToolDefinitionsForSearch } from "@magi/chat"
import { createEntityId, type PageReadActivity } from "@magi/chat/contracts"
import { SqliteConversationStore } from "@magi/storage"
import { DesktopWebfetchClient } from "../src/desktop-webfetch"
import { CloudOAuthService, FileCloudOAuthCredentialStore } from "../src/cloud-auth"
import { createCloudResearchDispatcher } from "../../cloud/src/desktop-webfetch"

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture(failActivityObserver = false) {
  let pageReads = 0
  let pageStatus = 200
  let pageStalled = false
  let redirected = false
  let responsesClosed = 0
  let failPolls = false
  let pollStarted = false
  const page = createServer((req, res) => {
    pageReads++
    res.on("close", () => responsesClosed++)
    if (pageStalled) return
    if (redirected) return res.writeHead(302, { location: "http://127.0.0.1/private" }).end()
    expect(req.headers.authorization).toBeUndefined()
    expect(req.headers.cookie).toBeUndefined()
    res.writeHead(pageStatus, { "content-type": "text/html" }).end("<h1>Desktop evidence</h1><p>Fixture source</p>")
  })
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve))
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        page.closeAllConnections()
        page.close(() => resolve())
      }),
  )
  const address = page.address()
  if (!address || typeof address === "string") throw new Error("Missing page address")
  const reader = new ResearchService(
    { key: () => undefined },
    {
      resolve4: async () => ["93.184.216.34"],
      resolve6: async () => [],
      timeoutMs: 5000,
      // Replace the fixture socket, retaining URL policy, DNS pinning, redirects and extraction.
      request: (_protocol, options, response) =>
        request({ ...options, hostname: "127.0.0.1", port: address.port, agent: false }, response),
    },
    { mode: "cloud" },
  )
  const broker = new DesktopWebfetchBroker({ pollMs: 50, claimMs: 2000, executionMs: 2000 })
  cleanup.push(() => broker.close())
  const app = new Hono()
  let origin = ""
  let refreshes = 0
  let providerCalls = 0
  const providerBodies: string[] = []
  app.get("/api/auth/config", (c) =>
    c.json({
      oauth: {
        clientId: "magi",
        authorizationEndpoint: `${origin}/oauth/authorize`,
        tokenEndpoint: `${origin}/oauth/token`,
        revocationEndpoint: `${origin}/oauth/revoke`,
      },
    }),
  )
  app.post("/oauth/token", async (c) => {
    const form = new URLSearchParams(await c.req.text())
    expect(form.get("refresh_token")).toBe("fixture-refresh")
    refreshes++
    return c.json({ access_token: "fixture-access", refresh_token: "fixture-rotated", expires_in: 600 })
  })
  app.use("/api/desktop/*", async (c, next) => {
    if (c.req.header("authorization") !== "Bearer fixture-access") return c.body(null, 401)
    if (c.req.path.endsWith("/poll")) {
      pollStarted = true
      if (failPolls) return c.body(null, 503)
    }
    await next()
  })
  app.route("/api/desktop/webfetch", createDesktopWebfetchRoutes(broker))
  app.post("/v1/chat/completions", async (c) => {
    providerBodies.push(await c.req.text())
    providerCalls++
    const tool = providerCalls === 1
    const delta = tool
      ? {
          tool_calls: [
            {
              index: 0,
              id: "page-call",
              type: "function",
              function: { name: "webfetch", arguments: JSON.stringify({ url: "https://public.example/page" }) },
            },
          ],
        }
      : { content: "Answer from the source" }
    const events = [
      { id: "fixture", choices: [{ index: 0, delta, finish_reason: null }] },
      { id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] },
    ]
    return c.body(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", 200, {
      "content-type": "text/event-stream",
    })
  })
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const value = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info) => {
      origin = `http://127.0.0.1:${info.port}`
      resolve(value)
    })
  })
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        if ("closeAllConnections" in server) server.closeAllConnections()
        server.close(() => resolve())
      }),
  )
  const directory = mkdtempSync(join(tmpdir(), "magi-desktop-webfetch-"))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const credentials = new FileCloudOAuthCredentialStore(join(directory, "cloud-auth.json"))
  await credentials.set(origin, { accessToken: "expired-fixture", refreshToken: "fixture-refresh", expiresAt: 0 })
  const auth = new CloudOAuthService(credentials, {
    callbackOrigin: () => "http://127.0.0.1:4121/api/auth/cloud/oauth/callback",
  })
  cleanup.push(() => auth.dispose())
  const client = new DesktopWebfetchClient({ auth, reader, retryMs: 10 })
  cleanup.push(() => client.close())
  let cloudReads = 0
  const activityStates: Array<PageReadActivity["state"] | undefined> = []
  const dispatch = createCloudResearchDispatcher(
    {
      searchWeb: async () => ({ provider: "exa", results: [] }),
      readPage: async (input) => {
        cloudReads++
        return {
          url: input.url,
          finalUrl: input.url,
          contentType: "text/plain",
          format: "markdown",
          content: "Cloud evidence",
          start: 0,
          end: 14,
          totalCharacters: 14,
          hasMore: false,
          sourceTruncated: false,
        }
      },
    },
    broker,
    (_conversationId, _runId, _toolCallId, activity) => {
      activityStates.push(activity?.state)
      if (failActivityObserver) throw new Error("Fixture activity observer disconnected")
    },
  )
  client.selectCloud(origin)
  // Registration precedes delivery of the worker ID. Wait until the client can also disconnect it.
  await expect.poll(() => pollStarted && broker.connected()).toBe(true)
  return {
    broker,
    client,
    dispatch,
    origin,
    credentials,
    pageReads: () => pageReads,
    cloudReads: () => cloudReads,
    refreshes: () => refreshes,
    providerCalls: () => providerCalls,
    providerBodies,
    activityStates,
    responsesClosed: () => responsesClosed,
    failPolls: (value: boolean) => {
      failPolls = value
    },
    status: (status: number) => {
      pageStatus = status
    },
    stall: () => {
      pageStalled = true
    },
    redirect: () => {
      redirected = true
    },
  }
}

const call = { id: "page-call", name: "webfetch", input: { url: "https://public.example/page" } }

test("activity observer failures cannot change Desktop execution or its result", async () => {
  const f = await fixture(true)
  const result = await f.dispatch(call, new AbortController().signal, {
    conversationId: createEntityId(),
    parentRunId: createEntityId(),
    parentBranchId: createEntityId(),
    parentModel: { provider: "openai", model: "gpt-5" },
  })
  expect(result.result).toMatchObject({ execution: "desktop" })
  expect(f.pageReads()).toBe(1)
  expect(f.cloudReads()).toBe(0)
  expect(f.activityStates).toEqual(["desktop-requested", "desktop-reading", undefined])
})

test("real outbound HTTP delivery refreshes OAuth and reads public pages on Desktop", async () => {
  const f = await fixture()
  const result = await f.dispatch(call, new AbortController().signal)
  expect(result.result).toMatchObject({ execution: "desktop", content: "# Desktop evidence\n\nFixture source" })
  expect(JSON.stringify(result)).not.toContain("fixture-access")
  expect(f.pageReads()).toBe(1)
  expect(f.cloudReads()).toBe(0)
  expect(f.refreshes()).toBe(1)
  expect(f.credentials.get(f.origin)?.refreshToken).toBe("fixture-rotated")
})

test("disconnect falls back to Cloud; a site HTTP error stays a Desktop result", async () => {
  const f = await fixture()
  f.status(403)
  expect((await f.dispatch(call, new AbortController().signal)).result).toEqual({
    type: "error",
    code: "http_status",
    value: "Page request failed (HTTP 403)",
    execution: "desktop",
  })
  expect(f.cloudReads()).toBe(0)
  await f.client.close()
  expect(f.broker.connected()).toBe(false)
  expect((await f.dispatch(call, new AbortController().signal)).result).toMatchObject({
    content: "Cloud evidence",
    execution: "cloud",
  })
  expect(f.cloudReads()).toBe(1)
})

test("Desktop range reads preserve offsets, formatting and continuation metadata", async () => {
  const f = await fixture()
  const first = await f.dispatch(
    { ...call, input: { ...call.input, format: "text", start: 2, maxCharacters: 8 } },
    new AbortController().signal,
  )
  expect(first.result).toMatchObject({ execution: "desktop", format: "text", start: 2, end: 10, hasMore: true })
  const next = await f.dispatch(
    { ...call, input: { ...call.input, format: "text", start: 10, maxCharacters: 8 } },
    new AbortController().signal,
  )
  expect(next.result).toMatchObject({ execution: "desktop", format: "text", start: 10, end: 18, hasMore: true })
  expect(f.pageReads()).toBe(2)
  expect(f.cloudReads()).toBe(0)
})

test("delivery reconnects after a failed poll without resubmitting completed reads", async () => {
  const f = await fixture()
  expect((await f.dispatch(call, new AbortController().signal)).result).toMatchObject({ execution: "desktop" })
  f.failPolls(true)
  await expect.poll(() => f.broker.connected()).toBe(false)
  f.failPolls(false)
  await expect.poll(() => f.broker.connected()).toBe(true)
  expect((await f.dispatch(call, new AbortController().signal)).result).toMatchObject({ execution: "desktop" })
  expect(f.pageReads()).toBe(2)
  expect(f.cloudReads()).toBe(0)
})

test("selecting another Cloud drains the old connection and binds requests to the new origin", async () => {
  const first = await fixture()
  const second = await fixture()
  await second.client.close()
  expect(second.broker.connected()).toBe(false)
  await first.credentials.set(second.origin, second.credentials.get(second.origin)!)
  first.client.selectCloud(second.origin)
  await expect.poll(() => first.broker.connected()).toBe(false)
  await expect.poll(() => second.broker.connected()).toBe(true)
  first.client.disconnect(first.origin)
  expect((await second.dispatch(call, new AbortController().signal)).result).toMatchObject({ execution: "desktop" })
  expect(first.pageReads()).toBe(1)
  expect(second.pageReads()).toBe(0)
  expect((await first.dispatch(call, new AbortController().signal)).result).toMatchObject({ execution: "cloud" })
})

test("Desktop remote reads reject a private redirect without contacting that destination", async () => {
  const f = await fixture()
  f.redirect()
  expect((await f.dispatch(call, new AbortController().signal)).result).toMatchObject({
    type: "error",
    code: "redirect_destination_restricted",
    execution: "desktop",
  })
  expect(f.pageReads()).toBe(1)
  expect(f.cloudReads()).toBe(0)
})

test("losing Desktop during a page read falls back without accepting a stale result", async () => {
  const f = await fixture()
  f.stall()
  const reading = f.dispatch(call, new AbortController().signal)
  await expect.poll(() => f.pageReads()).toBe(1)
  await f.client.close()
  expect((await reading).result).toMatchObject({ content: "Cloud evidence", execution: "cloud" })
  expect(f.cloudReads()).toBe(1)
  expect(f.pageReads()).toBe(1)
})

test("cancelling a delivered read propagates to Desktop without starting Cloud fallback", async () => {
  const f = await fixture()
  f.stall()
  const controller = new AbortController()
  const reading = f.dispatch(call, controller.signal)
  const rejection = expect(reading).rejects.toMatchObject({ name: "AbortError" })
  await expect.poll(() => f.pageReads()).toBe(1)
  controller.abort()
  await rejection
  expect(f.cloudReads()).toBe(0)
  await expect.poll(() => f.responsesClosed(), { timeout: 2000 }).toBe(1)
})

test("actual provider continuation uses one durable Desktop result after pause and Continue", async () => {
  const f = await fixture()
  const store = new SqliteConversationStore(":memory:")
  cleanup.push(() => store.shutdown())
  const created = store.createConversation({})
  const admitted = store.admitPrompt("local", {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: { provider: "openai", model: "gpt-5", protocol: "chat" },
    text: "Read a page",
  })
  const runner: ConversationRunner = new ConversationRunner({
    persistence: store,
    providerConfigurations: { openai: { apiKey: "fixture-provider", baseURL: `${f.origin}/v1` } },
    providerTurn: generateProviderTurn,
    toolDefinitions: () => researchToolDefinitionsForSearch(false),
    dispatchTool: async (tool, signal, context) => {
      const result = await f.dispatch(tool, signal, context)
      await runner.requestPause(admitted.run.id, store.getRun(admitted.run.id)!.executionGeneration)
      return result
    },
  })
  cleanup.push(() => runner.shutdown())
  const paused = await runner.execute(created.conversation.id, admitted.run.id)
  expect(paused.status).toBe("paused")
  expect(f.pageReads()).toBe(1)
  store.resumeRun("local", {
    runId: paused.id,
    idempotencyKey: createEntityId(),
    expectedCheckpointRevision: paused.checkpointRevision,
  })
  expect((await runner.execute(created.conversation.id, paused.id)).status).toBe("completed")
  expect(f.pageReads()).toBe(1)
  expect(f.providerCalls()).toBe(2)
  expect(f.activityStates).toEqual(["desktop-requested", "desktop-reading", undefined])
  expect(f.providerBodies[1]).toContain("Desktop evidence")
  const results = store
    .getConversation(created.conversation.id)!
    .messages.flatMap(({ parts }) => parts.filter(({ content }) => content.type === "tool-result"))
  expect(results).toHaveLength(1)
  expect(results[0].content).toMatchObject({ result: { execution: "desktop" } })
})
