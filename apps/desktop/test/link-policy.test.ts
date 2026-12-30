import { describe, expect, test } from "vitest"
import { isCloudConnectionUrl, isHttpUrl, isHttpsUrl } from "../src/link-policy"

describe("desktop link policy", () => {
  test("allows only HTTP(S) external links", () => {
    expect(isHttpUrl("https://example.com/path")).toBe(true)
    expect(isHttpUrl("http://localhost:1455/auth/callback")).toBe(true)
    expect(isHttpUrl("file:///private/etc/passwd")).toBe(false)
    expect(isHttpUrl("javascript:alert(1)")).toBe(false)
  })

  test("keeps identity-provider windows on HTTPS", () => {
    expect(isHttpsUrl("https://accounts.google.com/signin")).toBe(true)
    expect(isHttpsUrl("http://accounts.example/signin")).toBe(false)
    expect(isHttpsUrl("javascript:alert(1)")).toBe(false)
  })

  test("recognizes nonce-returning cloud connection windows for this app origin", () => {
    const origin = "http://127.0.0.1:4121"
    expect(
      isCloudConnectionUrl(`https://cloud.example/?magi-connect=1&returnOrigin=${encodeURIComponent(origin)}`, origin),
    ).toBe(true)
    expect(
      isCloudConnectionUrl("https://cloud.example/?magi-connect=1&returnOrigin=http%3A%2F%2F127.0.0.1%3A9999", origin),
    ).toBe(false)
    expect(
      isCloudConnectionUrl(`file:///tmp/login?magi-connect=1&returnOrigin=${encodeURIComponent(origin)}`, origin),
    ).toBe(false)
  })

  test("keeps OAuth authorization URLs out of embedded cloud connection windows", () => {
    const origin = "http://127.0.0.1:4121"
    expect(
      isCloudConnectionUrl(
        "https://cloud.example/oauth/authorize?client_id=magi&response_type=code&state=state-value",
        origin,
      ),
    ).toBe(false)
  })
})
