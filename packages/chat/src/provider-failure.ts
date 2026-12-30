import { MagiValidationError } from "./magi-review"

// Never return upstream messages, bodies, URLs, or arbitrary metadata from this boundary.
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {}

const allowed = (value: unknown, values: readonly string[]) =>
  typeof value === "string" && values.includes(value) ? value : undefined

const providerCodes = [
  "model_not_supported",
  "model_not_found",
  "unsupported_model",
  "unsupported_parameter",
  "invalid_parameter",
  "invalid_value",
  "invalid_request_error",
  "context_length_exceeded",
  "invalid_api_key",
  "token_expired",
  "insufficient_permissions",
  "insufficient_quota",
  "quota_exceeded",
  "rate_limit_exceeded",
  "server_error",
  "content_policy_violation",
]
const parameters = [
  "model",
  "max_output_tokens",
  "max_tokens",
  "temperature",
  "top_p",
  "reasoning.effort",
  "reasoning.summary",
  "text.verbosity",
  "store",
  "stream",
  "tools",
  "tool_choice",
  "input",
  "instructions",
  "include",
]
const eventTypes = [
  "error",
  "response.failed",
  "response.completed",
  "response.incomplete",
  "response.created",
  "response.in_progress",
  "response.output_text.delta",
  "response.output_item.added",
  "response.output_item.done",
  "response.reasoning_summary_text.delta",
  "rate_limits.updated",
]

const parse = (value: unknown) => {
  if (typeof value !== "string" || value.length > 16_384) return {}
  try {
    return record(JSON.parse(value))
  } catch {
    return {}
  }
}

export interface ProviderFailure {
  readonly code: string
  readonly message: string
  readonly classification: string
  readonly module: string
  readonly method: string
  readonly status?: number
  readonly providerCode?: string
  readonly parameter?: string
  readonly eventType?: string
  readonly phase: "request" | "authentication" | "stream" | "stream-schema" | "unknown"
  readonly outputCharacters?: number
  readonly finishReason?: string
}

export const classifyProviderFailure = (error: unknown): ProviderFailure => {
  if (error instanceof MagiValidationError)
    return {
      code: error.failure.code,
      message: error.failure.message,
      classification: "MagiValidation",
      module: "Magi",
      method: error.failure.stage === "synthesis" ? "decodeRevision" : "decodeJudgment",
      phase: "stream-schema",
      ...error.diagnostics,
    }
  const outer = record(error)
  const reason = outer._tag === "LLM.Error" ? record(outer.reason) : {}
  const tag =
    allowed(reason._tag, [
      "InvalidRequest",
      "NoRoute",
      "Authentication",
      "RateLimit",
      "QuotaExceeded",
      "ContentPolicy",
      "ProviderInternal",
      "Transport",
      "InvalidProviderOutput",
      "UnknownProvider",
    ]) ?? "Unknown"
  const http = record(reason.http)
  const candidateStatus = record(http.response).status ?? reason.status
  const status =
    typeof candidateStatus === "number" &&
    Number.isInteger(candidateStatus) &&
    candidateStatus >= 100 &&
    candidateStatus <= 599
      ? candidateStatus
      : undefined
  const body = parse(http.body)
  const payload = record(body.error)
  const metadata = record(record(reason.providerMetadata).openai)
  const providerCode = allowed(payload.code ?? payload.type ?? metadata.code, providerCodes)
  const parameter = allowed(payload.param ?? reason.parameter ?? metadata.param, parameters)
  const rawEvent = parse(reason.raw)
  const eventType = allowed(rawEvent.type ?? metadata.eventType, eventTypes)
  const module =
    allowed(outer.module, [
      "RequestExecutor",
      "WebSocketExecutor",
      "Auth",
      "ProviderShared",
      "ProviderTurn",
      "LLM",
      "OpenAIResponses",
    ]) ?? "unknown"
  const method =
    allowed(outer.method, ["execute", "apply", "stream", "request", "generate", "refresh", "decodeEvent"]) ?? "unknown"
  const phase =
    tag === "InvalidProviderOutput"
      ? module !== "ProviderTurn" && reason.raw !== undefined
        ? "stream-schema"
        : "stream"
      : module === "Auth" || tag === "Authentication"
        ? "authentication"
        : status !== undefined || tag === "InvalidRequest"
          ? "request"
          : "unknown"
  let code = "provider_failure"
  let message = "Provider turn failed. Check the local failure diagnostics and provider configuration."
  if (reason.classification === "context-overflow" || providerCode === "context_length_exceeded") {
    code = "context_window_exceeded"
    message = "The selected model rejected this context. Select a larger-context model or shorten the prompt."
  } else if (
    ["model_not_supported", "model_not_found", "unsupported_model"].includes(providerCode ?? "") ||
    tag === "NoRoute"
  ) {
    code = "model_unsupported"
    message =
      "The selected model is unavailable for this provider or account. Select a supported model or check model access."
  } else if (
    tag === "Authentication" ||
    status === 401 ||
    status === 403 ||
    providerCode === "invalid_api_key" ||
    providerCode === "token_expired" ||
    providerCode === "insufficient_permissions"
  ) {
    code = status === 403 ? "provider_access_denied" : "provider_authentication_failed"
    message =
      status === 403
        ? "Provider access was denied. Check account permissions and model access."
        : "Provider authentication failed. Reconnect the provider or update its credentials."
  } else if (tag === "QuotaExceeded" || providerCode === "insufficient_quota" || providerCode === "quota_exceeded") {
    code = "provider_quota_exceeded"
    message = "Provider quota is exhausted. Check billing or account usage limits, or select another provider."
  } else if (tag === "RateLimit" || status === 429 || providerCode === "rate_limit_exceeded") {
    code = "provider_rate_limited"
    message = "The provider rate limit was reached. Wait before sending another prompt or select another provider."
  } else if (
    tag === "InvalidRequest" ||
    providerCode === "unsupported_parameter" ||
    providerCode === "invalid_parameter" ||
    providerCode === "invalid_value"
  ) {
    code = "provider_invalid_request"
    message =
      providerCode === "unsupported_parameter"
        ? "The provider does not support a requested parameter. Change the model or request settings."
        : "The provider rejected the request. Check the selected model and request settings."
  } else if (tag === "InvalidProviderOutput") {
    code = phase === "stream-schema" ? "provider_stream_invalid" : "provider_stream_incomplete"
    message =
      phase === "stream-schema"
        ? "The provider returned an invalid stream event. Check local diagnostics or select another model."
        : "The provider stream failed or ended without a complete response. Check connectivity and local diagnostics before sending again."
  } else if (tag === "Transport") {
    code = "provider_transport_failed"
    message = "The provider connection failed. Check connectivity and local diagnostics before sending again."
  } else if (tag === "ContentPolicy") {
    code = "provider_content_policy"
    message = "The provider rejected the request under its content policy. Revise the prompt or select another model."
  } else if (tag === "ProviderInternal") {
    code = "provider_unavailable"
    message = "The provider reported a service error. Check provider availability or select another provider."
  } else if (outer.name === "AbortError" || outer.name === "InterruptedError") {
    code = "provider_interrupted"
    message = "The provider turn was interrupted. Check the run state before sending again."
  }
  return {
    code,
    message: `${message}${status === undefined ? "" : ` (HTTP ${status})`}`,
    classification: tag,
    module,
    method,
    phase,
    ...(status === undefined ? {} : { status }),
    ...(providerCode ? { providerCode } : {}),
    ...(parameter ? { parameter } : {}),
    ...(eventType ? { eventType } : {}),
  }
}
