import type { ModelSelection, ProviderCatalogEntry, ProviderCatalogResponse } from "@magi/chat/contracts"
import { describe, expect, test } from "vitest"
import { catalogModels, selectedModelOption } from "./model-options"

const provider = (id: string, execution = true): ProviderCatalogEntry => ({
  id,
  name: id,
  environmentVariables: [],
  capabilities: { catalog: true, credentials: execution, execution, protocols: ["responses"] },
  models: [
    {
      id: `${id}-model`,
      name: `${id} model`,
      inputModalities: ["text"],
      outputModalities: ["text"],
      reasoning: false,
      toolCalling: true,
      attachment: false,
    },
  ],
})

const catalog: ProviderCatalogResponse = {
  source: "built-in",
  fetchedAt: "2026-09-10T00:00:00Z",
  stale: false,
  providers: [provider("anthropic"), provider("openai"), provider("google"), provider("catalog-only", false)],
}

describe("connected model options", () => {
  test("accepts newly deployed server providers without a client-bundled executable registry", () => {
    const future = {
      ...provider("future-provider"),
      models: [{ ...provider("future-provider").models[0]!, reasoning: true, reasoningVariants: ["high" as const] }],
    }
    const models = catalogModels({ ...catalog, providers: [future, provider("catalog-only", false)] }, [
      { provider: "future-provider", configured: true },
      { provider: "catalog-only", configured: true },
    ])
    expect(models).toHaveLength(1)
    expect(models[0]?.selection).toEqual({
      provider: "future-provider",
      model: "future-provider-model",
      protocol: "responses",
    })
    expect(models[0]?.metadata?.reasoningVariants).toEqual(["high"])
  })
  test("uses a saved default for new chats while preserving conversation choices and falling back when unavailable", () => {
    const models = catalogModels(catalog, [
      { provider: "openai", configured: true },
      { provider: "google", configured: true },
    ])
    const defaultModel = models[1]!.selection
    const previousModel = models[0]!.selection
    expect(selectedModelOption(models, undefined, defaultModel)?.selection).toEqual(defaultModel)
    expect(selectedModelOption(models, previousModel, defaultModel)?.selection).toEqual(previousModel)
    expect(selectedModelOption([models[0]!], undefined, defaultModel)?.selection).toEqual(previousModel)
    expect(selectedModelOption(models, undefined)?.selection).toEqual(previousModel)
    expect(selectedModelOption([], undefined, defaultModel)).toBeUndefined()
  })
  test("shows only connected executable providers, including environment connections", () => {
    const models = catalogModels(catalog, [
      { provider: "anthropic", configured: false },
      { provider: "openai", configured: true, source: "stored" },
      { provider: "google", configured: true, source: "environment" },
      { provider: "catalog-only", configured: true },
    ])
    expect(models.map((model) => model.selection.provider)).toEqual(["openai", "google"])
  })

  test("does not populate defaults when connections or catalog are unavailable", () => {
    expect(catalogModels(catalog, [])).toEqual([])
    expect(catalogModels(catalog, [{ provider: "openai", configured: false }])).toEqual([])
    expect(catalogModels(undefined, [{ provider: "openai", configured: true }])).toEqual([])
    expect(selectedModelOption([], { provider: "openai", model: "gpt-5" })).toBeUndefined()
  })

  test("preserves a valid choice and replaces disconnected choices with a connected model", () => {
    const models = catalogModels(catalog, [
      { provider: "openai", configured: true },
      { provider: "google", configured: true },
    ])
    const selection: ModelSelection = { provider: "google", model: "google-model", protocol: "responses" }
    expect(selectedModelOption(models, selection)?.selection).toEqual(selection)
    const disconnected = catalogModels(catalog, [{ provider: "openai", configured: true }])
    expect(selectedModelOption(disconnected, selection)?.selection.provider).toBe("openai")
    expect(selectedModelOption(catalogModels(catalog, []), selection)).toBeUndefined()
  })

  test("keeps custom model IDs only while their provider is connected", () => {
    const customCatalog = { ...catalog, providers: [provider("openai-compatible")] }
    const status = {
      provider: "openai-compatible",
      configured: true,
      configuredModels: ["openai-compatible-model", "custom-model"],
    }
    expect(catalogModels(customCatalog, [status]).map((model) => model.selection.model)).toEqual([
      "openai-compatible-model",
      "custom-model",
    ])
    expect(catalogModels(customCatalog, [{ ...status, configured: false }])).toEqual([])
  })

  test("requires an account-sourced catalog for ChatGPT OAuth without guessing model IDs", () => {
    const openai = {
      ...provider("openai"),
      models: ["gpt-5-nano", "gpt-5.4", "gpt-5.6-sol", "gpt-6-astra"].map((id) => ({
        id,
        name: id,
        inputModalities: ["text" as const],
        outputModalities: ["text" as const],
        reasoning: true,
        toolCalling: true,
        attachment: false,
      })),
    }
    const openaiCatalog = { ...catalog, providers: [openai] }
    const status = {
      provider: "openai",
      configured: true,
      source: "stored" as const,
      authentication: "oauth" as const,
      configuredModels: ["unverified-model"],
    }

    expect(catalogModels(openaiCatalog, [status])).toEqual([])
    const accountCatalog = {
      ...catalog,
      providers: [
        {
          ...openai,
          models: openai.models.slice(3),
          modelAvailability: { source: "chatgpt" as const, stale: false, fetchedAt: catalog.fetchedAt },
        },
      ],
    }
    expect(catalogModels(accountCatalog, [status]).map((model) => model.selection.model)).toEqual(["gpt-6-astra"])
    expect(catalogModels(accountCatalog, [{ ...status, authentication: "api-key" }])).toEqual([])
    expect(
      catalogModels(openaiCatalog, [{ provider: "openai", configured: true, source: "stored" }]).map(
        (model) => model.selection.model,
      ),
    ).toEqual(["gpt-5-nano", "gpt-5.4", "gpt-5.6-sol", "gpt-6-astra"])
  })

  test("excludes deprecated, non-chat and non-tool models and puts new releases first", () => {
    const model = provider("openai").models[0]!
    const models = [
      { ...model, id: "old-chat", releaseDate: "2025-01-01" },
      { ...model, id: "image", outputModalities: ["image" as const] },
      { ...model, id: "realtime", outputModalities: ["text" as const, "audio" as const] },
      { ...model, id: "embedding", toolCalling: false },
      { ...model, id: "audio-input", inputModalities: ["audio" as const] },
      { ...model, id: "deprecated", status: "deprecated" as const },
      { ...model, id: "new-chat", releaseDate: "2026-10-01" },
    ]
    expect(
      catalogModels({ ...catalog, providers: [{ ...provider("openai"), models }] }, [
        { provider: "openai", configured: true },
      ]).map((model) => model.selection.model),
    ).toEqual(["new-chat", "old-chat"])
  })
})
