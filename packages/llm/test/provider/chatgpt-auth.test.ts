import { describe, expect, test } from "vitest"
import { Cause, Effect, Exit } from "effect"
import { Headers } from "effect/unstable/http"
import { chatGPTAuth } from "../../src/providers/openai"
import { AuthenticationReason, LLMError, LLMRequest, Model, TransportReason } from "../../src/schema"
import { route } from "../../src/protocols/openai-responses"

describe("ChatGPT credential failures", () => {
  test("keeps network failures distinct from rejected credentials without exposing errors", async () => {
    for (const [failure, tag] of [
      [new TypeError("fixture private network detail"), "Transport"],
      [new DOMException("fixture timeout", "TimeoutError"), "Transport"],
      [
        new LLMError({
          module: "Auth",
          method: "refresh",
          reason: new TransportReason({ message: "network unavailable" }),
        }),
        "Transport",
      ],
      [
        new LLMError({
          module: "Auth",
          method: "refresh",
          reason: new AuthenticationReason({ kind: "expired", message: "refresh rejected" }),
        }),
        "Authentication",
      ],
    ] as const) {
      const auth = chatGPTAuth(async () => {
        throw failure
      })
      const request = new LLMRequest({
        model: Model.make({ id: "fixture", provider: "openai", route }),
        messages: [],
        system: [],
        tools: [],
      })
      const exit = await Effect.runPromiseExit(
        auth.apply({ request, method: "POST", url: "https://fixture.test", body: "{}", headers: Headers.empty }),
      )
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isSuccess(exit)) throw new Error("Expected failure")
      const reason = exit.cause.reasons.find(Cause.isFailReason)?.error
      expect(reason).toBeInstanceOf(LLMError)
      if (!(reason instanceof LLMError)) throw new Error("Expected LLMError")
      expect(reason.reason._tag).toBe(tag)
      expect(reason.reason.message).not.toContain("fixture private")
    }
  })
})
