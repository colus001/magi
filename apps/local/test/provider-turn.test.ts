import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveModel } from "@magi/chat"
import { createEntityId, type MessageID, type PartID, type RunID } from "@magi/chat/contracts"
import { createApp, RunDiagnosticsStore } from "@magi/api"
import { SqliteConversationStore } from "@magi/storage"
import { LLM } from "@magi/llm"
import { describe, expect, test } from "vitest"
import { generateProviderTurn, generateProviderTurnWithDiagnostics } from "../src/provider-turn"
import { FileRunDiagnostics } from "../src/run-diagnostics"

describe("provider turn adapter", () => {
  test("consumes one provider stream and publishes its normalized events", async () => {
    const diagnosticsDirectory = mkdtempSync(join(tmpdir(), "magi-llm-diagnostics-"))
    const previousDirectory = process.env.MAGI_LLM_DIAGNOSTICS_DIR
    const previousBodies = process.env.MAGI_LLM_LOG_BODIES
    process.env.MAGI_LLM_DIAGNOSTICS_DIR = diagnosticsDirectory
    process.env.MAGI_LLM_LOG_BODIES = "1"
    let calls = 0
    const wireBodies: string[] = []
    const server = createServer(async (request, response) => {
      calls++
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      wireBodies.push(Buffer.concat(chunks).toString())
      response.writeHead(200, { "content-type": "text/event-stream", "x-request-id": "fixture-request-id" })
      response.end(
        [
          `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "Hello" } }] })}`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}`,
          "data: [DONE]",
          "",
        ].join("\n\n"),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Fixture server did not expose a TCP address")
      const model = resolveModel(
        { provider: "openai", model: "gpt-5", protocol: "chat" },
        { openai: { apiKey: "fixture-key", baseURL: `http://127.0.0.1:${address.port}/v1` } },
      )
      const runId = createEntityId<RunID>()
      const databasePath = join(diagnosticsDirectory, "magi.db")
      const storage = new SqliteConversationStore(databasePath)
      const created = storage.createConversation({})
      storage.admitPrompt("local", {
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        messageId: createEntityId<MessageID>(),
        partId: createEntityId<PartID>(),
        runId,
        idempotencyKey: runId,
        text: "Hi",
        model: { provider: "openai", model: "gpt-5", protocol: "chat" },
      })
      storage.close()
      const runDiagnostics = new RunDiagnosticsStore(
        undefined,
        undefined,
        undefined,
        new FileRunDiagnostics(join(diagnosticsDirectory, "runs")),
      )
      const request = LLM.request({ id: runId, model, system: "Actual system instruction", prompt: "Hi" })
      const eventTypes: Array<string> = []
      const response = await generateProviderTurnWithDiagnostics(
        request,
        new AbortController().signal,
        (event) => eventTypes.push(event.type),
        runDiagnostics,
      )

      expect(response.text).toBe("Hello")
      expect(eventTypes).toEqual(["step-start", "text-start", "text-delta", "text-end", "step-finish", "finish"])
      expect(calls).toBe(1)
      expect(runDiagnostics.get(runId)).toMatchObject([
        {
          sequence: 1,
          provider: "openai",
          model: "gpt-5",
          transport: "http-json",
          payloadStatus: "complete",
          payload: wireBodies[0],
        },
      ])
      expect(JSON.parse(wireBodies[0]!)).toMatchObject({
        model: "gpt-5",
        messages: [
          { role: "system", content: "Actual system instruction" },
          { role: "user", content: "Hi" },
        ],
      })
      const restarted = new RunDiagnosticsStore(
        undefined,
        undefined,
        undefined,
        new FileRunDiagnostics(join(diagnosticsDirectory, "runs")),
      )
      expect(restarted.get(runId)).toEqual(runDiagnostics.get(runId))
      const reopened = new SqliteConversationStore(databasePath)
      try {
        const app = createApp(reopened, { runDiagnostics: restarted })
        const result = await app.request(`/api/conversations/${created.conversation.id}/runs/${runId}/diagnostics`)
        expect(result.status).toBe(200)
        expect(result.headers.get("cache-control")).toBe("no-store")
        expect((await result.json()).providerRequests).toMatchObject([{ sequence: 1, payload: wireBodies[0] }])
      } finally {
        reopened.close()
      }
      const diagnostics = readFileSync(join(diagnosticsDirectory, "llm-http.jsonl"), "utf8")
      expect(diagnostics).toContain(`"runId":"${runId}"`)
      expect(diagnostics).toContain('"status":200')
      expect(diagnostics).toContain('"requestId":"fixture-request-id"')
      expect(diagnostics).toContain('"model":"gpt-5"')
      expect(diagnostics).toContain('"requestBody"')
      expect(diagnostics).toContain('"responseBody"')
      expect(diagnostics).toContain("Hello")
      expect(diagnostics).not.toContain("fixture-key")
    } finally {
      if (previousDirectory === undefined) delete process.env.MAGI_LLM_DIAGNOSTICS_DIR
      else process.env.MAGI_LLM_DIAGNOSTICS_DIR = previousDirectory
      if (previousBodies === undefined) delete process.env.MAGI_LLM_LOG_BODIES
      else process.env.MAGI_LLM_LOG_BODIES = previousBodies
      rmSync(diagnosticsDirectory, { recursive: true, force: true })
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        }),
      )
    }
  })

  test.each(["http-error", "unterminated-stream"])("rejects %s without retrying the transport", async (failure) => {
    let calls = 0
    const server = createServer((_request, response) => {
      calls++
      if (failure === "http-error") {
        response.writeHead(400, { "content-type": "application/json" })
        response.end(JSON.stringify({ error: { message: "Fixture rejection", type: "invalid_request_error" } }))
      } else {
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.end(
          `data: ${JSON.stringify({ type: "response.output_text.delta", item_id: "fixture", delta: "Partial" })}\n\n`,
        )
      }
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Missing fixture address")
      const request = LLM.request({
        model: resolveModel(
          { provider: "openai", model: "gpt-5.6-luna" },
          { openai: { apiKey: "fixture-key", baseURL: `http://127.0.0.1:${address.port}/v1` } },
        ),
        prompt: "Fixture prompt",
      })
      await expect(generateProviderTurn(request, new AbortController().signal, () => undefined)).rejects.toThrow()
      expect(calls).toBe(1)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })
})
