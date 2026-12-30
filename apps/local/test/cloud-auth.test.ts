import { mkdtemp, readFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import {
  CloudOAuthService,
  FileCloudOAuthCredentialStore,
  type CloudOAuthCredential,
  type CloudOAuthCredentialStore,
} from "../src/cloud-auth"

const services: CloudOAuthService[] = []
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()))
})

describe("local cloud OAuth", () => {
  test("stores credentials in a private, origin-keyed file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "magi-cloud-auth-"))
    const store = new FileCloudOAuthCredentialStore(join(directory, "nested", "cloud.json"))
    const credential: CloudOAuthCredential = {
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: 10_000,
      accountLabel: "A",
    }
    await store.set("HTTPS://Cloud.Example:443/", credential)
    expect(store.get("https://cloud.example")).toEqual(credential)
    expect(store.get("https://other.example")).toBeUndefined()
    expect(JSON.parse(await readFile(join(directory, "nested", "cloud.json"), "utf8"))).toEqual({
      "https://cloud.example": credential,
    })
    expect((await stat(join(directory, "nested"))).mode & 0o777).toBe(0o700)
    expect((await stat(join(directory, "nested", "cloud.json"))).mode & 0o777).toBe(0o600)
  })

  test("discovers metadata and builds S256 authorization URL", async () => {
    const calls: string[] = []
    const service = makeService(async (input) => {
      calls.push(String(input))
      return Response.json({
        oauth: {
          authorizationEndpoint: "https://cloud.example/authorize",
          tokenEndpoint: "https://cloud.example/token",
          revocationEndpoint: "https://cloud.example/revoke",
          clientId: "magi-local",
        },
      })
    })
    const authorization = await service.authorize("https://cloud.example:443/")
    const url = new URL(authorization.url)
    expect(url.origin).toBe("https://cloud.example")
    expect(url.searchParams.get("client_id")).toBe("magi-local")
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:4121/api/auth/cloud/oauth/callback")
    expect(calls).toEqual(["https://cloud.example/api/auth/config"])
  })

  test("rejects OAuth endpoints outside the selected cloud origin", async () => {
    const service = makeService(async () =>
      Response.json({
        oauth: {
          authorizationEndpoint: "https://cloud.test/oauth/authorize",
          tokenEndpoint: "http://127.0.0.1:9999/token",
          revocationEndpoint: "https://cloud.test/oauth/revoke",
          clientId: "magi",
        },
      }),
    )
    await expect(service.authorize("https://cloud.test")).rejects.toThrow("metadata is unavailable")
  })

  test("exchanges callback code and persists before connected status", async () => {
    let stored = false
    const store = {
      get: () => undefined,
      set: async () => {
        stored = true
      },
      remove: () => false,
    }
    const service = makeService(
      async (input) =>
        String(input).endsWith("config")
          ? Response.json({
              oauth: {
                authorizationEndpoint: "https://cloud.test/a",
                tokenEndpoint: "https://cloud.test/t",
                revocationEndpoint: "https://cloud.test/r",
                clientId: "client",
              },
            })
          : Response.json({
              access_token: "access",
              refresh_token: "refresh",
              expires_in: 60,
              account_label: "account",
            }),
      store,
    )
    const authorization = await service.authorize("https://cloud.test")
    const authUrl = new URL(authorization.url)
    const callback = new URL("http://127.0.0.1:4121/api/auth/cloud/oauth/callback")
    callback.searchParams.set("state", authUrl.searchParams.get("state")!)
    callback.searchParams.set("code", "code")
    const response = await service.handleCallback(new Request(callback))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'")
    const page = await response.text()
    expect(page).toContain("Magi is now connected to your cloud account.")
    expect(page).toContain('history.replaceState(null,"",location.pathname)')
    expect(page).toContain("window.close()")
    expect(page).not.toContain("code")
    expect(stored).toBe(true)
    expect(service.status("https://cloud.test")).toMatchObject({ status: "connected", accountLabel: "account" })
    expect(JSON.stringify(service.status("https://cloud.test"))).not.toContain("refresh")
  })

  test("rejects wrong state, supports cancellation, and refreshes once", async () => {
    let tokenRequests = 0
    let credential: CloudOAuthCredential | undefined = {
      accessToken: "old",
      refreshToken: "secret-refresh",
      expiresAt: 0,
    }
    const store = {
      get: () => credential,
      set: async (_origin: string, next: CloudOAuthCredential) => {
        credential = next
      },
      remove: () => false,
    }
    const service = makeService(async (input) => {
      if (String(input).endsWith("config"))
        return Response.json({
          oauth: {
            authorizationEndpoint: "https://cloud.test/a",
            tokenEndpoint: "https://cloud.test/t",
            revocationEndpoint: "https://cloud.test/r",
            clientId: "client",
          },
        })
      tokenRequests += 1
      return Response.json({ access_token: "new", expires_in: 60 })
    }, store)
    const pending = await service.authorize("https://cloud.test")
    const wrong = await service.handleCallback(
      new Request("http://127.0.0.1:4121/callback?state=wrong&code=secret-code"),
    )
    expect(wrong.status).toBe(400)
    expect(wrong.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(await wrong.text()).toContain("Magi couldn&#39;t finish connecting to your cloud account.")
    expect(service.status("https://cloud.test")).toEqual({ status: "pending", id: pending.id })
    expect(service.cancel(pending.id)).toBe(true)
    const second = await service.authorize("https://cloud.test")
    expect(service.cancel(second.id)).toBe(true)
    expect(service.status("https://cloud.test")).toEqual({ status: "cancelled" })
    credential = { accessToken: "old", refreshToken: "secret-refresh", expiresAt: 0 }
    const [first, again] = await Promise.all([
      service.accessToken("https://cloud.test"),
      service.accessToken("https://cloud.test"),
    ])
    expect(first).toBe("new")
    expect(again).toBe("new")
    expect(tokenRequests).toBe(1)
    expect(service.status("https://cloud.test")).not.toHaveProperty("refreshToken")
    expect(
      await service
        .handleCallback(new Request("http://127.0.0.1:4121/callback?state=secret-refresh&code=secret-code"))
        .then((response) => response.text()),
    ).not.toContain("secret")
    expect(pending.id).not.toBe(second.id)
  })

  test("revokes the refresh token before removing local credentials", async () => {
    const calls: Array<{ url: string; body: string }> = []
    const store = new MapStore()
    store.set("https://cloud.test", { accessToken: "access", refreshToken: "refresh", expiresAt: 60_000 })
    const service = makeService(async (input, init) => {
      if (String(input).endsWith("config")) {
        return Response.json({
          oauth: {
            authorizationEndpoint: "https://cloud.test/a",
            tokenEndpoint: "https://cloud.test/t",
            revocationEndpoint: "https://cloud.test/r",
            clientId: "magi",
          },
        })
      }
      calls.push({ url: String(input), body: String(init?.body) })
      return new Response(null, { status: 204 })
    }, store)

    await service.remove("https://cloud.test")
    expect(calls).toEqual([{ url: "https://cloud.test/r", body: "token=refresh" }])
    expect(service.status("https://cloud.test")).toEqual({ status: "disconnected" })
  })

  test("reports unconfirmed remote revocation after removing local credentials", async () => {
    const store = new MapStore()
    store.set("https://cloud.test", { accessToken: "access", refreshToken: "refresh", expiresAt: 60_000 })
    const service = makeService(
      async (input) =>
        String(input).endsWith("config")
          ? Response.json({
              oauth: {
                authorizationEndpoint: "https://cloud.test/a",
                tokenEndpoint: "https://cloud.test/t",
                revocationEndpoint: "https://cloud.test/r",
                clientId: "magi",
              },
            })
          : Response.json({ error: "unavailable" }, { status: 503 }),
      store,
    )

    await expect(service.remove("https://cloud.test")).rejects.toThrow("could not be confirmed")
    expect(service.status("https://cloud.test")).toEqual({ status: "disconnected" })
  })

  test("serializes authorization starts and does not commit a cancelled exchange", async () => {
    let releaseDiscovery!: (response: Response) => void
    const discovery = new Promise<Response>((resolve) => (releaseDiscovery = resolve))
    const concurrent = makeService(async () => discovery)
    const first = concurrent.authorize("https://cloud.test")
    await expect(concurrent.authorize("https://cloud.test")).rejects.toThrow("already pending")
    releaseDiscovery(
      Response.json({
        oauth: {
          authorizationEndpoint: "https://cloud.test/a",
          tokenEndpoint: "https://cloud.test/t",
          revocationEndpoint: "https://cloud.test/r",
          clientId: "magi",
        },
      }),
    )
    const pendingAuthorization = await first
    await expect(concurrent.accessToken("https://cloud.test")).rejects.toThrow("changing")
    expect(concurrent.cancel(pendingAuthorization.id)).toBe(true)

    let releaseToken!: (response: Response) => void
    let tokenRequested!: () => void
    const requested = new Promise<void>((resolve) => (tokenRequested = resolve))
    const token = new Promise<Response>((resolve) => (releaseToken = resolve))
    const store = new MapStore()
    const service = makeService(async (input) => {
      if (String(input).endsWith("config")) {
        return Response.json({
          oauth: {
            authorizationEndpoint: "https://cloud.test/a",
            tokenEndpoint: "https://cloud.test/t",
            revocationEndpoint: "https://cloud.test/r",
            clientId: "magi",
          },
        })
      }
      if (String(input).endsWith("/t")) {
        tokenRequested()
        return token
      }
      return new Response(null, { status: 204 })
    }, store)
    const authorization = await service.authorize("https://cloud.test")
    const authorizationUrl = new URL(authorization.url)
    const callback = new URL("http://127.0.0.1:4121/api/auth/cloud/oauth/callback")
    callback.searchParams.set("state", authorizationUrl.searchParams.get("state")!)
    callback.searchParams.set("code", "authorization-code")
    const exchange = service.handleCallback(new Request(callback))
    await requested
    expect(service.cancel(authorization.id)).toBe(true)
    releaseToken(Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 60 }))
    expect((await exchange).status).toBe(400)
    expect(service.status("https://cloud.test")).toEqual({ status: "cancelled" })
    await expect(service.accessToken("https://cloud.test")).rejects.toThrow("not connected")
  })

  test("disconnect invalidates discovery and cannot delete newer credentials", async () => {
    let releaseDiscovery!: (response: Response) => void
    const discovery = new Promise<Response>((resolve) => (releaseDiscovery = resolve))
    const discovering = makeService(async () => discovery)
    const authorization = discovering.authorize("https://cloud.test")
    await discovering.remove("https://cloud.test")
    releaseDiscovery(
      Response.json({
        oauth: {
          authorizationEndpoint: "https://cloud.test/a",
          tokenEndpoint: "https://cloud.test/t",
          revocationEndpoint: "https://cloud.test/r",
          clientId: "magi",
        },
      }),
    )
    await expect(authorization).rejects.toThrow("cancelled")

    let releaseRevocation!: (response: Response) => void
    let revocationRequested!: () => void
    const requested = new Promise<void>((resolve) => (revocationRequested = resolve))
    const revocation = new Promise<Response>((resolve) => (releaseRevocation = resolve))
    const store = new MapStore()
    const oldCredential = { accessToken: "old", refreshToken: "old-refresh", expiresAt: 60_000 }
    const newCredential = { accessToken: "new", refreshToken: "new-refresh", expiresAt: 60_000 }
    store.set("https://cloud.test", oldCredential)
    const service = makeService(async (input) => {
      if (String(input).endsWith("config")) {
        return Response.json({
          oauth: {
            authorizationEndpoint: "https://cloud.test/a",
            tokenEndpoint: "https://cloud.test/t",
            revocationEndpoint: "https://cloud.test/r",
            clientId: "magi",
          },
        })
      }
      revocationRequested()
      return revocation
    }, store)
    const removal = service.remove("https://cloud.test")
    await requested
    store.set("https://cloud.test", newCredential)
    releaseRevocation(new Response(null, { status: 204 }))
    await removal
    expect(await service.accessToken("https://cloud.test")).toBe("new")
  })

  test("a stale invalid refresh response cannot delete newer credentials", async () => {
    let releaseToken!: (response: Response) => void
    let tokenRequested!: () => void
    const requested = new Promise<void>((resolve) => (tokenRequested = resolve))
    const token = new Promise<Response>((resolve) => (releaseToken = resolve))
    const store = new MapStore()
    store.set("https://cloud.test", { accessToken: "old", refreshToken: "old-refresh", expiresAt: 0 })
    const service = makeService(async (input) => {
      if (String(input).endsWith("config")) {
        return Response.json({
          oauth: {
            authorizationEndpoint: "https://cloud.test/a",
            tokenEndpoint: "https://cloud.test/t",
            revocationEndpoint: "https://cloud.test/r",
            clientId: "magi",
          },
        })
      }
      tokenRequested()
      return token
    }, store)
    const refresh = service.accessToken("https://cloud.test")
    await requested
    store.set("https://cloud.test", { accessToken: "new", refreshToken: "new-refresh", expiresAt: 60_000 })
    releaseToken(Response.json({ error: "invalid_grant" }, { status: 400 }))
    await expect(refresh).rejects.toThrow("refresh failed")
    expect(await service.accessToken("https://cloud.test")).toBe("new")
  })

  test("rejects non-loopback plaintext clouds and forgets invalid refresh grants", async () => {
    const service = makeService(async () => new Response(null))
    await expect(service.authorize("http://cloud.test")).rejects.toThrow("HTTPS")

    const store = new MapStore()
    store.set("https://cloud.test", { accessToken: "expired", refreshToken: "refresh", expiresAt: 0 })
    const refresh = makeService(
      async (input) =>
        String(input).endsWith("config")
          ? Response.json({
              oauth: {
                authorizationEndpoint: "https://cloud.test/a",
                tokenEndpoint: "https://cloud.test/t",
                revocationEndpoint: "https://cloud.test/r",
                clientId: "magi",
              },
            })
          : Response.json({ error: "invalid_grant" }, { status: 400 }),
      store,
    )
    await expect(refresh.accessToken("https://cloud.test")).rejects.toThrow("refresh failed")
    expect(refresh.status("https://cloud.test")).toEqual({ status: "disconnected" })
  })
})

function makeService(fetch: typeof globalThis.fetch, store: CloudOAuthCredentialStore = new MapStore()) {
  const service = new CloudOAuthService(store, {
    callbackOrigin: () => "http://127.0.0.1:4121/api/auth/cloud/oauth/callback",
    fetch,
    now: () => 1_000,
  })
  services.push(service)
  return service
}

class MapStore implements CloudOAuthCredentialStore {
  #values = new Map<string, CloudOAuthCredential>()
  get(origin: string) {
    return this.#values.get(new URL(origin).origin)
  }
  set(origin: string, value: CloudOAuthCredential) {
    this.#values.set(new URL(origin).origin, value)
  }
  remove(origin: string, expected?: CloudOAuthCredential) {
    const normalized = new URL(origin).origin
    const current = this.#values.get(normalized)
    if (expected && current?.refreshToken !== expected.refreshToken) return false
    return this.#values.delete(normalized)
  }
}
