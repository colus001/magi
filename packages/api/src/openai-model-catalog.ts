import { Schema } from "effect"
import { modelVariants, type OAuthProviderCredential, type ProviderCatalogModel } from "@magi/chat/contracts"

// Codex gates model visibility by client version; keep this aligned with a reviewed release.
const modelsUrl = "https://chatgpt.com/backend-api/codex/models?client_version=0.171.0"
const cacheTtlMs = 5 * 60_000
const retryAfterMs = 30_000
const maxResponseBytes = 4 * 1024 * 1024

const CatalogSchema = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      slug: Schema.String,
      display_name: Schema.String,
      visibility: Schema.Literals(["list", "hide", "none"]),
      priority: Schema.optional(Schema.Number),
      context_window: Schema.optional(Schema.NullOr(Schema.Number)),
      max_context_window: Schema.optional(Schema.NullOr(Schema.Number)),
      input_modalities: Schema.optional(Schema.Array(Schema.Literals(["text", "image", "audio"]))),
      supported_reasoning_levels: Schema.optional(Schema.Array(Schema.Struct({ effort: Schema.String }))),
    }),
  ),
})

export interface OpenAIModelCatalogResponse {
  readonly models: ReadonlyArray<ProviderCatalogModel>
  readonly fetchedAt?: string
  readonly stale: boolean
}

export class OpenAIModelCatalogError extends Error {
  readonly code = "model_catalog_unavailable"

  constructor() {
    super("ChatGPT models could not be refreshed. Try again or reconnect ChatGPT in Settings > Providers.")
    this.name = "OpenAIModelCatalogError"
  }
}

export interface OpenAIModelCatalogOptions {
  readonly credential: () => OAuthProviderCredential | undefined
  readonly accessCredential: () => Promise<{ readonly access: string; readonly accountId?: string }>
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

export class OpenAIModelCatalog {
  readonly #options: OpenAIModelCatalogOptions
  #scope: { readonly refresh: string; readonly accountId?: string } | undefined
  #cached: OpenAIModelCatalogResponse | undefined
  #expiresAt = 0
  #pending: Promise<OpenAIModelCatalogResponse> | undefined
  #generation = 0

  constructor(options: OpenAIModelCatalogOptions) {
    this.#options = options
  }

  clear() {
    this.#generation++
    this.#scope = undefined
    this.#cached = undefined
    this.#expiresAt = 0
    this.#pending = undefined
  }

  async get(refresh = false): Promise<OpenAIModelCatalogResponse> {
    const credential = this.#options.credential()
    if (!credential) {
      this.clear()
      return { models: [], stale: true }
    }
    if (credential.refresh !== this.#scope?.refresh || credential.accountId !== this.#scope?.accountId) {
      this.clear()
      this.#scope = { refresh: credential.refresh, accountId: credential.accountId }
    }
    const now = (this.#options.now ?? Date.now)()
    if (!refresh && this.#cached && this.#expiresAt > now) return this.#cached
    if (this.#pending) return this.#pending
    const pending = this.#load(this.#generation)
    this.#pending = pending
    try {
      return await pending
    } finally {
      if (this.#pending === pending) this.#pending = undefined
    }
  }

  async isModelAllowed(model: string) {
    const catalog = await this.get()
    if (!catalog.fetchedAt) throw new OpenAIModelCatalogError()
    return catalog.models.some(({ id }) => id === model)
  }

  async #load(generation: number): Promise<OpenAIModelCatalogResponse> {
    try {
      const access = await this.#options.accessCredential()
      const current = this.#options.credential()
      if (
        generation !== this.#generation ||
        !current ||
        current.access !== access.access ||
        current.accountId !== access.accountId
      )
        throw new OpenAIModelCatalogError()
      // Token rotation belongs to the same connection; explicit replacement clears the generation.
      this.#scope = { refresh: current.refresh, accountId: current.accountId }
      const response = await (this.#options.fetch ?? fetch)(modelsUrl, {
        headers: {
          accept: "application/json",
          originator: "opencode",
          authorization: `Bearer ${access.access}`,
          ...(access.accountId ? { "ChatGPT-Account-ID": access.accountId } : {}),
        },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      })
      if (generation !== this.#generation) {
        await response.body?.cancel()
        throw new OpenAIModelCatalogError()
      }
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401 || response.status === 403) this.#cached = undefined
        throw new OpenAIModelCatalogError()
      }
      const body = Schema.decodeUnknownSync(CatalogSchema)(await readCatalogJson(response))
      const models = body.models
        .filter(
          (model) => model.visibility === "list" && (model.input_modalities ?? ["text", "image"]).includes("text"),
        )
        .sort((left, right) => (left.priority ?? 0) - (right.priority ?? 0))
        .map(
          (model): ProviderCatalogModel => ({
            id: model.slug,
            name: model.display_name,
            // Discovery supplies a fallback for models absent from models.dev.
            contextWindow: positiveInteger(model.max_context_window) ?? positiveInteger(model.context_window),
            inputModalities: model.input_modalities ?? ["text", "image"],
            outputModalities: ["text"],
            reasoning: Boolean(model.supported_reasoning_levels?.length),
            reasoningVariants: modelVariants.filter((variant) =>
              model.supported_reasoning_levels?.some(({ effort }) => effort === variant),
            ),
            toolCalling: true,
            attachment: (model.input_modalities ?? ["text", "image"]).includes("image"),
          }),
        )
      if (
        models.some(({ id, name }) => !id.trim() || id.length > 200 || !name.trim() || name.length > 200) ||
        new Set(models.map(({ id }) => id)).size !== models.length
      )
        throw new OpenAIModelCatalogError()
      const currentCredential = this.#options.credential()
      if (
        generation !== this.#generation ||
        currentCredential?.refresh !== this.#scope?.refresh ||
        currentCredential?.accountId !== this.#scope?.accountId
      )
        throw new OpenAIModelCatalogError()
      const now = (this.#options.now ?? Date.now)()
      this.#cached = { models, fetchedAt: new Date(now).toISOString(), stale: false }
      this.#expiresAt = now + cacheTtlMs
      return this.#cached
    } catch {
      const current = this.#options.credential()
      if (
        generation !== this.#generation ||
        !current ||
        current.refresh !== this.#scope?.refresh ||
        current.accountId !== this.#scope?.accountId
      )
        throw new OpenAIModelCatalogError()
      this.#cached = { ...this.#cached, models: this.#cached?.models ?? [], stale: true }
      this.#expiresAt = (this.#options.now ?? Date.now)() + retryAfterMs
      return this.#cached
    }
  }
}

const positiveInteger = (value: number | null | undefined) =>
  value !== undefined && value !== null && Number.isSafeInteger(value) && value > 0 ? value : undefined

async function readCatalogJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > maxResponseBytes || !response.body) {
    await response.body?.cancel()
    throw new OpenAIModelCatalogError()
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxResponseBytes) throw new OpenAIModelCatalogError()
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(new TextDecoder().decode(bytes))
}
