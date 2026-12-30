import { describe, expect, test } from "vitest"
import { mergeProviderCatalog } from "../src/provider-catalog"

describe("provider catalog", () => {
  test("merges models.dev metadata with the executable built-ins", () => {
    const catalog = mergeProviderCatalog({
      openai: {
        id: "openai",
        name: "OpenAI from models.dev",
        env: ["OPENAI_API_KEY"],
        models: {
          "gpt-test": {
            id: "gpt-test",
            name: "GPT Test",
            reasoning: true,
            tool_call: true,
            attachment: false,
            limit: { context: 128000, input: 100000, output: 4096 },
            modalities: { input: ["text", "image"], output: ["text"] },
          },
        },
      },
      acme: {
        id: "acme",
        name: "Acme",
        env: ["ACME_API_KEY"],
        models: {
          "acme-chat": { id: "acme-chat", name: "Acme Chat", limit: { context: 1000, output: 100 } },
        },
      },
      "fireworks-ai": {
        id: "fireworks-ai",
        name: "Fireworks AI",
        env: ["FIREWORKS_API_KEY"],
        models: {
          "accounts/fireworks/models/test": {
            id: "accounts/fireworks/models/test",
            name: "Fireworks Test",
          },
        },
      },
    })

    expect(catalog.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "openai",
          capabilities: { catalog: true, credentials: true, execution: true, protocols: ["responses", "chat"] },
          models: [
            expect.objectContaining({ id: "gpt-test", contextWindow: 128000, maxInputTokens: 100000, reasoning: true }),
          ],
        }),
        expect.objectContaining({
          id: "acme",
          capabilities: { catalog: true, credentials: false, execution: false, protocols: [] },
          models: [expect.objectContaining({ id: "acme-chat" })],
        }),
        expect.objectContaining({
          id: "fireworks",
          capabilities: { catalog: true, credentials: true, execution: true, protocols: ["chat"] },
          models: [expect.objectContaining({ id: "accounts/fireworks/models/test" })],
        }),
      ]),
    )
    expect(catalog.providers).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "fireworks-ai" })]))
  })
})
