import type { LLMEvent, LLMRequest, LLMResponse } from "@magi/llm"
import { generateProviderTurn, streamProviderTurn, type RunDiagnosticsStore } from "@magi/api"
import { Stream } from "effect"
import { providerDiagnosticsLayer } from "./provider-diagnostics"
import type { AttachmentPreparationStage } from "@magi/chat/contracts"
import type { ProviderDiagnosticContext } from "@magi/api"

export { generateProviderTurn }

export const generateProviderTurnWithDiagnostics = (
  request: LLMRequest,
  signal: AbortSignal,
  publish: (event: LLMEvent) => void,
  runDiagnostics?: RunDiagnosticsStore,
  prepare?: (stage: AttachmentPreparationStage) => void,
): Promise<LLMResponse> => {
  const diagnosticContext: ProviderDiagnosticContext = { secrets: [] }
  const events = streamProviderTurn(request, runDiagnostics, prepare).pipe(
    Stream.provide(
      providerDiagnosticsLayer(
        {
          runId: request.id ?? "unknown",
          provider: request.model.provider,
          model: request.model.id,
          protocol: request.model.route.id,
        },
        diagnosticContext.secrets,
      ),
    ),
  )
  return generateProviderTurn(request, signal, publish, events, diagnosticContext)
}
