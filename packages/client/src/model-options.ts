import {
  isCatalogProviderId,
  type ModelSelection,
  type ProviderCatalogModel,
  type ProviderCatalogResponse,
  type ProviderCredentialStatus,
} from "@magi/chat/contracts"

export type ModelOption = {
  readonly label: string
  readonly providerLabel: string
  readonly selection: ModelSelection
  readonly metadata?: ProviderCatalogModel
}

export const catalogModels = (
  catalog: ProviderCatalogResponse | undefined,
  statuses: ReadonlyArray<ProviderCredentialStatus>,
): ReadonlyArray<ModelOption> => {
  if (!catalog) return []
  return catalog.providers.flatMap((provider) => {
    if (
      !provider.capabilities.execution ||
      !isCatalogProviderId(provider.id) ||
      !statuses.some((status) => status.provider === provider.id && status.configured)
    )
      return []
    const providerId = provider.id
    const status = statuses.find((candidate) => candidate.provider === providerId)
    if (
      providerId === "openai" &&
      (status?.authentication === "oauth") !== (provider.modelAvailability?.source === "chatgpt")
    )
      return []
    return [
      ...provider.models,
      ...(status?.authentication === "oauth" ? [] : (status?.configuredModels ?? []))
        .filter((id) => !provider.models.some((model) => model.id === id))
        .map(
          (id): ProviderCatalogModel => ({
            id,
            name: id,
            inputModalities: ["text" as const],
            outputModalities: ["text" as const],
            reasoning: false,
            toolCalling: true,
            attachment: false,
          }),
        ),
    ]
      .filter(
        (model) =>
          model.status !== "deprecated" &&
          model.inputModalities.includes("text") &&
          model.outputModalities.length === 1 &&
          model.outputModalities[0] === "text" &&
          model.toolCalling,
      )
      .sort((left, right) =>
        provider.modelAvailability ? 0 : (right.releaseDate ?? "").localeCompare(left.releaseDate ?? ""),
      )
      .map((model) => ({
        label: model.name,
        providerLabel: provider.name,
        selection: modelSelection(providerId, provider.capabilities.protocols, model),
        metadata: provider.models.find(({ id }) => id === model.id),
      }))
  })
}

export const sameModel = (left: ModelSelection, right: ModelSelection | undefined) =>
  left.provider === right?.provider && left.model === right.model && left.protocol === right.protocol

export const selectedModelOption = (
  models: ReadonlyArray<ModelOption>,
  selection: ModelSelection | undefined,
  defaultModel?: ModelSelection,
) =>
  models.find((model) => sameModel(model.selection, selection)) ??
  models.find((model) => sameModel(model.selection, defaultModel)) ??
  models[0]

const modelSelection = (
  provider: string,
  protocols: ReadonlyArray<"responses" | "chat" | "messages" | "generateContent">,
  model: ProviderCatalogModel,
): ModelSelection => {
  const protocol: ModelSelection["protocol"] = protocols.includes("responses")
    ? "responses"
    : protocols.includes("chat")
      ? "chat"
      : undefined
  return { provider, model: model.id, ...(protocol ? { protocol } : {}) }
}
