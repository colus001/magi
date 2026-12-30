import { createServer } from "node:http"
import { classifyProviderFailure, resolveModel } from "@magi/chat"
import { LLM, LLMError } from "@magi/llm"
import { describe, expect, test } from "vitest"
import { generateProviderTurn } from "../src/provider-turn"

const secret = "fixture-private-prompt-token"
const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`

describe("safe provider failures through real HTTP fixtures", () => {
  test.each([
    [400, { code: "model_not_supported", param: "model" }, "model_unsupported"],
    [400, { code: "unsupported_parameter", param: "max_output_tokens" }, "provider_invalid_request"],
    [401, { code: "invalid_api_key" }, "provider_authentication_failed"],
    [403, { code: "insufficient_permissions" }, "provider_access_denied"],
    [429, { code: "insufficient_quota" }, "provider_quota_exceeded"],
    [400, { code: "context_length_exceeded" }, "context_window_exceeded"],
    [400, { code: secret, param: secret }, "provider_invalid_request"],
  ] as const)("HTTP %s %j", async (status, payload, code) => {
    await fixture(status, JSON.stringify({ error: { ...payload, message: secret } }), async (request, calls) => {
      const error = await generateProviderTurn(request, new AbortController().signal, () => undefined).catch(
        (error: unknown) => error,
      )
      expect(error).toBeInstanceOf(LLMError)
      const failure = classifyProviderFailure(error)
      expect(failure.code).toBe(code)
      expect(failure.status).toBe(status)
      expect(failure.message).toContain(`HTTP ${status}`)
      expect(JSON.stringify(failure)).not.toContain(secret)
      expect(calls()).toBe(1)
    })
  })

  test.each([
    ["malformed-json", "data: {bad\n\n", "provider_stream_invalid"],
    [
      "malformed-schema",
      sse({ type: "response.output_text.delta", delta: 7, private: secret }),
      "provider_stream_invalid",
    ],
    [
      "failed",
      sse({ type: "response.failed", response: { error: { code: "server_error", message: secret } } }),
      "provider_stream_incomplete",
    ],
    ["error", sse({ type: "error", code: "server_error", message: secret }), "provider_stream_incomplete"],
    [
      "nullable-error",
      sse({ type: "error", code: "server_error", message: secret, param: null }),
      "provider_stream_incomplete",
    ],
    ["unterminated", sse({ type: "response.output_text.delta", delta: "partial" }), "provider_stream_incomplete"],
  ])("HTTP 200 %s", async (_name, body, code) => {
    await fixture(200, body!, async (request, calls) => {
      const published: unknown[] = []
      const error = await generateProviderTurn(request, new AbortController().signal, (event) =>
        published.push(event),
      ).catch((error: unknown) => error)
      const failure = classifyProviderFailure(error)
      expect(failure.code).toBe(code)
      expect(JSON.stringify(failure)).not.toContain(secret)
      expect(JSON.stringify(published)).not.toContain(secret)
      expect(calls()).toBe(1)
    })
  })

  test("ignores Codex rate-limit updates without closing the schema", async () => {
    await fixture(
      200,
      sse({ type: "rate_limits.updated", rate_limits: [] }) + sse({ type: "response.completed", response: {} }),
      async (request, calls) => {
        const response = await generateProviderTurn(request, new AbortController().signal, () => undefined)
        expect(response.finishReason).toBe("stop")
        expect(calls()).toBe(1)
      },
    )
  })
})

async function fixture(
  status: number,
  body: string,
  run: (request: ReturnType<typeof LLM.request>, calls: () => number) => Promise<void>,
) {
  let calls = 0
  const server = createServer((_request, response) => {
    calls++
    response.writeHead(status, { "content-type": status === 200 ? "text/event-stream" : "application/json" })
    response.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing fixture address")
    await run(
      LLM.request({
        model: resolveModel(
          { provider: "openai", model: "gpt-5" },
          { openai: { apiKey: "fixture-key", baseURL: `http://127.0.0.1:${address.port}/v1` } },
        ),
        prompt: secret,
      }),
      () => calls,
    )
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}
