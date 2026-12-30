import type { ModelSelection, ModelVariant, ProviderCatalogModel } from "./contracts"

const defaultVariants = ["default"] as const
const openAICompatibleProviders = [
  "azure",
  "baseten",
  "cerebras",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "deepinfra",
  "fireworks",
  "groq",
  "openai",
  "openai-compatible",
  "togetherai",
  "xai",
] as const

export const supportedModelVariants = (
  selection: ModelSelection,
  catalogModel?: Pick<ProviderCatalogModel, "reasoning" | "reasoningVariants">,
): ReadonlyArray<"default" | ModelVariant> => {
  if (catalogModel?.reasoningVariants) return ["default", ...catalogModel.reasoningVariants]
  if (!(catalogModel?.reasoning ?? isReasoningModel(selection))) return defaultVariants
  if (selection.provider === "anthropic" || selection.provider === "google") return ["default", "high", "max"]
  if (selection.provider === "openrouter")
    return ["default", "low", "medium", "high", ...(selection.model.includes("gpt-5") ? (["xhigh"] as const) : [])]
  if (openAICompatibleProviders.some((provider) => provider === selection.provider))
    return ["default", "low", "medium", "high", ...(selection.model.includes("gpt-5") ? (["xhigh"] as const) : [])]
  return defaultVariants
}

export const isSupportedModelVariant = (selection: ModelSelection, variant: string | undefined) =>
  variant === undefined || supportedModelVariants(selection).includes(variant as "default" | ModelVariant)

export const providerOptionsForVariant = (
  selection: ModelSelection,
  variant: ModelVariant | undefined,
): Record<string, Record<string, unknown>> | undefined => {
  if (!variant) return undefined
  if (selection.provider === "openrouter") return { openrouter: { reasoning: { effort: variant } } }
  if (openAICompatibleProviders.some((provider) => provider === selection.provider))
    return { openai: { reasoningEffort: variant } }
  if (selection.provider === "anthropic")
    return { anthropic: { thinking: { type: "enabled", budgetTokens: variant === "max" ? 31_999 : 16_000 } } }
  if (selection.provider === "google")
    return {
      gemini: {
        thinkingConfig: {
          thinkingBudget: variant === "max" ? (selection.model.includes("2.5-pro") ? 32_768 : 24_576) : 16_000,
          includeThoughts: true,
        },
      },
    }
  return undefined
}

const isReasoningModel = (selection: ModelSelection) => {
  const model = selection.model.toLowerCase()
  if (selection.provider === "anthropic") return /claude-(3-7|4)/.test(model)
  if (selection.provider === "google") return /gemini-(2\.5|3)/.test(model)
  if (selection.provider === "xai") {
    const grok = model.search(/grok-[34]/)
    return model.includes("reason") || (grok >= 0 && model.includes("mini", grok + 6))
  }
  return /(^|[/_-])(o[134]|r1|reason|gpt-5)([/_.-]|$)/.test(model)
}
