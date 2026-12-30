import type { LLMRequest } from "@magi/llm"
import { RequestDiagnostics } from "@magi/llm/route"
import { Effect, Layer } from "effect"

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {}

// Error messages may echo request values. Keep them server-side, bounded, and
// remove credentials and conversation content before writing to the log sink.
const sanitize = (value: string, secrets: ReadonlyArray<string>) =>
  RequestDiagnostics.redactText(value, secrets)
    .replace(/data:[^\s"'<>]+/gi, "<redacted-media>")
    .replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer <redacted>")
    .replace(/\b(?:sk-|sk_)[a-z0-9_-]+/gi, "<redacted>")
    .replace(/\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+/gi, "<redacted>")
    .replace(
      /((?:api[-_]?key|access[-_]?token|refresh[-_]?token|authorization|cookie|password|secret)\s*[=:]\s*)[^\s,;]+/gi,
      "$1<redacted>",
    )
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => RequestDiagnostics.redactUrl(url))
    .replace(/[a-z0-9+/=_-]{128,}/gi, "<redacted-data>")
    .slice(0, 4096)

const requestValues = (request: LLMRequest) => {
  const values: string[] = []
  const visit = (value: unknown) => {
    if (typeof value === "string") {
      values.push(value)
      // Providers sometimes quote just one line of a rejected prompt.
      values.push(...value.split(/\r?\n/).filter((line) => line.length >= 4))
    } else if (Array.isArray(value)) value.forEach(visit)
    else if (value instanceof Uint8Array) {
      // Large base64 echoes are removed by sanitize without duplicating media in memory.
      if (value.byteLength <= 16_384) values.push(Buffer.from(value).toString("base64"))
    } else if (value && typeof value === "object")
      Object.entries(value).forEach(([key, item]) => {
        if (!["type", "role", "mediaType", "id"].includes(key)) visit(item)
      })
  }
  visit(request.messages)
  visit(request.system)
  visit(request.http?.headers)
  visit(request.providerOptions)
  visit(request.model.route.defaults.headers)
  visit(request.model.route.defaults.http?.headers)
  return values
}

const shape = (value: unknown, secrets: ReadonlyArray<string>, depth = 0): unknown => {
  if (depth >= 5) return typeof value
  if (value === null) return "null"
  if (Array.isArray(value))
    return {
      type: "array",
      length: value.length,
      items: value.slice(0, 3).map((item) => shape(item, secrets, depth + 1)),
    }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 40)
        .map(([key, item]) => [
          /^[a-z_][a-z0-9_]{0,63}$/i.test(key) ? sanitize(key, secrets) : "<redacted-key>",
          shape(item, secrets, depth + 1),
        ]),
    )
  return typeof value
}

const parse = (value: unknown): unknown => {
  if (typeof value !== "string" || value.length > 16_384) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

export interface ProviderDiagnosticContext {
  readonly secrets: string[]
  transport?: Record<string, unknown>
}

export const errorDetails = (
  error: unknown,
  request?: LLMRequest,
  depth = 0,
  transportSecrets: ReadonlyArray<string> = [],
): Record<string, unknown> => {
  if (depth >= 4) return { truncated: true }
  const outer = record(error)
  const reason = record(outer.reason)
  const http = record(reason.http)
  const response = record(http.response)
  const sent = record(http.request)
  const headers = record(response.headers)
  const secrets = [...(request ? requestValues(request) : []), ...transportSecrets]
  const text = (value: unknown) => (typeof value === "string" ? sanitize(value, secrets) : undefined)
  const body = record(parse(http.body))
  const upstream: Record<string, unknown> = {
    ...body,
    ...record(body.error),
    message:
      record(body.error).message ??
      body.message ??
      body.detail ??
      body.error_description ??
      (typeof body.error === "string" ? body.error : undefined),
  }
  const raw = parse(reason.raw)
  return {
    name: text(outer.name),
    tag: text(outer._tag),
    module: text(outer.module),
    method: text(outer.method),
    code: text(outer.code),
    errno: typeof outer.errno === "number" ? outer.errno : undefined,
    syscall: text(outer.syscall),
    classification: text(reason._tag),
    kind: text(reason.kind),
    // Without request context arbitrary error prose may contain user data.
    message: request && http.body === undefined ? text(outer.message) : undefined,
    reasonMessage: request && http.body === undefined ? text(reason.message) : undefined,
    stack:
      typeof outer.stack === "string"
        ? outer.stack
            .split("\n")
            .filter((line) => /^\s+at /.test(line))
            .slice(0, 16)
            .map((line) => sanitize(line, secrets))
        : undefined,
    status: response.status ?? reason.status,
    requestId: text(http.requestId ?? headers["x-request-id"] ?? headers["request-id"] ?? headers["cf-ray"]),
    httpMethod: text(sent.method),
    url: typeof sent.url === "string" ? RequestDiagnostics.redactUrl(sent.url) : undefined,
    bodyTruncated: http.bodyTruncated,
    providerError: Object.keys(body).length
      ? {
          code: text(upstream.code),
          type: text(upstream.type),
          parameter: text(upstream.param),
          message: request ? text(upstream.message) : undefined,
        }
      : undefined,
    responseShape: Object.keys(body).length ? shape(body, secrets) : undefined,
    eventShape: raw === undefined ? undefined : shape(raw, secrets),
    eventType: text(record(raw).type),
    rawEventBytes: typeof reason.raw === "string" ? Buffer.byteLength(reason.raw) : undefined,
    rawEventStatus:
      typeof reason.raw !== "string" ? undefined : raw === undefined ? "invalid-or-oversized-json" : "decoded",
    providerMetadata: errorMetadata(reason.providerMetadata, secrets),
    cause:
      outer.cause === undefined || outer.cause === outer.reason
        ? undefined
        : errorDetails(outer.cause, request, depth + 1, transportSecrets),
  }
}

export const writeErrorDiagnostic = (entry: Record<string, unknown>) => {
  try {
    const row = JSON.stringify({ level: "error", time: new Date().toISOString(), ...entry })
    if (Buffer.byteLength(row) <= 65_536) console.error(row)
    else
      console.error(
        JSON.stringify({
          level: "error",
          time: new Date().toISOString(),
          event: entry.event,
          runId: entry.runId,
          provider: entry.provider,
          model: entry.model,
          code: entry.code,
          truncated: true,
          diagnosticPrefix: row.slice(0, 16_384),
        }),
      )
  } catch {
    // Logging must never affect execution or settlement.
  }
}

export const logRunFailure = (failure: { readonly runId: string; readonly code: string }, error?: unknown) =>
  writeErrorDiagnostic({
    event: "run-failure",
    ...failure,
    error: error === undefined ? undefined : errorDetails(error),
  })

export const logRequestFailure = (event: string, error: unknown, method: string, route: string) =>
  writeErrorDiagnostic({ event, method, route, error: errorDetails(error) })

export const providerErrorDiagnosticsLayer = (request: LLMRequest, context: ProviderDiagnosticContext) => {
  const startedAt = Date.now()
  const values = requestValues(request)
  return Layer.succeed(
    RequestDiagnostics.Service,
    RequestDiagnostics.Service.of({
      record: (input) =>
        Effect.sync(() => {
          context.secrets.push(...RequestDiagnostics.requestSecrets(input.request))
          const secrets = [...values, ...RequestDiagnostics.requestSecrets(input.request)]
          const responseHeaders = input.response
            ? RequestDiagnostics.redactHeaders(input.response.headers, secrets)
            : undefined
          context.transport = {
            transportEvent: input.event,
            elapsedMs: Date.now() - startedAt,
            method: input.request.method,
            url: RequestDiagnostics.redactUrl(input.request.url),
            status: input.response?.status,
            requestHeaders: RequestDiagnostics.redactHeaders(input.request.headers, secrets),
            responseHeaders,
            requestId: responseHeaders?.["x-request-id"] ?? responseHeaders?.["request-id"],
            errorClass: input.errorClass,
            bodyStatus: input.bodyStatus,
          }
          if (input.event !== "network-error" && !(input.response && input.response.status >= 400)) return
          writeErrorDiagnostic({ event: "provider-http-failure", ...input.context, ...context.transport })
        }),
    }),
  )
}

export const logProviderFailure = (
  request: LLMRequest,
  error: unknown,
  startedAt: number,
  events: {
    readonly count: number
    readonly lastType?: string
    readonly lastAt?: number
    readonly providerError?: unknown
  },
  context?: ProviderDiagnosticContext,
) => {
  const secrets = [...requestValues(request), ...(context?.secrets ?? [])]
  const providerError = record(events.providerError)
  writeErrorDiagnostic({
    event: "provider-turn-failure",
    runId: request.id,
    provider: request.model.provider,
    model: request.model.id,
    protocol: request.model.route.id,
    elapsedMs: Date.now() - startedAt,
    eventCount: events.count,
    lastEventType: events.lastType,
    lastEventAgeMs: events.lastAt === undefined ? undefined : Date.now() - events.lastAt,
    messageCount: request.messages.length,
    transport: context?.transport,
    media: request.messages.flatMap((message) =>
      message.content.flatMap((part) =>
        part.type === "media"
          ? [
              {
                mediaType: part.mediaType,
                bytes: part.data instanceof Uint8Array ? part.data.byteLength : undefined,
              },
            ]
          : [],
      ),
    ),
    providerError: events.providerError
      ? {
          message: typeof providerError.message === "string" ? sanitize(providerError.message, secrets) : undefined,
          classification: providerError.classification,
          metadata: errorMetadata(providerError.providerMetadata, secrets),
        }
      : undefined,
    error: errorDetails(error, request, 0, context?.secrets),
  })
}

const errorMetadata = (value: unknown, secrets: ReadonlyArray<string>) =>
  Object.fromEntries(
    Object.entries(record(value)).map(([provider, metadata]) => [
      sanitize(provider, secrets),
      Object.fromEntries(
        Object.entries(record(metadata))
          .filter(([key]) => ["code", "param", "eventType"].includes(key))
          .map(([key, item]) => [key, typeof item === "string" ? sanitize(item, secrets) : undefined]),
      ),
    ]),
  )
