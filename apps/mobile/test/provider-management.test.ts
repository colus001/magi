import { expect, test } from "vitest"
import { createMobileApi } from "../src/mobile-api"
import { managementNavigation, managementSource } from "../src/provider-management"

test("native auth is used only for ticket issuance; WebView gets a one-use POST body, never an access credential", async () => {
  const connection = {
    mode: "cloud" as const,
    origin: "https://selected.example",
    session: { getAccessToken: async () => "fixture-access" },
  }
  const ticket = "a".repeat(43)
  const api = createMobileApi(connection, async (url, init) => {
    expect(url).toBe("https://selected.example/api/provider-management")
    expect(init.method).toBe("POST")
    expect(init.headers.authorization).toBe("Bearer fixture-access")
    expect(init.credentials).toBe("omit")
    expect(init.redirect).toBe("error")
    return Response.json({ mode: "cloud", url: `${connection.origin}/api/provider-management/session`, ticket })
  })
  const source = managementSource(await api.createProviderManagement(), connection)
  expect(source).toEqual({
    uri: `${connection.origin}/api/provider-management/session`,
    method: "POST",
    headers: { origin: connection.origin, "content-type": "application/x-www-form-urlencoded" },
    body: `ticket=${ticket}`,
  })
  expect(JSON.stringify(source)).not.toContain("fixture-access")
  expect(source.uri).not.toContain(ticket)
  const localized = managementSource({ mode: "cloud", url: source.uri, ticket }, connection, "ko")
  expect(localized.body).toBe(`ticket=${ticket}&ui_locales=ko`)
  expect(managementNavigation(`${connection.origin}/connect/providers?ui_locales=ko`, localized)).toBe("internal")
  expect(managementNavigation(`${connection.origin}/connect/providers`, source)).toBe("internal")
  expect(managementNavigation("https://auth.openai.com/authorize", source)).toBe("external")
  expect(managementNavigation(`${connection.origin}/`, source)).toBe("blocked")
  expect(managementNavigation(`${connection.origin}/connect/providers?api-origin=https://other.example`, source)).toBe(
    "blocked",
  )
  for (const url of [
    "javascript:alert(1)",
    "file:///tmp/test",
    "magi-mobile://oauth/callback",
    "https://user:secret@other.example",
  ])
    expect(managementNavigation(url, source)).toBe("blocked")
  expect(() =>
    managementSource(
      { mode: "cloud", url: "https://other.example/api/provider-management/session", ticket },
      connection,
    ),
  ).toThrow()
  expect(() => managementSource({ mode: "cloud", url: `${source.uri}?token=secret`, ticket }, connection)).toThrow()
  expect(() => managementSource({ mode: "local", url: source.uri }, connection)).toThrow()
})

test("Device Hub remains account-free and permits only its own listener or the loopback development UI", () => {
  const connection = { mode: "local" as const, origin: "http://127.0.0.1:4121" }
  const local = managementSource({ mode: "local", url: `${connection.origin}/connect/providers` }, connection)
  expect(local).toEqual({ uri: `${connection.origin}/connect/providers`, method: "GET" })
  const dev = managementSource(
    { mode: "local", url: "http://127.0.0.1:3436/connect/providers?api-origin=http%3A%2F%2F127.0.0.1%3A4121" },
    connection,
  )
  expect(managementNavigation(dev.uri, dev)).toBe("internal")
  expect(managementNavigation("http://127.0.0.1:3436/connect/providers?api-origin=http://127.0.0.1:4124", dev)).toBe(
    "blocked",
  )
  expect(() =>
    managementSource(
      { mode: "local", url: "https://other.example/connect/providers?api-origin=http://127.0.0.1:4121" },
      connection,
    ),
  ).toThrow()
})
