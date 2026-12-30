import { describe, expect, test } from "vitest"
import {
  CloudAuthError,
  createCloudSessionAuth,
  parseFirebaseServiceAccount,
  type FirebaseSessionVerifier,
  type FirebaseToken,
} from "../src/cloud-session"

const NOW = 1_700_000_000_000

const makeVerifier = (overrides: Partial<FirebaseSessionVerifier> = {}) => {
  const verified: FirebaseToken = {
    uid: "user-1",
    email: "person@example.com",
    name: "Person",
    auth_time: NOW / 1000 - 30,
  }
  return {
    verifyIdToken: async (_token: string, _checkRevoked: true) => verified,
    createCustomToken: async (uid: string) => `custom-token:${uid}`,
    createSessionCookie: async (_token: string, options: { expiresIn: number }) => {
      expect(options.expiresIn).toBe(86_400_000)
      return "firebase-session-value"
    },
    verifySessionCookie: async (_cookie: string, _checkRevoked: true) => verified,
    ...overrides,
  } satisfies FirebaseSessionVerifier
}

const makeAuth = (overrides: Partial<FirebaseSessionVerifier> = {}) =>
  createCloudSessionAuth({
    verifier: makeVerifier(overrides),
    now: () => NOW,
    random: () => "csrf-value",
    sessionSeconds: 86_400,
  })

const exchangeRequest = (body: unknown = { idToken: "id-token-secret" }) =>
  new Request("http://localhost/auth/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

const cookies = (response: Response) => response.headers.get("set-cookie") ?? ""

describe("cloud session authentication", () => {
  test("parses Firebase Admin credentials supplied through the environment", () => {
    expect(
      parseFirebaseServiceAccount(
        JSON.stringify({
          type: "service_account",
          project_id: "magi-project",
          client_email: "firebase@example.test",
          private_key: "private-key-secret",
        }),
      ),
    ).toEqual({
      projectId: "magi-project",
      clientEmail: "firebase@example.test",
      privateKey: "private-key-secret",
    })
    expect(() => parseFirebaseServiceAccount('{"private_key":"private-key-secret"}')).toThrow(
      "MAGI_FIREBASE_SERVICE_ACCOUNT_JSON is invalid",
    )
  })

  test("exchanges a recent Firebase ID token and returns only the account", async () => {
    let revokedCheck = false
    const auth = makeAuth({
      verifyIdToken: async (_token, checkRevoked) => {
        revokedCheck = checkRevoked
        return { uid: "user-1", email: "person@example.com", name: "Person", auth_time: NOW / 1000 - 30 }
      },
    })
    const response = await auth.exchange(exchangeRequest())

    expect(revokedCheck).toBe(true)
    expect(await response.json()).toEqual({
      account: { uid: "user-1", email: "person@example.com", displayName: "Person" },
    })
    expect(cookies(response)).toContain("__session=firebase-session-value")
    expect(cookies(response)).toContain("HttpOnly")
    expect(cookies(response)).toContain("Secure")
    expect(cookies(response)).toContain("SameSite=Lax")
    expect(cookies(response)).toContain("magi_csrf=csrf-value")
    expect(cookies(response)).not.toContain("id-token-secret")
  })

  test.each([
    ["missing token", {}],
    ["malformed body", "not an object"],
  ])("rejects %s without calling Firebase", async (_label, body) => {
    let calls = 0
    const auth = makeAuth({ verifyIdToken: async () => (++calls, makeVerifier().verifyIdToken("", true)) })
    await expect(auth.exchange(exchangeRequest(body))).rejects.toMatchObject({
      code: "auth_invalid_request",
      status: 400,
    })
    expect(calls).toBe(0)
  })

  test("rejects old, future, and expired credentials", async () => {
    for (const authTime of [NOW / 1000 - 301, NOW / 1000 + 31]) {
      const auth = makeAuth({ verifyIdToken: async () => ({ uid: "user-1", auth_time: authTime }) })
      await expect(auth.exchange(exchangeRequest())).rejects.toMatchObject({ code: "auth_invalid_credentials" })
    }
    const auth = makeAuth({ verifyIdToken: async () => Promise.reject(new Error("expired token secret")) })
    await expect(auth.exchange(exchangeRequest())).rejects.toMatchObject({ code: "auth_invalid_credentials" })
    await expect(auth.exchange(exchangeRequest())).rejects.not.toThrow("expired token secret")
  })

  test("verifies the session cookie per request and redacts claims", async () => {
    const auth = makeAuth()
    const account = await auth.authenticate(
      new Request("http://localhost", { headers: { cookie: "__session=session" } }),
    )
    expect(account).toEqual({ uid: "user-1", email: "person@example.com", displayName: "Person" })
    expect(JSON.stringify(account)).not.toContain("auth_time")
  })

  test("verifies Firebase bearer tokens without requiring CSRF", async () => {
    let token = ""
    const auth = makeAuth({
      verifyIdToken: async (value) => {
        token = value
        return { uid: "user-1", email: "person@example.com" }
      },
    })
    const request = new Request("http://localhost", {
      method: "POST",
      headers: { authorization: "Bearer firebase-id-token" },
    })

    await expect(auth.authenticate(request)).resolves.toEqual({ uid: "user-1", email: "person@example.com" })
    expect(token).toBe("firebase-id-token")
    expect(() => auth.requireCsrf(request)).not.toThrow()
  })

  test("exchanges a cloud connection grant exactly once at its bound origin", async () => {
    const auth = makeAuth()
    const origin = "http://127.0.0.1:3436"
    const grant = auth.createConnectionGrant("user-1", origin)

    await expect(auth.exchangeConnectionGrant(grant, origin)).resolves.toBe("custom-token:user-1")
    await expect(auth.exchangeConnectionGrant(grant, origin)).rejects.toMatchObject({
      code: "auth_invalid_credentials",
      status: 401,
    })
  })

  test("rejects an expired or wrong-origin cloud connection grant", async () => {
    let current = NOW
    const auth = createCloudSessionAuth({
      verifier: makeVerifier(),
      now: () => current,
      random: () => `connection-grant-${current}`,
    })
    const wrongOriginGrant = auth.createConnectionGrant("user-1", "http://127.0.0.1:3436")
    await expect(auth.exchangeConnectionGrant(wrongOriginGrant, "http://localhost:3436")).rejects.toMatchObject({
      code: "auth_invalid_credentials",
    })
    const expiredGrant = auth.createConnectionGrant("user-1", "http://127.0.0.1:3436")
    current += 2 * 60 * 1000 + 1
    await expect(auth.exchangeConnectionGrant(expiredGrant, "http://127.0.0.1:3436")).rejects.toMatchObject({
      code: "auth_invalid_credentials",
    })
  })

  test("rejects missing or invalid session cookies with typed safe errors", async () => {
    const auth = makeAuth({ verifySessionCookie: async () => Promise.reject(new Error("private claim secret")) })
    await expect(auth.authenticate(new Request("http://localhost"))).rejects.toEqual(
      new CloudAuthError("auth_session_invalid", "Authentication is required", 401),
    )
    await expect(
      auth.authenticate(new Request("http://localhost", { headers: { cookie: "__session=bad" } })),
    ).rejects.not.toThrow("private claim secret")
  })

  test("validates the CSRF double-submit token for unsafe methods", () => {
    const auth = makeAuth()
    expect(() => auth.requireCsrf(new Request("http://localhost", { method: "GET" }))).not.toThrow()
    expect(() =>
      auth.requireCsrf(
        new Request("http://localhost", { method: "POST", headers: { cookie: "magi_csrf=csrf-value" } }),
      ),
    ).toThrowError(CloudAuthError)
    expect(() =>
      auth.requireCsrf(
        new Request("http://localhost", {
          method: "POST",
          headers: { cookie: "magi_csrf=csrf-value", "x-csrf-token": "csrf-value" },
        }),
      ),
    ).not.toThrow()
  })

  test("clears both cookies on logout", () => {
    const response = makeAuth().logout()
    expect(response.status).toBe(204)
    expect(cookies(response)).toContain("__session=; Max-Age=0")
    expect(cookies(response)).toContain("magi_csrf=; Max-Age=0")
  })
})
