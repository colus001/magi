import { describe, expect, test } from "vitest"
import { createHash } from "node:crypto"
import { createProviderManagement } from "../src/provider-management"
import { createCloudApp, CloudRuntimeManager } from "../src/cloud-app"
import { createCloudOAuth } from "../src/cloud-oauth"
import { createCloudSessionAuth } from "../src/cloud-session"

const origin = "https://magi.example"
const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ")

describe("provider management sessions", () => {
  test("tickets are single-use, origin-bound and expire; sessions expire and require CSRF", () => {
    let now = 1000
    const management = createProviderManagement({ now: () => now })
    const ticket = management.issue({ uid: "owner-a" }, origin)
    const response = management.exchange(ticket, origin)
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/connect/providers")
    expect(response.headers.get("location")).not.toContain(ticket)
    expect(response.headers.getSetCookie()[0]).toContain("HttpOnly")
    expect(response.headers.getSetCookie()[0]).toContain("Path=/api/provider-management")
    expect(response.headers.getSetCookie()[0]).toContain("Secure")
    const second = management.exchange(management.issue({ uid: "owner-b" }, origin), origin, "ko")
    expect(second.headers.get("location")).toBe("/connect/providers?ui_locales=ko")
    expect(
      management.authenticate(
        new Request(`${origin}/api/provider-management/providers`, {
          headers: { cookie: cookies(second) },
        }),
      ),
    ).toEqual({ uid: "owner-b" })
    expect(() => management.exchange(ticket, origin)).toThrow()
    const cookie = cookies(response)
    const headers = { cookie }
    expect(management.authenticate(new Request(`${origin}/api/provider-management/providers`, { headers }))).toEqual({
      uid: "owner-a",
    })
    expect(() =>
      management.authenticate(new Request(`${origin}/api/provider-management/auth/openai`, { method: "PUT", headers })),
    ).toThrow()
    const csrf = cookie.match(/magi_management_csrf=([^;]+)/)![1]!
    expect(
      management.authenticate(
        new Request(`${origin}/api/provider-management/auth/openai`, {
          method: "PUT",
          headers: { cookie, "x-csrf-token": csrf },
        }),
      ),
    ).toEqual({ uid: "owner-a" })
    expect(() =>
      management.authenticate(new Request("https://other.example/api/provider-management/providers", { headers })),
    ).toThrow()
    const wrongOrigin = management.issue({ uid: "owner-b" }, origin)
    expect(() => management.exchange(wrongOrigin, "https://other.example")).toThrow()
    expect(() => management.exchange(wrongOrigin, origin)).toThrow()
    const expired = management.issue({ uid: "owner-b" }, origin)
    now += 60_001
    expect(() => management.exchange(expired, origin)).toThrow()
    now += 10 * 60_000
    expect(() =>
      management.authenticate(new Request(`${origin}/api/provider-management/providers`, { headers })),
    ).toThrow()
  })

  test("native handoff dispatches only setup APIs under the ticket owner and rejects cross-site exchange", async () => {
    const oauth = createCloudOAuth()
    const verifier = "v".repeat(43)
    const authorization = await oauth.createAuthorizationCode({
      account: { uid: "owner-a" },
      clientId: "magi-mobile",
      redirectUri: "magi-mobile://oauth/callback",
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    })
    const tokens = await oauth.exchangeCode({
      clientId: "magi-mobile",
      code: authorization.code,
      redirectUri: "magi-mobile://oauth/callback",
      codeVerifier: verifier,
    })
    const auth = createCloudSessionAuth({
      verifier: {
        verifyIdToken: async () => {
          throw new Error()
        },
        createCustomToken: async () => "unused",
        createSessionCookie: async () => "unused",
        verifySessionCookie: async () => {
          throw new Error()
        },
      },
    })
    const dispatched: {
      owner: string
      path: string
      auth: string | null
      cookie: string | null
      origin: string | null
    }[] = []
    const runtimes = new CloudRuntimeManager({
      create: async (owner) => ({
        fetch: (request) => {
          dispatched.push({
            owner,
            path: new URL(request.url).pathname,
            auth: request.headers.get("authorization"),
            cookie: request.headers.get("cookie"),
            origin: request.headers.get("origin"),
          })
          return Response.json({ configured: true })
        },
        close: () => {},
      }),
    })
    const app = createCloudApp({
      auth,
      oauth,
      runtimes,
      server: { origin, name: "Test" },
      allowedHosts: ["magi.example"],
      allowedOrigins: [],
      firebase: { apiKey: "fixture", appId: "fixture", authDomain: "magi.example", projectId: "fixture" },
    })
    const issue = () =>
      app.request(`${origin}/api/provider-management`, {
        method: "POST",
        headers: { authorization: `Bearer ${tokens.accessToken}` },
      })
    const issued = await issue()
    expect(issued.headers.get("cache-control")).toBe("no-store")
    const launch = (await issued.json()) as { url: string; ticket: string }
    expect(launch.url).toBe(`${origin}/api/provider-management/session`)
    expect(launch.url).not.toContain(launch.ticket)
    const proxied = await app.request("http://magi.example/api/provider-management", {
      method: "POST",
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    })
    expect(((await proxied.json()) as { url: string }).url).toBe(`${origin}/api/provider-management/session`)
    const exchange = (ticket: string, from = origin) =>
      app.request(launch.url, {
        method: "POST",
        headers: { origin: from, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ticket }).toString(),
      })
    expect((await exchange(launch.ticket, "https://evil.example")).status).toBe(403)
    const session = await exchange(launch.ticket)
    expect(session.status).toBe(303)
    expect((await exchange(launch.ticket)).status).toBe(401)
    const cookie = cookies(session)
    const csrf = cookie.match(/magi_management_csrf=([^;]+)/)![1]!
    const headers = { cookie, origin, "x-csrf-token": csrf }
    expect(
      (
        await app.request(`${origin}/api/provider-management/auth/opencode-go`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ type: "api", key: "fixture-provider-key" }),
        })
      ).status,
    ).toBe(200)
    expect(dispatched).toEqual([
      { owner: "owner-a", path: "/api/auth/opencode-go", auth: null, cookie: null, origin: null },
    ])
    for (const path of ["conversations", "auth/session", "auth/cloud/oauth", "attachments", "chat/settings"])
      expect((await app.request(`${origin}/api/provider-management/${path}`, { headers })).status).toBe(403)
    expect((await app.request(`${origin}/api/conversations`, { headers })).status).toBe(401)
    expect(
      (
        await app.request(`${origin}/api/provider-management/auth/opencode-go`, {
          method: "DELETE",
          headers: { cookie },
        })
      ).status,
    ).toBe(403)
    expect((await app.request(`${origin}/api/provider-management`, { method: "POST" })).status).toBe(401)
    await runtimes.shutdown()
  })
})
