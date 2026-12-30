import { afterEach, describe, expect, test, vi } from "vitest"
import { ApiError } from "./api"
import {
  isExpectedOAuthCallback,
  loadSameOriginAccount,
  parseCloudOAuthRequest,
  prepareCloudOAuthWindow,
  signOutCloudAccount,
} from "./auth"

describe("cloud authentication bootstrap", () => {
  test("reads an ambient cookie account only from the app origin", async () => {
    const account = { uid: "user-a" }
    const getAccount = vi.fn(async () => account)

    await expect(
      loadSameOriginAccount({ getAccount }, "https://chat.hena.dev", "https://chat.hena.dev"),
    ).resolves.toEqual(account)
    expect(getAccount).toHaveBeenCalledOnce()
  })

  test("skips the unauthenticated account request for a cross-origin cloud", async () => {
    const getAccount = vi.fn(async () => ({ uid: "user-a" }))

    await expect(
      loadSameOriginAccount({ getAccount }, "https://chat-cloud.hena.dev", "https://chat.hena.dev"),
    ).resolves.toBeUndefined()
    expect(getAccount).not.toHaveBeenCalled()
  })

  test("treats a missing same-origin session as unauthenticated", async () => {
    const getAccount = vi.fn(async () => {
      throw new ApiError(401, "auth_session_invalid", "Authentication is required")
    })

    await expect(
      loadSameOriginAccount({ getAccount }, "https://chat-cloud.hena.dev", "https://chat-cloud.hena.dev"),
    ).resolves.toBeUndefined()
  })
})

describe("cloud sign-out", () => {
  afterEach(() => vi.unstubAllGlobals())

  test("uses a same-origin cookie and CSRF request before clearing Firebase", async () => {
    const origin = "https://cloud.example"
    vi.stubGlobal("window", { location: { origin } })
    vi.stubGlobal("document", { cookie: "magi_csrf=fixture-csrf" })
    let cookieCleared = false
    const transport = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.credentials).toBe("same-origin")
      expect(new Headers(init.headers).get("x-csrf-token")).toBe("fixture-csrf")
      expect(new Headers(init.headers).has("authorization")).toBe(false)
      cookieCleared = true
      return new Response(null, { status: 204 })
    })
    vi.stubGlobal("fetch", transport)
    const signOut = vi.fn(async () => {
      expect(cookieCleared).toBe(true)
    })

    await signOutCloudAccount(origin, origin, signOut)

    expect(transport).toHaveBeenCalledWith(`${origin}/api/auth/session`, expect.objectContaining({ method: "DELETE" }))
    expect(signOut).toHaveBeenCalledOnce()
  })

  test("clears Firebase when there is no accepted cookie session", async () => {
    const signOut = vi.fn(async () => undefined)
    const logout = vi.fn(async () => {
      throw new ApiError(401, "auth_session_invalid", "Authentication is required")
    })

    await signOutCloudAccount("https://cloud.example", "https://cloud.example", signOut, { logout })

    expect(signOut).toHaveBeenCalledOnce()
  })

  test("does not leave a valid cookie behind when server sign-out fails", async () => {
    const signOut = vi.fn(async () => undefined)
    const failure = new ApiError(503, "unavailable", "Try again")
    const logout = vi.fn(async () => {
      throw failure
    })

    await expect(
      signOutCloudAccount("https://cloud.example", "https://cloud.example", signOut, { logout }),
    ).rejects.toBe(failure)

    expect(signOut).not.toHaveBeenCalled()
  })

  test("disconnects a selected remote cloud without using its browser cookies", async () => {
    const signOut = vi.fn(async () => undefined)
    const logout = vi.fn(async () => undefined)

    await signOutCloudAccount("https://selected-cloud.example", "https://home-cloud.example", signOut, { logout })

    expect(logout).not.toHaveBeenCalled()
    expect(signOut).toHaveBeenCalledOnce()
  })
})

describe("cloud OAuth authorization request", () => {
  const request = new URLSearchParams({
    "magi-oauth": "1",
    response_type: "code",
    client_id: "magi",
    redirect_uri: "http://127.0.0.1:4121/api/auth/cloud/oauth/callback",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    state: "state-value-long-enough",
  })

  test("accepts an exact PKCE request with a loopback callback", () => {
    expect(parseCloudOAuthRequest(`?${request}`)).toMatchObject({
      clientId: "magi",
      redirectUri: "http://127.0.0.1:4121/api/auth/cloud/oauth/callback",
      codeChallengeMethod: "S256",
    })
  })

  test("binds mobile approval and its returned callback to the exact scheme and host", () => {
    const mobile = new URLSearchParams(request)
    mobile.set("client_id", "magi-mobile")
    mobile.set("redirect_uri", "magi-mobile://oauth/callback")
    const parsed = parseCloudOAuthRequest(`?${mobile}`)!
    expect(parsed).toMatchObject({ clientId: "magi-mobile" })
    const query = `?code=${"c".repeat(24)}&state=${parsed.state}`
    expect(isExpectedOAuthCallback(new URL(`magi-mobile://oauth/callback${query}`), parsed)).toBe(true)
    for (const base of ["other://oauth/callback", "magi-mobile://evil/callback", "magi-mobile://user@oauth/callback"]) {
      expect(isExpectedOAuthCallback(new URL(base + query), parsed)).toBe(false)
    }
    expect(isExpectedOAuthCallback(new URL(`magi-mobile://oauth/callback${query}&state=${parsed.state}`), parsed)).toBe(
      false,
    )
    mobile.set("redirect_uri", "http://127.0.0.1:4121/api/auth/cloud/oauth/callback")
    expect(parseCloudOAuthRequest(`?${mobile}`)).toBeNull()
    mobile.set("client_id", "magi")
    mobile.set("redirect_uri", "magi-mobile://oauth/callback")
    expect(parseCloudOAuthRequest(`?${mobile}`)).toBeNull()
  })

  test("rejects malformed callbacks and validates the issued redirect", () => {
    const foreign = new URLSearchParams(request)
    foreign.set("redirect_uri", "http://127.0.0.1:4121/not-the-callback")
    expect(parseCloudOAuthRequest(`?${foreign}`)).toBeNull()

    const parsed = parseCloudOAuthRequest(`?${request}`)!
    expect(
      isExpectedOAuthCallback(new URL(`${parsed.redirectUri}?code=${"c".repeat(24)}&state=${parsed.state}`), parsed),
    ).toBe(true)
    expect(
      isExpectedOAuthCallback(new URL(`https://evil.example/?code=${"c".repeat(24)}&state=${parsed.state}`), parsed),
    ).toBe(false)
  })
})

describe("cloud OAuth browser launch", () => {
  test("reserves a browser window before navigating to the authorization URL", () => {
    const replace = vi.fn()
    const popup = {
      closed: false,
      close: vi.fn(),
      location: { replace },
      opener: {},
    } as unknown as Window
    const openWindow = vi.fn(() => popup)

    const launch = prepareCloudOAuthWindow(openWindow)
    launch.open("https://cloud.example/oauth/authorize")

    expect(openWindow).toHaveBeenCalledOnce()
    expect(openWindow).toHaveBeenCalledWith("about:blank", "_blank")
    expect(popup.opener).toBeNull()
    expect(replace).toHaveBeenCalledWith("https://cloud.example/oauth/authorize")
  })

  test("falls back to an external window when the reserved window is denied", () => {
    const openWindow = vi.fn(() => null)

    prepareCloudOAuthWindow(openWindow).open("https://cloud.example/oauth/authorize")

    expect(openWindow).toHaveBeenNthCalledWith(1, "about:blank", "_blank")
    expect(openWindow).toHaveBeenNthCalledWith(
      2,
      "https://cloud.example/oauth/authorize",
      "_blank",
      "noopener,noreferrer",
    )
  })

  test("closes a reserved window when authorization preparation fails", () => {
    const close = vi.fn()
    const popup = {
      closed: false,
      close,
      location: { replace: vi.fn() },
      opener: {},
    } as unknown as Window

    prepareCloudOAuthWindow(vi.fn(() => popup)).close()

    expect(close).toHaveBeenCalledOnce()
  })
})
