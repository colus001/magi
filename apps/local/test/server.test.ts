import { mkdtempSync, rmSync, writeFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer, request } from "node:http"
import { generateProviderTurn, streamProviderTurn, RunDiagnosticsStore } from "@magi/api"
import { ConversationRunner, builtInSystemPrompt } from "@magi/chat"
import { createEntityId, type MessageID, type PartID, type RunID } from "@magi/chat/contracts"
import { SqliteConversationStore } from "@magi/storage"
import { afterEach, expect, test } from "vitest"
import { startLocalServer } from "../src/server"
import { FileRunDiagnostics } from "../src/run-diagnostics"

const directories: string[] = []

afterEach(() => {
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }))
})

test("starts on loopback and releases local data ownership on shutdown", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-server-"))
  directories.push(directory)
  const options = { environment: { MAGI_DATA_DIR: directory }, port: Number(process.env.MAGI_E2E_PORT ?? "4122") }

  const first = await startLocalServer(options)
  expect((await fetch(`${first.origin}/api/health`)).status).toBe(200)
  expect((await localRequest(first.origin, "/api/health", { host: "untrusted.example" })).status).toBe(403)
  const methods = await (await fetch(`${first.origin}/api/auth/openai/methods`)).json()
  expect(methods.methods.map(({ id }: { id: string }) => id)).toContain("chatgpt-browser")
  await expect(startLocalServer(options)).rejects.toThrow("already open")

  await first.shutdown()
  const restarted = await startLocalServer(options)
  expect((await fetch(`${restarted.origin}/api/health`)).status).toBe(200)
  await restarted.shutdown()
})

test("keeps local MCP credentials private and persists disconnect across restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-mcp-"))
  directories.push(directory)
  const path = join(directory, "mcp-auth.json")
  const connection = { id: "reports", endpoint: "https://reports.example/mcp", tools: [] }
  writeFileSync(path, JSON.stringify([{ ...connection, trustReads: false, token: "fixture-value" }]))
  const options = { environment: { MAGI_DATA_DIR: directory }, port: Number(process.env.MAGI_E2E_PORT ?? "4122") }
  const first = await startLocalServer(options)
  try {
    const target = `${first.origin}/api/mcp`
    // These requests span two listeners at the same origin. Close sockets before restart.
    expect(await (await fetch(target, { headers: { connection: "close" } })).json()).toEqual([connection])
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(
      await (
        await fetch(target, {
          method: "POST",
          headers: { "content-type": "application/json", connection: "close" },
          body: JSON.stringify({ action: "disconnect", id: connection.id }),
        })
      ).json(),
    ).toEqual([])
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600)
  } finally {
    await first.shutdown()
  }
  const second = await startLocalServer(options)
  try {
    expect(await (await fetch(`${second.origin}/api/mcp`, { headers: { connection: "close" } })).json()).toEqual([])
  } finally {
    await second.shutdown()
  }
})

test("rejects invalid configured ports before opening local data", async () => {
  await expect(startLocalServer({ environment: { MAGI_API_PORT: "not-a-port" } })).rejects.toThrow("MAGI_API_PORT")
  await expect(startLocalServer({ port: 0 })).rejects.toThrow("MAGI_API_PORT")
})

test("serves one account-free store on a wildcard listener with explicit remote hosts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-self-hosted-"))
  directories.push(directory)
  writeFileSync(join(directory, "index.html"), "<!doctype html><title>Self-hosted Magi</title>")
  const server = await startLocalServer({
    environment: {
      MAGI_API_HOST: "0.0.0.0",
      MAGI_DATA_DIR: directory,
      MAGI_LOCAL_ALLOWED_HOSTS: "magi.home,100.64.0.1",
      MAGI_LOCAL_ALLOWED_ORIGINS: "https://app.example",
    },
    port: Number(process.env.MAGI_E2E_PORT ?? "4122"),
    webRoot: directory,
  })
  try {
    expect(server.server.address()).toMatchObject({ address: "0.0.0.0" })
    expect(server.origin).toBe(`http://127.0.0.1:${process.env.MAGI_E2E_PORT ?? "4122"}`)
    const host = "magi.home:4121"
    expect(await (await localRequest(server.origin, "/conversations/example", { host })).text()).toContain(
      "Self-hosted Magi",
    )
    expect(await (await localRequest(server.origin, "/api/auth/config", { host })).json()).toMatchObject({
      mode: "local",
      server: { origin: "http://magi.home:4121", mode: "local" },
    })
    const created = await localRequest(
      server.origin,
      "/api/conversations",
      {
        host,
        origin: "http://magi.home:4121",
        "content-type": "application/json",
      },
      "POST",
      JSON.stringify({ title: "Home conversation" }),
    )
    expect(created.status).toBe(201)
    const listed = await localRequest(server.origin, "/api/conversations", { host: "100.64.0.1:4121" })
    expect(await listed.json()).toMatchObject({ conversations: [{ title: "Home conversation" }] })
    const trusted = await localRequest(server.origin, "/api/conversations", { host, origin: "https://app.example" })
    expect(trusted.status).toBe(200)
    expect(trusted.headers.get("access-control-allow-origin")).toBe("https://app.example")
    expect((await localRequest(server.origin, "/api/conversations", { host: "evil.example" })).status).toBe(403)
    expect(
      (await localRequest(server.origin, "/api/conversations", { host, origin: "https://evil.example" })).status,
    ).toBe(403)
    expect((await localRequest(server.origin, "/api/health", { host: "0.0.0.0" })).status).toBe(403)
    const methods = await (await localRequest(server.origin, "/api/auth/openai/methods", { host })).json()
    expect(methods.methods.map(({ id }: { id: string }) => id)).toEqual(["chatgpt-headless", "api-key"])
    expect(
      (
        await localRequest(
          server.origin,
          "/api/auth/openai/oauth",
          {
            host,
            "content-type": "application/json",
          },
          "POST",
          JSON.stringify({ method: "chatgpt-browser" }),
        )
      ).status,
    ).toBe(400)
  } finally {
    await server.shutdown()
  }
})

test("supports an HTTPS public origin behind a reverse proxy preserving or rewriting Host", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-proxied-"))
  directories.push(directory)
  const publicOrigin = "https://magi.home.ts.net"
  const port = Number(process.env.MAGI_E2E_PORT ?? "4122")
  const server = await startLocalServer({
    environment: { MAGI_DATA_DIR: directory, MAGI_LOCAL_ORIGIN: publicOrigin },
    port,
  })
  let preserveHost = true
  const proxy = createServer((incoming, outgoing) => {
    const upstream = request(
      `http://127.0.0.1:${port}${incoming.url}`,
      {
        method: incoming.method,
        headers: { ...incoming.headers, host: preserveHost ? incoming.headers.host : `127.0.0.1:${port}` },
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers)
        response.pipe(outgoing)
      },
    )
    upstream.on("error", () => outgoing.writeHead(502).end())
    outgoing.on("close", () => upstream.destroy())
    incoming.pipe(upstream)
  })
  try {
    await new Promise<void>((resolve) =>
      proxy.listen(Number(process.env.MAGI_E2E_FIXTURE_PORT ?? "4123"), "127.0.0.1", resolve),
    )
    const proxyOrigin = `http://127.0.0.1:${process.env.MAGI_E2E_FIXTURE_PORT ?? "4123"}`
    expect(server.origin).toBe(publicOrigin)
    for (const preserve of [true, false]) {
      preserveHost = preserve
      const headers = { host: "magi.home.ts.net", origin: publicOrigin }
      const response = await localRequest(proxyOrigin, "/api/auth/config", headers)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ server: { origin: publicOrigin, mode: "local" } })
      const preflight = await localRequest(
        proxyOrigin,
        "/api/conversations",
        {
          ...headers,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
        "OPTIONS",
      )
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get("access-control-allow-origin")).toBe(publicOrigin)

      const created = await localRequest(
        proxyOrigin,
        "/api/conversations",
        { ...headers, "content-type": "application/json" },
        "POST",
        JSON.stringify({ title: "Proxied stream" }),
      )
      expect(created.status).toBe(201)
      const { conversation } = (await created.json()) as { conversation: { id: string } }
      const stream = await new Promise<{ status: number | undefined; contentType: string | undefined; frame: string }>(
        (resolve, reject) => {
          const outgoing = request(
            new URL(`/api/conversations/${conversation.id}/events`, proxyOrigin),
            { headers },
            (incoming) => {
              incoming.once("data", (chunk: Buffer) => {
                resolve({
                  status: incoming.statusCode,
                  contentType: incoming.headers["content-type"],
                  frame: chunk.toString(),
                })
                incoming.destroy()
              })
              incoming.on("error", reject)
            },
          )
          outgoing.setTimeout(2_000, () => outgoing.destroy(new Error("Proxy buffered the conversation stream")))
          outgoing.on("error", reject)
          outgoing.end()
        },
      )
      expect(stream.status).toBe(200)
      expect(stream.contentType).toContain("text/event-stream")
      expect(stream.frame).toContain("event: snapshot")
      expect(stream.frame).toContain(conversation.id)
    }
    expect(
      (
        await localRequest(proxyOrigin, "/api/conversations", {
          host: "magi.home.ts.net",
          origin: "https://evil.example",
          "x-forwarded-host": "magi.home.ts.net",
          "x-forwarded-proto": "https",
        })
      ).status,
    ).toBe(403)
    preserveHost = true
    expect(
      (
        await localRequest(proxyOrigin, "/api/health", {
          host: "evil.example",
          "x-forwarded-host": "magi.home.ts.net",
        })
      ).status,
    ).toBe(403)
  } finally {
    proxy.closeAllConnections()
    await new Promise<void>((resolve) => proxy.close(() => resolve()))
    await server.shutdown()
  }
})

test("validates self-hosting configuration before acquiring local data", async () => {
  await expect(startLocalServer({ environment: { MAGI_LOCAL_ORIGIN: "https://magi.example/path" } })).rejects.toThrow(
    "MAGI_LOCAL_ORIGIN",
  )
  await expect(startLocalServer({ environment: { MAGI_LOCAL_ALLOWED_HOSTS: "*" } })).rejects.toThrow(
    "MAGI_LOCAL_ALLOWED_HOSTS",
  )
})

const localRequest = (origin: string, path: string, headers: Record<string, string>, method = "GET", body?: string) =>
  new Promise<Response>((resolve, reject) => {
    const outgoing = request(new URL(path, origin), { method, headers }, (incoming) => {
      const chunks: Buffer[] = []
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk))
      incoming.on("error", reject)
      incoming.on("end", () => {
        const responseHeaders = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(", ") : value)
        }
        resolve(
          new Response(incoming.statusCode === 204 ? null : Buffer.concat(chunks), {
            status: incoming.statusCode,
            headers: responseHeaders,
          }),
        )
      })
    })
    outgoing.on("error", reject)
    outgoing.end(body)
  })

test("development servers reload actual send-time captures after restart; production does not expose them", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-server-captures-"))
  directories.push(directory)
  let wireBody = ""
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    wireBody = Buffer.concat(chunks).toString()
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.end(
      [
        { type: "response.output_text.delta", item_id: "fixture", delta: "Done" },
        { type: "response.completed", response: { id: "fixture-response" } },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(""),
    )
  })
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve))
  const store = new SqliteConversationStore(join(directory, "magi.db"))
  let path: string
  try {
    const address = fixture.address()
    if (!address || typeof address === "string") throw new Error("Missing fixture address")
    store.updateChatSettings({ globalSystemPrompt: "Exact global instruction" })
    const topic = store.updateTopic(store.createTopic({ title: "Fixture" }).id, {
      systemPrompt: "Exact topic instruction",
    })
    const created = store.createConversation({ topicId: topic.id, title: "Captured request" })
    const runId = createEntityId<RunID>()
    store.admitPrompt("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: createEntityId<MessageID>(),
      partId: createEntityId<PartID>(),
      runId,
      idempotencyKey: runId,
      text: "Fixture prompt",
      model: { provider: "openai", model: "gpt-5.6-sol" },
    })
    const captures = new RunDiagnosticsStore(
      undefined,
      undefined,
      undefined,
      new FileRunDiagnostics(join(directory, "diagnostics", "runs")),
    )
    const runner = new ConversationRunner({
      persistence: store,
      providerConfigurations: { openai: { apiKey: "fixture", baseURL: `http://127.0.0.1:${address.port}/v1` } },
      providerTurn: (request, signal, publish) =>
        generateProviderTurn(request, signal, publish, streamProviderTurn(request, captures)),
    })
    expect(await runner.execute(created.conversation.id, runId)).toMatchObject({ status: "completed" })
    // Settings changed after the send must never rewrite a retained capture.
    store.updateChatSettings({ globalSystemPrompt: "Changed after send" })
    path = `/api/conversations/${created.conversation.id}/runs/${runId}/diagnostics`
  } finally {
    store.close()
    fixture.closeAllConnections()
    await new Promise<void>((resolve) => fixture.close(() => resolve()))
  }
  for (const mode of ["development", "development", "production"]) {
    const server = await startLocalServer({
      environment: { MAGI_DATA_DIR: directory, NODE_ENV: mode },
      port: Number(process.env.MAGI_E2E_PORT ?? "4122"),
    })
    try {
      const response = await fetch(server.origin + path)
      expect(response.status).toBe(mode === "production" ? 404 : 200)
      if (mode === "production") continue
      const body = await response.json()
      expect(body.run.status).toBe("completed")
      expect(body.providerRequests).toHaveLength(1)
      expect(body.providerRequests[0].payload).toBe(wireBody)
      const payload = JSON.parse(body.providerRequests[0].payload) as {
        readonly input: ReadonlyArray<{ readonly role: string; readonly content: unknown }>
      }
      expect(payload.input[0]).toEqual({
        role: "system",
        content: expect.stringContaining(
          [builtInSystemPrompt, "Exact global instruction", "Exact topic instruction"].join("\n") +
            "\nRuntime clock (UTC).",
        ),
      })
      expect(payload.input[1]).toEqual({
        role: "user",
        content: [
          { type: "input_text", text: "Fixture prompt" },
          { type: "input_text", text: expect.stringContaining("Message timing (UTC):") },
        ],
      })
      expect(JSON.stringify(payload)).not.toContain("Changed after send")
    } finally {
      await server.shutdown()
    }
  }
})

test("releases data ownership after a listener collision", async () => {
  const firstDirectory = mkdtempSync(join(tmpdir(), "magi-server-first-"))
  const secondDirectory = mkdtempSync(join(tmpdir(), "magi-server-second-"))
  directories.push(firstDirectory, secondDirectory)
  const port = Number(process.env.MAGI_E2E_FIXTURE_PORT ?? "4123")
  const first = await startLocalServer({ environment: { MAGI_DATA_DIR: firstDirectory }, port })

  await expect(startLocalServer({ environment: { MAGI_DATA_DIR: secondDirectory }, port })).rejects.toMatchObject({
    code: "EADDRINUSE",
  })
  await first.shutdown()

  const restarted = await startLocalServer({ environment: { MAGI_DATA_DIR: secondDirectory }, port })
  await restarted.shutdown()
})
