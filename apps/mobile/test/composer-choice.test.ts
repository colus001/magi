import { expect, test } from "vitest"
import type { ModelOption } from "@magi/client/model-options"
import { resolveComposerChoice } from "../src/composer-choice"

const reasoning: ModelOption = {
  selection: { provider: "openai", model: "gpt-5-fixture", protocol: "responses" },
  label: "Reasoning",
  providerLabel: "OpenAI",
  metadata: {
    id: "gpt-5-fixture",
    name: "Reasoning",
    reasoning: true,
    reasoningVariants: ["low", "high"],
    inputModalities: ["text"],
    outputModalities: ["text"],
    toolCalling: true,
    attachment: false,
  },
}
const basic: ModelOption = {
  ...reasoning,
  selection: { provider: "openai", model: "basic", protocol: "responses" },
  metadata: { ...reasoning.metadata!, id: "basic", reasoning: false, reasoningVariants: undefined },
}
const models = [reasoning, basic]

test("re-entering a conversation restores its last model and supported variant", () => {
  expect(resolveComposerChoice(models, {}, { model: reasoning.selection, variant: "high" })).toEqual({
    model: reasoning,
    variant: "high",
  })
})

test("explicit Default in a draft overrides the last run's non-default reasoning level", () => {
  expect(
    resolveComposerChoice(models, { model: reasoning.selection }, { model: reasoning.selection, variant: "high" }),
  ).toEqual({ model: reasoning, variant: undefined })
})

test("unsupported saved variants and variants belonging to an unavailable model are not forwarded", () => {
  expect(resolveComposerChoice(models, { model: reasoning.selection, variant: "max" }).variant).toBeUndefined()
  expect(resolveComposerChoice(models, { model: basic.selection, variant: "high" }).variant).toBeUndefined()
  expect(resolveComposerChoice([basic], {}, { model: reasoning.selection, variant: "high" })).toEqual({
    model: basic,
    variant: undefined,
  })
})

test("the configured default model never inherits a different conversation model's variant", () => {
  expect(resolveComposerChoice(models, {}, undefined, basic.selection)).toEqual({ model: basic, variant: undefined })
})
