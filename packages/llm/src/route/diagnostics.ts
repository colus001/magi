import { Context, Effect } from "effect"
import { Headers, HttpBody, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"

export interface ContextInfo {
  readonly runId: string
  readonly provider: string
  readonly model: string
  readonly protocol: string
}

export interface RecordInput {
  // A request aborted before headers may have only request-start. HTTP response
  // and response-body describe transport activity, never completed model turns.
  readonly event: "request-start" | "response" | "response-body" | "network-error"
  readonly context: ContextInfo
  readonly request: HttpClientRequest.HttpClientRequest
  readonly response?: HttpClientResponse.HttpClientResponse
  readonly requestBody?: string
  readonly body?: string
  readonly bodyStatus?: "pending" | "complete" | "incomplete" | "omitted-too-large" | "disabled"
  readonly error?: string
  readonly errorClass?: string
}

export interface Interface {
  readonly captureBodies?: boolean
  readonly record: (input: RecordInput) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@magi/LLM/RequestDiagnostics") {}

const sensitive =
  /authorization|auth|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|account[-_]?id|token|secret|credential|signature|cookie|password|encrypted_content|^key$|^sig$/i
const sensitiveQuery = /^(key|sig)$/i
const redacted = "<redacted>"
const publicPathSegments = new Set([
  "",
  "api",
  "openai",
  "v1",
  "v1beta",
  "v1beta1",
  "v4",
  "backend-api",
  "codex",
  "responses",
  "chat",
  "completions",
  "messages",
  "models",
  "ai",
  "compat",
  "client",
])

export const redactUrl = (value: string) => {
  try {
    const url = new URL(value)
    url.username = ""
    url.password = ""
    url.search = ""
    url.hash = ""
    url.pathname = url.pathname
      .split("/")
      .map((part) => (publicPathSegments.has(part) ? part : redacted))
      .join("/")
    return url.toString()
  } catch {
    return redacted
  }
}

const allowed = new Set(["accept", "content-length", "content-type", "x-request-id", "request-id"])

export const redactText = (value: string, secrets: ReadonlyArray<string> = []) => {
  const variants = [
    ...new Set(
      secrets.filter(Boolean).flatMap((secret) => {
        const encoded = encodeURIComponent(secret)
        return [secret, JSON.stringify(secret).slice(1, -1), encoded, encoded.replace(/%20/g, "+")]
      }),
    ),
  ].sort((a, b) => b.length - a.length)
  return variants.reduce((text, secret) => text.split(secret).join(redacted), value)
}

export const redactHeaders = (headers: Headers.Headers, secrets: ReadonlyArray<string> = []) => {
  return Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => allowed.has(name.toLowerCase()))
      .map(([name, value]) => [name.toLowerCase(), redactText(String(value), secrets).slice(0, 1024)]),
  )
}

const tokenCounters = new Set([
  "max_tokens",
  "max_output_tokens",
  "max_completion_tokens",
  "maxTokens",
  "maxOutputTokens",
  "input_tokens",
  "output_tokens",
  "total_tokens",
  "cached_tokens",
  "reasoning_tokens",
  "prompt_tokens",
  "completion_tokens",
  "budget_tokens",
  "thoughtsTokenCount",
  "promptTokenCount",
  "candidatesTokenCount",
  "totalTokenCount",
  "cachedContentTokenCount",
])
const sensitiveBodyField = (key: string, value: unknown) =>
  sensitive.test(key) && !(typeof value === "number" && Number.isFinite(value) && tokenCounters.has(key))
const redactValue = (value: unknown, secrets: ReadonlyArray<string>): unknown => {
  if (typeof value === "string") return redactText(value, secrets)
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets))
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      redactText(key, secrets),
      sensitiveBodyField(key, item) ? redacted : redactValue(item, secrets),
    ]),
  )
}

export const redactBody = (body: string, secrets: ReadonlyArray<string> = []): string | undefined => {
  try {
    const parsed = JSON.parse(body)
    body = JSON.stringify(redactValue(parsed, secrets))
  } catch {
    const lines = body.split(/(?<=\n)/)
    const safeLines = lines.map((line) => {
      const match = /^(\s*data:\s*)(.*?)(\r?\n)?$/.exec(line)
      if (/^(?:event:|id:|retry:|:)/.test(line)) return ""
      if (!match) return line.trim() === "" ? line : undefined
      if (match[2] === "[DONE]") return line
      try {
        return `${match[1]}${JSON.stringify(redactValue(JSON.parse(match[2]), secrets))}${match[3] ?? ""}`
      } catch {
        return undefined
      }
    })
    if (safeLines.some((line): line is undefined => line === undefined)) return undefined
    body = safeLines.join("")
  }
  return body
}

export const requestSecrets = (request: HttpClientRequest.HttpClientRequest) => {
  const values: string[] = []
  Object.entries(request.headers).forEach(([name, value]) => {
    if (allowed.has(name.toLowerCase())) return
    values.push(String(value), String(value).replace(/^Bearer\s+/i, ""))
    if (name.toLowerCase() === "cookie") {
      String(value)
        .split(";")
        .forEach((cookie) => {
          const separator = cookie.indexOf("=")
          if (separator >= 0) values.push(cookie.slice(separator + 1).trim())
        })
    }
  })
  for (const [, value] of request.urlParams) values.push(value)
  try {
    const url = new URL(request.url)
    values.push(...url.pathname.split("/").filter((part) => !publicPathSegments.has(part)))
    if (url.username) values.push(url.username)
    if (url.password) values.push(url.password)
    url.searchParams.forEach((value, key) => {
      if (sensitive.test(key) || sensitiveQuery.test(key) || value.length > 0) {
        values.push(value)
        try {
          values.push(decodeURIComponent(value))
        } catch {
          // Keep the raw value when percent-decoding fails.
        }
      }
    })
  } catch {
    // URL metadata is omitted by redactUrl when parsing fails.
  }
  return values.flatMap((value) => {
    try {
      return [value, decodeURIComponent(value)]
    } catch {
      return [value]
    }
  })
}

export const requestBody = (request: HttpClientRequest.HttpClientRequest, maxBytes = 16_384) => {
  const value: unknown =
    request.body instanceof HttpBody.Raw || request.body instanceof HttpBody.Uint8Array
      ? request.body.body
      : request.body
  if (typeof value === "string") return new TextEncoder().encode(value).byteLength <= maxBytes ? value : undefined
  if (value instanceof Uint8Array) return value.byteLength <= maxBytes ? new TextDecoder().decode(value) : undefined
  return undefined
}

export const requestBodySecrets = (body: string | undefined) => {
  if (!body) return []
  try {
    const values: string[] = []
    const visit = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(visit)
      if (!value || typeof value !== "object") return
      Object.entries(value).forEach(([key, item]) => {
        if (sensitiveBodyField(key, item) && (typeof item === "string" || typeof item === "number"))
          values.push(String(item))
        visit(item)
      })
    }
    visit(JSON.parse(body))
    return values
  } catch {
    return []
  }
}
