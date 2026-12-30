import { createServer } from "node:http"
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
import { describe, expect, test } from "vitest"
import { generateProviderTurn } from "../src/provider-turn"

const sse = (text: string) =>
  `data: ${JSON.stringify({ type: "response.output_text.delta", item_id: "fixture", delta: text })}\n\n` +
  `data: ${JSON.stringify({ type: "response.completed", response: { id: "fixture-response" } })}\n\n`

const admit = (
  store: SqliteConversationStore,
  conversationId: ConversationID,
  branchId: BranchID,
  model: ModelSelection,
  text: string,
  key: string,
) =>
  store.admitPrompt("local", {
    conversationId,
    branchId,
    messageId: createEntityId<MessageID>(),
    partId: createEntityId<PartID>(),
    runId: createEntityId<RunID>(),
    idempotencyKey: key,
    model,
    text,
  })

describe("context budgets through the real HTTP provider adapter", () => {
  test.each(["openai", "xai"] as const)(
    "switches large to small (%s) to large while retaining durable history",
    async (smallProvider) => {
      const bodies: Array<string> = []
      const server = createServer(async (request, response) => {
        const chunks: Array<Buffer> = []
        for await (const chunk of request) chunks.push(Buffer.from(chunk))
        bodies.push(Buffer.concat(chunks).toString())
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.end(sse(`reply-${bodies.length}`))
      })
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
      const store = new SqliteConversationStore(":memory:")
      try {
        const address = server.address()
        if (!address || typeof address === "string") throw new Error("Missing fixture address")
        const configuration = { apiKey: "fixture-key", baseURL: `http://127.0.0.1:${address.port}/v1` }
        const runner = new ConversationRunner({
          persistence: store,
          providerTurn: generateProviderTurn,
          providerConfigurations: { openai: configuration, xai: configuration },
          contextLimits: async (selection) =>
            selection.model === "small"
              ? { contextWindow: 4_096, maxOutputTokens: 40 }
              : { contextWindow: 8_192, maxOutputTokens: 80 },
        })
        const created = store.createConversation({})
        const small: ModelSelection = { provider: smallProvider, model: "small", protocol: "responses" }
        const large: ModelSelection = { provider: "openai", model: "large", protocol: "responses" }
        const first = admit(
          store,
          created.conversation.id,
          created.branch.id,
          large,
          `${"first prompt ".repeat(200)}OLD_HISTORY_END`,
          "one",
        )
        expect(await runner.execute(created.conversation.id, first.run.id)).toMatchObject({ status: "completed" })
        const second = admit(
          store,
          created.conversation.id,
          created.branch.id,
          small,
          "second prompt ".repeat(3),
          "two",
        )
        expect(await runner.execute(created.conversation.id, second.run.id)).toMatchObject({
          status: "completed",
          model: small,
        })
        const third = admit(store, created.conversation.id, created.branch.id, large, "third prompt", "three")
        expect(await runner.execute(created.conversation.id, third.run.id)).toMatchObject({
          status: "completed",
          model: large,
        })
        expect(bodies).toHaveLength(3)
        expect(JSON.parse(bodies[0]!).max_output_tokens).toBe(80)
        expect(JSON.parse(bodies[1]!).model).toBe("small")
        expect(JSON.parse(bodies[1]!).max_output_tokens).toBe(40)
        expect(bodies[1]).not.toContain("OLD_HISTORY_END")
        expect(bodies[2]).toContain("OLD_HISTORY_END")
        expect(bodies[2]).toContain("second prompt")
        expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(6)
        expect(store.getConversation(created.conversation.id)?.messages[3]?.message.providerMetadata).toMatchObject({
          contextSelection: { omittedMessages: 2, usedFallback: false },
        })
      } finally {
        store.close()
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      }
    },
  )

  test("rejects an oversized latest prompt without making HTTP", async () => {
    let requests = 0
    const server = createServer((_request, response) => {
      requests++
      response.writeHead(500).end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const store = new SqliteConversationStore(":memory:")
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing fixture address")
      const created = store.createConversation({})
      const model: ModelSelection = { provider: "openai", model: "small", protocol: "responses" }
      const run = admit(store, created.conversation.id, created.branch.id, model, "😀".repeat(200), "oversized").run
      const result = await new ConversationRunner({
        persistence: store,
        providerTurn: generateProviderTurn,
        providerConfigurations: { openai: { apiKey: "fixture-key", baseURL: `http://127.0.0.1:${address.port}/v1` } },
        contextLimits: async () => ({ contextWindow: 100, maxOutputTokens: 20 }),
      }).execute(created.conversation.id, run.id)
      expect(result).toMatchObject({ status: "paused", pauseReason: "context_window_exceeded" })
      expect(requests).toBe(0)
    } finally {
      store.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })

  test("maps an HTTP context overflow without retrying", async () => {
    let requests = 0
    const server = createServer((_request, response) => {
      requests++
      response
        .writeHead(400, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { message: "context length exceeded" } }))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const store = new SqliteConversationStore(":memory:")
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing fixture address")
      const created = store.createConversation({})
      const run = admit(
        store,
        created.conversation.id,
        created.branch.id,
        { provider: "openai", model: "small", protocol: "responses" },
        "prompt",
        "http-overflow",
      ).run
      const result = await new ConversationRunner({
        persistence: store,
        providerTurn: generateProviderTurn,
        providerConfigurations: { openai: { apiKey: "fixture-key", baseURL: `http://127.0.0.1:${address.port}/v1` } },
        contextLimits: async () => ({ contextWindow: 4_096, maxOutputTokens: 20 }),
      }).execute(created.conversation.id, run.id)
      expect(result).toMatchObject({ status: "paused", pauseReason: "context_window_exceeded" })
      expect(requests).toBe(1)
    } finally {
      store.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })

  test.each(["cancel", "shutdown"])("does not start a provider after async preparation %s", async (action) => {
    const store = new SqliteConversationStore(":memory:")
    const created = store.createConversation({})
    const run = admit(
      store,
      created.conversation.id,
      created.branch.id,
      { provider: "openai", model: "gpt-5", protocol: "responses" },
      "prompt",
      `preparation-${action}`,
    ).run
    let calls = 0
    try {
      const runner = new ConversationRunner({
        persistence: store,
        providerTurn: async () => {
          calls++
          throw new Error("provider must not start")
        },
        limits: { providerInactivityMs: 10 },
        contextLimits: async () => new Promise(() => undefined),
      })
      const executing = runner.execute(created.conversation.id, run.id)
      if (action === "cancel") {
        await Promise.resolve()
        expect(runner.cancel(run.id)).toBe(true)
      } else if (action === "shutdown") {
        await runner.shutdown()
      }
      await expect(executing).resolves.toMatchObject({
        status: action === "shutdown" ? "interrupted" : "cancelled",
        errorCode: action === "shutdown" ? "server_stopped" : "run_cancelled",
      })
      expect(calls).toBe(0)
    } finally {
      store.close()
    }
  })
})
