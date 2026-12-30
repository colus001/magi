import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SqliteConversationStore } from "@magi/storage"
import { createApp } from "@magi/api"
import { afterEach, beforeEach, expect, test } from "vitest"
import { LocalResearchAuthStore } from "../src/research-auth"

let directory: string
let store: SqliteConversationStore
let auth: LocalResearchAuthStore
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "magi-research-settings-"))
  store = new SqliteConversationStore(join(directory, "magi.db"))
  auth = new LocalResearchAuthStore(join(directory, "research-auth.json"), { environment: {} })
})
afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

test("GET/PUT/DELETE expose only redacted status and persist/remove the private key", async () => {
  const app = createApp(store, { researchAuth: auth })
  const status = async () => {
    const response = await app.request("/api/research")
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(JSON.stringify(body)).not.toContain("fixture-secret")
    return body
  }
  expect(await status()).toEqual({ search: { provider: "exa", configured: false } })
  const saved = await app.request("/api/research", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ exaApiKey: " fixture-secret " }),
  })
  expect(saved.status).toBe(204)
  expect(await saved.text()).toBe("")
  expect(await status()).toEqual({ search: { provider: "exa", configured: true, source: "stored" } })
  expect(new LocalResearchAuthStore(auth.path, { environment: {} }).key()).toBe("fixture-secret")
  expect(statSync(auth.path).mode & 0o777).toBe(0o600)
  expect(statSync(directory).mode & 0o777).toBe(0o700)
  const removed = await app.request("/api/research", { method: "DELETE" })
  expect(removed.status).toBe(204)
  expect(await removed.text()).toBe("")
  expect(await status()).toEqual({ search: { provider: "exa", configured: false } })
  expect(new LocalResearchAuthStore(auth.path, { environment: {} }).key()).toBeUndefined()
})

test("DELETE falls back to environment credentials without exposing either key", async () => {
  auth = new LocalResearchAuthStore(auth.path, { environment: { EXA_API_KEY: "environment-secret" } })
  auth.set("stored-secret")
  const app = createApp(store, { researchAuth: auth })
  expect((await app.request("/api/research", { method: "DELETE" })).status).toBe(204)
  const response = await app.request("/api/research")
  expect(await response.json()).toEqual({ search: { provider: "exa", configured: true, source: "environment" } })
  expect(auth.key()).toBe("environment-secret")
})

test("PUT and DELETE wait for asynchronous credential persistence", async () => {
  let configured = false
  let release!: () => void
  let started!: Promise<void>
  let markStarted!: () => void
  const reset = () => {
    started = new Promise<void>((resolve) => (markStarted = resolve))
  }
  const persisted = () =>
    new Promise<void>((resolve) => {
      release = resolve
      markStarted()
    })
  reset()
  const researchAuth = {
    status: () => ({ provider: "exa" as const, configured }),
    set: async () => {
      await persisted()
      configured = true
    },
    remove: async () => {
      await persisted()
      configured = false
    },
  }
  const app = createApp(store, { researchAuth })
  const save = app.request("/api/research", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ exaApiKey: "secret" }),
  })
  await started
  expect(configured).toBe(false)
  release()
  expect((await save).status).toBe(204)
  expect(configured).toBe(true)

  reset()
  const remove = app.request("/api/research", { method: "DELETE" })
  await started
  expect(configured).toBe(true)
  release()
  expect((await remove).status).toBe(204)
  expect(configured).toBe(false)
})

test.each(['{"exaApiKey":"fixture-secret"', "null", "{}", '{"exaApiKey":123}', '{"exaApiKey":" "}'])(
  "invalid PUT is redacted and leaves settings unchanged: %s",
  async (body) => {
    auth.set("existing-secret")
    const response = await createApp(store, { researchAuth: auth }).request("/api/research", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body,
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: { code: "invalid_request", message: "Invalid Exa credential" } })
    expect(auth.key()).toBe("existing-secret")
  },
)

test.each(["GET", "PUT", "DELETE"])("%s rejects foreign origins and unavailable settings", async (method) => {
  auth.set("existing-secret")
  const response = await createApp(store, { researchAuth: auth }).request("/api/research", {
    method,
    headers: { origin: "https://foreign.example", "content-type": "application/json" },
    ...(method === "PUT" ? { body: '{"exaApiKey":"replacement-secret"}' } : {}),
  })
  expect(response.status).toBe(403)
  expect(await response.text()).not.toContain("secret")
  expect(auth.key()).toBe("existing-secret")
  const unavailable = await createApp(store).request("/api/research", { method })
  expect(unavailable.status).toBe(503)
  expect(await unavailable.json()).toEqual({
    error: { code: "research_unavailable", message: "Research setup is unavailable" },
  })
})
