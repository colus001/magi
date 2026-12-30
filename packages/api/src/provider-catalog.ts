import { mergeProviderCatalog, type ContextLimits, type ModelsDevProvider } from "@magi/chat"
import { modelSupportsAttachment, type ModelSelection, type ProviderCatalogResponse } from "@magi/chat/contracts"
import type { OpenAIModelCatalogResponse } from "./openai-model-catalog"

const modelsDevUrl = "https://models.dev/api.json"
const maxResponseBytes = 8 * 1024 * 1024
const cacheTtlMs = 5 * 60 * 1000
const requestTimeoutMs = 10_000

export interface ProviderCatalogOptions {
  readonly fetch?: typeof fetch
  readonly url?: string
  readonly now?: () => number
  readonly openAIModels?: (refresh?: boolean) => Promise<OpenAIModelCatalogResponse | undefined>
  readonly publicCatalog?: (refresh?: boolean) => Promise<ProviderCatalogResponse>
}

export class ProviderCatalog {
  readonly #fetch: typeof fetch
  readonly #url: string
  readonly #now: () => number
  readonly #openAIModels: ProviderCatalogOptions["openAIModels"]
  readonly #publicCatalog: ProviderCatalogOptions["publicCatalog"]
  #cached: { readonly value: ProviderCatalogResponse; readonly expiresAt: number } | undefined
  #pending: Promise<ProviderCatalogResponse> | undefined

  constructor(options: ProviderCatalogOptions = {}) {
    this.#fetch = options.fetch ?? fetch
    this.#url = options.url ?? modelsDevUrl
    this.#now = options.now ?? Date.now
    this.#openAIModels = options.openAIModels
    this.#publicCatalog = options.publicCatalog
  }

  async get(refresh = false): Promise<ProviderCatalogResponse> {
    const [catalog, openai] = await Promise.all([
      this.#publicCatalog?.(refresh) ?? this.#getPublic(refresh),
      // ChatGPT discovery is account-scoped and must not take other providers offline.
      this.#openAIModels?.(refresh).catch(() => undefined),
    ])
    if (!openai) return catalog
    return {
      ...catalog,
      providers: catalog.providers.map((provider) =>
        provider.id !== "openai"
          ? provider
          : {
              ...provider,
              models: openai.models.map((model) => {
                const metadata = provider.models.find(({ id }) => id === model.id)
                return {
                  ...model,
                  contextWindow: metadata?.contextWindow ?? model.contextWindow,
                  maxInputTokens: metadata?.maxInputTokens ?? model.maxInputTokens,
                  maxOutputTokens: metadata?.maxOutputTokens,
                  releaseDate: metadata?.releaseDate,
                  pricing: metadata?.pricing,
                }
              }),
              modelAvailability: { source: "chatgpt", fetchedAt: openai.fetchedAt, stale: openai.stale },
            },
      ),
    }
  }

  async #getPublic(refresh = false): Promise<ProviderCatalogResponse> {
    const now = this.#now()
    if (!refresh && this.#cached && this.#cached.expiresAt > now) return this.#cached.value
    if (this.#pending) return this.#pending
    const pending = this.#fetchPublic(now)
    this.#pending = pending
    try {
      return await pending
    } finally {
      if (this.#pending === pending) this.#pending = undefined
    }
  }

  async #fetchPublic(now: number): Promise<ProviderCatalogResponse> {
    try {
      const response = await this.#fetch(this.#url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(requestTimeoutMs),
      })
      if (!response.ok) throw new Error(`models.dev returned ${response.status}`)
      const body = await readBoundedJson(response)
      if (!isRecord(body)) throw new TypeError("Invalid models.dev catalog")
      const value = mergeProviderCatalog(body as Record<string, ModelsDevProvider>, new Date(now).toISOString())
      this.#cached = { value, expiresAt: now + cacheTtlMs }
      return value
    } catch {
      const value = this.#cached
        ? { ...this.#cached.value, stale: true }
        : mergeProviderCatalog({}, new Date(now).toISOString(), true)
      this.#cached = { value, expiresAt: now + 30_000 }
      return value
    }
  }

  async contextLimits(selection: ModelSelection): Promise<Partial<ContextLimits> | undefined> {
    const catalog = await this.get()
    const model = catalog.providers
      .find(({ id }) => id === selection.provider)
      ?.models.find(({ id }) => id === selection.model)
    if (!model) return undefined
    return {
      contextWindow: model.contextWindow,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
    }
  }

  async supportsAttachments(selection: ModelSelection, mediaTypes: ReadonlyArray<string>) {
    if (mediaTypes.length === 0) return true
    const catalog = await this.get()
    const model = catalog.providers
      .find(({ id }) => id === selection.provider)
      ?.models.find(({ id }) => id === selection.model)
    return mediaTypes.every((mediaType) => modelSupportsAttachment(selection, model, mediaType))
  }

  async supportsToolCalling(selection: ModelSelection): Promise<boolean> {
    const catalog = await this.get()
    return (
      catalog.providers.find(({ id }) => id === selection.provider)?.models.find(({ id }) => id === selection.model)
        ?.toolCalling === true
    )
  }
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const length = response.headers.get("content-length")
  if (length && Number(length) > maxResponseBytes) throw new Error("models.dev response is too large")
  if (!response.body) return response.json()
  const reader = response.body.getReader()
  const chunks: Array<Uint8Array> = []
  let size = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    size += chunk.value.byteLength
    if (size > maxResponseBytes) {
      await reader.cancel()
      throw new Error("models.dev response is too large")
    }
    chunks.push(chunk.value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  })
  return JSON.parse(new TextDecoder().decode(bytes))
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
