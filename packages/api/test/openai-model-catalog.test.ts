import { describe, expect, test } from "vitest"
import type { OAuthProviderCredential } from "@magi/chat/contracts"
import { OpenAIModelCatalog } from "../src/openai-model-catalog"

const credential: OAuthProviderCredential = {
  type: "oauth",
  methodId: "chatgpt-browser",
  refresh: "fixture-refresh",
  access: "fixture-access",
  expires: 10_000,
  accountId: "fixture-account",
}
const model = (slug: string, visibility = "list") => ({
  slug,
  display_name: slug,
  visibility,
  supported_in_api: false,
  context_window: 128_000,
  input_modalities: ["text", "image"],
  supported_reasoning_levels: [
    { effort: "medium" },
    { effort: "xhigh" },
    { effort: "max" },
    { effort: "future-effort" },
  ],
  base_instructions: "Untrusted upstream prompt must not be copied",
})

describe("ChatGPT model discovery", () => {
  test.each([
    { maximum: 872_000, expected: 872_000 },
    { maximum: null, expected: 500_000 },
    { maximum: 0, expected: 500_000 },
    { maximum: -1, expected: 500_000 },
    { maximum: 1.5, expected: 500_000 },
  ])("uses the supported maximum instead of the default working window: $maximum", async ({ maximum, expected }) => {
    const catalog = new OpenAIModelCatalog({
      credential: () => credential,
      accessCredential: async () => ({ access: credential.access, accountId: credential.accountId }),
      fetch: async () =>
        Response.json({
          models: [{ ...model("fixture"), context_window: 500_000, max_context_window: maximum }],
        }),
    })
    expect((await catalog.get()).models[0]?.contextWindow).toBe(expected)
  })

  test("uses authenticated Codex discovery, visibility and reasoning metadata without name heuristics", async () => {
    let calls = 0
    const catalog = new OpenAIModelCatalog({
      credential: () => credential,
      accessCredential: async () => ({ access: credential.access, accountId: credential.accountId }),
      now: () => 1_000,
      fetch: async (url, init) => {
        calls++
        expect(String(url)).toBe("https://chatgpt.com/backend-api/codex/models?client_version=0.171.0")
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-access")
        expect(new Headers(init?.headers).get("ChatGPT-Account-ID")).toBe("fixture-account")
        expect(init?.redirect).toBe("error")
        return Response.json({
          models: [model("gpt-6-sol"), model("future-model"), model("hidden", "hide"), model("none", "none")],
        })
      },
    })
    const [first, second] = await Promise.all([catalog.get(), catalog.get()])
    expect(calls).toBe(1)
    expect(second).toEqual(first)
    expect(first.models.map(({ id }) => id)).toEqual(["gpt-6-sol", "future-model"])
    expect(first.models[0]).toMatchObject({
      contextWindow: 128_000,
      reasoningVariants: ["medium", "xhigh", "max"],
      inputModalities: ["text", "image"],
    })
    expect(await catalog.isModelAllowed("future-model")).toBe(true)
    expect(await catalog.isModelAllowed("gpt-5.7-guessed-model")).toBe(false)
    expect(JSON.stringify(first)).not.toContain("fixture-access")
    expect(JSON.stringify(first)).not.toContain("fixture-account")
    expect(JSON.stringify(first)).not.toContain("base_instructions")
  })

  test("refreshes after expiry, retains only the same connection's last good list on failure, and recovers", async () => {
    let now = 1_000
    let current = credential
    let available = true
    let calls = 0
    const catalog = new OpenAIModelCatalog({
      credential: () => current,
      accessCredential: async () => ({ access: current.access, accountId: current.accountId }),
      now: () => now,
      fetch: async () => {
        calls++
        return available
          ? Response.json({ models: [model(current.accountId!)] })
          : new Response("fixture-error", { status: 503 })
      },
    })
    const first = await catalog.get()
    now += 5 * 60_000
    available = false
    expect(await catalog.get()).toEqual({ ...first, stale: true })
    expect(await catalog.get()).toEqual({ ...first, stale: true })
    expect(calls).toBe(2)
    current = { ...credential, accountId: "other-account", refresh: "other-refresh", access: "other-access" }
    expect(await catalog.get()).toEqual({ models: [], stale: true })
    await expect(catalog.isModelAllowed("fixture-account")).rejects.toMatchObject({ code: "model_catalog_unavailable" })
    available = true
    now += 30_000
    expect((await catalog.get()).models.map(({ id }) => id)).toEqual(["other-account"])
    expect(await catalog.isModelAllowed("fixture-account")).toBe(false)
  })

  test("an explicit refresh discovers a newly available model before cache expiry and joins simultaneous refreshes", async () => {
    let now = 1_000
    let calls = 0
    const catalog = new OpenAIModelCatalog({
      credential: () => credential,
      accessCredential: async () => ({ access: credential.access, accountId: credential.accountId }),
      now: () => now,
      fetch: async () => {
        calls++
        return Response.json({ models: calls === 1 ? [model("first")] : [model("first"), model("gpt-6.2-sol")] })
      },
    })
    await catalog.get()
    expect(await catalog.isModelAllowed("gpt-6.2-sol")).toBe(false)
    const [left, right] = await Promise.all([catalog.get(true), catalog.get(true)])
    expect(calls).toBe(2)
    expect(left).toEqual(right)
    expect(left.models.map(({ id }) => id)).toEqual(["first", "gpt-6.2-sol"])
    now++
    expect(await catalog.isModelAllowed("gpt-6.2-sol")).toBe(true)
    expect(calls).toBe(2)
  })

  test("discards model availability on an authentication rejection", async () => {
    let now = 1_000
    const catalog = new OpenAIModelCatalog({
      credential: () => credential,
      accessCredential: async () => ({ access: credential.access, accountId: credential.accountId }),
      now: () => now,
      fetch: async () =>
        now === 1_000 ? Response.json({ models: [model("known")] }) : new Response("private error", { status: 401 }),
    })
    await catalog.get()
    now += 5 * 60_000
    expect(await catalog.get()).toEqual({ models: [], stale: true })
    await expect(catalog.isModelAllowed("known")).rejects.toMatchObject({ code: "model_catalog_unavailable" })
  })

  test("does not publish a model response after replacing or disconnecting credentials", async () => {
    let current: OAuthProviderCredential | undefined = credential
    let release: ((response: Response) => void) | undefined
    const catalog = new OpenAIModelCatalog({
      credential: () => current,
      accessCredential: async () => ({ access: credential.access, accountId: credential.accountId }),
      fetch: async () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    })
    const pending = catalog.get()
    const rejected = expect(pending).rejects.toMatchObject({ code: "model_catalog_unavailable" })
    await Promise.resolve()
    current = undefined
    catalog.clear()
    release!(Response.json({ models: [model("old-account-model")] }))
    await rejected
    expect(await catalog.get()).toEqual({ models: [], stale: true })
  })

  test.each([
    { models: [model("duplicate"), model("duplicate")] },
    { models: [model("bad", "unexpected")] },
    { models: [{ ...model("bad"), display_name: "" }] },
    { models: [{ ...model("bad"), input_modalities: ["unsupported"] }] },
    { notModels: [] },
  ])("does not grant availability from invalid catalog data: %j", async (body) => {
    const catalog = new OpenAIModelCatalog({
      credential: () => credential,
      accessCredential: async () => ({ access: credential.access, accountId: credential.accountId }),
      fetch: async () => Response.json(body),
    })
    expect(await catalog.get()).toEqual({ models: [], stale: true })
  })

  test("bounds the actual response stream even without a Content-Length header", async () => {
    let cancelled = false
    const catalog = new OpenAIModelCatalog({
      credential: () => credential,
      accessCredential: async () => ({ access: credential.access, accountId: credential.accountId }),
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(1024 * 1024))
            },
            cancel() {
              cancelled = true
            },
          }),
        ),
    })
    expect(await catalog.get()).toEqual({ models: [], stale: true })
    expect(cancelled).toBe(true)
  })
})
