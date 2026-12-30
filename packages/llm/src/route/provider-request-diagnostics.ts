import { Context, Effect } from "effect"

export const MAX_PAYLOAD_BYTES = 1024 * 1024

export type PayloadStatus = "complete" | "omitted-too-large" | "unavailable"

export interface ProviderRequestRecord {
  readonly runId: string
  readonly provider: string
  readonly model: string
  readonly protocol: string
  readonly transport: "http-json" | "websocket-json"
  readonly payloadStatus: PayloadStatus
  readonly payloadBytes: number
  readonly payload?: string
}

export interface Interface {
  readonly record: (request: ProviderRequestRecord) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@magi/LLM/ProviderRequestDiagnostics") {}

export type ProviderRequestInput = Omit<ProviderRequestRecord, "payloadStatus" | "payloadBytes">

export const capture = (input: ProviderRequestInput): ProviderRequestRecord => {
  const payloadBytes = input.payload === undefined ? 0 : new TextEncoder().encode(input.payload).byteLength
  const request: ProviderRequestRecord = {
    runId: input.runId,
    provider: input.provider,
    model: input.model,
    protocol: input.protocol,
    transport: input.transport,
    payloadStatus:
      input.payload === undefined ? "unavailable" : payloadBytes > MAX_PAYLOAD_BYTES ? "omitted-too-large" : "complete",
    payloadBytes,
    ...(input.payload !== undefined && payloadBytes <= MAX_PAYLOAD_BYTES ? { payload: input.payload } : {}),
  }
  return request
}

export const record = (input: ProviderRequestInput) => {
  const request = capture(input)
  return Effect.serviceOption(Service).pipe(
    Effect.flatMap((observer) => (observer._tag === "None" ? Effect.void : observer.value.record(request))),
    Effect.catchCause(() => Effect.void),
  )
}
