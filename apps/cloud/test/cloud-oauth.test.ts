import { createHash } from "node:crypto"
import { describe, expect, test } from "vitest"
import {
  ACCESS_TOKEN_SECONDS,
  CloudOAuthError,
  InMemoryOAuthStore,
  createCloudOAuth,
  validateOAuthRedirectUri,
} from "../src/cloud-oauth"

const redirectUri = "http://127.0.0.1:43123/api/auth/cloud/oauth/callback"
const verifier = "verifier-value-that-is-long-enough-for-pkce"
const codeChallenge = () => createHash("sha256").update(verifier).digest("base64url")

const makeOAuth = () => {
  let time = 1_700_000_000_000
  const oauth = createCloudOAuth({
    store: new InMemoryOAuthStore(),
    now: () => time,
    allowedOrigins: ["https://app.example"],
  })
  return { oauth, advance: (milliseconds: number) => (time += milliseconds) }
}

const authorize = (oauth: ReturnType<typeof createCloudOAuth>, account = { uid: "user-1", email: "u@example.test" }) =>
  oauth.createAuthorizationCode({ clientId: "magi", redirectUri, codeChallenge: codeChallenge(), account })

const exchange = async (oauth: ReturnType<typeof createCloudOAuth>) => {
  const authorization = await authorize(oauth)
  return oauth.exchangeCode({ code: authorization.code, clientId: "magi", redirectUri, codeVerifier: verifier })
}

describe("cloud OAuth", () => {
  test("binds the mobile client to one exact private-scheme callback", async () => {
    const { oauth } = makeOAuth()
    const mobileRedirect = "magi-mobile://oauth/callback"
    expect(validateOAuthRedirectUri(mobileRedirect, [], "magi-mobile")).toBe(mobileRedirect)
    for (const value of [
      redirectUri,
      "magi-mobile://other/callback",
      "magi-mobile://oauth/callback/",
      "magi-mobile://oauth/callback?next=elsewhere",
      "magi-mobile://oauth/callback#fragment",
      "https://app.example/oauth/callback",
    ]) {
      expect(() => validateOAuthRedirectUri(value, ["https://app.example"], "magi-mobile")).toThrow()
    }
    expect(() => validateOAuthRedirectUri(mobileRedirect)).toThrow()

    const authorization = await oauth.createAuthorizationCode({
      clientId: "magi-mobile",
      redirectUri: mobileRedirect,
      codeChallenge: codeChallenge(),
      account: { uid: "mobile-user" },
    })
    await expect(
      oauth.exchangeCode({ code: authorization.code, clientId: "magi", redirectUri, codeVerifier: verifier }),
    ).rejects.toMatchObject({ code: "invalid_grant" })

    const next = await oauth.createAuthorizationCode({
      clientId: "magi-mobile",
      redirectUri: mobileRedirect,
      codeChallenge: codeChallenge(),
      account: { uid: "mobile-user" },
    })
    const tokens = await oauth.exchangeCode({
      code: next.code,
      clientId: "magi-mobile",
      redirectUri: mobileRedirect,
      codeVerifier: verifier,
    })
    await expect(oauth.refresh({ refreshToken: tokens.refreshToken, clientId: "magi" })).rejects.toMatchObject({
      code: "invalid_grant",
    })
    const refreshed = await oauth.refresh({ refreshToken: tokens.refreshToken, clientId: "magi-mobile" })
    await expect(oauth.authenticateAccessToken(refreshed.accessToken)).resolves.toEqual({ uid: "mobile-user" })
    await expect(oauth.refresh({ refreshToken: tokens.refreshToken, clientId: "magi-mobile" })).rejects.toMatchObject({
      code: "invalid_grant",
    })
    await expect(oauth.authenticateAccessToken(refreshed.accessToken)).rejects.toMatchObject({ code: "invalid_token" })
  })

  test("accepts only registered app and loopback callback URIs", () => {
    expect(validateOAuthRedirectUri(redirectUri)).toBe(redirectUri)
    expect(validateOAuthRedirectUri("https://app.example/oauth/callback", ["https://app.example"])).toBe(
      "https://app.example/oauth/callback",
    )
    expect(() => validateOAuthRedirectUri("http://127.0.0.1/api/auth/cloud/oauth/callback")).toThrow()
    expect(() => validateOAuthRedirectUri("https://evil.example/oauth/callback", ["https://app.example"])).toThrow()
  })

  test("enforces PKCE and consumes an authorization code once", async () => {
    const { oauth } = makeOAuth()
    const authorization = await authorize(oauth)
    const tokens = await oauth.exchangeCode({
      code: authorization.code,
      clientId: "magi",
      redirectUri,
      codeVerifier: verifier,
    })

    expect(tokens.expiresIn).toBe(ACCESS_TOKEN_SECONDS)
    expect(tokens.account).toEqual({ uid: "user-1", email: "u@example.test" })
    await expect(
      oauth.exchangeCode({ code: authorization.code, clientId: "magi", redirectUri, codeVerifier: verifier }),
    ).rejects.toMatchObject({ code: "invalid_grant" })
  })

  test("rejects expired and incorrectly bound codes without leaking values", async () => {
    const { oauth, advance } = makeOAuth()
    const wrongClient = await authorize(oauth)
    await expect(
      oauth.exchangeCode({ code: wrongClient.code, clientId: "other", redirectUri, codeVerifier: verifier }),
    ).rejects.toEqual(expect.objectContaining({ code: "invalid_client" }))

    const wrongRedirect = await authorize(oauth)
    await expect(
      oauth.exchangeCode({
        code: wrongRedirect.code,
        clientId: "magi",
        redirectUri: "https://app.example/oauth/callback",
        codeVerifier: verifier,
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" })

    const expired = await authorize(oauth)
    advance(60_001)
    await expect(
      oauth.exchangeCode({ code: expired.code, clientId: "magi", redirectUri, codeVerifier: verifier }),
    ).rejects.toMatchObject({ code: "invalid_grant" })
    expect(new CloudOAuthError("invalid_grant").message).not.toContain(expired.code)
  })

  test("authenticates, expires, and revokes access tokens", async () => {
    const { oauth, advance } = makeOAuth()
    const tokens = await exchange(oauth)
    await expect(oauth.authenticateAccessToken(tokens.accessToken)).resolves.toEqual({
      uid: "user-1",
      email: "u@example.test",
    })
    await oauth.revoke({ token: tokens.accessToken })
    await expect(oauth.authenticateAccessToken(tokens.accessToken)).rejects.toMatchObject({ code: "invalid_token" })

    const later = await exchange(oauth)
    advance(ACCESS_TOKEN_SECONDS * 1_000 + 1)
    await expect(oauth.authenticateAccessToken(later.accessToken)).rejects.toMatchObject({ code: "invalid_token" })
  })

  test("rotates refresh tokens and revokes the whole family on reuse", async () => {
    const { oauth } = makeOAuth()
    const first = await exchange(oauth)
    const second = await oauth.refresh({ refreshToken: first.refreshToken, clientId: "magi" })

    expect(second.refreshToken).not.toBe(first.refreshToken)
    expect(second.account.uid).toBe("user-1")
    await expect(oauth.refresh({ refreshToken: first.refreshToken, clientId: "magi" })).rejects.toMatchObject({
      code: "invalid_grant",
    })
    await expect(oauth.refresh({ refreshToken: second.refreshToken, clientId: "magi" })).rejects.toMatchObject({
      code: "invalid_grant",
    })
    await expect(oauth.authenticateAccessToken(second.accessToken)).rejects.toMatchObject({ code: "invalid_token" })
  })

  test("revoking a refresh token revokes its access-token family", async () => {
    const { oauth } = makeOAuth()
    const tokens = await exchange(oauth)

    await oauth.revoke({ token: tokens.refreshToken })
    await expect(oauth.authenticateAccessToken(tokens.accessToken)).rejects.toMatchObject({ code: "invalid_token" })
    await expect(oauth.refresh({ refreshToken: tokens.refreshToken, clientId: "magi" })).rejects.toMatchObject({
      code: "invalid_grant",
    })
  })
})
