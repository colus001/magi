import {
  InvalidProviderOutputReason,
  InvalidRequestReason,
  LLMError,
  LLMResponse,
  type LLMEvent,
  type LLMRequest,
} from "@magi/llm"
import { LLMClient, RequestExecutor, WebSocketExecutor } from "@magi/llm/route"
import { Cause, Effect, Exit, Layer, Stream } from "effect"
import type { RunDiagnosticsStore } from "./run-diagnostics"
import { FetchHttpClient } from "effect/unstable/http"
import { prepareGeminiMedia } from "./gemini-files"
import type { AttachmentPreparationStage } from "@magi/chat/contracts"
import { logProviderFailure, providerErrorDiagnosticsLayer, type ProviderDiagnosticContext } from "./error-diagnostics"

const dependencies = Layer.mergeAll(RequestExecutor.fetchLayer, WebSocketExecutor.layer)
export const providerTurnLayer = LLMClient.layer.pipe(Layer.provide(dependencies))

export const streamProviderTurn = (
  request: LLMRequest,
  runDiagnostics?: RunDiagnosticsStore,
  prepare?: (stage: AttachmentPreparationStage) => void,
) => {
  const events = Stream.unwrap(
    prepareGeminiMedia(request, prepare).pipe(
      Effect.map((prepared) => LLMClient.stream(prepared).pipe(Stream.provide(providerTurnLayer))),
    ),
  ).pipe(Stream.provide(FetchHttpClient.layer))
  return runDiagnostics ? events.pipe(Stream.provide(runDiagnostics.layer())) : events
}

export const generateServerProviderTurn = (
  request: LLMRequest,
  signal: AbortSignal,
  publish: (event: LLMEvent) => void,
  runDiagnostics?: RunDiagnosticsStore,
  prepare?: (stage: AttachmentPreparationStage) => void,
) => {
  const context: ProviderDiagnosticContext = { secrets: [] }
  return generateProviderTurn(
    request,
    signal,
    publish,
    streamProviderTurn(request, runDiagnostics, prepare).pipe(
      Stream.provide(providerErrorDiagnosticsLayer(request, context)),
    ),
    context,
  )
}

export const generateProviderTurn = (
  request: LLMRequest,
  signal: AbortSignal,
  publish: (event: LLMEvent) => void,
  eventsOrPreparation:
    | Stream.Stream<LLMEvent, LLMError>
    | ((stage: AttachmentPreparationStage) => void) = streamProviderTurn(request),
  diagnosticContext?: ProviderDiagnosticContext,
): Promise<LLMResponse> => {
  const startedAt = Date.now()
  const observed: { count: number; lastType?: string; lastAt?: number; providerError?: LLMEvent } = { count: 0 }
  return runProviderEffect(
    (typeof eventsOrPreparation === "function"
      ? streamProviderTurn(request, undefined, eventsOrPreparation)
      : eventsOrPreparation
    ).pipe(
      Stream.tap((event) => {
        observed.count++
        observed.lastType = event.type
        observed.lastAt = Date.now()
        if (event.type === "provider-error") observed.providerError = event
        return publishProviderEvent(event, publish)
      }),
      Stream.runFold(LLMResponse.empty, LLMResponse.reduce),
    ),
    signal,
  )
    .then((state) => {
      const response = LLMResponse.complete(state)
      if (!response) throw incompleteStream()
      return response
    })
    .catch((error: unknown) => {
      if (diagnosticContext) {
        try {
          logProviderFailure(request, error, startedAt, observed, diagnosticContext)
        } catch {
          // A diagnostic observer must never replace the original failure.
        }
      }
      throw error
    })
}

const incompleteStream = () =>
  new LLMError({
    module: "ProviderTurn",
    method: "generate",
    reason: new InvalidProviderOutputReason({ message: "Provider stream ended without a terminal finish event" }),
  })

const publishProviderEvent = (event: LLMEvent, publish: (event: LLMEvent) => void) => {
  if (event.type === "provider-error")
    return Effect.fail(
      new LLMError({
        module: "ProviderTurn",
        method: "stream",
        reason:
          event.classification === "context-overflow"
            ? new InvalidRequestReason({ message: "Provider rejected context", classification: "context-overflow" })
            : new InvalidProviderOutputReason({
                message: "Provider reported a stream failure",
                providerMetadata: event.providerMetadata,
              }),
      }),
    )
  return Effect.sync(() => publish(event))
}

// Do not stringify Effect causes: retain typed failures for the safe durable mapper.
const runProviderEffect = async <A>(effect: Effect.Effect<A, LLMError>, signal: AbortSignal): Promise<A> => {
  const exit = await Effect.runPromiseExit(effect, { signal })
  if (Exit.isSuccess(exit)) return exit.value
  const failure = exit.cause.reasons.find(Cause.isFailReason)
  if (failure) throw failure.error
  if (signal.aborted) throw signal.reason
  const defect = exit.cause.reasons.find(Cause.isDieReason)
  throw new Error("Provider execution defect", { cause: defect?.defect })
}
