import { describe, expect, test } from "vitest"
import { providerConfigurations, providerStatuses, validateProviderCredential } from "../src/provider-auth"

describe("OpenCode Go authentication", () => {
  test("accepts a key without custom endpoint metadata and resolves stored and environment keys", () => {
    const credential = { type: "api" as const, key: "fixture-go-key" }
    validateProviderCredential("opencode-go", credential)
    const credentials = { "opencode-go": credential }
    expect(providerStatuses(credentials).find(({ provider }) => provider === "opencode-go")).toEqual({
      provider: "opencode-go",
      configured: true,
      source: "stored",
      authentication: "api-key",
    })
    expect(providerConfigurations(credentials)["opencode-go"]).toEqual({ apiKey: "fixture-go-key" })
    expect(providerConfigurations({}, { OPENCODE_API_KEY: "fixture-environment-key" })["opencode-go"]).toEqual({
      apiKey: "fixture-environment-key",
    })
    expect(providerStatuses({}).find(({ provider }) => provider === "opencode-go")?.configured).toBe(false)
    expect(() => validateProviderCredential("opencode-go", { type: "oauth", access: "fixture" })).toThrow()
  })
})
