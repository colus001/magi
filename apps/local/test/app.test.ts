import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConversationRunner } from "@magi/chat"
import { ConversationStreamHub, ProviderCatalog, createApp } from "@magi/api"
import {
  createEntityId,
  isEntityId,
  type AdmitPromptRequest,
  type ConversationID,
  type CreateConversationResponse,
  type MessageID,
  type PartID,
  type RunID,
} from "@magi/chat/contracts"
import { LLMEvent, LLMResponse, Message, Usage, type LLMEvent as ProviderEvent } from "@magi/llm"
import { SqliteConversationStore } from "@magi/storage"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { LocalProviderAuthStore } from "../src/provider-auth"

describe("app", () => {
  let directory: string
  let path: string
  let store: SqliteConversationStore

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "magi-server-"))
    path = join(directory, "magi.db")
    store = new SqliteConversationStore(path)
  })

  afterEach(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  test("reports health", async () => {
    const app = createApp(store)
    const response = await app.request("/api/health")

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: "ok" })
    await expect((await app.request("/api/auth/config")).json()).resolves.toEqual({
      mode: "local",
      magi: { protocol: "approval-v1", revisionFormat: "markdown-v1" },
      server: { name: "Local Magi", origin: "http://localhost", mode: "local" },
    })
  })

  test("brokers cloud OAuth without exposing stored refresh credentials", async () => {
    const calls: string[] = []
    const cloudOAuth = {
      authorize: async (serverOrigin: string) => {
        calls.push(`authorize:${serverOrigin}`)
        return { id: "attempt-1", serverOrigin, url: "https://cloud.test/oauth/authorize" }
      },
      status: (serverOrigin: string) => {
        calls.push(`status:${serverOrigin}`)
        return { status: "connected" as const, expiresAt: 10_000, accountLabel: "Account" }
      },
      accessToken: async (serverOrigin: string) => {
        calls.push(`token:${serverOrigin}`)
        return "access-token"
      },
      cancel: (id: string) => {
        calls.push(`cancel:${id}`)
        return true
      },
      remove: async (serverOrigin: string) => void calls.push(`remove:${serverOrigin}`),
      handleCallback: async (request: Request) => {
        calls.push(`callback:${new URL(request.url).searchParams.get("code")}`)
        return new Response("connected", { headers: { "cache-control": "no-store" } })
      },
    }
    const app = createApp(store, { cloudOAuth })
    const json = (value: unknown) => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    })

    const authorization = await app.request("/api/auth/cloud/oauth", json({ serverOrigin: "https://cloud.test" }))
    expect(authorization.status).toBe(201)
    expect(await authorization.json()).toEqual({
      id: "attempt-1",
      serverOrigin: "https://cloud.test",
      url: "https://cloud.test/oauth/authorize",
    })
    expect(authorization.headers.get("cache-control")).toBe("no-store")
    expect(
      await (await app.request("/api/auth/cloud/oauth/status?serverOrigin=https%3A%2F%2Fcloud.test")).json(),
    ).toEqual({ status: "connected", expiresAt: 10_000, accountLabel: "Account" })
    expect(
      await (await app.request("/api/auth/cloud/oauth/token", json({ serverOrigin: "https://cloud.test" }))).json(),
    ).toEqual({ token: "access-token" })
    expect(await (await app.request("/api/auth/cloud/oauth/cancel", json({ id: "attempt-1" }))).json()).toEqual({
      cancelled: true,
    })
    expect(
      (
        await app.request("/api/auth/cloud/oauth?serverOrigin=https%3A%2F%2Fcloud.test", {
          method: "DELETE",
        })
      ).status,
    ).toBe(204)
    expect((await app.request("/api/auth/cloud/oauth/callback?code=code-1")).status).toBe(200)
    expect(calls).toEqual([
      "authorize:https://cloud.test",
      "status:https://cloud.test",
      "token:https://cloud.test",
      "cancel:attempt-1",
      "remove:https://cloud.test",
      "callback:code-1",
    ])
  })

  test("creates, lists, and restores a conversation", async () => {
    let app = createApp(store)
    const createResponse = await app.request("/api/conversations", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:3436" },
      body: JSON.stringify({ title: "Persistent conversation" }),
    })
    const created = (await createResponse.json()) as CreateConversationResponse

    expect(createResponse.status).toBe(201)
    expect(created.conversation).toMatchObject({ title: "Persistent conversation", syncMode: "local" })

    store.close()
    store = new SqliteConversationStore(path)
    app = createApp(store)

    const listResponse = await app.request("/api/conversations")
    const getResponse = await app.request(`/api/conversations/${created.conversation.id}`)
    expect(await listResponse.json()).toEqual({ conversations: [created.conversation] })
    expect(await getResponse.json()).toMatchObject({
      conversation: created.conversation,
      branches: [created.branch],
      messages: [],
      runs: [],
    })
  })

  test("renames and deletes conversations through the HTTP API", async () => {
    const created = store.createConversation({ title: "Old title" })
    const app = createApp(store)
    const renamed = await app.request(`/api/conversations/${created.conversation.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "  New title  " }),
    })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toMatchObject({ title: "New title" })

    const deleted = await app.request(`/api/conversations/${created.conversation.id}`, { method: "DELETE" })
    expect(deleted.status).toBe(204)
    expect((await app.request("/api/conversations")).status).toBe(200)
    expect(await (await app.request("/api/conversations")).json()).toEqual({ conversations: [] })
    expect((await app.request(`/api/conversations/${created.conversation.id}`)).status).toBe(404)
  })

  test("does not expose a run after its conversation is deleted", async () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.finishRun(admitted.run.id, { status: "cancelled" })
    const app = createApp(store)

    expect((await app.request(`/api/runs/${admitted.run.id}`)).status).toBe(200)
    expect((await app.request(`/api/conversations/${created.conversation.id}`, { method: "DELETE" })).status).toBe(204)
    const response = await app.request(`/api/runs/${admitted.run.id}`)

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "run_not_found" } })
  })

  test("rejects invalid JSON without writing a conversation", async () => {
    const app = createApp(store)
    const response = await app.request("/api/conversations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    })

    expect(response.status).toBe(400)
    expect(store.listConversations()).toEqual([])
  })

  test("returns errors for invalid and missing conversation IDs", async () => {
    const app = createApp(store)

    expect((await app.request("/api/conversations/not-an-id")).status).toBe(400)
    expect((await app.request(`/api/conversations/${createEntityId<ConversationID>()}`)).status).toBe(404)
  })

  test("rejects foreign origins and hostnames", async () => {
    const app = createApp(store)
    const foreignOrigin = await app.request("/api/conversations", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://example.com" },
      body: "{}",
    })
    const foreignHost = await app.request("http://example.com/api/health")

    expect(foreignOrigin.status).toBe(403)
    expect(foreignHost.status).toBe(403)
    expect(store.listConversations()).toEqual([])
  })

  test("answers preflight requests for the configured web origin", async () => {
    const response = await createApp(store).request("/api/conversations", {
      method: "OPTIONS",
      headers: {
        origin: "http://127.0.0.1:3436",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,last-event-id",
      },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:3436")
    expect(response.headers.get("access-control-allow-methods")).toContain("POST")
    expect(response.headers.get("access-control-allow-headers")).toContain("Last-Event-ID")
  })

  test("admits and schedules a prompt, then exposes and cancels its run", async () => {
    const created = store.createConversation({})
    const scheduled: Array<RunID> = []
    const runner = {
      cancel: () => false,
      schedule: (_conversationId: ConversationID, runId: RunID) => scheduled.push(runId),
    }
    const app = createApp(store, { runner })
    const input = prompt(created.conversation.id, created.branch.id)

    const promptResponse = await app.request(
      `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      },
    )
    expect(promptResponse.status).toBe(202)
    expect(scheduled).toEqual([input.runId])
    expect((await app.request(`/api/runs/${input.runId}`)).status).toBe(200)

    const cancelResponse = await app.request(`/api/runs/${input.runId}/cancel`, { method: "POST" })
    expect(cancelResponse.status).toBe(200)
    expect(await cancelResponse.json()).toMatchObject({ accepted: true, run: { status: "cancelled" } })
  })

  test("returns the same durable admission for concurrent retries and schedules it once, including after restart", async () => {
    const created = store.createConversation({})
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () => {
        calls += 1
        return response("Exactly once")
      },
    })
    const app = createApp(store, { runner })
    const input = prompt(created.conversation.id, created.branch.id)
    const url = `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`
    const request = () =>
      app.request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      })

    const [first, second] = await Promise.all([request(), request()])
    expect(first.status).toBe(202)
    expect(second.status).toBe(202)
    const firstBody = await first.json()
    const secondBody = await second.json()
    expect(secondBody).toMatchObject({
      message: { id: firstBody.message.id },
      run: { id: firstBody.run.id },
    })
    await runner.execute(created.conversation.id, input.runId)
    expect(calls).toBe(1)

    store.close()
    store = new SqliteConversationStore(path)
    let restartedSchedules = 0
    const restarted = createApp(store, {
      runner: {
        cancel: () => false,
        schedule: () => {
          restartedSchedules += 1
        },
      },
    })
    const afterRestart = await restarted.request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
    expect(afterRestart.status).toBe(202)
    expect(restartedSchedules).toBe(0)
    expect((await afterRestart.json()).run).toMatchObject({ id: input.runId, status: "completed" })
  })

  test("cancels through the HTTP boundary, aborts the fixture provider, and publishes one terminal event", async () => {
    const created = store.createConversation({})
    const terminalEvents: Array<unknown> = []
    const unsubscribe = store.subscribeConversationEvents((event) => {
      if (event.type === "run-finished") terminalEvents.push(event.data)
    })
    let providerStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve
    })
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (_request, signal) => {
        providerStarted?.()
        await new Promise<never>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        )
        throw new Error("unreachable")
      },
    })
    const app = createApp(store, { runner })
    const input = prompt(created.conversation.id, created.branch.id)
    const promptResponse = await app.request(
      `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) },
    )
    expect(promptResponse.status).toBe(202)
    await started
    const cancelResponse = await app.request(`/api/runs/${input.runId}/cancel`, { method: "POST" })
    expect(cancelResponse.status).toBe(202)
    await runner.execute(created.conversation.id, input.runId)
    expect(store.getRun(input.runId)).toMatchObject({ status: "cancelled", errorCode: "run_cancelled" })
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
    expect(terminalEvents).toHaveLength(1)
    unsubscribe()
  })

  test("keeps the fixture app local-only with no account, cloud, or sync surface", async () => {
    const app = createApp(store, {
      attachments: store,
      runner: { cancel: () => false, schedule: () => undefined },
    })
    const createdResponse = await app.request("/api/conversations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Local fixture" }),
    })
    const created = (await createdResponse.json()) as CreateConversationResponse
    expect(created.conversation.syncMode).toBe("local")

    const form = new FormData()
    form.set("file", new File([new TextEncoder().encode("local bytes")], "local.txt", { type: "text/plain" }))
    const upload = await app.request(`/api/conversations/${created.conversation.id}/attachments`, {
      method: "POST",
      body: form,
    })
    expect(upload.status).toBe(201)
    const attachment = await upload.json()
    expect(readdirSync(join(directory, "attachments"))).toContain(attachment.sha256)
    expect(await (await app.request(`/api/attachments/${attachment.id}`)).text()).toBe("local bytes")

    expect((await app.request("/api/account")).status).toBe(404)
    expect((await app.request("/api/sync")).status).toBe(404)
    expect(store.listConversationEvents(created.conversation.id).map(({ type }) => type)).not.toContain("sync")
  })

  test("accepts a catalog-declared reasoning variant for an unconventional model ID", async () => {
    const created = store.createConversation({})
    const input = prompt(created.conversation.id, created.branch.id, {
      model: { provider: "openai", model: "nova-think" },
      variant: "high",
    })
    const app = createApp(store, {
      providerCatalog: {
        get: async () => ({
          source: "built-in",
          fetchedAt: "2026-09-11T00:00:00.000Z",
          stale: false,
          providers: [
            {
              id: "openai",
              name: "OpenAI",
              environmentVariables: [],
              capabilities: { catalog: true, credentials: true, execution: true, protocols: ["responses"] },
              models: [
                {
                  id: "nova-think",
                  name: "Nova Think",
                  inputModalities: ["text"],
                  outputModalities: ["text"],
                  reasoning: true,
                  toolCalling: true,
                  attachment: false,
                },
              ],
            },
          ],
        }),
      },
      runner: { cancel: () => false, schedule: () => undefined },
    })

    const response = await app.request(
      `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) },
    )

    expect(response.status).toBe(202)
    expect(store.getRun(input.runId)?.variant).toBe("high")
  })

  test.each(["retry", "resume"] as const)(
    "schedules titles once for an explicit %s, not its transport replay",
    async (operation) => {
      const created = store.createConversation({})
      const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
      store.claimRun(admitted.run.id)
      const paused = store.pauseRun(admitted.run.id, {
        expectedExecutionGeneration: store.getRun(admitted.run.id)!.executionGeneration,
        expectedCheckpointRevision: store.getRun(admitted.run.id)!.checkpointRevision,
        pauseReason: "user_requested",
        resumeKind: "continue",
        checkpoint: {
          phase: "before-provider",
          modelSteps: 0,
          toolCallCount: 0,
          synthesisRequested: false,
          inactivityRetryUsed: false,
          afterSequence: 0,
          partialMessageIds: [],
        },
      })
      const scheduledTitles: ConversationID[] = []
      const app = createApp(store, {
        scheduleRun: () => {},
        scheduleTitle: (id) => scheduledTitles.push(id),
      })
      const body =
        operation === "resume"
          ? {
              runId: admitted.run.id,
              idempotencyKey: "title-resume",
              expectedCheckpointRevision: paused.run.checkpointRevision,
            }
          : {
              conversationId: created.conversation.id,
              branchId: created.branch.id,
              promptMessageId: admitted.message.id,
              sourceRunId: admitted.run.id,
              runId: createEntityId<RunID>(),
              idempotencyKey: "title-retry",
              model: admitted.run.model,
            }
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await app.request(`/api/runs/${admitted.run.id}/${operation}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
        expect(response.status).toBe(202)
      }
      expect(scheduledTitles).toEqual([created.conversation.id])
    },
  )

  test("retries the same prompt and stages undo through the HTTP API", async () => {
    const created = store.createConversation({})
    const source = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.finishRun(source.run.id, { status: "failed", errorCode: "provider_failure" })
    const scheduled: Array<RunID> = []
    const app = createApp(store, {
      runner: {
        cancel: () => false,
        schedule: (_conversationId, runId) => scheduled.push(runId),
      },
    })
    const retryRunId = createEntityId<RunID>()
    const retryResponse = await app.request(`/api/runs/${source.run.id}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        promptMessageId: source.message.id,
        sourceRunId: source.run.id,
        runId: retryRunId,
        idempotencyKey: "retry-http",
        model: source.run.model,
      }),
    })

    expect(retryResponse.status).toBe(202)
    expect(await retryResponse.json()).toMatchObject({ run: { id: retryRunId, promptMessageId: source.message.id } })
    expect(scheduled).toEqual([retryRunId])
    store.finishRun(retryRunId, { status: "cancelled" })

    const undoResponse = await app.request(
      `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/undo`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: created.conversation.id, branchId: created.branch.id }),
      },
    )
    expect(undoResponse.status).toBe(200)
    expect(await undoResponse.json()).toMatchObject({ boundary: { messageId: source.message.id, mode: "staged" } })
  })

  test("rejects an unsupported ChatGPT OAuth model before prompt admission", async () => {
    const created = store.createConversation({})
    const providerAuth = new LocalProviderAuthStore(join(directory, "auth.json"), {
      environment: {},
      fetchOpenAIModels: async () =>
        Response.json({
          models: [
            {
              slug: "account-model",
              display_name: "Account model",
              visibility: "list",
              supported_reasoning_levels: [{ effort: "xhigh" }],
            },
          ],
        }),
    })
    providerAuth.set("openai", {
      type: "oauth",
      methodId: "chatgpt-browser",
      refresh: "refresh",
      access: "access",
      expires: Date.now() + 60_000,
    })
    const scheduled: RunID[] = []
    const app = createApp(store, {
      providerAuth,
      providerCatalog: new ProviderCatalog({
        fetch: async () => Response.json({}),
        openAIModels: (refresh) => providerAuth.openAIModels(refresh),
      }),
      runner: {
        cancel: () => false,
        schedule: (_conversationId, runId) => {
          scheduled.push(runId)
        },
      },
    })
    const input = prompt(created.conversation.id, created.branch.id, {
      model: { provider: "openai", model: "gpt-5-nano" },
    })

    const response = await app.request(
      `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) },
    )

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "model_unsupported" } })
    expect(store.getConversation(created.conversation.id)?.messages).toEqual([])
    expect(store.getRun(input.runId)).toBeUndefined()
    const catalogResponse = await app.request("/api/catalog")
    expect(catalogResponse.headers.get("cache-control")).toBe("no-store")
    expect(
      (await catalogResponse.json()).providers
        .find((provider: { id: string }) => provider.id === "openai")
        .models.map((model: { id: string }) => model.id),
    ).toEqual(["account-model"])
    const allowed = prompt(created.conversation.id, created.branch.id, {
      model: { provider: "openai", model: "account-model" },
      variant: "xhigh",
    })
    const admitted = await app.request(
      `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(allowed) },
    )
    expect(admitted.status).toBe(202)
    expect(scheduled).toEqual([allowed.runId])
    store.finishRun(allowed.runId, { status: "cancelled" })
    const retryId = createEntityId<RunID>()
    const rejectedRetry = await app.request(`/api/runs/${allowed.runId}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        promptMessageId: allowed.messageId,
        sourceRunId: allowed.runId,
        runId: retryId,
        idempotencyKey: retryId,
        model: { provider: "openai", model: "gpt-5.7-guessed" },
      }),
    })
    expect(rejectedRetry.status).toBe(400)
    expect(await rejectedRetry.json()).toMatchObject({ error: { code: "model_unsupported" } })
    expect(store.getRun(retryId)).toBeUndefined()
    expect(scheduled).toEqual([allowed.runId])
  })

  test("does not admit a prompt when initial ChatGPT discovery is unavailable", async () => {
    const created = store.createConversation({})
    const providerAuth = new LocalProviderAuthStore(join(directory, "auth.json"), {
      environment: {},
      fetchOpenAIModels: async () => new Response("private fixture error", { status: 503 }),
    })
    providerAuth.set("openai", {
      type: "oauth",
      methodId: "chatgpt-browser",
      refresh: "refresh",
      access: "access",
      expires: Date.now() + 60_000,
    })
    const app = createApp(store, { providerAuth })
    const input = prompt(created.conversation.id, created.branch.id, {
      model: { provider: "openai", model: "gpt-5.4" },
    })
    const response = await app.request(
      `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) },
    )
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { code: "model_catalog_unavailable" } })
    expect(store.getRun(input.runId)).toBeUndefined()
    expect(store.getConversation(created.conversation.id)?.messages).toEqual([])
  })

  test("reconnects to a running response without starting another provider call", async () => {
    const created = store.createConversation({})
    const streams = new ConversationStreamHub(store)
    let calls = 0
    let release: (() => void) | undefined
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    const runner = new ConversationRunner({
      persistence: store,
      publishProgress: (event) => streams.publishProgress(event),
      providerTurn: async (_request, _signal, publish) => {
        calls++
        const events: Array<ProviderEvent> = []
        const emit = (event: ProviderEvent) => {
          events.push(event)
          publish(event)
        }
        emit(LLMEvent.textStart({ id: "answer" }))
        emit(LLMEvent.textDelta({ id: "answer", text: "Hel" }))
        await wait
        emit(LLMEvent.textDelta({ id: "answer", text: "lo" }))
        emit(LLMEvent.textEnd({ id: "answer" }))
        emit(LLMEvent.stepFinish({ index: 0, reason: "stop" }))
        emit(LLMEvent.finish({ reason: "stop" }))
        const response = LLMResponse.fromEvents(events)
        if (!response) throw new Error("Fixture response did not finish")
        return response
      },
    })
    const app = createApp(store, { runner, streams })
    const streamUrl = `/api/conversations/${created.conversation.id}/events`
    const firstResponse = await app.request(streamUrl)
    const first = readSse(firstResponse)

    try {
      expect(firstResponse.headers.get("content-type")).toContain("text/event-stream")
      const initial = await first.next()
      expect(initial.event).toBe("snapshot")
      const initialCursor = initial.id
      expect(initialCursor).toBeDefined()

      const input = prompt(created.conversation.id, created.branch.id)
      const promptResponse = await app.request(
        `/api/conversations/${created.conversation.id}/branches/${created.branch.id}/prompts`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
      )
      expect(promptResponse.status).toBe(202)
      const firstProgress = await first.until((event) => event.event === "progress")
      expect(JSON.parse(firstProgress.data)).toMatchObject({ runId: input.runId, sequence: 1, text: "Hel" })
      await first.cancel()

      const reconnectResponse = await app.request(streamUrl, { headers: { "last-event-id": initialCursor ?? "" } })
      const reconnect = readSse(reconnectResponse)
      try {
        const replayed: Array<string> = []
        let restored = await reconnect.next()
        while (restored.event !== "progress-snapshot") {
          if (restored.event === "change") replayed.push(JSON.parse(restored.data).type)
          restored = await reconnect.next()
        }
        expect(replayed).toEqual(["prompt-admitted", "run-started"])
        const restoredProgress = JSON.parse(restored.data)
        expect(restoredProgress).toMatchObject({
          runId: input.runId,
          sequence: 1,
          parts: [{ id: expect.any(String), type: "text", text: "Hel" }],
        })
        expect(isEntityId(restoredProgress.parts[0].id)).toBe(true)

        release?.()
        const finished = await reconnect.until(
          (event) => event.event === "change" && JSON.parse(event.data).type === "run-finished",
        )
        expect(JSON.parse(finished.data)).toMatchObject({ data: { runId: input.runId, status: "completed" } })
        expect(calls).toBe(1)
        expect(store.getConversation(created.conversation.id)?.messages.at(-1)).toMatchObject({
          message: { status: "complete" },
          parts: [{ content: { type: "text", text: "Hello" } }],
        })
      } finally {
        await reconnect.cancel()
      }
    } finally {
      release?.()
      streams.close()
    }
  })

  test("rejects malformed stream cursors and replaces future cursors with a snapshot", async () => {
    const created = store.createConversation({})
    const streams = new ConversationStreamHub(store)
    const app = createApp(store, { streams })

    try {
      expect((await app.request(`/api/conversations/${created.conversation.id}/events?cursor=bad`)).status).toBe(400)
      const response = await app.request(`/api/conversations/${created.conversation.id}/events?cursor=999999`)
      const events = readSse(response)
      try {
        const snapshot = await events.next()
        expect(snapshot.event).toBe("snapshot")
        expect(Number(snapshot.id)).toBeLessThan(999999)
      } finally {
        await events.cancel()
      }
    } finally {
      streams.close()
    }
  })

  test("closes active conversation streams when the stream hub stops", async () => {
    const created = store.createConversation({})
    const streams = new ConversationStreamHub(store)
    const response = await createApp(store, { streams }).request(`/api/conversations/${created.conversation.id}/events`)
    if (!response.body) throw new Error("Expected an SSE response body")
    const reader = response.body.getReader()

    expect((await reader.read()).done).toBe(false)
    streams.close()
    expect((await reader.read()).done).toBe(true)
    expect(
      (await createApp(store, { streams }).request(`/api/conversations/${created.conversation.id}/events`)).status,
    ).toBe(503)
  })

  test("connects and disconnects providers without returning API keys", async () => {
    const providerAuth = new LocalProviderAuthStore(join(directory, "auth.json"), {
      environment: { OPENAI_API_KEY: "environment-secret" },
    })
    const app = createApp(store, { providerAuth })

    const initial = await app.request("/api/providers")
    const initialProviders = ((await initial.json()) as { providers: ReadonlyArray<unknown> }).providers
    expect(initialProviders.slice(0, 3)).toEqual([
      { provider: "openai", configured: true, source: "environment", authentication: "api-key" },
      { provider: "anthropic", configured: false },
      { provider: "google", configured: false },
    ])

    const connect = await app.request("/api/auth/anthropic", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "api", key: "stored-secret" }),
    })
    expect(connect.status).toBe(204)
    const connected = await app.request("/api/providers")
    const publicBody = await connected.text()
    expect(publicBody).not.toContain("environment-secret")
    expect(publicBody).not.toContain("stored-secret")
    expect(JSON.parse(publicBody).providers[1]).toEqual({
      provider: "anthropic",
      configured: true,
      source: "stored",
      authentication: "api-key",
    })

    expect((await app.request("/api/auth/anthropic", { method: "DELETE" })).status).toBe(204)
    const disconnected = (await (await app.request("/api/providers")).json()) as {
      providers: ReadonlyArray<{ readonly configured: boolean }>
    }
    expect(disconnected.providers.slice(0, 3)).toMatchObject([
      { configured: true },
      { configured: false },
      { configured: false },
    ])
  })

  test("waits for asynchronous provider credential persistence", async () => {
    let configured = false
    let release!: () => void
    let markStarted!: () => void
    let started = new Promise<void>((resolve) => (markStarted = resolve))
    const waitForPersistence = () =>
      new Promise<void>((resolve) => {
        release = resolve
        markStarted()
      })
    const providerAuth = {
      statuses: () => [],
      isModelAllowed: () => true,
      set: async () => {
        await waitForPersistence()
        configured = true
      },
      remove: async () => {
        await waitForPersistence()
        configured = false
      },
    }
    const app = createApp(store, { providerAuth })
    const save = app.request("/api/auth/anthropic", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "api", key: "secret" }),
    })
    await started
    expect(configured).toBe(false)
    release()
    expect((await save).status).toBe(204)
    expect(configured).toBe(true)

    started = new Promise<void>((resolve) => (markStarted = resolve))
    const remove = app.request("/api/auth/anthropic", { method: "DELETE" })
    await started
    expect(configured).toBe(true)
    release()
    expect((await remove).status).toBe(204)
    expect(configured).toBe(false)
  })

  test("exposes OpenAI login methods and keeps OAuth credentials server-owned", async () => {
    const providerAuth = new LocalProviderAuthStore(join(directory, "auth.json"), { environment: {} })
    const openaiOAuth = {
      methods: () => [
        { id: "chatgpt-browser" as const, type: "oauth" as const, label: "ChatGPT Pro/Plus (browser)" },
        { id: "chatgpt-headless" as const, type: "oauth" as const, label: "ChatGPT Pro/Plus (headless)" },
        { id: "api-key" as const, type: "api" as const, label: "API key" },
      ],
      authorize: async () => ({ id: "attempt", url: "https://auth.openai.test", instructions: "Authorize" }),
      status: (id: string) => (id === "attempt" ? ({ status: "pending" as const } as const) : undefined),
      cancel: (id: string) => id === "attempt",
    }
    const app = createApp(store, { providerAuth, openaiOAuth })

    const methods = await app.request("/api/auth/openai/methods")
    expect(await methods.json()).toEqual({ methods: openaiOAuth.methods() })

    const start = await app.request("/api/auth/openai/oauth", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method: "chatgpt-browser" }),
    })
    expect(start.status).toBe(201)
    expect(await start.json()).toEqual({ id: "attempt", url: "https://auth.openai.test", instructions: "Authorize" })
    expect(await (await app.request("/api/auth/openai/oauth/attempt")).json()).toEqual({ status: "pending" })
    expect(await (await app.request("/api/auth/openai/oauth/attempt", { method: "DELETE" })).json()).toEqual({
      cancelled: true,
    })

    const directOAuth = await app.request("/api/auth/openai", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "oauth",
        methodId: "chatgpt-browser",
        refresh: "browser-must-not-submit-this",
        access: "browser-must-not-submit-this",
        expires: 1,
      }),
    })
    expect(directOAuth.status).toBe(400)
    expect((await directOAuth.text()).includes("browser-must-not-submit-this")).toBe(false)
  })

  test("exposes catalog-only providers but rejects their credentials", async () => {
    const providerAuth = new LocalProviderAuthStore(join(directory, "auth.json"), { environment: {} })
    const providerCatalog = new ProviderCatalog({
      fetch: async () =>
        new Response(
          JSON.stringify({
            acme: {
              id: "acme",
              name: "Acme",
              env: [],
              models: {
                "acme-chat": { id: "acme-chat", name: "Acme Chat", limit: { context: 1000, output: 100 } },
              },
            },
          }),
        ),
      now: () => 1_000,
    })
    const app = createApp(store, { providerAuth, providerCatalog })

    const catalog = await app.request("/api/catalog")
    expect(catalog.status).toBe(200)
    expect(await catalog.json()).toMatchObject({
      providers: expect.arrayContaining([
        expect.objectContaining({
          id: "acme",
          capabilities: expect.objectContaining({ execution: false, credentials: false }),
        }),
      ]),
    })

    const credential = await app.request("/api/auth/acme", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "api", key: "must-not-be-accepted" }),
    })
    expect(credential.status).toBe(400)
  })
})

const prompt = (
  conversationId: AdmitPromptRequest["conversationId"],
  branchId: AdmitPromptRequest["branchId"],
  overrides: Partial<AdmitPromptRequest> = {},
): AdmitPromptRequest => ({
  conversationId,
  branchId,
  messageId: createEntityId<MessageID>(),
  partId: createEntityId<PartID>(),
  runId: createEntityId<RunID>(),
  idempotencyKey: createEntityId(),
  model: { provider: "openai", model: "gpt-5" },
  text: "Hello",
  ...overrides,
})

interface SseEvent {
  readonly event: string
  readonly data: string
  readonly id?: string
}

const readSse = (response: Response) => {
  if (!response.body) throw new Error("Expected an SSE response body")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  const next = async (): Promise<SseEvent> => {
    while (!buffer.includes("\n\n")) {
      const chunk = await reader.read()
      if (chunk.done) throw new Error("SSE stream ended before the expected event")
      buffer += decoder.decode(chunk.value, { stream: true })
    }
    const boundary = buffer.indexOf("\n\n")
    const frame = buffer.slice(0, boundary)
    buffer = buffer.slice(boundary + 2)
    const fields = Object.fromEntries(
      frame.split("\n").map((line) => {
        const separator = line.indexOf(":")
        return [line.slice(0, separator), line.slice(separator + 1).trimStart()]
      }),
    )
    if (!fields.event || fields.data === undefined) throw new Error(`Invalid SSE frame: ${frame}`)
    return { event: fields.event, data: fields.data, ...(fields.id === undefined ? {} : { id: fields.id }) }
  }

  return {
    next,
    until: async (matches: (event: SseEvent) => boolean) => {
      for (;;) {
        const event = await next()
        if (matches(event)) return event
      }
    },
    cancel: () => reader.cancel(),
  }
}

const response = (text: string) =>
  new LLMResponse({
    message: Message.assistant(text),
    events: [],
    finishReason: "stop",
    usage: new Usage({ inputTokens: 1, outputTokens: 1, totalTokens: 2 }),
  })
