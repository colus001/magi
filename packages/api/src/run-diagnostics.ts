import { ProviderRequestDiagnostics } from "@magi/llm/route"
import type { RunID } from "@magi/chat/contracts"
import { Effect, Layer } from "effect"

export interface CapturedProviderRequest {
  readonly sequence: number
  readonly sentAt: string
  readonly provider: string
  readonly model: string
  readonly protocol: string
  readonly transport: ProviderRequestDiagnostics.ProviderRequestRecord["transport"]
  readonly payloadStatus: ProviderRequestDiagnostics.PayloadStatus
  readonly payloadBytes: number
  readonly payload?: string
}

export interface RunDiagnosticsPersistence {
  readonly get: (runId: RunID) => ReadonlyArray<CapturedProviderRequest>
  readonly set: (runId: RunID, requests: ReadonlyArray<CapturedProviderRequest>) => void
}

export class RunDiagnosticsStore {
  readonly #requests = new Map<RunID, CapturedProviderRequest[]>()
  readonly #runOrder: RunID[] = []

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly maxRuns = 128,
    private readonly maxRequestsPerRun = 32,
    private readonly persistence?: RunDiagnosticsPersistence,
  ) {}

  layer() {
    return Layer.succeed(
      ProviderRequestDiagnostics.Service,
      ProviderRequestDiagnostics.Service.of({
        record: (request) => Effect.sync(() => this.record(request)),
      }),
    )
  }

  record(request: ProviderRequestDiagnostics.ProviderRequestRecord) {
    if (request.runId === "unknown") return
    const runId = request.runId as RunID
    let requests = this.#requests.get(runId)
    if (!requests) {
      requests = [...this.get(runId)]
      this.#requests.set(runId, requests)
      this.#runOrder.push(runId)
      while (this.#runOrder.length > this.maxRuns) {
        const expired = this.#runOrder.shift()
        if (expired) this.#requests.delete(expired)
      }
    }
    requests.push({
      sequence: (requests.at(-1)?.sequence ?? 0) + 1,
      sentAt: this.now().toISOString(),
      provider: request.provider,
      model: request.model,
      protocol: request.protocol,
      transport: request.transport,
      payloadStatus: request.payloadStatus,
      payloadBytes: request.payloadBytes,
      ...(request.payload === undefined ? {} : { payload: request.payload }),
    })
    if (requests.length > this.maxRequestsPerRun) requests.splice(0, requests.length - this.maxRequestsPerRun)
    this.persistence?.set(runId, requests)
  }

  get(runId: RunID): ReadonlyArray<CapturedProviderRequest> {
    return this.#requests.get(runId) ?? this.persistence?.get(runId) ?? []
  }
}
