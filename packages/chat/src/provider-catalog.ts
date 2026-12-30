import {
  asProviderId,
  type ProviderCatalogEntry,
  type ProviderCatalogModel,
  type ProviderCatalogResponse,
} from "./contracts"
import { supportedModelVariants } from "./variants"

export interface ModelsDevProvider {
  readonly id?: unknown
  readonly name?: unknown
  readonly env?: unknown
  readonly models?: unknown
}

export const builtInProviderCatalog: ReadonlyArray<ProviderCatalogEntry> = [
  provider("openai", "OpenAI", ["OPENAI_API_KEY"], ["responses", "chat"]),
  provider("anthropic", "Anthropic", ["ANTHROPIC_API_KEY"], ["messages"]),
  provider(
    "google",
    "Google Gemini",
    ["GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
    ["generateContent"],
  ),
  provider("openrouter", "OpenRouter", ["OPENROUTER_API_KEY"], ["chat"]),
  provider("opencode-go", "OpenCode Go", ["OPENCODE_API_KEY"], ["chat"]),
  provider("xai", "xAI", ["XAI_API_KEY"], ["responses", "chat"]),
  provider("azure", "Azure OpenAI", ["AZURE_OPENAI_API_KEY"], ["responses", "chat"]),
  provider("groq", "Groq", ["GROQ_API_KEY"], ["chat"]),
  provider("deepseek", "DeepSeek", ["DEEPSEEK_API_KEY"], ["chat"]),
  provider("cerebras", "Cerebras", ["CEREBRAS_API_KEY"], ["chat"]),
  provider("cloudflare-ai-gateway", "Cloudflare AI Gateway", ["CLOUDFLARE_API_TOKEN", "CF_AIG_TOKEN"], ["chat"]),
  provider(
    "cloudflare-workers-ai",
    "Cloudflare Workers AI",
    ["CLOUDFLARE_API_KEY", "CLOUDFLARE_WORKERS_AI_TOKEN"],
    ["chat"],
  ),
  provider("deepinfra", "DeepInfra", ["DEEPINFRA_API_KEY"], ["chat"]),
  provider("togetherai", "Together AI", ["TOGETHER_AI_API_KEY", "TOGETHERAI_API_KEY"], ["chat"]),
  provider("fireworks", "Fireworks AI", ["FIREWORKS_API_KEY"], ["chat"]),
  provider("baseten", "Baseten", ["BASETEN_API_KEY"], ["chat"]),
  provider("openai-compatible", "OpenAI-compatible", [], ["chat"]),
]

const modelsDevProviderAliases: Readonly<Record<string, string>> = {
  "fireworks-ai": "fireworks",
}

export const mergeProviderCatalog = (
  input: Readonly<Record<string, ModelsDevProvider>>,
  fetchedAt = new Date().toISOString(),
  stale = false,
): ProviderCatalogResponse => {
  const merged = new Map<string, ProviderCatalogEntry>()
  builtInProviderCatalog.forEach((entry) => merged.set(entry.id, entry))
  Object.values(input).forEach((raw) => {
    if (typeof raw.id !== "string" || !isProviderIdText(raw.id)) return
    const id = modelsDevProviderAliases[raw.id] ?? raw.id
    const models = isRecord(raw.models) ? Object.values(raw.models).flatMap((model) => parseModel(model)) : []
    const existing = merged.get(id)
    merged.set(id, {
      id: asProviderId(id),
      name: typeof raw.name === "string" ? raw.name : (existing?.name ?? id),
      environmentVariables: arrayOfStrings(raw.env) ?? existing?.environmentVariables ?? [],
      capabilities: existing?.capabilities ?? {
        catalog: true,
        credentials: false,
        execution: false,
        protocols: [],
      },
      models: models.map((model) => ({
        ...model,
        reasoningVariants: supportedModelVariants({ provider: id, model: model.id }, model).filter(
          (variant) => variant !== "default",
        ),
      })),
    })
  })
  return {
    source: Object.keys(input).length ? "models.dev" : "built-in",
    fetchedAt,
    stale,
    providers: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)),
  }
}

function provider(
  id: string,
  name: string,
  environmentVariables: ReadonlyArray<string>,
  protocols: ReadonlyArray<"responses" | "chat" | "messages" | "generateContent">,
): ProviderCatalogEntry {
  return {
    id: asProviderId(id),
    name,
    environmentVariables,
    capabilities: { catalog: true, credentials: true, execution: true, protocols },
    models: [],
  }
}

function parseModel(value: unknown): ReadonlyArray<ProviderCatalogModel> {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return []
  const limit = isRecord(value.limit) ? value.limit : {}
  const modalities = isRecord(value.modalities) ? value.modalities : {}
  const cost = isRecord(value.cost) ? value.cost : undefined
  return [
    {
      id: value.id,
      name: value.name,
      ...(typeof value.family === "string" ? { family: value.family } : {}),
      ...(value.status === "alpha" || value.status === "beta" || value.status === "deprecated"
        ? { status: value.status }
        : {}),
      ...(typeof value.release_date === "string" ? { releaseDate: value.release_date } : {}),
      ...(finite(limit.context) ? { contextWindow: limit.context } : {}),
      ...(finite(limit.input) ? { maxInputTokens: limit.input } : {}),
      ...(finite(limit.output) ? { maxOutputTokens: limit.output } : {}),
      inputModalities: arrayOfLiterals(modalities.input),
      outputModalities: arrayOfLiterals(modalities.output),
      reasoning: value.reasoning === true,
      toolCalling: value.tool_call !== false,
      attachment: value.attachment === true,
      ...(cost && finite(cost.input) && finite(cost.output)
        ? { pricing: { input: cost.input, output: cost.output } }
        : {}),
    },
  ]
}

const isProviderIdText = (value: string) => /^[a-z0-9][a-z0-9._-]*$/.test(value)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const arrayOfStrings = (value: unknown): ReadonlyArray<string> | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined
const arrayOfLiterals = (value: unknown): ReadonlyArray<"text" | "audio" | "image" | "video" | "pdf"> =>
  Array.isArray(value)
    ? value.filter((item): item is "text" | "audio" | "image" | "video" | "pdf" =>
        ["text", "audio", "image", "video", "pdf"].includes(item as string),
      )
    : []
