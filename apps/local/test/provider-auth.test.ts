import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveModel } from "@magi/chat"
import { LLM } from "@magi/llm"
import { Effect } from "effect"
import { Headers } from "effect/unstable/http"
import { afterEach, describe, expect, test } from "vitest"
import { LocalProviderAuthStore } from "../src/provider-auth"

describe("local provider authentication", () => {
  const directories: Array<string> = []

  afterEach(() => {
    directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }))
  })

  test("persists API credentials in a private auth file", () => {
    const path = authPath(directories)
    const auth = new LocalProviderAuthStore(path, { environment: {} })

    auth.set("openai", { type: "api", key: "stored-openai", metadata: { account: "personal" } })

    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      openai: { type: "api", key: "stored-openai", metadata: { account: "personal" } },
    })
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(new LocalProviderAuthStore(path, { environment: {} }).configurations().openai).toMatchObject({
      apiKey: "stored-openai",
    })
  })

  test("persists ChatGPT OAuth credentials and uses account discovery without exposing secrets", async () => {
    const path = authPath(directories)
    const auth = new LocalProviderAuthStore(path, {
      environment: {},
      now: () => 1_000,
      fetchOpenAIModels: async (_url, init) => {
        expect(new globalThis.Headers(init?.headers).get("authorization")).toBe("Bearer access-secret")
        expect(new globalThis.Headers(init?.headers).get("chatgpt-account-id")).toBe("account-secret")
        return Response.json({
          models: [{ slug: "new-account-model", display_name: "New account model", visibility: "list" }],
        })
      },
    })
    auth.set("openai", {
      type: "oauth",
      methodId: "chatgpt-browser",
      refresh: "refresh-secret",
      access: "access-secret",
      expires: 10_000,
      accountId: "account-secret",
    })

    expect(auth.statuses()[0]).toEqual({
      provider: "openai",
      configured: true,
      source: "stored",
      authentication: "oauth",
    })
    expect(await auth.isModelAllowed({ provider: "openai", model: "new-account-model" })).toBe(true)
    expect(await auth.isModelAllowed({ provider: "openai", model: "gpt-5.6-sol" })).toBe(false)
    expect(JSON.stringify(await auth.openAIModels())).not.toContain("secret")
    expect(auth.isModelAllowed({ provider: "anthropic", model: "claude-anything" })).toBe(true)
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      openai: {
        type: "oauth",
        methodId: "chatgpt-browser",
        refresh: "refresh-secret",
        access: "access-secret",
        expires: 10_000,
        accountId: "account-secret",
      },
    })
  })

  test("refreshes the token before discovering models and invalidates choices on reconnect", async () => {
    let refreshes = 0
    const auth = new LocalProviderAuthStore(authPath(directories), {
      environment: {},
      now: () => 1_000,
      refreshOpenAI: async (credential) => {
        refreshes++
        return { ...credential, access: "fresh-access", refresh: "fresh-refresh", expires: 10_000 }
      },
      fetchOpenAIModels: async (_url, init) => {
        const token = new globalThis.Headers(init?.headers).get("authorization")
        return Response.json({
          models: [
            {
              slug: token === "Bearer fresh-access" ? "first-model" : "second-model",
              display_name: "Account model",
              visibility: "list",
            },
          ],
        })
      },
    })
    auth.set("openai", { type: "oauth", methodId: "chatgpt-browser", access: "", refresh: "old-refresh", expires: 0 })
    const results = await Promise.all([auth.openAIModels(), auth.openAIModels()])
    expect(refreshes).toBe(1)
    expect(results.map((result) => result?.models[0]?.id)).toEqual(["first-model", "first-model"])
    auth.set("openai", {
      type: "oauth",
      methodId: "chatgpt-browser",
      access: "other-access",
      refresh: "other-refresh",
      expires: 10_000,
    })
    expect(await auth.isModelAllowed({ provider: "openai", model: "first-model" })).toBe(false)
    expect(await auth.isModelAllowed({ provider: "openai", model: "second-model" })).toBe(true)
    auth.remove("openai")
    expect(await auth.openAIModels()).toBeUndefined()
  })

  test("uses Hena-compatible environment fallbacks and lets stored keys override them", () => {
    const auth = new LocalProviderAuthStore(authPath(directories), {
      environment: {
        OPENAI_API_KEY: "environment-openai",
        ANTHROPIC_API_KEY: "environment-anthropic",
        GEMINI_API_KEY: "environment-google",
      },
    })

    expect(auth.statuses().slice(0, 3)).toEqual([
      { provider: "openai", configured: true, source: "environment", authentication: "api-key" },
      { provider: "anthropic", configured: true, source: "environment", authentication: "api-key" },
      { provider: "google", configured: true, source: "environment", authentication: "api-key" },
    ])
    auth.set("google", { type: "api", key: "stored-google" })
    expect(auth.configurations().google).toMatchObject({ apiKey: "stored-google" })
    expect(auth.statuses()[2]).toEqual({
      provider: "google",
      configured: true,
      source: "stored",
      authentication: "api-key",
    })
    expect(auth.isModelAllowed({ provider: "openai", model: "gpt-5-nano" })).toBe(true)
    auth.remove("google")
    expect(auth.configurations().google).toMatchObject({ apiKey: "environment-google" })
  })

  test("ignores malformed stored entries without exposing their contents", () => {
    const path = authPath(directories)
    writeFileSync(path, JSON.stringify({ openai: { type: "api", key: "" }, google: { type: "other", key: "secret" } }))
    const auth = new LocalProviderAuthStore(path, { environment: {} })

    expect(auth.statuses().slice(0, 3)).toEqual([
      { provider: "openai", configured: false },
      { provider: "anthropic", configured: false },
      { provider: "google", configured: false },
    ])
    expect(auth.configurations()).toEqual({})
  })

  test("falls back to the environment when the auth file is malformed", () => {
    const path = authPath(directories)
    writeFileSync(path, "{")

    expect(
      new LocalProviderAuthStore(path, { environment: { OPENAI_API_KEY: "environment-openai" } }).statuses()[0],
    ).toEqual({ provider: "openai", configured: true, source: "environment", authentication: "api-key" })
  })

  test("repairs existing auth-file permissions and applies keys to provider transport auth", async () => {
    const path = authPath(directories)
    writeFileSync(path, JSON.stringify({ openai: { type: "api", key: "stored-openai" } }), { mode: 0o644 })
    if (process.platform !== "win32") chmodSync(path, 0o644)
    const auth = new LocalProviderAuthStore(path, { environment: {} })
    const model = resolveModel({ provider: "openai", model: "gpt-5" }, auth.configurations())
    const request = LLM.request({ model, prompt: "Hello" })
    const headers = await Effect.runPromise(
      model.route.auth.apply({
        request,
        method: "POST",
        url: "https://api.openai.com/v1/responses",
        body: "{}",
        headers: Headers.empty,
      }),
    )

    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(headers.authorization).toBe("Bearer stored-openai")
  })

  test("deduplicates expired ChatGPT refreshes and applies Codex routing and headers", async () => {
    const path = authPath(directories)
    let refreshes = 0
    let releaseRefresh: (() => void) | undefined
    const refreshReady = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const auth = new LocalProviderAuthStore(path, {
      environment: {},
      now: () => 1_000,
      refreshOpenAI: async () => {
        refreshes += 1
        await refreshReady
        return {
          type: "oauth",
          methodId: "chatgpt-browser",
          refresh: "refresh-new",
          access: "access-new",
          expires: 3_601_000,
          accountId: "account-new",
        }
      },
    })
    auth.set("openai", {
      type: "oauth",
      methodId: "chatgpt-browser",
      refresh: "refresh-old",
      access: "",
      expires: 0,
      accountId: "account-old",
    })
    const model = resolveModel({ provider: "openai", model: "gpt-5", protocol: "chat" }, auth.configurations())
    const request = LLM.request({ model, prompt: "Hello" })
    const input = {
      request,
      method: "POST" as const,
      url: "https://chatgpt.com/backend-api/codex/responses",
      body: "{}",
      headers: Headers.fromInput({ authorization: "Bearer stale" }),
    }

    const first = Effect.runPromise(model.route.auth.apply(input))
    const second = Effect.runPromise(model.route.auth.apply(input))
    await waitFor(() => refreshes === 1)
    releaseRefresh!()
    const headers = await Promise.all([first, second])

    expect(refreshes).toBe(1)
    expect(model.route.protocol).toBe("openai-responses")
    expect(model.route.endpoint.baseURL).toBe("https://chatgpt.com/backend-api/codex")
    expect(headers).toEqual([
      expect.objectContaining({ authorization: "Bearer access-new", "chatgpt-account-id": "account-new" }),
      expect.objectContaining({ authorization: "Bearer access-new", "chatgpt-account-id": "account-new" }),
    ])
    expect(JSON.parse(readFileSync(path, "utf8")).openai).toMatchObject({
      refresh: "refresh-new",
      access: "access-new",
      accountId: "account-new",
    })
  })

  test("does not overwrite a credential replaced during ChatGPT refresh", async () => {
    const path = authPath(directories)
    let releaseRefresh: (() => void) | undefined
    let markRefreshStarted: (() => void) | undefined
    const refreshReady = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve
    })
    const auth = new LocalProviderAuthStore(path, {
      environment: {},
      refreshOpenAI: async () => {
        markRefreshStarted!()
        await refreshReady
        return {
          type: "oauth",
          methodId: "chatgpt-browser",
          refresh: "refresh-new",
          access: "access-new",
          expires: 10_000,
        }
      },
    })
    auth.set("openai", {
      type: "oauth",
      methodId: "chatgpt-browser",
      refresh: "refresh-old",
      access: "",
      expires: 0,
    })
    const model = resolveModel({ provider: "openai", model: "gpt-5" }, auth.configurations())
    const request = LLM.request({ model, prompt: "Hello" })
    const loading = Effect.runPromise(
      model.route.auth.apply({
        request,
        method: "POST",
        url: "https://chatgpt.com/backend-api/codex/responses",
        body: "{}",
        headers: Headers.empty,
      }),
    )
    await refreshStarted
    auth.set("openai", { type: "api", key: "replacement-key" })
    releaseRefresh!()

    await expect(loading).rejects.toBeDefined()
    expect(JSON.parse(readFileSync(path, "utf8")).openai).toEqual({ type: "api", key: "replacement-key" })
  })

  test("configures native Hena providers and validates endpoint metadata", () => {
    const auth = new LocalProviderAuthStore(authPath(directories), { environment: {} })
    auth.set("openrouter", { type: "api", key: "openrouter-key" })
    auth.set("openai-compatible", {
      type: "api",
      key: "local-key",
      metadata: { baseURL: "http://127.0.0.1:11434/v1", models: "local-model" },
    })
    auth.set("cloudflare-ai-gateway", {
      type: "api",
      key: "gateway-token",
      metadata: { accountId: "account", gatewayId: "gateway" },
    })
    auth.set("cloudflare-workers-ai", {
      type: "api",
      key: "workers-token",
      metadata: { accountId: "account" },
    })

    expect(auth.statuses()).toEqual(
      expect.arrayContaining([
        { provider: "openrouter", configured: true, source: "stored", authentication: "api-key" },
        {
          provider: "openai-compatible",
          configured: true,
          source: "stored",
          authentication: "api-key",
          configuredModels: ["local-model"],
        },
      ]),
    )
    expect(auth.configurations()["openai-compatible"]).toMatchObject({
      apiKey: "local-key",
      baseURL: "http://127.0.0.1:11434/v1",
    })
    expect(auth.configurations()["cloudflare-ai-gateway"]).toMatchObject({
      accountId: "account",
      gatewayId: "gateway",
      gatewayApiKey: "gateway-token",
    })
    expect(auth.configurations()["cloudflare-workers-ai"]).toMatchObject({
      accountId: "account",
      apiKey: "workers-token",
    })
    expect(() => auth.set("azure", { type: "api", key: "azure-key" })).toThrow("resource name or base URL")
    expect(() => auth.set("cloudflare-ai-gateway", { type: "api", key: "gateway-token" })).toThrow(
      "account and gateway IDs or a base URL",
    )
  })
})

const authPath = (directories: Array<string>) => {
  const directory = mkdtempSync(join(tmpdir(), "magi-auth-"))
  directories.push(directory)
  return join(directory, "auth.json")
}

const waitFor = async (predicate: () => boolean) => {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > 1_000) throw new Error("Timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}
