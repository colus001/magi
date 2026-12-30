import { createHash, randomBytes } from "node:crypto"
import { describe, expect, onTestFinished, test, vi } from "vitest"
import {
  createCloudSession,
  normalizeCloudOrigin,
  parseMobileCallback,
  type CloudAuthPlatform,
} from "../../mobile/src/cloud-auth"
import {
  CloudRuntimeCapacityError,
  CloudRuntimeManager,
  createCloudApp,
  type CloudSessionAuth,
  type CloudUserRuntime,
} from "../src/cloud-app"
import { CloudAuthError } from "../src/cloud-session"
import { createCloudOAuth } from "../src/cloud-oauth"

const firebase = {
  apiKey: "firebase-api-key",
  authDomain: "magi.example",
  projectId: "magi-project",
  appId: "firebase-app-id",
}
const server = { name: "Test Magi", origin: "https://magi.example" }

const auth = (): CloudSessionAuth => ({
  exchange: async () => Response.json({ account: { uid: "exchanged" } }, { status: 201 }),
  createConnectionGrant: (uid) => `connection-grant-${uid}-1234567890`,
  exchangeConnectionGrant: async (grant, origin) => `token-for-${origin}:${grant}`,
  authenticate: async (request) => {
    const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1]
    if (bearer) return { uid: bearer }
    const owner = request.headers.get("cookie")?.match(/(?:^|;\s*)session=([^;]+)/)?.[1]
    if (!owner) throw new CloudAuthError("auth_session_invalid", "Authentication is required", 401)
    return { uid: owner }
  },
  requireCsrf: (request) => {
    if (request.headers.has("authorization")) return
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return
    const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)csrf=([^;]+)/)?.[1]
    if (!cookie || cookie !== request.headers.get("x-csrf-token"))
      throw new CloudAuthError("auth_csrf_invalid", "CSRF validation failed", 403)
  },
  logout: () => new Response(null, { status: 204 }),
})

describe("cloud app", () => {
  test("keeps health and session exchange public but authenticates account and runtime APIs", async () => {
    const owners: string[] = []
    const runtimes = new CloudRuntimeManager({
      create: async (ownerId) => {
        owners.push(ownerId)
        return runtime(ownerId)
      },
    })
    const app = createCloudApp({
      auth: auth(),
      oauth: createCloudOAuth(),
      runtimes,
      allowedHosts: ["localhost"],
      allowedOrigins: ["https://magi.example"],
      firebase,
      server,
    })

    expect((await app.request("/api/health")).status).toBe(200)
    await expect((await app.request("/api/auth/config")).json()).resolves.toEqual({
      mode: "cloud",
      magi: { protocol: "approval-v1", revisionFormat: "markdown-v1" },
      server: { ...server, mode: "cloud" },
      oauth: {
        clientId: "magi",
        authorizationEndpoint: "https://magi.example/oauth/authorize",
        tokenEndpoint: "https://magi.example/oauth/token",
        revocationEndpoint: "https://magi.example/oauth/revoke",
      },
      firebase,
    })
    expect((await app.request("/api/auth/session", { method: "POST" })).status).toBe(201)
    const connection = await app.request("/api/auth/connect", {
      method: "POST",
      headers: { authorization: "Bearer user-a", "content-type": "application/json" },
      body: JSON.stringify({ returnOrigin: "http://127.0.0.1:3436" }),
    })
    expect(connection.status).toBe(200)
    expect(connection.headers.get("cache-control")).toBe("no-store")
    const connectionGrant = `connection-grant-user-a-1234567890`
    expect(await connection.json()).toEqual({ grant: connectionGrant })
    const exchangedConnection = await app.request("/api/auth/connect/exchange", {
      method: "POST",
      headers: { "content-type": "text/plain", origin: "http://127.0.0.1:3436" },
      body: connectionGrant,
    })
    expect(exchangedConnection.status).toBe(200)
    expect(exchangedConnection.headers.get("cache-control")).toBe("no-store")
    expect(await exchangedConnection.json()).toEqual({
      token: `token-for-http://127.0.0.1:3436:${connectionGrant}`,
    })
    expect(
      (
        await app.request("/api/auth/connect/exchange", {
          method: "POST",
          headers: { "content-type": "text/plain", origin: "http://127.0.0.1:3436" },
          body: "a".repeat(129),
        })
      ).status,
    ).toBe(400)
    const cookieConnection = await app.request("/api/auth/connect", {
      method: "POST",
      headers: {
        cookie: "session=user-b; csrf=token",
        "content-type": "application/json",
        "x-csrf-token": "token",
      },
      body: JSON.stringify({ returnOrigin: "https://magi.example" }),
    })
    expect(cookieConnection.status).toBe(200)
    expect(await cookieConnection.json()).toEqual({ grant: "connection-grant-user-b-1234567890" })
    expect(
      (
        await app.request("/api/auth/connect", {
          method: "POST",
          headers: { cookie: "session=user-b", "content-type": "application/json" },
          body: JSON.stringify({ returnOrigin: "https://magi.example" }),
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request("/api/auth/connect", {
          method: "POST",
          headers: { authorization: "Bearer user-a", "content-type": "application/json" },
          body: JSON.stringify({ returnOrigin: "https://untrusted.example" }),
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request("/api/auth/connect", {
          method: "POST",
          headers: { authorization: "Bearer user-a", "content-type": "application/json" },
          body: JSON.stringify({ returnOrigin: "not-an-origin" }),
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await app.request("/api/auth/connect", {
          method: "POST",
          headers: { authorization: "Bearer user-a", "content-type": "application/json" },
          body: JSON.stringify({ returnOrigin: "http://127.0.0.1:9999" }),
        })
      ).status,
    ).toBe(403)
    const signedOut = await app.request("/api/auth/account")
    expect(signedOut.status).toBe(200)
    expect(await signedOut.json()).toEqual({ account: null })
    expect(owners).toEqual([])

    const log = vi.spyOn(console, "error")
    onTestFinished(() => log.mockRestore())
    const unauthorized = await app.request("/api/conversations")
    expect(unauthorized.status).toBe(401)
    expect(await unauthorized.json()).toEqual({
      error: { code: "auth_session_invalid", message: "Authentication is required" },
    })
    expect(log).not.toHaveBeenCalled()
    expect(owners).toEqual([])

    const account = await app.request("/api/auth/account", { headers: { cookie: "session=user-a" } })
    expect(await account.json()).toEqual({ account: { uid: "user-a" } })
    expect(owners).toEqual([])

    const response = await app.request("/api/conversations", { headers: { cookie: "session=user-a" } })
    expect(await response.json()).toEqual({ ownerId: "user-a", method: "GET" })
    expect(owners).toEqual(["user-a"])
    await runtimes.shutdown()
  })

  test.each([
    { clientId: "magi", redirectUri: "http://127.0.0.1:43123/api/auth/cloud/oauth/callback" },
    { clientId: "magi-mobile", redirectUri: "magi-mobile://oauth/callback" },
  ])(
    "exchanges a $clientId PKCE authorization code for a revocable API bearer token",
    async ({ clientId, redirectUri }) => {
      const runtimes = new CloudRuntimeManager({ create: async (ownerId) => runtime(ownerId) })
      const app = createCloudApp({
        auth: auth(),
        oauth: createCloudOAuth(),
        runtimes,
        allowedHosts: ["localhost"],
        allowedOrigins: [],
        firebase,
        server,
      })
      const verifier = "verifier-value-that-is-long-enough-for-pkce"
      const codeChallenge = createHash("sha256").update(verifier).digest("base64url")
      const state = "state-value-long-enough"
      const authorization = {
        responseType: "code",
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod: "S256",
        state,
      }
      const query = new URLSearchParams({
        response_type: authorization.responseType,
        client_id: authorization.clientId,
        redirect_uri: authorization.redirectUri,
        code_challenge: authorization.codeChallenge,
        code_challenge_method: authorization.codeChallengeMethod,
        state: authorization.state,
      })

      const discovery = await app.request("/.well-known/oauth-authorization-server")
      expect(discovery.status).toBe(200)
      expect(await discovery.json()).toMatchObject({
        issuer: server.origin,
        authorization_endpoint: "https://magi.example/oauth/authorize",
        token_endpoint: "https://magi.example/oauth/token",
      })
      const browser = await app.request(`/oauth/authorize?${query}`)
      expect(browser.status).toBe(302)
      expect(browser.headers.get("location")).toContain("https://magi.example/?magi-oauth=1")

      const consent = await app.request("/oauth/authorize", {
        method: "POST",
        headers: {
          cookie: "session=user-a; csrf=token",
          "content-type": "application/json",
          "x-csrf-token": "token",
        },
        body: JSON.stringify(authorization),
      })
      expect(consent.status).toBe(200)
      const callback = new URL(((await consent.json()) as { redirect: string }).redirect)
      const callbackBase = new URL(callback)
      callbackBase.search = ""
      expect(callbackBase.href).toBe(redirectUri)
      expect(callback.searchParams.get("state")).toBe(state)

      const token = await app.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          code: callback.searchParams.get("code")!,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        }),
      })
      expect(token.status).toBe(200)
      const tokens = (await token.json()) as { access_token: string; refresh_token: string }
      expect(tokens.access_token).toMatch(/^magi_at_/)
      expect(
        await (
          await app.request("/api/conversations", {
            headers: { authorization: `Bearer ${tokens.access_token}` },
          })
        ).json(),
      ).toMatchObject({ ownerId: "user-a" })

      expect(
        (
          await app.request("/oauth/revoke", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: tokens.access_token }),
          })
        ).status,
      ).toBe(204)
      expect(
        (
          await app.request("/api/conversations", {
            headers: { authorization: `Bearer ${tokens.access_token}` },
          })
        ).status,
      ).toBe(401)
      await runtimes.shutdown()
    },
  )

  test("releases OAuth request capacity when an incomplete body times out", async () => {
    const runtimes = new CloudRuntimeManager({ create: async (ownerId) => runtime(ownerId) })
    const app = createCloudApp({
      auth: auth(),
      oauth: createCloudOAuth(),
      runtimes,
      allowedHosts: ["localhost"],
      allowedOrigins: [],
      firebase,
      server,
      maxConcurrentRequests: 1,
      oauthBodyTimeoutMs: 5,
    })
    const request = new Request("http://localhost/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new ReadableStream({ start: () => undefined }),
      duplex: "half",
    } as RequestInit & { duplex: "half" })

    expect((await app.fetch(request)).status).toBe(400)
    expect((await app.request("/api/health")).status).toBe(200)
    await runtimes.shutdown()
  })

  test("derives isolated runtimes from the authenticated session and caches each owner", async () => {
    const created: string[] = []
    const runtimes = new CloudRuntimeManager({
      create: async (ownerId) => {
        created.push(ownerId)
        return runtime(ownerId)
      },
    })
    const app = createCloudApp({
      auth: auth(),
      oauth: createCloudOAuth(),
      runtimes,
      allowedHosts: ["localhost"],
      allowedOrigins: [],
      firebase,
      server,
    })

    for (const ownerId of ["user-a", "user-b", "user-a"]) {
      const response = await app.request("/api/conversations?ownerId=attacker", {
        headers: { cookie: `session=${ownerId}` },
      })
      expect(await response.json()).toMatchObject({ ownerId })
    }
    expect(created).toEqual(["user-a", "user-b"])
    await runtimes.shutdown()
  })

  test("requires CSRF and strips validated cloud boundary headers before dispatch", async () => {
    let calls = 0
    const forwardedCredentials: Array<string | null> = []
    const forwardedOrigins: Array<string | null> = []
    const runtimes = new CloudRuntimeManager({
      create: async (ownerId) => ({
        ...runtime(ownerId),
        fetch: async (request) => {
          calls++
          forwardedCredentials.push(request.headers.get("authorization"), request.headers.get("cookie"))
          forwardedOrigins.push(request.headers.get("origin"))
          return new Response(null, { status: 204 })
        },
      }),
    })
    const app = createCloudApp({
      auth: auth(),
      oauth: createCloudOAuth(),
      runtimes,
      allowedHosts: ["localhost"],
      allowedOrigins: [],
      firebase,
      server,
    })

    const rejected = await app.request("/api/conversations", {
      method: "POST",
      headers: { cookie: "session=user-a" },
    })
    expect(rejected.status).toBe(403)
    expect(calls).toBe(0)
    const accepted = await app.request("/api/conversations", {
      method: "POST",
      headers: { cookie: "session=user-a; csrf=token", "x-csrf-token": "token" },
    })
    expect(accepted.status).toBe(204)
    expect(calls).toBe(1)
    const bearer = await app.request("/api/conversations", {
      method: "POST",
      headers: { authorization: "Bearer user-a", origin: "http://127.0.0.1:4121" },
    })
    expect(bearer.status).toBe(204)
    expect(calls).toBe(2)
    expect(forwardedCredentials).toEqual([null, null, null, null])
    expect(forwardedOrigins).toEqual([null, null])
    await runtimes.shutdown()
  })

  test("bounds concurrent authenticated requests globally and per user", async () => {
    let started!: () => void
    let release!: () => void
    const active = new Promise<void>((resolve) => (started = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const runtimes = new CloudRuntimeManager({
      create: async (ownerId) => ({
        ...runtime(ownerId),
        fetch: async (request) => {
          if (new URL(request.url).pathname.endsWith("/slow")) {
            started()
            await blocked
          }
          return Response.json({ ownerId })
        },
      }),
    })
    const app = createCloudApp({
      auth: auth(),
      oauth: createCloudOAuth(),
      runtimes,
      allowedHosts: ["localhost"],
      allowedOrigins: [],
      firebase,
      server,
      maxConcurrentRequests: 2,
      maxConcurrentRequestsPerUser: 1,
    })

    const first = app.request("/api/slow", { headers: { cookie: "session=user-a" } })
    await active
    const sameOwner = await app.request("/api/other", { headers: { cookie: "session=user-a" } })
    expect(sameOwner.status).toBe(429)
    expect(await sameOwner.json()).toMatchObject({ error: { code: "cloud_request_limit" } })
    expect((await app.request("/api/other", { headers: { cookie: "session=user-b" } })).status).toBe(200)
    release()
    expect((await first).status).toBe(200)
    expect((await app.request("/api/other", { headers: { cookie: "session=user-a" } })).status).toBe(200)
    await runtimes.shutdown()
  })

  test("holds request capacity until an SSE response closes", async () => {
    const runtimes = new CloudRuntimeManager({
      create: async (ownerId) => ({
        ...runtime(ownerId),
        fetch: async () =>
          new Response(new ReadableStream({ start: () => undefined }), {
            headers: { "content-type": "text/event-stream" },
          }),
      }),
    })
    const app = createCloudApp({
      auth: auth(),
      oauth: createCloudOAuth(),
      runtimes,
      allowedHosts: ["localhost"],
      allowedOrigins: [],
      firebase,
      server,
      maxConcurrentRequests: 1,
      maxConcurrentRequestsPerUser: 1,
    })

    const stream = await app.request("/api/conversations/events", { headers: { cookie: "session=user-a" } })
    expect(stream.status).toBe(200)
    expect((await app.request("/api/other", { headers: { cookie: "session=user-a" } })).status).toBe(429)
    await stream.body?.cancel()
    const next = await app.request("/api/conversations/events", { headers: { cookie: "session=user-a" } })
    expect(next.status).toBe(200)
    await next.body?.cancel()
    await runtimes.shutdown()
  })

  test("applies global request capacity before authentication work", async () => {
    let entered!: () => void
    let release!: () => void
    const authenticating = new Promise<void>((resolve) => (entered = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const base = auth()
    let exchanges = 0
    const runtimes = new CloudRuntimeManager({ create: async (ownerId) => runtime(ownerId) })
    const app = createCloudApp({
      auth: {
        ...base,
        authenticate: async (request) => {
          entered()
          await blocked
          return base.authenticate(request)
        },
        exchange: async (request) => {
          exchanges++
          return base.exchange(request)
        },
      },
      oauth: createCloudOAuth(),
      runtimes,
      allowedHosts: ["localhost"],
      allowedOrigins: [],
      firebase,
      server,
      maxConcurrentRequests: 1,
    })

    const account = app.request("/api/auth/account", { headers: { cookie: "session=user-a" } })
    await authenticating
    const rejected = await app.request("/api/auth/session", { method: "POST" })
    expect(rejected.status).toBe(429)
    expect(exchanges).toBe(0)
    release()
    expect((await account).status).toBe(200)
    await runtimes.shutdown()
  })

  test("rejects foreign origins before authentication and permits credentialed preflight", async () => {
    let authenticated = 0
    const base = auth()
    const app = createCloudApp({
      auth: { ...base, authenticate: async (request) => (authenticated++, base.authenticate(request)) },
      oauth: createCloudOAuth(),
      runtimes: new CloudRuntimeManager({ create: async (ownerId) => runtime(ownerId) }),
      allowedHosts: ["localhost"],
      allowedOrigins: ["https://magi.example"],
      firebase,
      server,
    })
    const rejected = await app.request("/api/conversations", {
      headers: { origin: "https://foreign.example", cookie: "session=user-a" },
    })
    expect(rejected.status).toBe(403)
    expect(authenticated).toBe(0)
    const discovery = await app.request("/api/auth/config", {
      headers: { origin: "https://unlisted-app.example" },
    })
    expect(discovery.status).toBe(200)
    expect(discovery.headers.get("access-control-allow-origin")).toBe("https://unlisted-app.example")
    const preflight = await app.request("/api/conversations", {
      method: "OPTIONS",
      headers: {
        origin: "https://magi.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,x-csrf-token",
      },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true")
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization")
    expect(authenticated).toBe(0)

    const bearerPreflight = await app.request("/api/conversations", {
      method: "OPTIONS",
      headers: {
        origin: "https://unlisted-app.example",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    })
    expect(bearerPreflight.status).toBe(204)
    expect(bearerPreflight.headers.get("access-control-allow-origin")).toBe("https://unlisted-app.example")

    const bearer = await app.request("/api/conversations", {
      headers: { origin: "https://unlisted-app.example", authorization: "Bearer user-a" },
    })
    expect(bearer.status).toBe(200)
    expect(bearer.headers.get("access-control-allow-origin")).toBe("https://unlisted-app.example")
  })
})

describe("cloud runtime manager", () => {
  test("deduplicates creation, closes runtimes, and never evicts a busy runtime", async () => {
    const created: string[] = []
    const closed: string[] = []
    let busy = true
    const manager = new CloudRuntimeManager({
      maxRuntimes: 1,
      create: async (ownerId) => {
        created.push(ownerId)
        return { ...runtime(ownerId), isBusy: () => busy, close: async () => void closed.push(ownerId) }
      },
    })

    const [first, second] = await Promise.all([
      manager.withRuntime("user-a", (value) => value.fetch(new Request("http://localhost"))),
      manager.withRuntime("user-a", (value) => value.fetch(new Request("http://localhost"))),
    ])
    expect(await first.json()).toMatchObject({ ownerId: "user-a" })
    expect(await second.json()).toMatchObject({ ownerId: "user-a" })
    expect(created).toEqual(["user-a"])
    await expect(manager.withRuntime("user-b", () => undefined)).rejects.toBeInstanceOf(CloudRuntimeCapacityError)

    busy = false
    await manager.withRuntime("user-b", () => undefined)
    expect(created).toEqual(["user-a", "user-b"])
    expect(closed).toEqual(["user-a"])
    await manager.shutdown()
    expect(closed).toEqual(["user-a", "user-b"])
    await expect(manager.withRuntime("user-c", () => undefined)).rejects.toBeInstanceOf(CloudRuntimeCapacityError)
  })

  test("stops new work and lets an active request drain before closing its runtime", async () => {
    let markStarted!: () => void
    let release!: () => void
    let closed = false
    const started = new Promise<void>((resolve) => (markStarted = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const manager = new CloudRuntimeManager({
      shutdownMs: 100,
      create: async (ownerId) => ({
        ...runtime(ownerId),
        close: async () => void (closed = true),
      }),
    })
    const request = manager.withRuntime("user-a", async () => {
      markStarted()
      await blocked
    })
    await started
    const shutdown = manager.shutdown()
    await Promise.resolve()
    expect(closed).toBe(false)
    await expect(manager.withRuntime("user-b", () => undefined)).rejects.toBeInstanceOf(CloudRuntimeCapacityError)
    release()
    await Promise.all([request, shutdown])
    expect(closed).toBe(true)
  })
})

describe("native mobile OAuth client against Cloud", () => {
  const fixture = () => {
    const oauth = createCloudOAuth()
    const runtimes = new CloudRuntimeManager({ create: async (ownerId) => runtime(ownerId) })
    onTestFinished(() => runtimes.shutdown())
    const app = createCloudApp({
      auth: auth(),
      oauth,
      runtimes,
      allowedHosts: ["magi.example"],
      allowedOrigins: [],
      firebase,
      server,
    })
    const saved = new Map<string, string>()
    const grants: string[] = []
    let time = Date.now()
    let owner = "user-a"
    const platform: CloudAuthPlatform = {
      storage: {
        get: async (key) => saved.get(key) ?? null,
        set: async (key, value) => {
          saved.set(key, value)
        },
        remove: async (key) => {
          saved.delete(key)
        },
      },
      randomToken: () => randomBytes(32).toString("hex"),
      sha256: async (value) => createHash("sha256").update(value).digest("base64url"),
      now: () => time,
      fetch: async (url, init) => {
        expect(new URL(url).origin).toBe(server.origin)
        expect(init.credentials).toBe("omit")
        expect(init.redirect).toBe("error")
        if (new URL(url).pathname === "/oauth/token") grants.push(new URLSearchParams(init.body).get("grant_type")!)
        return app.fetch(new Request(url, init))
      },
      openBrowser: async (url, callback) => {
        expect(callback).toBe("magi-mobile://oauth/callback")
        const navigation = await app.fetch(new Request(url))
        expect(navigation.status).toBe(302)
        const approval = new URL(navigation.headers.get("location")!).searchParams
        const response = await app.fetch(
          new Request(`${server.origin}/oauth/authorize`, {
            method: "POST",
            headers: {
              cookie: `session=${owner}; csrf=token`,
              "x-csrf-token": "token",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              responseType: approval.get("response_type"),
              clientId: approval.get("client_id"),
              redirectUri: approval.get("redirect_uri"),
              state: approval.get("state"),
              codeChallenge: approval.get("code_challenge"),
              codeChallengeMethod: approval.get("code_challenge_method"),
            }),
          }),
        )
        expect(response.status).toBe(200)
        return ((await response.json()) as { redirect: string }).redirect
      },
    }
    return {
      oauth,
      app,
      saved,
      grants,
      platform,
      setOwner: (value: string) => {
        owner = value
      },
      advance: () => {
        time += 600_000
      },
    }
  }

  test("uses common OAuth configuration without platform fields, restores, and revokes without storing access credentials", async () => {
    const { platform, saved, app, advance, grants } = fixture()
    const configuration = (await (await app.fetch(new Request(`${server.origin}/api/auth/config`))).json()) as {
      oauth: Record<string, unknown>
    }
    expect(configuration.oauth).not.toHaveProperty("mobile")
    expect(configuration.oauth).not.toHaveProperty("desktop")
    const session = createCloudSession(server.origin, platform)
    expect(await session.signIn()).toEqual({ origin: server.origin, label: undefined })
    const token = await session.getAccessToken()
    expect(token).toMatch(/^magi_at_/)
    expect([...saved.values()].join("")).not.toContain(token)
    const accountResponse = await app.fetch(
      new Request(`${server.origin}/api/auth/account`, { headers: { authorization: `Bearer ${token}` } }),
    )
    expect(await accountResponse.json()).toEqual({ account: { uid: "user-a" } })
    const restored = createCloudSession(server.origin, platform)
    expect(await restored.restore()).toMatchObject({ origin: server.origin })
    advance()
    const concurrent = await Promise.all([
      restored.getAccessToken(),
      restored.getAccessToken(),
      restored.getAccessToken(),
    ])
    expect(new Set(concurrent).size).toBe(1)
    expect(grants).toEqual(["authorization_code", "refresh_token", "refresh_token"])
    await restored.signOut()
    expect(saved.size).toBe(0)
    const revoked = await app.fetch(
      new Request(`${server.origin}/api/auth/account`, { headers: { authorization: `Bearer ${concurrent[0]}` } }),
    )
    expect(revoked.status).toBe(401)
    expect(await restored.getAccessToken()).toBeUndefined()
  })

  test("does not replay an ambiguously completed refresh, even after process restoration", async () => {
    const { platform, advance, grants } = fixture()
    let loseResponse = true
    const interrupted = {
      ...platform,
      fetch: async (...args: Parameters<CloudAuthPlatform["fetch"]>) => {
        const response = await platform.fetch(...args)
        if (new URLSearchParams(args[1].body).get("grant_type") === "refresh_token" && loseResponse) {
          loseResponse = false
          throw new TypeError("Connection interrupted after settlement")
        }
        return response
      },
    }
    const session = createCloudSession(server.origin, interrupted)
    await session.signIn()
    advance()
    await expect(session.getAccessToken()).rejects.toMatchObject({ code: "request_failed" })
    await expect(session.getAccessToken()).rejects.toMatchObject({ code: "reconnect_required" })
    const restored = createCloudSession(server.origin, interrupted)
    await expect(restored.restore()).rejects.toMatchObject({ code: "reconnect_required" })
    expect(grants).toEqual(["authorization_code", "refresh_token"])
    await restored.signIn()
    expect(await restored.getAccessToken()).toMatch(/^magi_at_/)
  })

  test("cancelled and forged browser returns do not exchange a code", async () => {
    const { platform, grants, saved } = fixture()
    expect(
      await createCloudSession(server.origin, { ...platform, openBrowser: async () => undefined }).signIn(),
    ).toBeUndefined()
    const forged = createCloudSession(server.origin, {
      ...platform,
      openBrowser: async () => `magi-mobile://oauth/callback?code=${"a".repeat(32)}&state=foreign-state`,
    })
    await expect(forged.signIn()).rejects.toMatchObject({ code: "invalid_callback" })
    expect(grants).toEqual([])
    expect(saved.size).toBe(0)
  })

  test("reconnecting a different account revokes the previous account's token family", async () => {
    const { platform, oauth, app, setOwner } = fixture()
    const session = createCloudSession(server.origin, platform)
    await session.signIn()
    const oldToken = await session.getAccessToken()
    setOwner("user-b")
    await session.signIn()
    const newToken = await session.getAccessToken()
    const response = await app.fetch(
      new Request(`${server.origin}/api/auth/account`, { headers: { authorization: `Bearer ${newToken}` } }),
    )
    expect(await response.json()).toEqual({ account: { uid: "user-b" } })
    await expect(oauth.authenticateAccessToken(oldToken!)).rejects.toMatchObject({ code: "invalid_token" })
  })

  test.each(["authorizationEndpoint", "tokenEndpoint", "revocationEndpoint"])(
    "rejects a foreign %s and isolates credentials by origin",
    async (endpoint) => {
      const { platform, grants } = fixture()
      await createCloudSession(server.origin, platform).signIn()
      const other = createCloudSession("https://second.example", platform)
      expect(await other.restore()).toBeUndefined()
      const malicious = createCloudSession(server.origin, {
        ...platform,
        fetch: async (url, init) => {
          const response = await platform.fetch(url, init)
          if (url.endsWith("/api/auth/config")) {
            const body = (await response.json()) as { oauth: Record<string, unknown> }
            body.oauth[endpoint] = "https://second.example/oauth/foreign"
            return Response.json(body)
          }
          return response
        },
      })
      await expect(malicious.signIn()).rejects.toMatchObject({ code: "invalid_configuration" })
      expect(grants).toEqual(["authorization_code"])
    },
  )

  test("retains the refresh credential until remote sign-out succeeds", async () => {
    const { platform, saved } = fixture()
    let offline = false
    const session = createCloudSession(server.origin, {
      ...platform,
      fetch: async (url, init) => {
        if (offline && url.endsWith("/oauth/revoke")) throw new TypeError("Offline")
        return platform.fetch(url, init)
      },
    })
    await session.signIn()
    offline = true
    await expect(session.signOut()).rejects.toMatchObject({ code: "request_failed" })
    expect(saved.size).toBe(1)
    offline = false
    await session.signOut()
    expect(saved.size).toBe(0)
  })

  test("revokes issued credentials if secure persistence fails", async () => {
    const { platform, oauth, saved } = fixture()
    let issuedAccess: string | undefined
    const session = createCloudSession(server.origin, {
      ...platform,
      storage: {
        ...platform.storage,
        set: async () => {
          throw new Error("Keychain unavailable")
        },
      },
      fetch: async (url, init) => {
        const response = await platform.fetch(url, init)
        if (!url.endsWith("/oauth/token")) return response
        const body = (await response.json()) as { access_token: string }
        issuedAccess = body.access_token
        return Response.json(body)
      },
    })
    await expect(session.signIn()).rejects.toMatchObject({ code: "request_failed" })
    expect(saved.size).toBe(0)
    await expect(oauth.authenticateAccessToken(issuedAccess!)).rejects.toMatchObject({ code: "invalid_token" })
    expect(await session.getAccessToken()).toBeUndefined()
  })

  test("serializes logout behind an in-flight refresh so no late response restores the session", async () => {
    const { platform, advance, saved } = fixture()
    const session = createCloudSession(server.origin, platform)
    await session.signIn()
    advance()
    const refreshing = session.getAccessToken()
    const signingOut = session.signOut()
    await Promise.all([refreshing, signingOut])
    expect(await session.getAccessToken()).toBeUndefined()
    expect(saved.size).toBe(0)
  })

  test("accepts only HTTPS origins and exact single-use callback parameters", () => {
    for (const value of [
      "http://localhost:4124",
      "https://user:pass@magi.example",
      "https://magi.example/path",
      "https://magi.example?query",
      "https://magi.example#hash",
    ]) {
      expect(() => normalizeCloudOrigin(value)).toThrow()
    }
    const state = "s".repeat(64)
    const code = "c".repeat(32)
    expect(parseMobileCallback(`magi-mobile://oauth/callback?state=${state}&code=${code}`, state)).toBe(code)
    for (const value of [
      "not a URL",
      `other://oauth/callback?state=${state}&code=${code}`,
      `magi-mobile://evil/callback?state=${state}&code=${code}`,
      `magi-mobile://oauth/callback?state=${state}&code=${code}&code=${code}`,
      `magi-mobile://oauth/callback?state=${state}&code=${code}&next=elsewhere`,
    ])
      expect(() => parseMobileCallback(value, state)).toThrow()
  })
})

const runtime = (ownerId: string): CloudUserRuntime => ({
  fetch: async (request) => Response.json({ ownerId, method: request.method }),
  close: async () => undefined,
})
