import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { Headers, HttpClientRequest } from "effect/unstable/http"
import { RequestDiagnostics, RequestExecutor } from "@magi/llm/route"
import { describe, expect, test } from "vitest"
import { providerDiagnosticsLayer } from "../src/provider-diagnostics"

const record = (overrides: Partial<RequestDiagnostics.RecordInput> = {}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const diagnostics = yield* RequestDiagnostics.Service
      yield* diagnostics.record({
        event: "response",
        context: { runId: "run-1", provider: "openai", model: "gpt-5", protocol: "chat" },
        request: HttpClientRequest.post("https://example.test/v1/chat?api_key=secret").pipe(
          HttpClientRequest.setHeaders(Headers.fromInput({ authorization: "Bearer secret" })),
        ),
        response: undefined,
        requestBody: '{"model":"gpt-5","api_key":"secret"}',
        ...overrides,
      })
    }).pipe(
      Effect.provide(
        providerDiagnosticsLayer({ runId: "run-1", provider: "openai", model: "gpt-5", protocol: "chat" }),
      ),
    ),
  )

describe("provider diagnostics sink", () => {
  test("omits arbitrary short credential path segments and their echoes", () => {
    const request = HttpClientRequest.post("https://example.test/v1/abc-123/chat/completions?key=hidden")
    expect(RequestDiagnostics.redactUrl(request.url)).not.toContain("abc-123")
    expect(RequestDiagnostics.redactBody('{"echo":"abc-123"}', RequestDiagnostics.requestSecrets(request))).toBe(
      '{"echo":"<redacted>"}',
    )
  })

  test("preserves token counts without treating them as credential echoes", () => {
    const body = '{"model":"fixture-128","max_output_tokens":128,"usage":{"input_tokens":25},"key":"private"}'
    const secrets = RequestDiagnostics.requestBodySecrets(body)
    expect(secrets).toEqual(["private"])
    expect(JSON.parse(RequestDiagnostics.redactBody(body, secrets)!)).toEqual({
      model: "fixture-128",
      max_output_tokens: 128,
      usage: { input_tokens: 25 },
      key: "<redacted>",
    })
  })
  test("redacts escaped keys and encoded literals without corrupting schema or ordinary headers", () => {
    const secret = 'prefix"back\\slash'
    const request = HttpClientRequest.post(`https://example.test/?custom=${encodeURIComponent(secret)}`).pipe(
      HttpClientRequest.setHeaders({
        "content-length": "42",
        "content-type": "application/json",
        cookie: "session=cookie-value",
        "x-custom-auth": "custom-value",
      }),
      HttpClientRequest.setUrlParam("unusual", "param-value"),
    )
    const secrets = RequestDiagnostics.requestSecrets(request)
    const safe = RequestDiagnostics.redactBody(
      JSON.stringify({
        [secret]: secret,
        text: `${encodeURIComponent(secret)} cookie-value custom-value param-value`,
        count: 42,
        type: "application/json",
      }),
      secrets,
    )
    expect(JSON.parse(safe!)).toEqual({
      "<redacted>": "<redacted>",
      text: "<redacted> <redacted> <redacted> <redacted>",
      count: 42,
      type: "application/json",
    })
    expect(RequestDiagnostics.redactHeaders(request.headers, secrets)).toEqual({
      "content-length": "42",
      "content-type": "application/json",
    })
    expect(RequestDiagnostics.redactBody('{"text":"long-secret"}', ["long", "long-secret"])).toBe(
      '{"text":"<redacted>"}',
    )
  })

  test.each([false, true])("records real HTTP 400 context without credentials (bodies=%s)", async (bodies) => {
    const directory = mkdtempSync(join(tmpdir(), "magi-diagnostics-http-"))
    const previous = process.env.MAGI_LLM_DIAGNOSTICS_DIR
    const previousBodies = process.env.MAGI_LLM_LOG_BODIES
    process.env.MAGI_LLM_DIAGNOSTICS_DIR = directory
    delete process.env.MAGI_LLM_LOG_BODIES
    if (bodies) process.env.MAGI_LLM_LOG_BODIES = "1"
    const server = createServer((_request, response) => {
      response.writeHead(400, {
        "content-type": "application/json",
        "x-request-id": "req-400",
        "set-cookie": "session=cookie-private",
      })
      response.end(
        JSON.stringify({
          error: { code: "context_length_exceeded", message: "cookie-private query-private custom-private" },
        }),
      )
    })
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("expected TCP address")
      const context = { runId: "run-http", provider: "fixture", model: "fixture-model", protocol: "chat" }
      const error = await Effect.runPromise(
        Effect.gen(function* () {
          const executor = yield* RequestExecutor.Service
          return yield* executor
            .execute(
              HttpClientRequest.post(`http://127.0.0.1:${address.port}/v1/chat?custom=query-private`).pipe(
                HttpClientRequest.setHeaders({ cookie: "session=cookie-private", "x-custom": "custom-private" }),
              ),
              { diagnostics: context },
            )
            .pipe(Effect.flip)
        }).pipe(Effect.provide(RequestExecutor.fetchLayer.pipe(Layer.provide(providerDiagnosticsLayer(context))))),
      )
      expect(error.reason).toMatchObject({ _tag: "InvalidRequest", classification: "context-overflow" })
      const log = readFileSync(join(directory, "llm-http.jsonl"), "utf8")
      const rows = log
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      expect(rows.map((row) => row.event)).toEqual(["request-start", "response", "response-body"])
      expect(rows[1]).toMatchObject({ ...context, status: 400, requestId: "req-400", bodyStatus: "pending" })
      expect(rows[2]).toMatchObject({
        status: 400,
        errorClass: "http_400",
        bodyStatus: bodies ? "complete" : "disabled",
      })
      for (const row of rows) {
        expect(row).not.toHaveProperty("requestBody")
        if (!bodies) expect(row).not.toHaveProperty("responseBody")
      }
      if (bodies)
        expect(JSON.parse(rows[2].responseBody)).toEqual({
          error: {
            code: "context_length_exceeded",
            message: "<redacted> <redacted> <redacted>",
          },
        })
      for (const secret of ["cookie-private", "query-private", "custom-private"]) expect(log).not.toContain(secret)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      if (previous === undefined) delete process.env.MAGI_LLM_DIAGNOSTICS_DIR
      else process.env.MAGI_LLM_DIAGNOSTICS_DIR = previous
      if (previousBodies === undefined) delete process.env.MAGI_LLM_LOG_BODIES
      else process.env.MAGI_LLM_LOG_BODIES = previousBodies
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("rejects symlink sinks and secures pre-existing files before rotation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-diagnostics-links-"))
    const previous = process.env.MAGI_LLM_DIAGNOSTICS_DIR
    process.env.MAGI_LLM_DIAGNOSTICS_DIR = directory
    try {
      const file = join(directory, "llm-http.jsonl")
      const target = join(directory, "target")
      writeFileSync(target, "unchanged")
      chmodSync(target, 0o644)
      symlinkSync(target, file)
      await record()
      expect(readFileSync(target, "utf8")).toBe("unchanged")
      expect(statSync(target).mode & 0o777).toBe(0o644)
      rmSync(file)
      writeFileSync(file, "x".repeat(5 * 1024 * 1024), { mode: 0o644 })
      await record()
      expect(statSync(`${file}.1`).mode & 0o777).toBe(0o600)
      expect(statSync(file).mode & 0o777).toBe(0o600)
      const linkedDirectory = join(directory, "linked")
      symlinkSync(directory, linkedDirectory)
      process.env.MAGI_LLM_DIAGNOSTICS_DIR = linkedDirectory
      rmSync(file)
      await record()
      expect(existsSync(file)).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.MAGI_LLM_DIAGNOSTICS_DIR
      else process.env.MAGI_LLM_DIAGNOSTICS_DIR = previous
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("bounds serialized rows and headers and explicitly omits oversized or incomplete bodies", async () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-diagnostics-limits-"))
    const previous = process.env.MAGI_LLM_DIAGNOSTICS_DIR
    const previousBodies = process.env.MAGI_LLM_LOG_BODIES
    process.env.MAGI_LLM_DIAGNOSTICS_DIR = directory
    process.env.MAGI_LLM_LOG_BODIES = "1"
    try {
      await record({
        body: "x".repeat(20_000),
        bodyStatus: "omitted-too-large",
        request: HttpClientRequest.post("https://example.test").pipe(
          HttpClientRequest.setHeader("x-request-id", "x".repeat(100_000)),
        ),
      })
      await record({ body: '{"text":"partial"}', bodyStatus: "incomplete" })
      const rows = readFileSync(join(directory, "llm-http.jsonl"), "utf8").trim().split("\n")
      for (const row of rows) expect(Buffer.byteLength(row)).toBeLessThan(64 * 1024)
      expect(JSON.parse(rows[0])).toMatchObject({
        bodyStatus: "omitted-too-large",
        responseBodyStatus: "omitted-too-large",
      })
      expect(JSON.parse(rows[0]).requestHeaders["x-request-id"]).toHaveLength(1024)
      expect(JSON.parse(rows[0]).metadataTruncated).toBe(true)
      for (const row of rows) expect(JSON.parse(row)).not.toHaveProperty("responseBody")
      expect(JSON.parse(rows[1]).responseBodyStatus).toBe("incomplete")
    } finally {
      if (previous === undefined) delete process.env.MAGI_LLM_DIAGNOSTICS_DIR
      else process.env.MAGI_LLM_DIAGNOSTICS_DIR = previous
      if (previousBodies === undefined) delete process.env.MAGI_LLM_LOG_BODIES
      else process.env.MAGI_LLM_LOG_BODIES = previousBodies
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("rotates bounded files and does not expose credentials", async () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-diagnostics-"))
    const previous = process.env.MAGI_LLM_DIAGNOSTICS_DIR
    const previousBodies = process.env.MAGI_LLM_LOG_BODIES
    process.env.MAGI_LLM_DIAGNOSTICS_DIR = directory
    process.env.MAGI_LLM_LOG_BODIES = "1"
    try {
      const file = join(directory, "llm-http.jsonl")
      writeFileSync(file, "x".repeat(5 * 1024 * 1024 + 1))
      await record()
      expect(readFileSync(join(directory, "llm-http.jsonl.1"), "utf8")).toHaveLength(5 * 1024 * 1024 + 1)
      expect(readFileSync(file, "utf8")).not.toContain("secret")
    } finally {
      if (previous === undefined) delete process.env.MAGI_LLM_DIAGNOSTICS_DIR
      else process.env.MAGI_LLM_DIAGNOSTICS_DIR = previous
      if (previousBodies === undefined) delete process.env.MAGI_LLM_LOG_BODIES
      else process.env.MAGI_LLM_LOG_BODIES = previousBodies
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("ignores an unwritable sink", async () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-diagnostics-"))
    const sink = join(directory, "not-a-directory")
    writeFileSync(sink, "blocked")
    const previous = process.env.MAGI_LLM_DIAGNOSTICS_DIR
    process.env.MAGI_LLM_DIAGNOSTICS_DIR = sink
    try {
      await expect(record()).resolves.toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.MAGI_LLM_DIAGNOSTICS_DIR
      else process.env.MAGI_LLM_DIAGNOSTICS_DIR = previous
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("redacts credentials in structured SSE data", () => {
    const body = RequestDiagnostics.redactBody('data: {"access_token":"split-secret","text":"ok"}\n', ["split-secret"])
    expect(body).toContain('"access_token":"<redacted>"')
    expect(body).not.toContain("split-secret")
  })

  test("omits bodies by default", async () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-diagnostics-"))
    const previous = process.env.MAGI_LLM_DIAGNOSTICS_DIR
    const previousBodies = process.env.MAGI_LLM_LOG_BODIES
    process.env.MAGI_LLM_DIAGNOSTICS_DIR = directory
    delete process.env.MAGI_LLM_LOG_BODIES
    try {
      await record()
      expect(JSON.parse(readFileSync(join(directory, "llm-http.jsonl"), "utf8"))).toMatchObject({
        requestBodyStatus: "disabled",
      })
      expect(JSON.parse(readFileSync(join(directory, "llm-http.jsonl"), "utf8"))).not.toHaveProperty("requestBody")
    } finally {
      if (previous === undefined) delete process.env.MAGI_LLM_DIAGNOSTICS_DIR
      else process.env.MAGI_LLM_DIAGNOSTICS_DIR = previous
      if (previousBodies === undefined) delete process.env.MAGI_LLM_LOG_BODIES
      else process.env.MAGI_LLM_LOG_BODIES = previousBodies
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
