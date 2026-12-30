import { describe, expect, test } from "vitest"
import { ProviderCatalog } from "../src"

const fixture = {
  acme: {
    id: "acme",
    name: "Acme",
    env: ["ACME_API_KEY"],
    models: { "acme-chat": { id: "acme-chat", name: "Acme Chat", limit: { context: 1000, output: 100 } } },
  },
}

describe("server provider catalog", () => {
  test("makes Go models selectable with catalog limits and refreshes their list", async () => {
    let model = "glm-5.2"
    const catalog = new ProviderCatalog({
      fetch: async () =>
        Response.json({
          "opencode-go": {
            id: "opencode-go",
            name: "OpenCode Go",
            env: ["OPENCODE_API_KEY"],
            models: {
              [model]: { id: model, name: model, tool_call: true, limit: { context: 200_000, output: 16_000 } },
            },
          },
        }),
    })
    const go = (await catalog.get()).providers.find(({ id }) => id === "opencode-go")!
    expect(await catalog.supportsToolCalling({ provider: "opencode-go", model })).toBe(true)
    expect(await catalog.supportsToolCalling({ provider: "opencode-go", model: "unknown-model" })).toBe(false)
    expect(go.capabilities).toEqual({ catalog: true, credentials: true, execution: true, protocols: ["chat"] })
    expect(go.models.map(({ id }) => id)).toEqual(["glm-5.2"])
    expect(await catalog.contextLimits({ provider: "opencode-go", model })).toMatchObject({
      contextWindow: 200_000,
      maxOutputTokens: 16_000,
    })
    model = "kimi-k3"
    expect((await catalog.get(true)).providers.find(({ id }) => id === "opencode-go")?.models[0]?.id).toBe(model)
  })

  test("keeps OpenCode Go and public provider models available when ChatGPT discovery fails", async () => {
    const catalog = new ProviderCatalog({
      fetch: async () =>
        Response.json({
          "opencode-go": {
            id: "opencode-go",
            name: "OpenCode Go",
            models: { "glm-5.3": { id: "glm-5.3", name: "GLM-5.3", tool_call: true } },
          },
        }),
      openAIModels: async () => {
        throw new Error("ChatGPT model discovery unavailable")
      },
    })

    const response = await catalog.get()
    expect(response.providers.find(({ id }) => id === "opencode-go")?.models.map(({ id }) => id)).toEqual(["glm-5.3"])
    expect(response.providers.find(({ id }) => id === "openai")?.models).toEqual([])
    expect(await catalog.contextLimits({ provider: "opencode-go", model: "glm-5.3" })).toEqual({
      contextWindow: undefined,
      maxInputTokens: undefined,
      maxOutputTokens: undefined,
    })
  })

  test("keeps models.dev limits per model when ChatGPT discovery advertises smaller working windows", async () => {
    const catalog = new ProviderCatalog({
      fetch: async () =>
        Response.json({
          openai: {
            id: "openai",
            models: {
              "gpt-6.1-sol": {
                id: "gpt-6.1-sol",
                name: "Sol",
                limit: { context: 1_050_000, input: 922_000, output: 128_000 },
              },
              "small-model": {
                id: "small-model",
                name: "Small",
                limit: { context: 128_000, input: 100_000, output: 16_000 },
              },
              unavailable: { id: "unavailable", name: "Unavailable", limit: { context: 2_000_000 } },
            },
          },
        }),
      openAIModels: async () => ({
        models: ["gpt-6.1-sol", "small-model", "discovery-only"].map((id) => ({
          id,
          name: id,
          contextWindow: 872_000,
          inputModalities: ["text" as const],
          outputModalities: ["text" as const],
          toolCalling: true,
          reasoning: true,
          reasoningVariants: ["high" as const],
          attachment: false,
        })),
        stale: false,
      }),
    })
    expect(await catalog.contextLimits({ provider: "openai", model: "gpt-6.1-sol" })).toEqual({
      contextWindow: 1_050_000,
      maxInputTokens: 922_000,
      maxOutputTokens: 128_000,
    })
    expect(await catalog.contextLimits({ provider: "openai", model: "small-model" })).toEqual({
      contextWindow: 128_000,
      maxInputTokens: 100_000,
      maxOutputTokens: 16_000,
    })
    expect(await catalog.contextLimits({ provider: "openai", model: "discovery-only" })).toMatchObject({
      contextWindow: 872_000,
    })
    const models = (await catalog.get()).providers.find(({ id }) => id === "openai")!.models
    expect(models.map(({ id }) => id)).toEqual(["gpt-6.1-sol", "small-model", "discovery-only"])
    expect(models[0]?.reasoningVariants).toEqual(["high"])
  })

  test("video support requires a video-capable Google model and a verified native route", async () => {
    const videoModel = {
      id: "vision",
      name: "Vision",
      modalities: { input: ["text", "image", "video"], output: ["text"] },
    }
    const catalog = new ProviderCatalog({
      fetch: async () =>
        Response.json({
          google: {
            id: "google",
            models: {
              vision: videoModel,
              text: { ...videoModel, id: "text", modalities: { input: ["text"], output: ["text"] } },
            },
          },
          openai: { id: "openai", models: { vision: videoModel } },
        }),
    })
    expect(await catalog.supportsAttachments({ provider: "google", model: "vision" }, ["image/png", "video/mp4"])).toBe(
      true,
    )
    expect(await catalog.supportsAttachments({ provider: "google", model: "text" }, ["video/mp4"])).toBe(false)
    expect(await catalog.supportsAttachments({ provider: "openai", model: "vision" }, ["video/mp4"])).toBe(false)
    expect(await catalog.supportsAttachments({ provider: "google", model: "unknown" }, ["video/mp4"])).toBe(false)
  })
  test("fetches a bounded fixture and caches it", async () => {
    let calls = 0
    const catalog = new ProviderCatalog({
      fetch: async () => {
        calls++
        return new Response(JSON.stringify(fixture), { headers: { "content-type": "application/json" } })
      },
      now: () => 1_000,
    })

    const first = await catalog.get()
    const second = await catalog.get()
    expect(calls).toBe(1)
    expect(first).toEqual(second)
    expect(first.providers.find((provider) => provider.id === "acme")?.models[0]?.id).toBe("acme-chat")
  })

  test("falls back to built-in metadata when the source fails", async () => {
    const catalog = new ProviderCatalog({ fetch: async () => new Response("no", { status: 503 }), now: () => 1_000 })
    const result = await catalog.get()
    expect(result.stale).toBe(true)
    expect(result.providers.find((provider) => provider.id === "openai")?.capabilities.execution).toBe(true)
  })

  test("resolves context limits by both provider and model, leaving unknown limits explicit", async () => {
    const catalog = new ProviderCatalog({
      fetch: async () =>
        Response.json({
          openai: {
            id: "openai",
            models: {
              shared: { id: "shared", name: "Shared OpenAI", limit: { context: 128000, input: 120000, output: 4096 } },
            },
          },
          azure: {
            id: "azure",
            models: { shared: { id: "shared", name: "Shared Azure", limit: { context: 8192, output: 1024 } } },
          },
        }),
    })
    expect(await catalog.contextLimits({ provider: "openai", model: "shared" })).toEqual({
      contextWindow: 128000,
      maxInputTokens: 120000,
      maxOutputTokens: 4096,
    })
    expect(await catalog.contextLimits({ provider: "azure", model: "shared" })).toEqual({
      contextWindow: 8192,
      maxInputTokens: undefined,
      maxOutputTokens: 1024,
    })
    expect(await catalog.contextLimits({ provider: "openai", model: "custom-unknown" })).toBeUndefined()
  })

  test("refreshes public metadata after expiry and coalesces overlapping refreshes", async () => {
    let now = 1_000
    let calls = 0
    const catalog = new ProviderCatalog({
      now: () => now,
      fetch: async () => {
        calls++
        return Response.json({ ...fixture, acme: { ...fixture.acme, name: `Acme ${calls}` } })
      },
    })
    await catalog.get()
    now += 5 * 60_000
    const [first, second] = await Promise.all([catalog.get(), catalog.get()])
    expect(calls).toBe(2)
    expect(first).toEqual(second)
    expect(first.providers.find(({ id }) => id === "acme")?.name).toBe("Acme 2")
  })

  test("an explicit refresh bypasses the public metadata TTL", async () => {
    let calls = 0
    const catalog = new ProviderCatalog({
      fetch: async () => {
        calls++
        return Response.json({ ...fixture, acme: { ...fixture.acme, name: `Acme ${calls}` } })
      },
    })
    await catalog.get()
    expect((await catalog.get(true)).providers.find(({ id }) => id === "acme")?.name).toBe("Acme 2")
    expect(calls).toBe(2)
  })

  test("replaces public OpenAI choices with account choices without modifying the shared public cache", async () => {
    const publicCatalog = new ProviderCatalog({
      fetch: async () =>
        Response.json({
          openai: {
            id: "openai",
            models: {
              "public-model": { id: "public-model", name: "Public model", limit: { output: 4096 } },
            },
          },
        }),
    })
    const discovered = {
      id: "brand-new-model",
      name: "Brand new model",
      inputModalities: ["text" as const],
      outputModalities: ["text" as const],
      toolCalling: true,
      reasoning: true,
      attachment: false,
      contextWindow: 128_000,
    }
    let account: { models: ReadonlyArray<typeof discovered>; fetchedAt?: string; stale: boolean } | undefined = {
      models: [discovered],
      fetchedAt: "2026-10-02T00:00:00Z",
      stale: false,
    }
    const catalog = new ProviderCatalog({ publicCatalog: () => publicCatalog.get(), openAIModels: async () => account })
    expect((await catalog.get()).providers.find(({ id }) => id === "openai")).toMatchObject({
      models: [discovered],
      modelAvailability: { source: "chatgpt", stale: false },
    })
    expect(await catalog.contextLimits({ provider: "openai", model: "brand-new-model" })).toMatchObject({
      contextWindow: 128_000,
    })
    expect((await publicCatalog.get()).providers.find(({ id }) => id === "openai")?.models.map(({ id }) => id)).toEqual(
      ["public-model"],
    )
    account = { models: [], stale: true }
    expect((await catalog.get()).providers.find(({ id }) => id === "openai")?.models).toEqual([])
    account = undefined
    expect((await catalog.get()).providers.find(({ id }) => id === "openai")?.models.map(({ id }) => id)).toEqual([
      "public-model",
    ])
  })
})
