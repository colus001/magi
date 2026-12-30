import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { resolve4, resolve6 } from "node:dns/promises"
import { isIP } from "node:net"
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib"
import type { ClientRequest, IncomingMessage } from "node:http"
import type { RequestOptions } from "node:https"
import { parseDocument } from "htmlparser2"
import { render } from "dom-serializer"
import TurndownService from "turndown"
import {
  createResearchDispatcher,
  DEFAULT_PAGE_READ_CHARACTERS,
  MAX_PAGE_EXTRACTED_CHARACTERS,
  MAX_PAGE_READ_CHARACTERS,
  ResearchError,
  researchToolDefinitionsForSearch,
  type ReadPageInput,
  type ReadPageOutput,
  type ResearchBackend,
  type SearchResult,
  type SearchWebInput,
  type SearchWebOutput,
  type ResearchContext,
} from "@magi/chat"

export const EXA_ENDPOINT = "https://api.exa.ai/search"
export const EXA_MCP_ENDPOINT = "https://mcp.exa.ai/mcp"
export const PARALLEL_MCP_ENDPOINT = "https://search.parallel.ai/mcp"
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"
const MAGI_USER_AGENT = "magi.chat/0.0.0"
const MAX_SEARCH_TEXT_CHARACTERS = 10_000
const MAX_SEARCH_BYTES = 512 * 1024
const MAX_PAGE_BYTES = 2 * 1024 * 1024
const MAX_REDIRECTS = 3
const TIMEOUT_MS = 15_000

export interface ResearchTransport {
  readonly resolve4: (hostname: string) => Promise<string[]>
  readonly resolve6: (hostname: string) => Promise<string[]>
  readonly request: (
    protocol: string,
    options: RequestOptions,
    response: (value: IncomingMessage) => void,
  ) => ClientRequest
  readonly timeoutMs: number
}

const productionTransport: ResearchTransport = {
  resolve4,
  resolve6,
  request: (protocol, options, response) => (protocol === "https:" ? httpsRequest : httpRequest)(options, response),
  timeoutMs: TIMEOUT_MS,
}

export interface ResearchAuthStore {
  readonly key: () => string | undefined
  readonly remove: () => void | Promise<void>
  readonly set: (key: string) => void | Promise<void>
  readonly status: () => {
    readonly provider: "exa"
    readonly configured: boolean
    readonly source?: "stored" | "environment"
  }
}

export interface ResearchServiceOptions {
  readonly mode?: "local" | "cloud"
  readonly environment?: Readonly<Record<string, string | undefined>>
}

export class ResearchService implements ResearchBackend {
  readonly #auth: Pick<ResearchAuthStore, "key">
  readonly #mode: "local" | "cloud"
  readonly #environment: Readonly<Record<string, string | undefined>>
  constructor(
    auth: Pick<ResearchAuthStore, "key">,
    private readonly transport: ResearchTransport = productionTransport,
    options: ResearchServiceOptions = {},
  ) {
    this.#auth = auth
    this.#mode = options.mode ?? "cloud"
    this.#environment = options.environment ?? process.env
  }

  async searchWeb(input: SearchWebInput, signal?: AbortSignal, context?: ResearchContext): Promise<SearchWebOutput> {
    const key = this.#auth.key()
    if (this.#mode === "cloud" && !key) throw new Error("Exa search is not configured")
    const provider =
      this.#mode === "cloud" ? "exa" : selectSearchProvider(context?.conversationId ?? "", this.#environment)
    if (this.#mode === "local" && (provider !== "exa" || !key))
      return this.searchMcp(
        provider,
        input,
        signal,
        provider === "parallel" ? this.#environment.PARALLEL_API_KEY : undefined,
        context?.conversationId,
      )
    if (!key) throw new Error("Exa search is not configured")
    const body = JSON.stringify({
      query: input.query,
      numResults: input.limit ?? 5,
      contents: { highlights: { maxCharacters: 1_000 } },
    })
    const response = await requestUrl(
      new URL(EXA_ENDPOINT),
      {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
          accept: "application/json",
          "user-agent": "magi.chat/0.0.0",
        },
        maxBytes: MAX_SEARCH_BYTES,
        signal,
      },
      this.transport,
    ).catch(() => {
      // Transport errors can contain request details; never expose credential-bearing errors.
      throw new Error("Exa search request failed")
    })
    if (response.status < 200 || response.status >= 300) throw new Error("Exa search request failed")
    return {
      provider: "exa",
      results: parseExaResponse(response.body).map((result) => ({
        title: result.title.replaceAll(key, "[REDACTED]"),
        url: result.url.replaceAll(key, "[REDACTED]"),
        snippet: result.snippet.replaceAll(key, "[REDACTED]"),
      })),
    }
  }

  private async searchMcp(
    provider: "exa" | "parallel",
    input: SearchWebInput,
    signal?: AbortSignal,
    secret?: string,
    sessionId?: string,
  ): Promise<SearchWebOutput> {
    const response = await requestUrl(
      new URL(provider === "exa" ? EXA_MCP_ENDPOINT : PARALLEL_MCP_ENDPOINT),
      {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params:
            provider === "exa"
              ? {
                  name: "web_search_exa",
                  arguments: { query: input.query, type: "auto", numResults: input.limit ?? 5, livecrawl: "fallback" },
                }
              : {
                  name: "web_search",
                  arguments: {
                    objective: input.query,
                    search_queries: [input.query],
                    session_id: sessionId ?? "local",
                  },
                },
        }),
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "user-agent": MAGI_USER_AGENT,
          ...(provider === "parallel" && this.#environment.PARALLEL_API_KEY
            ? { authorization: `Bearer ${this.#environment.PARALLEL_API_KEY}` }
            : {}),
        },
        maxBytes: MAX_SEARCH_BYTES,
        signal,
      },
      this.transport,
    ).catch(() => {
      throw new Error("Web search request failed")
    })
    if (response.status < 200 || response.status >= 300) throw new Error("Web search request failed")
    const text = redact(mcpText(response.body), secret).slice(0, MAX_SEARCH_TEXT_CHARACTERS)
    return {
      provider,
      text,
      results: parseMcpSearchResponse(text, input.limit ?? 5),
    }
  }

  async readPage(input: ReadPageInput, signal?: AbortSignal): Promise<ReadPageOutput> {
    let url = new URL(input.url)
    if (!destinationAllowed(url, this.#mode))
      throw new ResearchError(
        url.username || url.password
          ? this.#mode === "local"
            ? "url_credentials_rejected"
            : "public_destination_required"
          : "public_destination_required",
      )
    const original = url.toString()
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
      let response = await requestUrl(
        url,
        {
          method: "GET",
          headers: pageHeaders(input.format ?? "markdown"),
          maxBytes: MAX_PAGE_BYTES,
          signal,
        },
        this.transport,
        this.#mode === "local",
      )
      const location = response.headers.location
      if (location && response.status >= 300 && response.status < 400) {
        if (redirect === MAX_REDIRECTS) throw new ResearchError("redirect_limit")
        url = new URL(location, url)
        if (!destinationAllowed(url, this.#mode)) throw new ResearchError("redirect_destination_restricted")
        continue
      }
      if (response.status === 403 && response.headers["cf-mitigated"] === "challenge") {
        response = await requestUrl(
          url,
          {
            method: "GET",
            headers: pageHeaders(input.format ?? "markdown", MAGI_USER_AGENT),
            maxBytes: MAX_PAGE_BYTES,
            signal,
          },
          this.transport,
          this.#mode === "local",
        )
      }
      if (response.status < 200 || response.status >= 300) throw new ResearchError("http_status", response.status)
      const contentType = (response.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase()
      if (!isTextualMime(contentType)) throw new ResearchError("unsupported_content_type")
      const format = input.format ?? "markdown"
      const readable =
        contentType === "text/html" || contentType === "application/xhtml+xml"
          ? htmlToReadable(response.body, format)
          : response.body
      const sourceTruncated = readable.length > MAX_PAGE_EXTRACTED_CHARACTERS
      const bounded = readable.slice(0, MAX_PAGE_EXTRACTED_CHARACTERS)
      const start = Math.min(input.start ?? 0, bounded.length)
      const maxCharacters = Math.min(input.maxCharacters ?? DEFAULT_PAGE_READ_CHARACTERS, MAX_PAGE_READ_CHARACTERS)
      const content = bounded.slice(start, start + maxCharacters)
      const end = start + content.length
      return {
        url: original,
        finalUrl: url.toString(),
        contentType,
        format,
        content,
        start,
        end,
        totalCharacters: bounded.length,
        hasMore: end < bounded.length,
        sourceTruncated,
      }
    }
    throw new Error("Unable to read page")
  }
}

export const parseExaResponse = (body: string): SearchResult[] => {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new Error("Malformed Exa response")
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.results)) throw new Error("Malformed Exa response")
  return parsed.results.flatMap((item) => {
    if (!isRecord(item) || typeof item.url !== "string" || !safeHttpUrl(item.url)) return []
    const highlights = Array.isArray(item.highlights)
      ? item.highlights.filter((value): value is string => typeof value === "string").join("\n")
      : ""
    return [
      {
        title: typeof item.title === "string" ? item.title.slice(0, 500) : item.url,
        url: item.url,
        snippet: typeof item.text === "string" ? item.text.slice(0, 2_000) : highlights.slice(0, 2_000),
      },
    ]
  })
}

export const parseMcpSearchResponse = (body: string, limit = 5, secret?: string): SearchResult[] => {
  const text = mcpText(body)
  const redacted = redact(text, secret)
  try {
    const parsed: unknown = JSON.parse(redacted)
    const items =
      isRecord(parsed) && Array.isArray(parsed.results) ? parsed.results : Array.isArray(parsed) ? parsed : []
    const results = items.flatMap((item) => {
      if (!isRecord(item) || typeof item.url !== "string" || !safeHttpUrl(item.url)) return []
      return [
        {
          title: typeof item.title === "string" ? item.title.slice(0, 500) : item.url,
          url: item.url,
          snippet:
            typeof item.snippet === "string"
              ? item.snippet.slice(0, 2_000)
              : typeof item.text === "string"
                ? item.text.slice(0, 2_000)
                : "",
        },
      ]
    })
    if (results.length) return results.slice(0, limit)
  } catch {
    // MCP providers may return human-readable text instead of structured JSON.
  }
  const results: SearchResult[] = []
  for (const match of redacted.matchAll(/https?:\/\/[^\s)>\]}]+/g)) {
    const candidate = match[0]!
    let end = candidate.length
    while (end && ".,;:".includes(candidate.charAt(end - 1))) end--
    const url = candidate.slice(0, end)
    if (!safeHttpUrl(url) || results.some((result) => result.url === url)) continue
    results.push({ title: url, url, snippet: "" })
    if (results.length >= limit) break
  }
  return results
}

const redact = (value: string, secret?: string) => (secret ? value.replaceAll(secret, "[REDACTED]") : value)

export const createResearch = (auth: Pick<ResearchAuthStore, "key" | "status">) => {
  const service = new ResearchService(auth)
  return {
    service,
    tools: () => researchToolDefinitionsForSearch(auth.status().configured),
    dispatch: createResearchDispatcher(service),
  }
}

export const requestUrl = (
  url: URL,
  options: {
    method: string
    body?: string
    headers: Record<string, string>
    maxBytes: number
    signal?: AbortSignal
    binary?: boolean
  },
  transport: ResearchTransport = productionTransport,
  allowPrivate = false,
) =>
  new Promise<{ status: number; headers: Record<string, string | undefined>; body: string }>((resolve, reject) => {
    let settled = false
    let request: ReturnType<typeof httpRequest> | ReturnType<typeof httpsRequest> | undefined
    const finish = (
      error?: Error,
      value?: { status: number; headers: Record<string, string | undefined>; body: string },
    ) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", cancel)
      if (error) reject(error)
      else resolve(value!)
    }
    const timer = setTimeout(() => {
      request?.destroy()
      finish(new ResearchError("timeout"))
    }, transport.timeoutMs)
    const cancel = () => {
      request?.destroy()
      finish(new Error("Research request cancelled"))
    }
    if (options.signal?.aborted) {
      finish(new Error("Research request cancelled"))
      return
    }
    options.signal?.addEventListener("abort", cancel, { once: true })
    void pinnedAddress(url.hostname, transport, allowPrivate)
      .then((address) => {
        if (settled) return
        request = transport.request(
          url.protocol,
          {
            hostname: address,
            port: url.port || undefined,
            path: `${url.pathname}${url.search}`,
            method: options.method,
            headers: { ...options.headers, host: url.host },
            servername: url.hostname,
            lookup: (_hostname, _opts, callback) => callback(null, address, isIP(address)),
          },
          (response) => collectResponse(response, options.maxBytes, finish, options.binary),
        )
        request.once("error", (error) => finish(error))
        if (options.body) request.write(options.body)
        request.end()
      })
      .catch((error: unknown) => finish(error instanceof Error ? error : new Error("DNS lookup failed")))
  })

const collectResponse = (
  response: IncomingMessage,
  maxBytes: number,
  finish: (
    error?: Error,
    value?: { status: number; headers: Record<string, string | undefined>; body: string },
  ) => void,
  binary = false,
) => {
  const declared = Number(response.headers["content-length"] ?? 0)
  try {
    assertResponseSize(declared, maxBytes)
  } catch (error) {
    response.destroy()
    finish(error as Error)
    return
  }
  let size = 0
  const chunks: Buffer[] = []
  response.on("data", (chunk: Buffer) => {
    size += chunk.length
    if (size > maxBytes) {
      response.destroy()
      finish(new Error("Response exceeded size limit"))
      return
    }
    chunks.push(chunk)
  })
  response.on("end", () =>
    finish(undefined, {
      status: response.statusCode ?? 0,
      headers: {
        ...(binary ? Object.fromEntries(Object.keys(response.headers).map((key) => [key, header(response, key)])) : {}),
        location: header(response, "location"),
        "content-type": header(response, "content-type"),
        "cf-mitigated": header(response, "cf-mitigated"),
        "mcp-session-id": header(response, "mcp-session-id"),
      },
      body: Buffer.concat(chunks).toString(binary ? "base64" : "utf8"),
    }),
  )
  response.on("error", (error) => finish(error))
}

export const assertResponseSize = (size: number, maxBytes: number) => {
  if (size < 0 || !Number.isFinite(maxBytes) || maxBytes < 0) throw new Error("Invalid response size limit")
  if (Number.isFinite(size) && size > maxBytes) throw new Error("Response exceeded size limit")
}

const header = (response: IncomingMessage, name: string) => {
  const value = response.headers[name]
  return Array.isArray(value) ? value[0] : value
}
const safeHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !isUnsafeHostname(url.hostname)
    )
  } catch {
    return false
  }
}

const destinationAllowed = (url: URL, mode: "local" | "cloud") =>
  (url.protocol === "http:" || url.protocol === "https:") &&
  !url.username &&
  !url.password &&
  (mode === "local" || !isUnsafeHostname(url.hostname))

export const assertPublicPageUrl = (value: string) => {
  const url = new URL(value)
  if (!destinationAllowed(url, "cloud")) throw new ResearchError("public_destination_required")
  return url
}

/** CDP intercepted resources use the same DNS-pinned public transport as Cloud reads. */
export const readBrowserResource = async (
  input: { url: string; method: string; headers: Record<string, string>; body?: string },
  signal: AbortSignal,
  transport: ResearchTransport = productionTransport,
) => {
  const url = assertPublicPageUrl(input.url)
  if (
    input.url.length > 4096 ||
    !["GET", "HEAD", "POST"].includes(input.method) ||
    Buffer.byteLength(input.body ?? "") > 16384 ||
    Buffer.byteLength(JSON.stringify(input.headers)) > 16384
  )
    throw new TypeError("Browser request is outside research limits")
  const headers = Object.fromEntries(
    Object.entries(input.headers).filter(
      ([key]) =>
        !/^(host|cookie|authorization|proxy-authorization|connection|content-length|accept-encoding)$/i.test(key),
    ),
  )
  const response = await requestUrl(
    url,
    {
      method: input.method,
      body: input.body,
      headers: { ...headers, "accept-encoding": "identity" },
      maxBytes: MAX_PAGE_BYTES,
      signal,
      binary: true,
    },
    transport,
  )
  const encoding = response.headers["content-encoding"]?.trim().toLowerCase()
  if (!encoding || encoding === "identity" || !response.body) return response
  const decompress =
    encoding === "gzip"
      ? gunzipSync
      : encoding === "br"
        ? brotliDecompressSync
        : encoding === "deflate"
          ? inflateSync
          : undefined
  if (!decompress) throw new TypeError("Unsupported browser resource encoding")
  const body = decompress(Buffer.from(response.body, "base64"), { maxOutputLength: MAX_PAGE_BYTES })
  signal.throwIfAborted()
  return { ...response, body: body.toString("base64") }
}

const pageHeaders = (format: "text" | "markdown", userAgent = BROWSER_USER_AGENT) => ({
  accept:
    format === "text"
      ? "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1"
      : "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1",
  "accept-language": "en-US,en;q=0.9",
  "user-agent": userAgent,
})

export const selectSearchProvider = (
  sessionId: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): "exa" | "parallel" => {
  const override = environment.MAGI_WEBSEARCH_PROVIDER
  if (override === "exa" || override === "parallel") return override
  let hash = 0
  for (const character of sessionId) hash = (hash * 31 + character.charCodeAt(0)) | 0
  return Math.abs(hash) % 2 === 0 ? "exa" : "parallel"
}

const mcpText = (body: string) => {
  const payloads = [
    body.trim(),
    ...body
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice(6)),
  ]
  for (const payload of payloads) {
    try {
      const parsed: unknown = JSON.parse(payload)
      if (isRecord(parsed) && isRecord(parsed.result) && Array.isArray(parsed.result.content)) {
        return parsed.result.content
          .flatMap((item) => (isRecord(item) && typeof item.text === "string" ? [item.text] : []))
          .join("\n")
      }
    } catch {
      // Try the next JSON/SSE frame.
    }
  }
  return body.slice(0, MAX_SEARCH_BYTES)
}

const pinnedAddress = async (hostname: string, transport: ResearchTransport, allowPrivate: boolean) => {
  const ip = hostname.replace(/^\[|\]$/g, "")
  const addresses = isIP(ip)
    ? [ip]
    : (await Promise.allSettled([transport.resolve4(hostname), transport.resolve6(hostname)])).flatMap((result) =>
        result.status === "fulfilled" ? result.value : [],
      )
  if (addresses.length === 0 || (!allowPrivate && addresses.some(isUnsafeIp)))
    throw new ResearchError("private_address")
  return addresses[0]!
}

const isUnsafeHostname = (hostname: string) =>
  isIP(hostname.replace(/^\[|\]$/g, ""))
    ? isUnsafeIp(hostname.replace(/^\[|\]$/g, ""))
    : ["localhost", "localhost.localdomain", "metadata.google.internal"].includes(
        hostname.toLowerCase().replace(/\.$/, ""),
      )
const isUnsafeIp = (address: string) => {
  const normalized = address.toLowerCase()
  if (isIP(normalized) === 4) {
    const parts = normalized.split(".").map(Number)
    return (
      parts[0] === 0 ||
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127) ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 192 && parts[1] === 0 && (parts[2] === 0 || parts[2] === 2)) ||
      (parts[0] === 192 && parts[1] === 88 && parts[2] === 99) ||
      (parts[0] === 198 && parts[1]! >= 18 && parts[1]! <= 19) ||
      (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) ||
      (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) ||
      parts[0]! >= 224
    )
  }
  if (isIP(address) !== 6) return true
  // URL canonicalization expands dotted IPv4 tails into hexadecimal groups.
  const value = ipv6BigInt(new URL(`http://[${address}]/`).hostname.slice(1, -1))
  // Only global unicast; exclude special-purpose, documentation and transition ranges.
  return (
    value >> 125n !== 1n ||
    value >> 105n === 0x20010000000000000000000000000000n >> 105n ||
    value >> 96n === 0x20010db8n ||
    value >> 112n === 0x2002n ||
    value >> 108n === 0x3fff0000000000000000000000000000n >> 108n
  )
}

const ipv6BigInt = (address: string) => {
  const halves = address.split("::")
  const left = halves[0] ? halves[0].split(":") : []
  const right = halves[1] ? halves[1].split(":") : []
  const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].map((part) =>
    Number.parseInt(part || "0", 16),
  )
  return groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n)
}
const isTextualMime = (mime: string) =>
  mime.startsWith("text/") ||
  mime === "application/xhtml+xml" ||
  mime === "application/json" ||
  mime.endsWith("+json") ||
  mime === "application/xml" ||
  mime.endsWith("+xml")
const htmlToReadable = (html: string, format: "text" | "markdown") => {
  const document = parseDocument(html)
  const root = mainContent(document as unknown as HtmlParent) ?? (document as unknown as HtmlParent)
  removeUnreadableNodes(root)
  const readable = render(root as Parameters<typeof render>[0])
  const markdown = new TurndownService({ headingStyle: "atx", bulletListMarker: "-" }).turndown(readable)
  return format === "text"
    ? markdown
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\s*\n\s*/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    : markdown
        .replace(
          /\[\s*(?:#{1,6}\s*)?([^\]]+?)\s*\]\(([^)]+)\)/g,
          (_match, text: string, url: string) => `[${text.replace(/\s+/g, " ").trim()}](${url})`,
        )
        .replace(/\n{3,}/g, "\n\n")
        .trim()
}

type HtmlParent = { children: HtmlNode[] }
type HtmlNode = { type: string; name?: string; attribs?: Record<string, string>; children?: HtmlNode[] }

const mainContent = (parent: HtmlParent): HtmlParent | undefined => {
  for (const child of parent.children) {
    if (child.name === "main" || child.attribs?.role?.toLowerCase() === "main") return child as HtmlParent
    if (child.children) {
      const nested = mainContent(child as HtmlParent)
      if (nested) return nested
    }
  }
  return undefined
}

const removeUnreadableNodes = (parent: HtmlParent) => {
  for (let index = parent.children.length - 1; index >= 0; index -= 1) {
    const child = parent.children[index]!
    if (child.name && ["script", "style", "noscript", "iframe", "svg", "template"].includes(child.name)) {
      parent.children.splice(index, 1)
      continue
    }
    if (child.children) removeUnreadableNodes(child as HtmlParent)
  }
}

export { MAX_PAGE_BYTES, MAX_SEARCH_BYTES, isUnsafeIp, htmlToReadable }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
