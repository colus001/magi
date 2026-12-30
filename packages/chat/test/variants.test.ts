import { describe, expect, test } from "vitest"
import { isSupportedModelVariant, providerOptionsForVariant, supportedModelVariants } from "../src/variants"

describe("model variants", () => {
  test("identifies xAI mini and reasoning models", () => {
    expect(supportedModelVariants({ provider: "xai", model: "grok-3-fast-mini" })).toContain("high")
    expect(supportedModelVariants({ provider: "xai", model: "grok-reasoning" })).toContain("high")
    expect(supportedModelVariants({ provider: "xai", model: "mini-grok-4" })).toEqual(["default"])
  })

  test("keeps non-reasoning models at the provider default", () => {
    expect(supportedModelVariants({ provider: "openai", model: "gpt-4o" })).toEqual(["default"])
    expect(isSupportedModelVariant({ provider: "openai", model: "gpt-4o" }, "high")).toBe(false)
  })

  test("uses discovered reasoning levels independently of model naming", () => {
    expect(
      supportedModelVariants(
        { provider: "openai", model: "new-model" },
        {
          reasoning: true,
          reasoningVariants: ["medium", "xhigh"],
        },
      ),
    ).toEqual(["default", "medium", "xhigh"])
    expect(
      supportedModelVariants(
        { provider: "openai", model: "gpt-5" },
        {
          reasoning: false,
          reasoningVariants: [],
        },
      ),
    ).toEqual(["default"])
  })

  test("maps provider-specific reasoning variants", () => {
    expect(supportedModelVariants({ provider: "openai", model: "gpt-5" })).toContain("xhigh")
    expect(providerOptionsForVariant({ provider: "anthropic", model: "claude-4-sonnet" }, "max")).toEqual({
      anthropic: { thinking: { type: "enabled", budgetTokens: 31999 } },
    })
    expect(providerOptionsForVariant({ provider: "google", model: "gemini-2.5-pro" }, "high")).toEqual({
      gemini: { thinkingConfig: { thinkingBudget: 16000, includeThoughts: true } },
    })
    expect(providerOptionsForVariant({ provider: "openrouter", model: "openai/gpt-5" }, "high")).toEqual({
      openrouter: { reasoning: { effort: "high" } },
    })
  })

  test.each(["openai", "azure", "openai-compatible"] as const)(
    "preserves discovered max effort and lowers it unchanged for %s",
    (provider) => {
      expect(
        supportedModelVariants(
          { provider, model: "gpt-6.1-sol" },
          { reasoning: true, reasoningVariants: ["low", "medium", "high", "xhigh", "max"] },
        ),
      ).toEqual(["default", "low", "medium", "high", "xhigh", "max"])
      expect(providerOptionsForVariant({ provider, model: "gpt-6.1-sol" }, "max")).toEqual({
        openai: { reasoningEffort: "max" },
      })
    },
  )

  test.each(["anthropic", "google", "openrouter"] as const)("preserves discovered max effort for %s", (provider) => {
    expect(
      supportedModelVariants({ provider, model: "fixture" }, { reasoning: true, reasoningVariants: ["high", "max"] }),
    ).toEqual(["default", "high", "max"])
  })
})
