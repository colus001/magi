import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { SqliteConversationStore } from "@magi/storage"
import type { ModelSelection } from "@magi/chat/contracts"
import { createMobileApi } from "../../../apps/mobile/src/mobile-api"
import { createChatWorkspace, routeDraftKey } from "../../../apps/mobile/src/chat-workspace"
import { navigationItems } from "../../../apps/mobile/src/navigation-items"
import { createApp } from "../src/app"
import { ConversationStreamHub } from "../src/conversation-stream"

const model: ModelSelection = { provider: "openai", model: "fixture-model" }

const fixture = () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-mobile-menu-"))
  const store = new SqliteConversationStore(join(directory, "magi.db"))
  const streams = new ConversationStreamHub(store)
  const app = createApp(store, { streams })
  let beforeCreate: Promise<void> | undefined
  let beforeAdmit: Promise<void> | undefined
  let rejectAdmission = false
  let loseCreateResponse = false
  let creates = 0
  let admissions = 0
  let cancels = 0
  const api = createMobileApi({ mode: "local", origin: "http://127.0.0.1:4121" }, async (url, init) => {
    expect(init.headers).not.toHaveProperty("authorization")
    const path = new URL(url).pathname
    if (path === "/api/catalog") return Response.json({ providers: [] })
    if (path === "/api/providers") return Response.json({ providers: [] })
    if (path === "/api/conversations" && init.method === "POST") {
      creates++
      await beforeCreate
    }
    if (path.endsWith("/prompts")) {
      admissions++
      await beforeAdmit
      if (rejectAdmission) return Response.json({ error: {} }, { status: 400 })
    }
    if (path.endsWith("/cancel")) cancels++
    const response = await app.fetch(new Request(url, init))
    if (loseCreateResponse && path === "/api/conversations" && init.method === "POST")
      throw new TypeError("Create acknowledgement lost")
    return response
  })
  const workspace = createChatWorkspace(api)
  onTestFinished(() => {
    workspace.suspend()
    streams.close()
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return {
    store,
    api,
    workspace,
    holdCreate: (gate: Promise<void>) => {
      beforeCreate = gate
    },
    holdAdmission: (gate: Promise<void>) => {
      beforeAdmit = gate
    },
    rejectAdmission: () => {
      rejectAdmission = true
    },
    loseCreate: () => {
      loseCreateResponse = true
    },
    counts: () => ({ creates, admissions, cancels }),
  }
}

test("new chat is an immediate local draft and first send is admitted exactly once", async () => {
  const f = fixture()
  await f.workspace.load()
  f.workspace.newChat()
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(key, { text: "First question", model })
  expect(f.store.listConversations()).toHaveLength(0)
  expect(f.counts()).toEqual({ creates: 0, admissions: 0, cancels: 0 })
  const first = f.workspace.send(key, model)
  const duplicate = f.workspace.send(key, model)
  expect(await duplicate).toBe(false)
  expect(await first).toBe(true)
  expect(f.counts()).toEqual({ creates: 1, admissions: 1, cancels: 0 })
  const route = f.workspace.getSnapshot().route
  if (route.kind !== "conversation") throw new Error("Expected admitted conversation")
  expect(f.store.getConversation(route.id)?.messages).toHaveLength(1)
  const view = f.workspace.getView(route.id)
  view.start()
  await expect.poll(() => view.getSnapshot().pending).toBeUndefined()
  f.workspace.newChat()
  view.suspend()
  expect(f.counts().cancels).toBe(0)
  expect(f.store.getConversation(route.id)?.runs[0]?.status).toBe("pending")
})

test("explicit conversation re-selection changes entry identity, but drafts and reloads do not", async () => {
  const f = fixture()
  const created = await f.api.createConversation({ title: "Existing history" })
  await f.workspace.load()
  f.workspace.selectConversation(created.conversation.id)
  const entry = f.workspace.getSnapshot().route
  const view = f.workspace.getView(created.conversation.id)
  f.workspace.setDraft(created.conversation.id, { text: "Unsent draft", model })
  await f.workspace.load()
  expect(f.workspace.getSnapshot().route).toBe(entry)
  f.workspace.selectConversation(created.conversation.id)
  expect(f.workspace.getSnapshot().route).not.toBe(entry)
  expect(routeDraftKey(f.workspace.getSnapshot().route)).toBe(created.conversation.id)
  expect(f.workspace.getView(created.conversation.id)).toBe(view)
  expect(f.workspace.getSnapshot().drafts[created.conversation.id]).toEqual({ text: "Unsent draft", model })
  expect(f.counts()).toEqual({ creates: 1, admissions: 0, cancels: 0 })
})

test("navigation retains drafts and a late create cannot steal the selected route or next-turn model", async () => {
  const f = fixture()
  await f.workspace.load()
  const topic = await f.workspace.createTopic("Travel")
  f.workspace.newChat(topic.id)
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(key, { text: "Plan a journey", model })
  let release!: () => void
  f.holdCreate(
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  const sending = f.workspace.send(key, model)
  const nextModel: ModelSelection = { provider: "anthropic", model: "fixture-claude" }
  f.workspace.setDraft(key, { text: "A follow-up draft", model: nextModel })
  f.workspace.newChat()
  const next = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(next, { text: "Another unsent question" })
  release()
  expect(await sending).toBe(true)
  expect(routeDraftKey(f.workspace.getSnapshot().route)).toBe(next)
  const conversation = f.store.listConversations()[0]!
  expect(conversation.topicId).toBe(topic.id)
  const saved = f.store.getConversation(conversation.id)!
  expect(saved.runs[0]?.model).toEqual(model)
  expect(saved.messages[0]?.parts[0]?.content).toEqual({ type: "text", text: "Plan a journey" })
  expect(f.workspace.getSnapshot().drafts[conversation.id]).toMatchObject({
    text: "A follow-up draft",
    model: nextModel,
  })
  expect(f.workspace.getSnapshot().drafts[next]?.text).toBe("Another unsent question")
  const rows = navigationItems(
    f.workspace.getSnapshot().conversations,
    f.workspace.getSnapshot().topics,
    f.workspace.getSnapshot().drafts,
    new Set(),
    "",
  )
  expect(rows.some((item) => item.kind === "draft" && item.key === next)).toBe(true)
})

test("a rejected first prompt retains its draft even if its view mounted and unmounted during admission", async () => {
  const f = fixture()
  await f.workspace.load()
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(key, { text: "Keep this text" })
  let release!: () => void
  f.holdAdmission(
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  f.rejectAdmission()
  const sending = f.workspace.send(key, model)
  await expect.poll(() => f.workspace.getSnapshot().route.kind).toBe("conversation")
  const route = f.workspace.getSnapshot().route
  if (route.kind !== "conversation") throw new Error("Expected new conversation")
  const view = f.workspace.getView(route.id)
  view.start()
  view.suspend()
  f.workspace.newChat()
  release()
  expect(await sending).toBe(false)
  expect(view.getSnapshot().pending).toBeUndefined()
  expect(f.workspace.getSnapshot().drafts[route.id]?.text).toBe("Keep this text")
  expect(f.store.getConversation(route.id)?.messages).toHaveLength(0)
})

test("an ambiguous conversation create is not retried and leaves the original draft available", async () => {
  const f = fixture()
  await f.workspace.load()
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(key, { text: "Unconfirmed create" })
  f.loseCreate()
  expect(await f.workspace.send(key, model)).toBe(false)
  await f.workspace.load()
  expect(f.counts()).toEqual({ creates: 1, admissions: 0, cancels: 0 })
  expect(f.workspace.getSnapshot().drafts[key]?.text).toBe("Unconfirmed create")
  expect(routeDraftKey(f.workspace.getSnapshot().route)).toBe(key)
})

test("empty topics remain navigable, search reveals topic conversations, and ungrouped conversations are not duplicated", async () => {
  const f = fixture()
  const travel = f.store.createTopic({ title: "Travel" })
  const empty = f.store.createTopic({ title: "Reading" })
  const grouped = f.store.createConversation({ title: "Tokyo itinerary", topicId: travel.id })
  const ungrouped = f.store.createConversation({ title: "A standalone question" })
  await f.workspace.load()
  const state = f.workspace.getSnapshot()
  const collapsed = navigationItems(state.conversations, state.topics, state.drafts, new Set(), "")
  expect(collapsed.some((item) => item.kind === "topic" && item.topic.id === empty.id && item.count === 0)).toBe(true)
  expect(collapsed.filter((item) => item.kind === "conversation").map((item) => item.key)).toEqual([
    ungrouped.conversation.id,
  ])
  const expanded = navigationItems(state.conversations, state.topics, state.drafts, new Set([travel.id]), "")
  expect(expanded.filter((item) => item.kind === "conversation")).toHaveLength(2)
  const results = navigationItems(state.conversations, state.topics, state.drafts, new Set(), "Tokyo")
  expect(results.some((item) => item.kind === "topic" && item.topic.id === travel.id && item.expanded)).toBe(true)
  expect(results.some((item) => item.kind === "conversation" && item.conversation.id === grouped.conversation.id)).toBe(
    true,
  )
  expect(
    navigationItems([], [], {}, new Set(), "").some((item) => item.kind === "heading" && item.title === "Topics"),
  ).toBe(false)
})

test("topic and conversation menu mutations settle through actual APIs including empty DELETE responses", async () => {
  const f = fixture()
  const created = f.store.createConversation({ title: "Original title" })
  await f.workspace.load()
  const topic = await f.workspace.createTopic("First topic")
  await f.workspace.renameTopic(topic.id, "Travel plans")
  await f.workspace.moveConversation(created.conversation.id, topic.id)
  await f.workspace.renameConversation(created.conversation.id, "Tokyo ideas")
  expect(f.workspace.getSnapshot().topics[0]?.title).toBe("Travel plans")
  expect(f.store.getConversation(created.conversation.id)?.conversation).toMatchObject({
    title: "Tokyo ideas",
    topicId: topic.id,
  })
  await expect(f.workspace.deleteTopic(topic.id)).rejects.toMatchObject({ status: 409 })
  await f.workspace.moveConversation(created.conversation.id, null)
  expect(f.workspace.getSnapshot().conversations[0]?.topicId).toBeUndefined()
  await f.workspace.deleteTopic(topic.id)
  expect(f.workspace.getSnapshot().topics).toHaveLength(0)
  await f.workspace.setDefaultModel(model)
  expect(f.store.getChatSettings().defaultModel).toEqual(model)
  await f.workspace.setDefaultModel()
  expect(f.store.getChatSettings().defaultModel).toBeUndefined()
  await f.workspace.deleteConversation(created.conversation.id)
  expect(f.workspace.getSnapshot().conversations).toHaveLength(0)
})

test("deleting an empty topic preserves its unsent draft as an ungrouped chat", async () => {
  const f = fixture()
  await f.workspace.load()
  const topic = await f.workspace.createTopic("Temporary")
  f.workspace.newChat(topic.id)
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(key, { text: "Keep my draft" })
  await f.workspace.deleteTopic(topic.id)
  expect(f.workspace.getSnapshot().drafts[key]).toMatchObject({ text: "Keep my draft", topicId: undefined })
  expect(f.workspace.getSnapshot().route).toMatchObject({ kind: "draft", topicId: undefined })
})

test("view suspension cannot replace a freshly renamed conversation with an older snapshot", async () => {
  const f = fixture()
  const created = f.store.createConversation({ title: "Original" })
  await f.workspace.load()
  const view = f.workspace.getView(created.conversation.id)
  view.start()
  await expect.poll(() => view.getSnapshot().snapshot).toBeDefined()
  await f.workspace.renameConversation(created.conversation.id, "Renamed")
  view.suspend()
  expect(f.workspace.getSnapshot().conversations[0]?.title).toBe("Renamed")
})

test("leaving a settled view releases its transcript while retaining drafts and reloading durable history", async () => {
  const f = fixture()
  const created = f.store.createConversation({ title: "Release native view" })
  const id = created.conversation.id
  await f.workspace.load()
  f.workspace.setDraft(id, { text: "Keep the next question", model })
  const view = f.workspace.getView(id)
  view.start()
  await expect.poll(() => view.getSnapshot().snapshot).toBeDefined()
  f.workspace.releaseView(id, view)
  const reopened = f.workspace.getView(id)
  expect(reopened).not.toBe(view)
  expect(reopened.getSnapshot().snapshot).toBeUndefined()
  expect(f.workspace.getSnapshot().drafts[id]?.text).toBe("Keep the next question")
  reopened.start()
  await expect.poll(() => reopened.getSnapshot().snapshot?.conversation.title).toBe("Release native view")
  f.workspace.releaseView(id, view)
  expect(f.workspace.getView(id)).toBe(reopened)
  expect(reopened.getSnapshot().connection).toBe("connected")
  expect(f.counts().cancels).toBe(0)
})

test("leaving a view retains unresolved admission receipts and never cancels their server run", async () => {
  const f = fixture()
  await f.workspace.load()
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(key, { text: "Original question" })
  expect(await f.workspace.send(key, model)).toBe(true)
  const route = f.workspace.getSnapshot().route
  if (route.kind !== "conversation") throw new Error("Expected a conversation")
  const view = f.workspace.getView(route.id)
  const request = view.getSnapshot().pending?.request
  expect(request).toBeDefined()
  f.workspace.releaseView(route.id, view)
  expect(f.workspace.getView(route.id)).toBe(view)
  expect(view.getSnapshot().pending).toMatchObject({ request, status: "uncertain" })
  view.start()
  await expect.poll(() => view.getSnapshot().pending).toBeUndefined()
  f.workspace.releaseView(route.id, view)
  expect(f.workspace.getView(route.id)).not.toBe(view)
  expect(f.store.getConversation(route.id)?.messages).toHaveLength(1)
  expect(f.counts().cancels).toBe(0)
  expect(f.counts().admissions).toBe(1)
})
