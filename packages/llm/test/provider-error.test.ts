import { describe, expect, test } from "vitest"
import { isContextOverflow } from "../src"
import { Effect, Stream } from "effect"
import { sseFraming, trimBaseUrl } from "../src/protocols/shared"

describe("provider error classification", () => {
  test.each(["pending", "complete"])("rejects oversized %s SSE events without retaining the payload", async (state) => {
    const bytes = new TextEncoder().encode(
      `data: ${"x".repeat(10 * 1024 * 1024 + 1)}${state === "complete" ? "\n\n" : ""}`,
    )
    const failure = await sseFraming(Stream.make(bytes)).pipe(Stream.runDrain, Effect.flip, Effect.runPromise)
    expect(failure.reason).toMatchObject({ _tag: "InvalidProviderOutput", route: "sse" })
    expect(JSON.stringify(failure).length).toBeLessThan(4096)
  })

  test("removes trailing slashes only from provider base URLs", () => {
    expect(trimBaseUrl("https://example.test/v1///")).toBe("https://example.test/v1")
    expect(trimBaseUrl("///")).toBe("")
  })

  test("classifies provider token limit messages as context overflow", () => {
    const messages = [
      "tokens in request more than max tokens allowed",
      '{"error":{"type":"request_too_large","message":"Request exceeds the maximum size"}}',
      "Requested token count exceeds the model's maximum context length of 131072 tokens.",
      "Input length (265330) exceeds model's maximum context length (262144).",
      "Input length 131393 exceeds the maximum allowed input length of 131040 tokens.",
      "The input (516368 tokens) is longer than the model's context length (262144 tokens).",
      "Prompt has 5,958,968 tokens, but the configured context size is 256,000 tokens",
      "Too many tokens",
      "Token limit exceeded",
      "400 (no body)",
      "413 status code (no body)",
    ]

    expect(messages.every(isContextOverflow)).toBe(true)
  })

  test("does not classify rate limits as context overflow", () => {
    const messages = [
      "Throttling error: Too many tokens, please wait before trying again.",
      "Rate limit exceeded, please retry after 30 seconds.",
      "Too many requests. Please slow down.",
    ]

    expect(messages.some(isContextOverflow)).toBe(false)
  })
})
