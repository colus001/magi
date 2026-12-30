import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp } from "../src/app"
import { createEntityId, MAX_SYSTEM_PROMPT_BYTES } from "@magi/chat/contracts"
import { SqliteConversationStore } from "@magi/storage"
import { afterEach, beforeEach, describe, expect, test } from "vitest"

describe("topic API", () => {
  let directory: string
  let store: SqliteConversationStore

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "magi-topic-api-"))
    store = new SqliteConversationStore(join(directory, "magi.db"))
  })

  afterEach(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  test("exposes session instructions only when composed by a local server", async () => {
    const created = store.createConversation({})
    const other = store.createConversation({})
    const route = `/api/local/conversations/${created.conversation.id}/instructions`
    const shared = createApp(store)
    expect((await shared.request(route)).status).toBe(404)
    expect((await shared.request(route, { method: "PATCH", body: '{"sessionPrompt":"Foreign"}' })).status).toBe(404)

    const app = createApp(store, {
      localSessionPrompt: {
        get: (id) => store.getLocalSessionPrompt(id),
        update: (id, value) => store.updateLocalSessionPrompt(id, value),
      },
    })
    expect(await (await app.request(route)).json()).toEqual({ sessionPrompt: null })
    expect((await app.request(`/api/local/conversations/${createEntityId()}/instructions`)).status).toBe(404)
    for (const invalid of ["", "  ", "x".repeat(16 * 1024 + 1)]) {
      const rejected = await app.request(route, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionPrompt: invalid }),
      })
      expect(rejected.status).toBe(400)
    }
    const saved = await app.request(route, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionPrompt: "  Session rules  " }),
    })
    expect(await saved.json()).toEqual({ sessionPrompt: "Session rules" })
    expect(await (await app.request(`/api/local/conversations/${other.conversation.id}/instructions`)).json()).toEqual({
      sessionPrompt: null,
    })
    const reset = await app.request(route, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionPrompt: null }),
    })
    expect(await reset.json()).toEqual({ sessionPrompt: null })
  })

  test("saves and clears default models without changing other chat settings", async () => {
    const app = createApp(store)
    const patch = (input: unknown) =>
      app.request("/api/chat/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      })
    const defaultModel = { provider: "openai", model: "gpt-fixture", protocol: "responses" }
    expect((await patch({ globalSystemPrompt: "Keep instructions" })).status).toBe(200)
    expect((await patch({ defaultModel })).status).toBe(200)
    expect(await (await app.request("/api/chat/settings")).json()).toMatchObject({
      defaultModel,
      globalSystemPrompt: "Keep instructions",
    })
    for (const invalid of [{}, { provider: "unknown", model: "x" }, { provider: "openai", model: "" }]) {
      expect((await patch({ defaultModel: invalid })).status).toBe(400)
    }
    const cleared = await patch({ defaultModel: null })
    expect(cleared.status).toBe(200)
    const settings = await cleared.json()
    expect(settings).not.toHaveProperty("defaultModel")
    expect(settings).toMatchObject({ globalSystemPrompt: "Keep instructions" })
  })

  test("manages layered instructions and conversation membership", async () => {
    const app = createApp(store)
    const rejectedTopic = await app.request("/api/topics", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Korea trip", systemPrompt: "x".repeat(MAX_SYSTEM_PROMPT_BYTES + 1) }),
    })
    expect(rejectedTopic.status).toBe(400)
    expect(store.listTopics()).toEqual([])

    const createdTopic = await app.request("/api/topics", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Korea trip", systemPrompt: "  Initial itinerary  " }),
    })
    expect(createdTopic.status).toBe(201)
    const topic = (await createdTopic.json()) as { id: string; title: string; systemPrompt: string }
    expect(topic.systemPrompt).toBe("Initial itinerary")
    const updatedTopic = await app.request(`/api/topics/${topic.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ systemPrompt: "Stay on itinerary" }),
    })
    expect(updatedTopic.status).toBe(200)

    const settings = await app.request("/api/chat/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ globalSystemPrompt: "Answer concisely" }),
    })
    expect(settings.status).toBe(200)
    expect(await settings.json()).toMatchObject({ globalSystemPrompt: "Answer concisely" })

    const createdConversation = await app.request("/api/conversations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topicId: topic.id }),
    })
    expect(createdConversation.status).toBe(201)
    const conversation = (await createdConversation.json()) as { conversation: { id: string } }
    const snapshot = await app.request(`/api/conversations/${conversation.conversation.id}`)
    const snapshotBody = await snapshot.json()
    expect(snapshotBody).toMatchObject({
      conversation: { topicId: topic.id },
      topic: { id: topic.id, title: "Korea trip", systemPrompt: "Stay on itinerary" },
    })
    expect(snapshotBody).not.toHaveProperty("conversation.systemPrompt")

    const detached = await app.request(`/api/conversations/${conversation.conversation.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topicId: null }),
    })
    expect(detached.status).toBe(200)
    expect(await detached.json()).not.toHaveProperty("topicId")

    expect((await app.request(`/api/topics/${topic.id}`, { method: "DELETE" })).status).toBe(204)
  })

  test("exports and restores an empty topic", async () => {
    const source = createApp(store)
    const created = await source.request("/api/topics", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Empty notebook" }),
    })
    const topic = (await created.json()) as { id: string }
    expect(
      (
        await source.request(`/api/topics/${topic.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ systemPrompt: "Use source notes" }),
        })
      ).status,
    ).toBe(200)
    const exported = await source.request(`/api/topics/${topic.id}/export`)
    expect(exported.status).toBe(200)

    const targetDirectory = mkdtempSync(join(tmpdir(), "magi-topic-api-target-"))
    const targetStore = new SqliteConversationStore(join(targetDirectory, "magi.db"))
    try {
      const target = createApp(targetStore)
      const restored = await target.request("/api/topics/restore", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: await exported.arrayBuffer(),
      })
      expect(restored.status).toBe(201)
      expect(await restored.json()).toMatchObject({
        topic: { id: topic.id, title: "Empty notebook", systemPrompt: "Use source notes" },
        conversations: [],
      })
    } finally {
      targetStore.close()
      rmSync(targetDirectory, { recursive: true, force: true })
    }
  })
})
