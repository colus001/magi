import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { expect, test } from "vitest"
import worker from "../worker"
import { webApp } from "./release"

const former = "https://magi.bvlt.run"
const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
const request = (path: string, init?: RequestInit) => worker.fetch(new Request(former + path, init))

test("the site owns only the former hostname and serves static files first without an app fallback", () => {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"))
  expect(config.routes).toEqual([{ pattern: new URL(former).hostname, custom_domain: true }])
  expect(config.assets).toEqual({
    directory: "./dist",
    html_handling: "auto-trailing-slash",
    not_found_handling: "none",
  })
  expect(webApp).toBe("https://cloud.magi.bvlt.run/")
})

test.each([`/s/${id}`, `/t/${id}`, `/s/${id}/research/${id}`, `/s/${id}/magi/${id}`])(
  "moves only the validated path of %s",
  async (path) => {
    for (const method of ["GET", "HEAD"]) {
      const response = await request(`${path}?code=example&state=example#ignored`, { method })
      expect(response.status).toBe(302)
      expect(response.headers.get("location")).toBe(`https://cloud.magi.bvlt.run${path}#`)
      expect(response.headers.get("referrer-policy")).toBe("no-referrer")
      expect(response.headers.get("cache-control")).toBe("no-store")
    }
    expect((await request(path, { method: "POST" })).headers.has("location")).toBe(false)
    expect((await request(path, { headers: { Authorization: "Bearer example" } })).headers.has("location")).toBe(false)
  },
)

test.each([
  "/api",
  "/api/auth/config",
  "/oauth/authorize?state=example",
  "/oauth/token",
  "/.well-known/oauth-authorization-server",
])("never redirects or proxies %s", async (path) => {
  for (const method of ["GET", "OPTIONS", "POST"]) {
    const response = await request(path, { method })
    expect(response.status).toBe(410)
    expect(response.headers.has("location")).toBe(false)
  }
})

test.each(["/s/not-an-id", `/s/${id}/other`, `/t/${id}/magi/${id}`, "//example.org", "/unknown"])(
  "rejects unknown paths: %s",
  async (path) => expect((await request(path)).status).toBe(404),
)

test("the replacement service worker retires only Magi shell caches", async () => {
  const events = new Map<string, (event: { waitUntil: (promise: Promise<void>) => void }) => void>()
  const actions: string[] = []
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    self: {
      addEventListener: events.set.bind(events),
      skipWaiting: async () => actions.push("install"),
      registration: { unregister: async () => actions.push("unregister") },
    },
    caches: {
      keys: async () => ["other", "magi-shell-v1", "magi-shell-v2", "magi-files"],
      delete: async (name: string) => actions.push(name),
    },
  })
  for (const name of ["install", "activate"]) {
    let pending: Promise<void> | undefined
    events.get(name)!({
      waitUntil: (task) => {
        pending = task
      },
    })
    await pending
  }
  expect(actions).toEqual(["install", "magi-shell-v1", "magi-shell-v2", "unregister"])
  expect(events.has("fetch")).toBe(false)
})
