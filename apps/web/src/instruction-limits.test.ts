import { describe, expect, it } from "vitest"
import { MAX_SYSTEM_PROMPT_BYTES } from "@magi/chat/contracts"
import { isSystemPromptWithinLimit, promptByteLength } from "./instruction-limits"

describe("system prompt limits", () => {
  it("counts UTF-8 bytes rather than JavaScript characters", () => {
    expect(promptByteLength("é")).toBe(2)
    expect(promptByteLength("😀")).toBe(4)
  })

  it("accepts the boundary and rejects larger values", () => {
    const value = "a".repeat(MAX_SYSTEM_PROMPT_BYTES)
    expect(isSystemPromptWithinLimit(value)).toBe(true)
    expect(isSystemPromptWithinLimit(`${value}a`)).toBe(false)
  })
})
