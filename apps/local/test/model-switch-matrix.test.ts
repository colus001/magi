import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConversationRunner } from "@magi/chat"
import {
  createEntityId,
  type BranchID,
  type ConversationID,
  type MessageID,
  type ModelSelection,
  type PartID,
  type RunID,
} from "@magi/chat/contracts"
import { SqliteConversationStore } from "@magi/storage"
import { afterEach, describe, expect, test } from "vitest"
import { generateProviderTurn } from "../src/provider-turn"

type FixtureRequest = { readonly url: string; readonly body: Record<string, unknown> }

const sse = (...events: ReadonlyArray<unknown>) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")

const bodyOf = async (request: IncomingMessage) => {
  const chunks: Array<Buffer> = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
}

const modelIn = (body: Record<string, unknown>) =>
  typeof body.model === "string" ? body.model : typeof body.contents === "object" ? "gemini-fixture" : "unknown"

const fixtureResponse = (url: string, body: Record<string, unknown>) => {
  const model = modelIn(body)
  const text = `visible-${model}`
  const reasoning = `reasoning-${model}`
  if (url.includes("streamGenerateContent"))
    return sse({
      candidates: [
        {
          content: {
            role: "model",
            parts: [{ text: reasoning, thought: true, thoughtSignature: `opaque-google-${model}` }, { text }],
          },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 5, thoughtsTokenCount: 2, totalTokenCount: 18 },
    })
  if (url.endsWith("/responses"))
    return sse(
      { type: "response.output_item.added", item: { type: "reasoning", id: `opaque-reasoning-${model}` } },
      {
        type: "response.reasoning_summary_text.delta",
        item_id: `opaque-reasoning-${model}`,
        summary_index: 0,
        delta: reasoning,
      },
      {
        type: "response.output_item.done",
        item: {
          type: "reasoning",
          id: `opaque-reasoning-${model}`,
          encrypted_content: `opaque-encrypted-${model}`,
        },
      },
      { type: "response.output_text.delta", item_id: `opaque-message-${model}`, delta: text },
      {
        type: "response.completed",
        response: {
          id: `opaque-response-${model}`,
          usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 },
        },
      },
    )
  if (url.endsWith("/messages"))
    return sse(
      {
        type: "message_start",
        message: { id: `opaque-message-${model}`, usage: { input_tokens: 11, output_tokens: 0 } },
      },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: reasoning } },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: `opaque-anthropic-${model}` },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } },
      { type: "message_stop" },
    )
  return (
    sse(
      { choices: [{ delta: { role: "assistant", content: text } }] },
      {
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      },
    ) + "data: [DONE]\n\n"
  )
}

const startFixture = async (handler: (request: FixtureRequest, response: ServerResponse) => void) => {
  const requests: Array<FixtureRequest> = []
  const server = createServer(async (request, response) => {
    const body = await bodyOf(request)
    const fixtureRequest = { url: request.url ?? "", body }
    requests.push(fixtureRequest)
    handler(fixtureRequest, response)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Fixture server did not expose a TCP address")
  return { server, requests, baseURL: `http://127.0.0.1:${address.port}` }
}

const closeFixture = async (server: Server) => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
}

const admit = (
  store: SqliteConversationStore,
  conversationId: ConversationID,
  branchId: BranchID,
  model: ModelSelection,
  text: string,
  idempotencyKey: string,
) =>
  store.admitPrompt("local", {
    conversationId,
    branchId,
    messageId: createEntityId<MessageID>(),
    partId: createEntityId<PartID>(),
    runId: createEntityId<RunID>(),
    idempotencyKey,
    model,
    text,
  })

const selections = {
  google: { provider: "google", model: "gemini-fixture" } satisfies ModelSelection,
  responses: { provider: "openai", model: "responses-fixture", protocol: "responses" } satisfies ModelSelection,
  anthropic: { provider: "anthropic", model: "anthropic-fixture" } satisfies ModelSelection,
}

const pairCases = [
  ["google -> responses", selections.google, selections.responses],
  ["responses -> google", selections.responses, selections.google],
  ["google -> anthropic", selections.google, selections.anthropic],
  ["anthropic -> google", selections.anthropic, selections.google],
  ["responses -> anthropic", selections.responses, selections.anthropic],
  ["anthropic -> responses", selections.anthropic, selections.responses],
] as const

const allStrings = (value: unknown): Array<string> => {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value.flatMap(allStrings)
  if (value && typeof value === "object") return Object.values(value).flatMap(allStrings)
  return []
}

describe("actual provider transport model-switch matrix", () => {
  const servers: Array<Server> = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(closeFixture))
  })

  test.each(pairCases)("preserves visible history for %s", async (_name, firstModel, secondModel) => {
    const fixture = await startFixture(({ url, body }, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" }).end(fixtureResponse(url, body))
    })
    servers.push(fixture.server)
    const store = new SqliteConversationStore(":memory:")
    try {
      const created = store.createConversation({})
      const runner = new ConversationRunner({
        persistence: store,
        providerTurn: generateProviderTurn,
        contextLimits: async () => ({ contextWindow: 200_000, maxOutputTokens: 64_000 }),
        providerConfigurations: {
          google: { apiKey: "fixture-key", baseURL: `${fixture.baseURL}/v1beta` },
          openai: { apiKey: "fixture-key", baseURL: `${fixture.baseURL}/v1` },
          anthropic: { apiKey: "fixture-key", baseURL: `${fixture.baseURL}/v1` },
        },
      })
      const first = admit(store, created.conversation.id, created.branch.id, firstModel, "first prompt", "matrix-first")
      expect(await runner.execute(created.conversation.id, first.run.id)).toMatchObject({
        status: "completed",
        model: firstModel,
      })
      const second = admit(
        store,
        created.conversation.id,
        created.branch.id,
        secondModel,
        "second prompt",
        "matrix-second",
      )
      expect(await runner.execute(created.conversation.id, second.run.id)).toMatchObject({
        status: "completed",
        model: secondModel,
      })

      expect(fixture.requests).toHaveLength(2)
      const firstReply = `visible-${modelIn(fixture.requests[0]!.body)}`
      const secondWireStrings = allStrings(fixture.requests[1]!.body)
      expect(secondWireStrings).toContain(firstReply)
      expect(secondWireStrings).toContain("first prompt")
      expect(JSON.stringify(fixture.requests[1]!.body)).not.toContain("opaque-")
      expect(JSON.stringify(fixture.requests[1]!.body)).not.toContain("previous_response_id")

      const snapshot = store.getConversation(created.conversation.id)!
      expect(snapshot.messages).toHaveLength(4)
      expect(snapshot.messages[1]?.parts.map(({ content }) => content)).toEqual([
        { type: "reasoning", text: `reasoning-${modelIn(fixture.requests[0]!.body)}` },
        { type: "text", text: firstReply },
      ])
      expect(snapshot.messages[1]?.message).toMatchObject({
        provider: firstModel.provider,
        model: firstModel.model,
        usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
      })
      expect(snapshot.messages[3]?.message).toMatchObject({ provider: secondModel.provider, model: secondModel.model })
    } finally {
      store.close()
    }
  })

  test("switches Responses to Chat to Responses with exact protocol endpoints", async () => {
    const fixture = await startFixture(({ url, body }, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" }).end(fixtureResponse(url, body))
    })
    servers.push(fixture.server)
    const store = new SqliteConversationStore(":memory:")
    try {
      const created = store.createConversation({})
      const runner = new ConversationRunner({
        persistence: store,
        providerTurn: generateProviderTurn,
        providerConfigurations: { openai: { apiKey: "fixture-key", baseURL: `${fixture.baseURL}/v1` } },
      })
      const models: ReadonlyArray<ModelSelection> = [
        { provider: "openai", model: "responses-one", protocol: "responses" },
        { provider: "openai", model: "chat-two", protocol: "chat" },
        { provider: "openai", model: "responses-three", protocol: "responses" },
      ]
      for (const [index, model] of models.entries()) {
        const run = admit(
          store,
          created.conversation.id,
          created.branch.id,
          model,
          `prompt-${index}`,
          `protocol-${index}`,
        )
        await runner.execute(created.conversation.id, run.run.id)
      }
      expect(fixture.requests.map(({ url }) => url.split("?")[0])).toEqual([
        "/v1/responses",
        "/v1/chat/completions",
        "/v1/responses",
      ])
      expect(fixture.requests.map(({ body }) => body.model)).toEqual(["responses-one", "chat-two", "responses-three"])
    } finally {
      store.close()
    }
  })

  test.each(["azure", "xai"] as const)(
    "restores the selected %s chat endpoint after SQLite restart",
    async (provider) => {
      const fixture = await startFixture(({ url, body }, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" }).end(fixtureResponse(url, body))
      })
      servers.push(fixture.server)
      const directory = mkdtempSync(join(tmpdir(), "magi-model-switch-"))
      const path = join(directory, "conversation.db")
      let store = new SqliteConversationStore(path)
      try {
        const created = store.createConversation({})
        const model = { provider, model: `${provider}-chat`, protocol: "chat" } satisfies ModelSelection
        const run = admit(
          store,
          created.conversation.id,
          created.branch.id,
          model,
          "restart prompt",
          `${provider}-restart`,
        )
        store.close()
        store = new SqliteConversationStore(path)
        const runner = new ConversationRunner({
          persistence: store,
          providerTurn: generateProviderTurn,
          providerConfigurations:
            provider === "azure"
              ? { azure: { apiKey: "fixture-key", baseURL: fixture.baseURL } }
              : { xai: { apiKey: "fixture-key", baseURL: fixture.baseURL } },
        })
        const result = await runner.execute(created.conversation.id, run.run.id)
        expect(result).toMatchObject({ status: "completed", model })
        expect(fixture.requests).toHaveLength(1)
        expect(fixture.requests[0]!.url.split("?")[0]).toBe("/chat/completions")
        expect(fixture.requests[0]!.body.model).toBe(model.model)
        expect(store.getRun(run.run.id)?.model).toEqual(model)
      } finally {
        store.close()
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  test("does not mutate a blocked request or admit a second active branch run", async () => {
    let release: (() => void) | undefined
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const fixture = await startFixture(async ({ url, body }, response) => {
      if (fixture.requests.length === 1) await blocked
      response.writeHead(200, { "content-type": "text/event-stream" }).end(fixtureResponse(url, body))
    })
    servers.push(fixture.server)
    const store = new SqliteConversationStore(":memory:")
    try {
      const created = store.createConversation({})
      const runner = new ConversationRunner({
        persistence: store,
        providerTurn: generateProviderTurn,
        providerConfigurations: { openai: { apiKey: "fixture-key", baseURL: `${fixture.baseURL}/v1` } },
      })
      const firstModel = { provider: "openai", model: "blocked-first", protocol: "responses" } satisfies ModelSelection
      const secondModel = { provider: "openai", model: "next-model", protocol: "responses" } satisfies ModelSelection
      const first = admit(
        store,
        created.conversation.id,
        created.branch.id,
        firstModel,
        "blocked prompt",
        "blocked-first",
      )
      const executing = runner.execute(created.conversation.id, first.run.id)
      await expect(
        Promise.resolve().then(() =>
          admit(store, created.conversation.id, created.branch.id, secondModel, "next prompt", "blocked-second"),
        ),
      ).rejects.toThrow()
      await new Promise<void>((resolve) => {
        const check = () => (fixture.requests.length > 0 ? resolve() : setTimeout(check, 1))
        check()
      })
      const originalBody = JSON.stringify(fixture.requests[0]!.body)
      release?.()
      await expect(executing).resolves.toMatchObject({ status: "completed", model: firstModel })
      const second = admit(
        store,
        created.conversation.id,
        created.branch.id,
        secondModel,
        "next prompt",
        "blocked-second",
      )
      await expect(runner.execute(created.conversation.id, second.run.id)).resolves.toMatchObject({
        status: "completed",
        model: secondModel,
      })
      expect(JSON.stringify(fixture.requests[0]!.body)).toBe(originalBody)
      expect(fixture.requests.map(({ body }) => body.model)).toEqual(["blocked-first", "next-model"])
    } finally {
      store.close()
    }
  })

  test.each([
    [401, { error: { message: "fixture-secret unauthorized" } }],
    [404, { error: { message: "fixture-secret missing" } }],
    [429, { error: { code: "quota_exceeded", message: "fixture-secret quota" } }],
    [400, { error: { message: "fixture-secret context length exceeded" } }],
  ] as const)("does not retry or expose details for HTTP %s", async (status, payload) => {
    const fixture = await startFixture((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload))
    })
    servers.push(fixture.server)
    const store = new SqliteConversationStore(":memory:")
    try {
      const created = store.createConversation({})
      const model = { provider: "openai", model: "failure-model", protocol: "responses" } satisfies ModelSelection
      const run = admit(store, created.conversation.id, created.branch.id, model, "failure prompt", `failure-${status}`)
      const result = await new ConversationRunner({
        persistence: store,
        providerTurn: generateProviderTurn,
        providerConfigurations: { openai: { apiKey: "fixture-key", baseURL: `${fixture.baseURL}/v1` } },
      }).execute(created.conversation.id, run.run.id)
      expect(result.status).toBe("paused")
      expect(fixture.requests).toHaveLength(1)
      expect(JSON.stringify(result)).not.toContain("fixture-secret")
      expect(JSON.stringify(store.getConversation(created.conversation.id))).not.toContain("fixture-secret")
    } finally {
      store.close()
    }
  })
})
