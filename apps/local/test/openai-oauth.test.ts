import { afterEach, describe, expect, test } from "vitest"
import { oauthCallbackPage } from "@magi/api"
import {
  OpenAIOAuthService,
  buildAuthorizeUrl,
  extractAccountId,
  extractAccountIdFromClaims,
  generatePKCE,
  openAIAuthMethods,
  parseJwtClaims,
  refreshOpenAICredential,
} from "@magi/api"

const services: Array<OpenAIOAuthService> = []

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()))
})

describe("OpenAI OAuth", () => {
  test("distinguishes refresh network outages from rejected credentials and recovers on explicit retry", async () => {
    const credential = {
      type: "oauth" as const,
      methodId: "chatgpt-browser" as const,
      refresh: "fixture-refresh",
      access: "fixture-access",
      expires: 0,
    }
    for (const failure of [new TypeError("fixture private detail"), new DOMException("timeout", "TimeoutError")]) {
      await expect(
        refreshOpenAICredential(credential, {
          fetch: async () => {
            throw failure
          },
        }),
      ).rejects.toMatchObject({ reason: { _tag: "Transport" } })
    }
    await expect(
      refreshOpenAICredential(credential, { fetch: async () => new Response(null, { status: 503 }) }),
    ).rejects.toMatchObject({ reason: { _tag: "Transport" } })
    await expect(
      refreshOpenAICredential(credential, { fetch: async () => new Response(null, { status: 401 }) }),
    ).rejects.toMatchObject({ reason: { _tag: "Authentication" } })
    const recovered = await refreshOpenAICredential(credential, {
      fetch: async () =>
        Response.json({ access_token: "fixture-new-access", refresh_token: "fixture-new-refresh", expires_in: 60 }),
    })
    expect(recovered.access).toBe("fixture-new-access")
    expect(credential.refresh).toBe("fixture-refresh")
  })
  test("exposes Hena's three OpenAI login methods", () => {
    expect(openAIAuthMethods).toEqual([
      { id: "chatgpt-browser", type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
      { id: "chatgpt-headless", type: "oauth", label: "ChatGPT Pro/Plus (headless)" },
      { id: "api-key", type: "api", label: "API key" },
    ])
  })

  test("restricts authorization to the configured login methods", async () => {
    const methods = openAIAuthMethods.filter((method) => method.id !== "chatgpt-browser")
    const service = new OpenAIOAuthService({ set: () => undefined }, { methods })
    services.push(service)

    expect(service.methods()).toEqual([
      { id: "chatgpt-headless", type: "oauth", label: "ChatGPT Pro/Plus (headless)" },
      { id: "api-key", type: "api", label: "API key" },
    ])
    await expect(service.authorize("chatgpt-browser")).rejects.toThrow("unavailable")
  })

  test("generates PKCE and the registered OpenAI authorization parameters", async () => {
    const pkce = await generatePKCE()
    const url = new URL(buildAuthorizeUrl("http://localhost:1455/auth/callback", pkce, "state", "https://issuer.test"))

    expect(pkce.verifier).toHaveLength(43)
    expect(pkce.challenge).not.toBe(pkce.verifier)
    expect(url.origin).toBe("https://issuer.test")
    expect(url.searchParams.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann")
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.searchParams.get("originator")).toBe("opencode")
    expect(url.searchParams.get("state")).toBe("state")
  })

  test("parses account IDs using the Hena claim priority", () => {
    const claims = {
      chatgpt_account_id: "root",
      organizations: [{ id: "organization" }],
      "https://api.openai.com/auth": { chatgpt_account_id: "nested" },
    }
    const idToken = jwt(claims)
    const accessToken = jwt({ chatgpt_account_id: "access" })

    expect(parseJwtClaims(idToken)).toEqual(claims)
    expect(parseJwtClaims("invalid")).toBeUndefined()
    expect(extractAccountIdFromClaims(claims)).toBe("root")
    expect(extractAccountId({ id_token: idToken, access_token: accessToken, refresh_token: "refresh" })).toBe("root")
    expect(extractAccountId({ id_token: "", access_token: accessToken, refresh_token: "refresh" })).toBe("access")
  })

  test("escapes provider errors in the callback page", () => {
    const error = `</pre><script>alert("xss" & 'more')</script>`
    const html = oauthCallbackPage.error(error)

    expect(html).toContain("&lt;/pre&gt;&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;more&#39;)&lt;/script&gt;")
    expect(html).not.toContain(error)
  })

  test("completes browser login through a scoped loopback callback", async () => {
    const credentials: Array<unknown> = []
    const service = new OpenAIOAuthService(
      {
        set: (_provider, credential) => {
          credentials.push(credential)
        },
      },
      {
        callbackPort: 0,
        issuer: "https://issuer.test",
        now: () => 1_000,
        fetch: (async (input, init) => {
          expect(String(input)).toBe("https://issuer.test/oauth/token")
          expect(String(init?.body)).toContain("code=authorization-code")
          return Response.json(tokens("browser-account"))
        }) as typeof fetch,
      },
    )
    services.push(service)

    const authorization = await service.authorize("chatgpt-browser")
    const authorizeUrl = new URL(authorization.url)
    const callbackUrl = new URL(authorizeUrl.searchParams.get("redirect_uri")!)
    callbackUrl.searchParams.set("code", "authorization-code")
    callbackUrl.searchParams.set("state", authorizeUrl.searchParams.get("state")!)
    const callback = await fetch(callbackUrl)

    expect(callback.status).toBe(200)
    expect(await callback.text()).toContain("Magi is now connected to ChatGPT")
    await waitFor(() => service.status(authorization.id)?.status === "complete")
    expect(credentials).toEqual([
      {
        type: "oauth",
        methodId: "chatgpt-browser",
        refresh: "refresh-new",
        access: "access-new",
        expires: 3_601_000,
        accountId: "browser-account",
      },
    ])
  })

  test("rejects an invalid browser callback state without exchanging tokens", async () => {
    let requests = 0
    const service = new OpenAIOAuthService(
      { set: () => undefined },
      {
        callbackPort: 0,
        issuer: "https://issuer.test",
        fetch: (async () => {
          requests += 1
          return Response.json(tokens("unused"))
        }) as typeof fetch,
      },
    )
    services.push(service)

    const authorization = await service.authorize("chatgpt-browser")
    const callbackUrl = new URL(new URL(authorization.url).searchParams.get("redirect_uri")!)
    callbackUrl.searchParams.set("code", "authorization-code")
    callbackUrl.searchParams.set("state", "wrong")
    const callback = await fetch(callbackUrl)

    expect(callback.status).toBe(400)
    await callback.text()
    await waitFor(() => service.status(authorization.id)?.status === "error")
    expect(service.status(authorization.id)).toEqual({ status: "error", error: "Invalid OAuth state" })
    expect(requests).toBe(0)
  })

  test("polls headless login through authorization-code exchange", async () => {
    const credentials: Array<unknown> = []
    let polls = 0
    const service = new OpenAIOAuthService(
      {
        set: (_provider, credential) => {
          credentials.push(credential)
        },
      },
      {
        issuer: "https://issuer.test",
        now: () => 2_000,
        sleep: async () => undefined,
        fetch: (async (input, init) => {
          const url = String(input)
          if (url.endsWith("/deviceauth/usercode"))
            return Response.json({ device_auth_id: "device", user_code: "ABCD-EFGH", interval: "1" })
          if (url.endsWith("/deviceauth/token")) {
            polls += 1
            expect(String(init?.body)).toContain('"device_auth_id":"device"')
            if (polls === 1) return new Response(null, { status: 403 })
            return Response.json({ authorization_code: "device-code", code_verifier: "device-verifier" })
          }
          expect(String(init?.body)).toContain("redirect_uri=https%3A%2F%2Fissuer.test%2Fdeviceauth%2Fcallback")
          return Response.json(tokens("headless-account"))
        }) as typeof fetch,
      },
    )
    services.push(service)

    const authorization = await service.authorize("chatgpt-headless")

    expect(authorization).toMatchObject({
      url: "https://issuer.test/codex/device",
      instructions: "Enter code: ABCD-EFGH",
    })
    await waitFor(() => service.status(authorization.id)?.status === "complete")
    expect(polls).toBe(2)
    expect(credentials).toEqual([
      expect.objectContaining({ methodId: "chatgpt-headless", accountId: "headless-account" }),
    ])
  })

  test("reports completion only after asynchronous credential storage finishes", async () => {
    let finishStorage: (() => void) | undefined
    const storageFinished = new Promise<void>((resolve) => {
      finishStorage = resolve
    })
    const service = new OpenAIOAuthService(
      { set: async () => storageFinished },
      {
        issuer: "https://issuer.test",
        timeoutMs: 1,
        fetch: (async (input) => {
          const url = String(input)
          if (url.endsWith("/deviceauth/usercode"))
            return Response.json({ device_auth_id: "device", user_code: "ABCD-EFGH", interval: "1" })
          if (url.endsWith("/deviceauth/token"))
            return Response.json({ authorization_code: "device-code", code_verifier: "device-verifier" })
          return Response.json(tokens("cloud-account"))
        }) as typeof fetch,
      },
    )
    services.push(service)

    const authorization = await service.authorize("chatgpt-headless")
    await waitFor(() => service.isActive())
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(service.status(authorization.id)).toEqual({ status: "pending" })

    finishStorage?.()
    await waitFor(() => service.status(authorization.id)?.status === "complete")
    expect(service.isActive()).toBe(false)
  })

  test("refreshes tokens and preserves the prior account ID when OpenAI omits it", async () => {
    const refreshed = await refreshOpenAICredential(
      {
        type: "oauth",
        methodId: "chatgpt-browser",
        refresh: "refresh-old",
        access: "access-old",
        expires: 0,
        accountId: "account-old",
      },
      {
        issuer: "https://issuer.test",
        now: () => 5_000,
        fetch: (async (input, init) => {
          expect(String(input)).toBe("https://issuer.test/oauth/token")
          expect(String(init?.body)).toContain("grant_type=refresh_token")
          expect(String(init?.body)).toContain("refresh_token=refresh-old")
          return Response.json({ access_token: "access-new", refresh_token: "refresh-new", expires_in: 60 })
        }) as typeof fetch,
      },
    )

    expect(refreshed).toEqual({
      type: "oauth",
      methodId: "chatgpt-browser",
      refresh: "refresh-new",
      access: "access-new",
      expires: 65_000,
      accountId: "account-old",
    })
  })
})

const jwt = (payload: object) =>
  `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`

const tokens = (accountId: string) => ({
  id_token: jwt({ chatgpt_account_id: accountId }),
  access_token: "access-new",
  refresh_token: "refresh-new",
  expires_in: 3_600,
})

const waitFor = async (predicate: () => boolean) => {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > 1_000) throw new Error("Timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}
