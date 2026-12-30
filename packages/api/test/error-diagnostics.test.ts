import { createServer } from "node:http"
import { LLM, LLMError, Message } from "@magi/llm"
import { OpenAI } from "@magi/llm/providers"
import { Effect, Stream } from "effect"
import { afterEach, expect, test, vi } from "vitest"
import { generateProviderTurn, generateServerProviderTurn } from "../src/provider-turn"
import { errorDetails, logRunFailure, type ProviderDiagnosticContext } from "../src/error-diagnostics"

const prompt = "private user image question"
const credential = "fixture-private-credential"
const bytes = new Uint8Array([1, 2, 3, 4])
const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`
const spy = () => vi.spyOn(console, "error").mockImplementation(() => undefined)
afterEach(() => vi.restoreAllMocks())

async function fixture(status: number, body: string, run: (request: ReturnType<typeof LLM.request>) => Promise<void>) {
  let calls = 0
  const server = createServer((_request, response) => {
    calls++
    if (status === 0) {
      response.destroy()
      return
    }
    response.writeHead(status, {
      "content-type": status === 200 ? "text/event-stream" : "application/json",
      "x-request-id": "fixture-request-id",
      "set-cookie": `session=${credential}`,
    })
    response.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing fixture address")
    await run(
      LLM.request({
        id: "fixture-run",
        model: OpenAI.configure({ apiKey: credential, baseURL: `http://127.0.0.1:${address.port}/v1` }).model(
          "gpt-6.1-sol",
        ),
        messages: [
          Message.user([
            { type: "text", text: prompt },
            { type: "media", mediaType: "image/png", data: bytes, filename: "private-name.png" },
          ]),
        ],
      }),
    )
    expect(calls).toBe(1)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

test("production-default HTTP errors retain useful provider details without credentials or prompt/media echoes", async () => {
  const log = spy()
  await fixture(
    400,
    JSON.stringify({
      error: {
        code: "invalid_image",
        type: "invalid_request_error",
        param: "input[0].content[1].image_url",
        message: `Image decode failed: ${prompt}; ${credential}; data:image/png;base64,AQIDBA==`,
        private: "not logged",
        access_token: credential,
      },
    }),
    async (request) => {
      await expect(
        generateServerProviderTurn(request, new AbortController().signal, () => undefined),
      ).rejects.toBeInstanceOf(LLMError)
    },
  )
  const rows = log.mock.calls.map(([row]) => JSON.parse(String(row)))
  const failure = rows.find((row) => row.event === "provider-turn-failure")
  expect(failure).toMatchObject({
    runId: "fixture-run",
    provider: "openai",
    model: "gpt-6.1-sol",
    eventCount: 0,
    media: [{ mediaType: "image/png", bytes: 4 }],
    error: {
      status: 400,
      requestId: "fixture-request-id",
      providerError: { code: "invalid_image", parameter: "input[0].content[1].image_url" },
    },
  })
  expect(failure.error.providerError.message).toContain("Image decode failed")
  expect(rows.some((row) => row.event === "provider-http-failure" && row.status === 400)).toBe(true)
  const output = JSON.stringify(rows)
  for (const secret of [prompt, credential, "AQIDBA==", "private-name.png", "not logged", "set-cookie"])
    expect(output).not.toContain(secret)
})

test("SSE provider rejections retain original error code, parameter, message and event timing", async () => {
  const log = spy()
  await fixture(
    200,
    sse({
      type: "response.failed",
      response: {
        error: {
          code: "invalid_image",
          param: "input",
          message: `Invalid PNG checksum: ${prompt} ${credential}`,
        },
      },
    }),
    async (request) => {
      await expect(
        generateServerProviderTurn(request, new AbortController().signal, () => undefined),
      ).rejects.toBeInstanceOf(LLMError)
    },
  )
  const row = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
  expect(row).toMatchObject({
    event: "provider-turn-failure",
    eventCount: 1,
    lastEventType: "provider-error",
    providerError: { metadata: { openai: { code: "invalid_image", param: "input", eventType: "response.failed" } } },
  })
  expect(row.providerError.message).toContain("Invalid PNG checksum")
  expect(row.elapsedMs).toBeGreaterThanOrEqual(0)
  expect(JSON.stringify(row)).not.toContain(prompt)
  expect(JSON.stringify(row)).not.toContain(credential)
})

test("malformed stream events expose field types without raw private values", async () => {
  const log = spy()
  await fixture(200, sse({ type: "response.output_text.delta", delta: 7, private: prompt }), async (request) => {
    await expect(
      generateServerProviderTurn(request, new AbortController().signal, () => undefined),
    ).rejects.toBeInstanceOf(LLMError)
  })
  const row = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
  expect(row.error.eventShape).toMatchObject({ type: "string", delta: "number", private: "string" })
  expect(row.transport).toMatchObject({ status: 200, requestId: "fixture-request-id" })
  expect(JSON.stringify(row)).not.toContain(prompt)
})

test.each([
  [0, "", "Transport"],
  [200, sse({ type: "response.output_text.delta", delta: "partial" }), "InvalidProviderOutput"],
] as const)("logs connection/incomplete-stream failures (HTTP %s)", async (status, body, classification) => {
  const log = spy()
  await fixture(status, body, async (request) => {
    await expect(
      generateServerProviderTurn(request, new AbortController().signal, () => undefined),
    ).rejects.toBeInstanceOf(LLMError)
  })
  const rows = log.mock.calls.map(([row]) => JSON.parse(String(row)))
  const failure = rows.find((row) => row.event === "provider-turn-failure")
  expect(failure.error.classification).toBe(classification)
  if (status === 0) expect(rows.some((row) => row.transportEvent === "network-error")).toBe(true)
  else expect(failure).toMatchObject({ lastEventType: "text-delta", transport: { requestId: "fixture-request-id" } })
})

test("logs aborted/timed-out provider calls and preserves the original abort reason", async () => {
  const log = spy()
  const controller = new AbortController()
  const reason = new DOMException("Provider inactivity timeout", "TimeoutError")
  const request = LLM.request({ model: OpenAI.configure({ apiKey: credential }).model("gpt-6.1-sol"), prompt })
  const diagnosticContext: ProviderDiagnosticContext = { secrets: [credential, prompt] }
  const pending = generateProviderTurn(
    request,
    controller.signal,
    () => undefined,
    Stream.fromEffect(Effect.never),
    diagnosticContext,
  )
  controller.abort(reason)
  await expect(pending).rejects.toBe(reason)
  const row = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
  expect(row.error).toMatchObject({ name: "TimeoutError", message: "Provider inactivity timeout" })
  expect(row.eventCount).toBe(0)
})

test("successful streams do not log request or response bodies", async () => {
  const log = spy()
  await fixture(200, sse({ type: "response.completed", response: {} }), async (request) => {
    await generateServerProviderTurn(request, new AbortController().signal, () => undefined)
  })
  expect(log).not.toHaveBeenCalled()
})

test("logging failure preserves provider failure and never retries", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {
    throw new Error("Log sink unavailable")
  })
  await fixture(400, JSON.stringify({ error: { code: "invalid_image", message: "Bad image" } }), async (request) => {
    await expect(
      generateServerProviderTurn(request, new AbortController().signal, () => undefined),
    ).rejects.toBeInstanceOf(LLMError)
  })
})

test("provider defects preserve causes and stack frames", async () => {
  const log = spy()
  const request = LLM.request({ model: OpenAI.configure({ apiKey: credential }).model("gpt-6.1-sol"), prompt })
  const diagnosticContext: ProviderDiagnosticContext = { secrets: [credential, prompt] }
  await expect(
    generateProviderTurn(
      request,
      new AbortController().signal,
      () => undefined,
      Stream.fromEffect(Effect.die(new TypeError("fixture defect"))),
      diagnosticContext,
    ),
  ).rejects.toThrow("Provider execution defect")
  const row = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
  expect(row.error.cause).toMatchObject({ name: "TypeError", message: "fixture defect" })
  expect(row.error.cause.stack.length).toBeGreaterThan(0)
})

test("runner/storage errors log code, syscall, stack and bounded causes without raw paths or arbitrary prose", () => {
  const log = spy()
  const error = Object.assign(new Error(`Cannot open ${prompt}`), {
    code: "ENOENT",
    syscall: "open",
    path: "/private/attachment-name.png",
  })
  logRunFailure({ runId: "fixture-run", code: "request_preparation_failed" }, error)
  const row = JSON.parse(String(log.mock.calls[0]?.[0]))
  expect(row.error).toMatchObject({ name: "Error", code: "ENOENT", syscall: "open" })
  expect(row.error.stack.length).toBeGreaterThan(0)
  expect(JSON.stringify(row)).not.toContain(prompt)
  expect(JSON.stringify(row)).not.toContain("attachment-name.png")
  const circular = new Error("circular")
  circular.cause = circular
  expect(JSON.stringify(errorDetails(circular)).length).toBeLessThan(20_000)
})
