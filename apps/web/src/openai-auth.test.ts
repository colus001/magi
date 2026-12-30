import { describe, expect, test } from "vitest"
import { authMethodDetails } from "./app"

describe("OpenAI authentication method labels", () => {
  test("does not describe an API key as browser login", () => {
    expect(authMethodDetails({ id: "api-key", type: "api", label: "API key" })).toEqual({
      label: "API key",
      hint: "",
    })
  })

  test("separates the ChatGPT method and environment labels", () => {
    expect(authMethodDetails({ id: "chatgpt-browser", type: "oauth", label: "ChatGPT Pro/Plus (browser)" })).toEqual({
      label: "ChatGPT Pro/Plus",
      hint: "Browser",
    })
    expect(authMethodDetails({ id: "chatgpt-headless", type: "oauth", label: "ChatGPT Pro/Plus (headless)" })).toEqual({
      label: "ChatGPT Pro/Plus",
      hint: "Headless",
    })
  })
})
