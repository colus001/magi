import { afterEach, expect, test, vi } from "vitest"
import { selectRelease } from "../downloads"
import worker from "../worker"
import { isDesktopRelease, repository } from "./release"

const suffixes = [
  "mac-arm64.dmg",
  "mac-arm64.zip",
  "mac-x64.dmg",
  "mac-x64.zip",
  "win-x64.exe",
  "linux-x86_64.AppImage",
  "linux-amd64.deb",
]
function build(version: string, prerelease = false) {
  return {
    tag_name: `desktop-v${version}`,
    prerelease,
    draft: false,
    body: [
      "- macOS Apple Silicon (DMG or ZIP): Developer ID, notarized",
      "- macOS Intel (DMG or ZIP): Developer ID, notarized",
      "- Windows x64 (NSIS installer): Unsigned\r",
    ].join("\n"),
    assets: [...suffixes.map((suffix) => `Magi-${version}-${suffix}`), "SHA256SUMS"].map((name) => ({
      name,
      state: "uploaded",
      size: 10,
      browser_download_url: "https://example.org/untrusted",
    })),
  }
}
const request = (name: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://magi.bvlt.run/download/${name}`, init))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test("prefers complete stable desktop releases in numeric order, then previews", () => {
  const preview = build("1.0.0", true)
  const invalid = build("9.0.0")
  const ignored = [
    null,
    { ...invalid, tag_name: "site-v9.0.0" },
    { ...invalid, draft: true },
    { ...invalid, assets: invalid.assets.slice(0, -1) },
    { ...invalid, assets: invalid.assets.slice(1) },
    { ...invalid, assets: invalid.assets.map((asset) => ({ ...asset, state: "new" })) },
    build("9.0.0/../../other"),
  ]
  expect(selectRelease(ignored)).toBeUndefined()
  expect(selectRelease([...ignored, preview, build("0.9.9"), build("0.10.0")])?.version).toBe("0.10.0")
  const result = selectRelease([...ignored, preview, build("0.10.0", true)])
  expect(isDesktopRelease(result)).toBe(true)
  expect(result).toEqual({ version: "1.0.0", prerelease: true, macNotarized: true, windowsSigned: false })
  expect(selectRelease([{ ...preview, body: "notarized" }])).toMatchObject({ macNotarized: null, windowsSigned: null })
})

test("fixed URLs and release metadata share one five-minute cache and never relay user input", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  const store = new Map<string, Response>()
  vi.stubGlobal("caches", {
    open: async () => ({
      match: async (key: string) => store.get(key)?.clone(),
      put: async (key: string, value: Response) => store.set(key, value),
    }),
  })
  const github = vi.fn(async (_url: string, _init: RequestInit) => Response.json(selectRelease([build("1.2.3")])))
  vi.stubGlobal("fetch", github)
  const tag = "desktop-v1.2.3"
  const base = `${repository}/releases/download/${tag}`
  for (const [i, name] of [
    "mac-arm64",
    "mac-arm64.zip",
    "mac-x64",
    "mac-x64.zip",
    "windows",
    "linux",
    "debian",
  ].entries()) {
    const response = await request(`${name}?next=https://example.org#private`, { headers: { Cookie: "private=1" } })
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe(`${base}/Magi-1.2.3-${suffixes[i]}#`)
    expect(response.headers.get("cache-control")).toBe("no-store")
  }
  expect((await request("release")).headers.get("location")).toBe(`${repository}/releases/tag/${tag}#`)
  expect((await request("source")).headers.get("location")).toBe(`${repository}/tree/${tag}#`)
  expect((await request("checksums", { method: "HEAD" })).headers.get("location")).toBe(`${base}/SHA256SUMS#`)
  expect(await (await request("latest.json")).json()).toMatchObject({ version: "1.2.3" })
  expect(github).toHaveBeenCalledTimes(1)
  const [url, init] = github.mock.calls[0]
  expect(url).toBe("https://raw.githubusercontent.com/colus001/magi/desktop-downloads/latest.json")
  expect(init.redirect).toBe("manual")
  expect(new Headers(init.headers).has("Cookie")).toBe(false)
  vi.setSystemTime(Date.now() + 300_000)
  github.mockResolvedValueOnce(new Response(null, { status: 403 }))
  expect(await (await request("latest.json")).json()).toMatchObject({ version: "1.2.3" })
  github.mockResolvedValueOnce(Response.json(selectRelease([build("1.2.4")])))
  expect(await (await request("latest.json")).json()).toMatchObject({ version: "1.2.4" })
})

test("never forwards a catalog redirect to the visitor", async () => {
  const github = vi.fn(async () => Response.redirect("https://example.org/untrusted"))
  vi.stubGlobal("fetch", github)
  const response = await request("mac-arm64")
  expect(response.headers.get("location")).toBe(`${repository}/releases#`)
  expect(github).toHaveBeenCalledTimes(1)
})

test("invalid catalog versions cannot control redirect paths and a withdrawn release has no metadata", async () => {
  const data = selectRelease([build("1.2.3")])
  const github = vi.fn(async () => Response.json({ ...data, version: "../other" }))
  vi.stubGlobal("fetch", github)
  expect((await request("mac-x64")).headers.get("location")).toBe(`${repository}/releases#`)
  github.mockResolvedValueOnce(Response.json(null))
  expect((await request("latest.json")).status).toBe(503)
})

test("rejects unknown targets and unsafe requests; a cold outage links to the release list", async () => {
  const github = vi.fn(async () => new Response(null, { status: 503 }))
  vi.stubGlobal("fetch", github)
  expect((await request("constructor")).status).toBe(404)
  expect((await request("mac-arm64", { method: "POST" })).status).toBe(404)
  expect((await request("windows", { headers: { Authorization: "Bearer example" } })).status).toBe(404)
  expect(github).not.toHaveBeenCalled()
  expect((await request("mac-arm64")).headers.get("location")).toBe(`${repository}/releases#`)
  expect((await request("latest.json")).status).toBe(503)
})
