import { createServer } from "node:http"
import { ConversationRunner } from "@magi/chat"
import { createEntityId, type MessageID, type ModelSelection, type PartID, type RunID } from "@magi/chat/contracts"
import { SqliteConversationStore } from "@magi/storage"
import { describe, expect, test } from "vitest"
import { generateProviderTurn } from "../src/provider-turn"

const sse = (...events: ReadonlyArray<unknown>) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")

describe("model switches through the real provider adapter", () => {
  test("preserves public history through Gemini, Luna, Sol, and Claude without replaying opaque metadata", async () => {
    const bodies: Array<string> = []
    const paths: Array<string> = []
    const server = createServer(async (request, response) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      bodies.push(Buffer.concat(chunks).toString())
      paths.push(request.url ?? "")
      response.writeHead(200, { "content-type": "text/event-stream" })
      switch (bodies.length) {
        case 1:
          response.end(
            sse({
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [
                      { text: "Public reasoning", thought: true, thoughtSignature: "opaque-google-signature" },
                      { text: "Gemini reply" },
                    ],
                  },
                  finishReason: "STOP",
                },
              ],
            }),
          )
          break
        case 2:
        case 3:
          response.end(
            sse(
              {
                type: "response.output_item.added",
                item: { type: "reasoning", id: "opaque-reasoning-id", encrypted_content: null },
              },
              { type: "response.reasoning_summary_part.added", item_id: "opaque-reasoning-id", summary_index: 0 },
              {
                type: "response.reasoning_summary_text.delta",
                item_id: "opaque-reasoning-id",
                summary_index: 0,
                delta: "OpenAI public reasoning",
              },
              {
                type: "response.output_item.done",
                item: { type: "reasoning", id: "opaque-reasoning-id", encrypted_content: "opaque-encrypted-state" },
              },
              {
                type: "response.output_text.delta",
                item_id: "fixture-message",
                delta: bodies.length === 2 ? "Luna reply" : "Sol reply",
              },
              {
                type: "response.completed",
                response: { id: `opaque-response-${bodies.length}`, usage: { input_tokens: 5, output_tokens: 2 } },
              },
            ),
          )
          break
        case 4:
          response.end(
            sse(
              { type: "message_start", message: { usage: { input_tokens: 5 } } },
              { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
              { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Claude reply" } },
              { type: "content_block_stop", index: 0 },
              { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
              { type: "message_stop" },
            ),
          )
          break
        default:
          response.end()
      }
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
        contextLimits: async () => ({ contextWindow: 200_000, maxOutputTokens: 64_000 }),
        providerConfigurations: { openai: configuration, google: configuration, anthropic: configuration },
      })
      const created = store.createConversation({})
      const selections: ReadonlyArray<ModelSelection> = [
        { provider: "google", model: "gemini-2.5-flash" },
        { provider: "openai", model: "gpt-5.6-luna" },
        { provider: "openai", model: "gpt-5.6-sol" },
        { provider: "anthropic", model: "claude-sonnet-4-20250514" },
      ]
      for (const [index, model] of selections.entries()) {
        const admission = store.admitPrompt("local", {
          conversationId: created.conversation.id,
          branchId: created.branch.id,
          messageId: createEntityId<MessageID>(),
          partId: createEntityId<PartID>(),
          runId: createEntityId<RunID>(),
          idempotencyKey: `fixture-${index}`,
          model,
          text: `Public prompt ${index}`,
        })
        expect(await runner.execute(created.conversation.id, admission.run.id)).toMatchObject({
          status: "completed",
          model,
        })
        // Re-executing an admitted run must not duplicate its transport call.
        expect(await runner.execute(created.conversation.id, admission.run.id)).toMatchObject({ status: "completed" })
      }
      expect(bodies).toHaveLength(4)
      expect(paths[0]).toContain("gemini-2.5-flash:streamGenerateContent")
      expect(paths.slice(1)).toEqual(["/v1/responses", "/v1/responses", "/v1/messages"])
      expect(JSON.parse(bodies[1]!).model).toBe("gpt-5.6-luna")
      expect(JSON.parse(bodies[2]!).model).toBe("gpt-5.6-sol")
      for (const [index, body] of bodies.entries()) {
        for (let previous = 0; previous <= index; previous++) expect(body).toContain(`Public prompt ${previous}`)
        for (const reply of ["Gemini reply", "Luna reply", "Sol reply"].slice(0, index)) expect(body).toContain(reply)
        expect(body).not.toContain("opaque-")
        expect(body).not.toContain("previous_response_id")
        expect(body).not.toContain("thoughtSignature")
      }
      const snapshot = store.getConversation(created.conversation.id)!
      expect(snapshot.messages).toHaveLength(8)
      expect(snapshot.messages[1]?.parts.map(({ content }) => content)).toEqual([
        { type: "reasoning", text: "Public reasoning" },
        { type: "text", text: "Gemini reply" },
      ])
      expect(JSON.stringify(snapshot.messages[1]?.message.providerMetadata)).toContain("opaque-google-signature")
      expect(JSON.stringify(snapshot.messages[3]?.message.providerMetadata)).toContain("opaque-encrypted-state")
    } finally {
      store.close()
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })

  test.each([
    ["model_resolution_failed", "Selected model could not be configured"],
    ["request_preparation_failed", "Conversation request could not be prepared"],
  ])("reports %s without exposing exception details", async (errorCode, _errorMessage) => {
    const store = new SqliteConversationStore(":memory:")
    try {
      const created = store.createConversation({})
      const admission = store.admitPrompt("local", {
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        messageId: createEntityId<MessageID>(),
        partId: createEntityId<PartID>(),
        runId: createEntityId<RunID>(),
        idempotencyKey: "fixture-config",
        model: { provider: "openai", model: "gpt-5.6-sol" },
        text: "Fixture prompt",
      })
      const runner = new ConversationRunner({
        persistence: store,
        providerTurn: generateProviderTurn,
        providerConfigurations: () => {
          if (errorCode === "model_resolution_failed") throw new Error("fixture-sensitive-detail")
          return { openai: { apiKey: "fixture-key", baseURL: "http://127.0.0.1:1" } }
        },
        // Deliberately invalid runtime input exercises the real LLM.request schema, not a stub.
        limits: { maxOutputTokens: "fixture-sensitive-detail" as unknown as number },
      })
      expect(await runner.execute(created.conversation.id, admission.run.id)).toMatchObject({
        status: "paused",
        pauseReason: errorCode,
      })
      expect(JSON.stringify(store.getConversation(created.conversation.id))).not.toContain("fixture-sensitive-detail")
    } finally {
      store.close()
    }
  })
})
