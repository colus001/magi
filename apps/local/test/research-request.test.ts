import { createServer, request } from "node:http"
import type { RequestListener } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test, vi } from "vitest"
import {
  ResearchService,
  MAX_PAGE_BYTES,
  MAX_SEARCH_BYTES,
  parseMcpSearchResponse,
  selectSearchProvider,
  type ResearchTransport,
} from "@magi/api"
import { LocalResearchAuthStore } from "../src/research-auth"
import { createResearchDispatcher } from "@magi/chat"

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function fixture(handler: RequestListener, overrides: Partial<ResearchTransport> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "magi-research-http-"))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const auth = new LocalResearchAuthStore(join(directory, "auth.json"), { environment: {} })
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  )
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing fixture address")
  const resolve4 = vi.fn<ResearchTransport["resolve4"]>(async () => ["93.184.216.34"])
  const resolve6 = vi.fn<ResearchTransport["resolve6"]>(async () => [])
  // Only the socket endpoint is replaced. Service validation, pinning options,
  // redirects, timers and IncomingMessage collection all run unchanged.
  const socket = vi.fn<ResearchTransport["request"]>((_protocol, options, response) =>
    request({ ...options, hostname: "127.0.0.1", port: address.port, agent: false }, response),
  )
  const service = new ResearchService(auth, { resolve4, resolve6, request: socket, timeoutMs: 1000, ...overrides })
  return {
    service,
    auth,
    socket,
    resolve4,
    resolve6,
    transport: { resolve4, resolve6, request: socket, timeoutMs: 1000 },
  }
}

test.each([
  { status: 403, mime: "text/plain", code: "http_status", value: "Page request failed (HTTP 403)" },
  { status: 404, mime: "text/plain", code: "http_status", value: "Page request failed (HTTP 404)" },
  {
    status: 200,
    mime: "application/x-fixture-secret",
    code: "unsupported_content_type",
    value: "Unsupported page content type",
  },
])("preserves safe tool failure for HTTP $status and $mime", async ({ status, mime, code, value }) => {
  const f = await fixture((_req, res) => res.writeHead(status, { "content-type": mime }).end("credential-secret"))
  for (const name of ["webfetch", "read_page"]) {
    await expect(
      createResearchDispatcher(f.service)(
        { id: "fetch", name, input: { url: "https://public.example/?token=credential-secret" } },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ result: { type: "error", code, value } })
  }
})

test.each([Error, TypeError])("redacts credential-bearing transport %s for page and Exa tools", async (Failure) => {
  const f = await fixture((_req, res) => res.end(), {
    request: () => {
      throw new Failure(
        "https://user:credential-secret@public.example/?token=credential-secret x-api-key: credential-secret",
      )
    },
  })
  f.auth.set("credential-secret")
  const dispatch = createResearchDispatcher(f.service)
  for (const name of ["webfetch", "search_web"]) {
    await expect(
      dispatch(
        {
          id: "tool",
          name,
          input: name === "webfetch" ? { url: "https://public.example/" } : { query: "private query" },
        },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ result: { type: "error", value: `Unable to execute ${name}` } })
  }
})

test("preserves redirect, destination and timeout tool failures without swallowing cancellation", async () => {
  const f = await fixture((_req, res) => res.writeHead(302, { location: "/loop?token=secret" }).end())
  const call = { id: "fetch", name: "webfetch", input: { url: "https://public.example/" } }
  await expect(createResearchDispatcher(f.service)(call, new AbortController().signal)).resolves.toEqual({
    result: { type: "error", code: "redirect_limit", value: "Too many redirects" },
  })
  expect(f.socket).toHaveBeenCalledTimes(4)
  const restricted = await fixture((_req, res) => res.end(), { resolve4: async () => ["10.0.0.1"] })
  await expect(createResearchDispatcher(restricted.service)(call, new AbortController().signal)).resolves.toEqual({
    result: { type: "error", code: "private_address", value: "Destination resolves to a private address" },
  })
  expect(restricted.socket).not.toHaveBeenCalled()
  const stalled = await fixture(() => {}, { timeoutMs: 20 })
  const dispatch = createResearchDispatcher(stalled.service)
  await expect(dispatch(call, new AbortController().signal)).resolves.toEqual({
    result: { type: "error", code: "timeout", value: "Research request timed out" },
  })
  const controller = new AbortController()
  const pending = dispatch(call, controller.signal)
  controller.abort()
  await expect(pending).rejects.toThrow("cancelled")
})

test("read_page follows relative and cross-host redirects and pins each hop", async () => {
  const seen: string[] = []
  const f = await fixture((req, res) => {
    seen.push(`${req.headers.host}${req.url}`)
    if (req.url === "/start") res.writeHead(302, { location: "/next" }).end()
    else if (req.url === "/next") res.writeHead(307, { location: "https://other.example/end?q=1" }).end()
    else res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<h1>Fixture</h1>")
  })
  await expect(f.service.readPage({ url: "https://public.example/start" })).resolves.toMatchObject({
    url: "https://public.example/start",
    finalUrl: "https://other.example/end?q=1",
    content: "# Fixture",
  })
  expect(seen).toEqual(["public.example/start", "public.example/next", "other.example/end?q=1"])
  expect(f.resolve4.mock.calls.map(([host]) => host)).toEqual(["public.example", "public.example", "other.example"])
  for (const [protocol, options] of f.socket.mock.calls) {
    expect(protocol).toBe("https:")
    expect(options.hostname).toBe("93.184.216.34")
    expect(options).toMatchObject({ headers: { host: options.servername }, method: "GET" })
    expect(options.lookup).toBeTypeOf("function")
    const lookup = vi.fn()
    options.lookup!("must-not-resolve.example", { all: false }, lookup)
    expect(lookup).toHaveBeenCalledWith(null, "93.184.216.34", 4)
  }
})

test.each([
  "127.0.0.1",
  "10.0.0.1",
  "169.254.169.254",
  "192.168.1.1",
  "100.64.0.1",
  "172.16.0.1",
  "0.0.0.0",
  "192.0.2.1",
  "198.51.100.1",
  "203.0.113.1",
  "198.18.0.1",
  "224.0.0.1",
  "240.0.0.1",
  "[::1]",
  "[0:0:0:0:0:0:0:1]",
  "[::ffff:127.0.0.1]",
  "[::ffff:7f00:1]",
  "[fc00::1]",
  "[fe80::1]",
  "[2001:db8::1]",
  "[2002:7f00:1::]",
  "[3fff::1]",
  "localhost.",
])("rejects %s before DNS/socket, including redirect destinations", async (host) => {
  const f = await fixture((_req, res) => res.writeHead(302, { location: `http://${host}/` }).end())
  await expect(f.service.readPage({ url: `http://${host}/` })).rejects.toThrow("public destination")
  expect(f.resolve4).not.toHaveBeenCalled()
  expect(f.socket).not.toHaveBeenCalled()
  await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("Redirect destination")
  expect(f.socket).toHaveBeenCalledTimes(1)
})

test("rejects mixed DNS answers and revalidates a same-host redirect against rebinding", async () => {
  const dns = vi.fn(async () => ["93.184.216.34", "10.0.0.1"])
  const f = await fixture((_req, res) => res.writeHead(302, { location: "/again" }).end(), { resolve4: dns })
  await expect(f.service.readPage({ url: "https://public.example/" })).rejects.toThrow("private address")
  expect(f.socket).not.toHaveBeenCalled()
  dns.mockResolvedValueOnce(["93.184.216.34"])
  await expect(f.service.readPage({ url: "https://public.example/" })).rejects.toThrow("private address")
  expect(f.socket).toHaveBeenCalledTimes(1)
})

test.each(["::ffff:7f00:1", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1", "fe80::1", "ff02::1"])(
  "rejects unsafe AAAA answer %s before socket",
  async (ip) => {
    const f = await fixture((_req, res) => res.end(), { resolve6: async () => [ip] })
    await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("private address")
    expect(f.socket).not.toHaveBeenCalled()
  },
)

test.each(["http://user:secret@public.example/", "file:///etc/passwd"])(
  "rejects forbidden URL %s initially and on redirect",
  async (url) => {
    const f = await fixture((_req, res) => res.writeHead(302, { location: url }).end())
    await expect(f.service.readPage({ url })).rejects.toThrow("public destination")
    expect(f.socket).not.toHaveBeenCalled()
    await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("Redirect destination")
    expect(f.socket).toHaveBeenCalledTimes(1)
  },
)

test("bounds redirect loops", async () => {
  const f = await fixture((_req, res) => res.writeHead(302, { location: "/loop" }).end())
  await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("Too many redirects")
  expect(f.socket).toHaveBeenCalledTimes(4)
})

test("allows global IPv6 while rejecting empty or failed DNS resolution", async () => {
  const f = await fixture((_req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("IPv6"), {
    resolve4: async () => {
      throw new Error("No A records")
    },
    resolve6: async () => ["2606:4700:4700::1111"],
  })
  await expect(f.service.readPage({ url: "https://public.example/" })).resolves.toMatchObject({ content: "IPv6" })
  expect(f.socket.mock.calls[0]?.[1].hostname).toBe("2606:4700:4700::1111")
  const empty = await fixture((_req, res) => res.end(), {
    resolve4: async () => [],
    resolve6: async () => {
      throw new Error("No AAAA records")
    },
  })
  await expect(empty.service.readPage({ url: "https://public.example/" })).rejects.toThrow("private address")
  expect(empty.socket).not.toHaveBeenCalled()
})

test.each([
  "text/plain",
  "text/markdown",
  "Text/HTML; charset=utf-8",
  "application/xhtml+xml",
  "application/json",
  "application/ld+json",
  "application/xml",
])("accepts textual MIME %s", async (mime) => {
  const f = await fixture((_req, res) => res.writeHead(200, { "content-type": mime }).end("fixture text"))
  await expect(f.service.readPage({ url: "http://public.example/", format: "text" })).resolves.toMatchObject({
    content: "fixture text",
  })
})

test.each(["application/octet-stream", "image/png", "application/pdf", ""])(
  "rejects unsupported MIME %s",
  async (mime) => {
    const f = await fixture((_req, res) => res.writeHead(200, { "content-type": mime }).end("binary"))
    await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("Unsupported page content type")
  },
)

test.each([true, false])("bounds declared/streamed bodies (declared=%s) for pages and search", async (declared) => {
  const f = await fixture((req, res) => {
    const limit = req.method === "POST" ? MAX_SEARCH_BYTES : MAX_PAGE_BYTES
    res.writeHead(200, { "content-type": "text/plain", ...(declared ? { "content-length": String(limit + 1) } : {}) })
    if (declared) res.flushHeaders()
    else res.end(Buffer.alloc(limit + 1, "x"))
  })
  await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("size limit")
  f.auth.set("fixture-key")
  await expect(f.service.searchWeb({ query: "fixture" })).rejects.toThrow("Exa search request failed")
})

test("accepts the byte limit and returns bounded resumable page ranges", async () => {
  const f = await fixture((_req, res) =>
    res
      .writeHead(200, { "content-type": "text/plain", "content-length": MAX_PAGE_BYTES })
      .end("x".repeat(MAX_PAGE_BYTES)),
  )
  await expect(f.service.readPage({ url: "http://public.example/" })).resolves.toMatchObject({
    content: "x".repeat(12_000),
    start: 0,
    end: 12_000,
    totalCharacters: 500_000,
    hasMore: true,
    sourceTruncated: true,
  })
  await expect(
    f.service.readPage({ url: "http://public.example/", start: 12_000, maxCharacters: 4_000 }),
  ).resolves.toMatchObject({
    content: "x".repeat(4_000),
    start: 12_000,
    end: 16_000,
    totalCharacters: 500_000,
    hasMore: true,
  })
})

test("extracts readable HTML before applying the page character ceiling", async () => {
  const f = await fixture((_req, res) =>
    res
      .writeHead(200, { "content-type": "text/html" })
      .end(`<nav>${"x".repeat(510_000)}</nav><main><h1>Target evidence</h1><p>Readable claim</p></main>`),
  )
  await expect(f.service.readPage({ url: "http://public.example/" })).resolves.toMatchObject({
    content: "# Target evidence\n\nReadable claim",
    start: 0,
    end: 33,
    totalCharacters: 33,
    hasMore: false,
    sourceTruncated: false,
  })
})

test.each(["headers", "body"])("times out stalled %s and closes the socket", async (stage) => {
  let closed!: () => void
  const disconnected = new Promise<void>((resolve) => {
    closed = resolve
  })
  // Allow the real loopback request to reach the handler before the deadline on busy runners.
  const f = await fixture((_req, res) => {
    res.on("close", closed)
    if (stage === "body") res.writeHead(200, { "content-type": "text/plain" }).write("partial")
  })
  await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("timed out")
  await disconnected
})

test("cancels before and during DNS without opening a socket, and removes listeners", async () => {
  let resolveDns!: (ips: string[]) => void
  const f = await fixture((_req, res) => res.end(), {
    resolve4: () =>
      new Promise((resolve) => {
        resolveDns = resolve
      }),
  })
  const controller = new AbortController()
  const remove = vi.spyOn(controller.signal, "removeEventListener")
  const pending = f.service.readPage({ url: "http://public.example/" }, controller.signal)
  controller.abort()
  await expect(pending).rejects.toThrow("cancelled")
  resolveDns(["93.184.216.34"])
  await new Promise((resolve) => setImmediate(resolve))
  await expect(f.service.readPage({ url: "http://public.example/" }, controller.signal)).rejects.toThrow("cancelled")
  expect(f.socket).not.toHaveBeenCalled()
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function))
})

test("DNS timeout prevents a late lookup opening a socket", async () => {
  let resolveDns!: (ips: string[]) => void
  const f = await fixture((_req, res) => res.end(), {
    timeoutMs: 20,
    resolve4: () =>
      new Promise((resolve) => {
        resolveDns = resolve
      }),
  })
  await expect(f.service.readPage({ url: "http://public.example/" })).rejects.toThrow("timed out")
  resolveDns(["93.184.216.34"])
  await new Promise((resolve) => setImmediate(resolve))
  expect(f.socket).not.toHaveBeenCalled()
})

test("cancels a streaming response and releases its socket", async () => {
  const controller = new AbortController()
  let closed!: () => void
  const disconnected = new Promise<void>((resolve) => {
    closed = resolve
  })
  const f = await fixture((_req, res) => {
    res.on("close", closed)
    res.writeHead(200, { "content-type": "text/plain" }).write("partial")
  })
  const connect = f.socket.getMockImplementation()!
  f.socket.mockImplementation((protocol, options, receive) =>
    connect(protocol, options, (response) => {
      receive(response)
      response.once("data", () => controller.abort())
    }),
  )
  await expect(f.service.readPage({ url: "http://public.example/" }, controller.signal)).rejects.toThrow("cancelled")
  await disconnected
})

test("cleans up abort listeners after success and response failure", async () => {
  const f = await fixture((req, res) => {
    res.writeHead(200, { "content-type": "text/plain", "content-length": 10 })
    if (req.url === "/broken") {
      res.write("partial")
      setImmediate(() => res.destroy())
    } else res.end("0123456789")
  })
  for (const path of ["/ok", "/broken"]) {
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, "addEventListener")
    const remove = vi.spyOn(controller.signal, "removeEventListener")
    const pending = f.service.readPage({ url: `http://public.example${path}` }, controller.signal)
    if (path === "/ok") await expect(pending).resolves.toMatchObject({ content: "0123456789" })
    else await expect(pending).rejects.toThrow()
    expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0]?.[1])
  }
})

test("Exa key is header-only; echoed credentials are redacted and redirects/errors never expose it", async () => {
  const key = "fixture-exa-secret"
  let mode = "success"
  const seen: { url: string | undefined; body: string; key: string | string[] | undefined }[] = []
  const f = await fixture((req, res) => {
    let body = ""
    req.on("data", (chunk) => {
      body += chunk
    })
    req.on("end", () => {
      seen.push({ url: req.url, body, key: req.headers["x-api-key"] })
      if (mode === "redirect") res.writeHead(302, { location: "https://elsewhere.example/" }).end(key)
      else if (mode === "error") res.writeHead(401).end(key)
      else if (mode === "malformed") res.end(key)
      else res.end(JSON.stringify({ results: [{ title: key, url: `https://public.example/${key}`, text: key }] }))
    })
  })
  f.auth.set(key)
  const result = await f.service.searchWeb({ query: "fixture", limit: 2 })
  expect(result.results).toHaveLength(1)
  expect(JSON.stringify(result)).not.toContain(key)
  expect(seen[0]).toEqual({
    url: "/search",
    body: JSON.stringify({ query: "fixture", numResults: 2, contents: { highlights: { maxCharacters: 1000 } } }),
    key,
  })
  for (mode of ["redirect", "error", "malformed"]) {
    await expect(f.service.searchWeb({ query: "fixture" })).rejects.toThrow(
      /^(Exa search request failed|Malformed Exa response)$/,
    )
  }
  expect(f.socket).toHaveBeenCalledTimes(4)
  const failing = await fixture((_req, res) => res.end(), {
    request: () => {
      throw new Error(key)
    },
  })
  failing.auth.set(key)
  await expect(failing.service.searchWeb({ query: "fixture" })).rejects.toThrow(/^Exa search request failed$/)
})

test("local research permits private destinations through a Cloudflare retry", async () => {
  let requests = 0
  const f = await fixture(
    (_req, res) => {
      requests++
      if (requests === 1) res.writeHead(403, { "cf-mitigated": "challenge" }).end("challenge")
      else res.writeHead(200, { "content-type": "text/plain" }).end("local source")
    },
    { resolve4: async () => ["127.0.0.1"] },
  )
  const local = new ResearchService(f.auth, f.transport, { mode: "local", environment: {} })
  await expect(local.readPage({ url: "http://private.example/" })).resolves.toMatchObject({ content: "local source" })
  expect(requests).toBe(2)
  await expect(local.readPage({ url: "http://user:secret@private.example/" })).rejects.toThrow("credentials")
})

test("uses browser headers and retries exactly one Cloudflare challenge with an honest Magi agent", async () => {
  let calls = 0
  const seen: Record<string, string | undefined>[] = []
  const f = await fixture((req, res) => {
    seen.push({
      userAgent: req.headers["user-agent"],
      accept: req.headers.accept,
      language: req.headers["accept-language"],
    })
    calls++
    if (calls === 1) res.writeHead(403, { "cf-mitigated": "challenge" }).end("challenge")
    else res.writeHead(200, { "content-type": "text/plain" }).end("passed")
  })
  await expect(f.service.readPage({ url: "https://public.example/", format: "text" })).resolves.toMatchObject({
    content: "passed",
  })
  expect(seen).toEqual([
    expect.objectContaining({
      userAgent: expect.stringContaining("Mozilla/5.0"),
      accept: expect.stringContaining("text/plain"),
      language: "en-US,en;q=0.9",
    }),
    { userAgent: "magi.chat/0.0.0", accept: expect.stringContaining("text/plain"), language: "en-US,en;q=0.9" },
  ])
})

test("selects anonymous local MCP providers deterministically and parses bounded compatible results", async () => {
  expect(selectSearchProvider("same-session", {})).toBe(selectSearchProvider("same-session", {}))
  const f = await fixture((req, res) => {
    const provider = req.headers.host?.startsWith("mcp") ? "exa" : "parallel"
    const text = JSON.stringify({ results: [{ title: provider, url: "https://example.com", snippet: "result" }] })
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ result: { content: [{ type: "text", text }] } }))
  })
  const exa = new ResearchService(f.auth, f.transport, {
    mode: "local",
    environment: { MAGI_WEBSEARCH_PROVIDER: "exa" },
  })
  const parallel = new ResearchService(f.auth, f.transport, {
    mode: "local",
    environment: { MAGI_WEBSEARCH_PROVIDER: "parallel", PARALLEL_API_KEY: "parallel-secret" },
  })
  await expect(exa.searchWeb({ query: "x" })).resolves.toMatchObject({ provider: "exa", text: expect.any(String) })
  await expect(parallel.searchWeb({ query: "x" })).resolves.toMatchObject({
    provider: "parallel",
    text: expect.stringContaining("example.com"),
  })
  expect(JSON.stringify(await parallel.searchWeb({ query: "x" }))).not.toContain("parallel-secret")
  expect(parseMcpSearchResponse("See https://example.com/path.,;:")[0]?.url).toBe("https://example.com/path")
  expect(
    parseMcpSearchResponse(
      JSON.stringify({ results: Array.from({ length: 20 }, (_, i) => ({ url: `https://example.com/${i}` })) }),
      3,
    ),
  ).toHaveLength(3)
})
