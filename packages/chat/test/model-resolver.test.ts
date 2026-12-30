import { describe, expect, it } from "vitest"
import { resolveModel } from "../src/model-resolver"

describe("resolveModel", () => {
  it("keeps Go routing sessions stable across models and isolated across conversations", () => {
    const configurations = { "opencode-go": { apiKey: "fixture-go-key" } }
    const first = resolveModel({ provider: "opencode-go", model: "glm-5.2" }, configurations, "conversation-a")
    const switched = resolveModel({ provider: "opencode-go", model: "kimi-k3" }, configurations, "conversation-a")
    const other = resolveModel({ provider: "opencode-go", model: "glm-5.2" }, configurations, "conversation-b")
    expect(first.provider).toBe("opencode-go")
    expect(first.route.endpoint.baseURL).toBe("https://opencode.ai/inference/go/openai/v1")
    expect(first.route.defaults.headers).toEqual({
      "user-agent": "magi/0.0.1",
      "x-opencode-session": "conversation-a",
    })
    expect(switched.route.defaults.headers).toEqual(first.route.defaults.headers)
    expect(other.route.defaults.headers?.["x-opencode-session"]).toBe("conversation-b")
    expect(
      resolveModel({ provider: "groq", model: "test" }).route.defaults.headers?.["x-opencode-session"],
    ).toBeUndefined()
  })

  it("uses OpenAI Responses by default", () => {
    const model = resolveModel({ provider: "openai", model: "gpt-5-mini" })

    expect(model.id).toBe("gpt-5-mini")
    expect(model.provider).toBe("openai")
    expect(model.route.id).toBe("openai-responses")
  })

  it("selects OpenAI Chat explicitly", () => {
    const model = resolveModel({ provider: "openai", model: "gpt-4.1", protocol: "chat" })

    expect(model.route.id).toBe("openai-chat")
  })

  it.each([
    ["anthropic", "claude-sonnet-4-6", "anthropic-messages"],
    ["google", "gemini-2.5-flash", "gemini"],
  ] as const)("resolves %s models", (provider, modelID, routeID) => {
    const model = resolveModel({ provider, model: modelID })

    expect(model.id).toBe(modelID)
    expect(model.provider).toBe(provider)
    expect(model.route.id).toBe(routeID)
  })

  it("applies provider configuration before model selection", () => {
    const model = resolveModel(
      { provider: "anthropic", model: "claude-sonnet-4-6" },
      { anthropic: { baseURL: "https://anthropic.example.test/v1" } },
    )

    expect(model.route.endpoint.baseURL).toBe("https://anthropic.example.test/v1")
  })

  it.each([
    ["openrouter", "openai/gpt-4.1", "openrouter"],
    ["xai", "grok-4", "openai-responses"],
    ["groq", "llama-test", "openai-compatible-chat"],
    ["deepseek", "deepseek-chat", "openai-compatible-chat"],
  ] as const)("resolves native Hena provider %s", (provider, modelID, routeID) => {
    const model = resolveModel({ provider, model: modelID })

    expect(model.provider).toBe(provider)
    expect(model.route.id).toBe(routeID)
  })

  it("requires and applies a custom OpenAI-compatible base URL", () => {
    expect(() => resolveModel({ provider: "openai-compatible", model: "custom" })).toThrow("base URL")

    const model = resolveModel(
      { provider: "openai-compatible", model: "custom", protocol: "chat" },
      { "openai-compatible": { baseURL: "http://127.0.0.1:11434/v1", apiKey: "local" } },
    )
    expect(model.route.endpoint.baseURL).toBe("http://127.0.0.1:11434/v1")
  })

  it.each([
    [
      "cloudflare-ai-gateway",
      "openai/gpt-5-mini",
      {
        "cloudflare-ai-gateway": {
          accountId: "account",
          gatewayId: "gateway",
          gatewayApiKey: "gateway-token",
        },
      },
      "https://gateway.ai.cloudflare.com/v1/account/gateway/compat",
    ],
    [
      "cloudflare-workers-ai",
      "@cf/meta/llama-3.3-70b-instruct",
      { "cloudflare-workers-ai": { accountId: "account", apiKey: "workers-token" } },
      "https://api.cloudflare.com/client/v4/accounts/account/ai/v1",
    ],
  ] as const)("resolves native Hena provider %s with account metadata", (provider, modelID, configuration, baseURL) => {
    const model = resolveModel({ provider, model: modelID }, configuration)

    expect(model.provider).toBe(provider)
    expect(model.route.endpoint.baseURL).toBe(baseURL)
  })
})
