import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { SqliteConversationStore } from "@magi/storage"
import type { MagiSettings, ModelSelection, ProviderCredential, ProviderCatalogResponse } from "@magi/chat/contracts"
import { createMobileApi } from "../../../apps/mobile/src/mobile-api"
import { createChatWorkspace } from "../../../apps/mobile/src/chat-workspace"
import { createApp } from "../src/app"
import { providerStatuses } from "../src/provider-auth"

const model: ModelSelection = { provider: "anthropic", model: "fixture-model" }
const catalog: ProviderCatalogResponse = {
  source: "built-in",
  fetchedAt: "2026-11-11T00:00:00.000Z",
  stale: false,
  providers: [
    {
      id: "anthropic",
      name: "Anthropic",
      environmentVariables: [],
      capabilities: { catalog: true, credentials: true, execution: true, protocols: ["messages"] },
      models: [
        {
          id: model.model,
          name: "Fixture",
          inputModalities: ["text"],
          outputModalities: ["text"],
          reasoning: false,
          toolCalling: true,
          attachment: false,
        },
      ],
    },
  ],
}

const fixture = () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-mobile-settings-"))
  const store = new SqliteConversationStore(join(directory, "magi.db"))
  const credentials: Record<string, ProviderCredential> = {}
  const sessionPrompts = new Map<string, string | null>()
  let exa: string | undefined
  const app = createApp(store, {
    providerCatalog: { get: async () => catalog },
    providerAuth: {
      set: (id, value) => {
        credentials[id] = value
      },
      remove: (id) => {
        delete credentials[id]
      },
      statuses: () => providerStatuses(credentials, {}),
      isModelAllowed: () => true,
    },
    researchAuth: {
      set: (value) => {
        exa = value
      },
      remove: () => {
        exa = undefined
      },
      status: () => ({ provider: "exa", configured: Boolean(exa), ...(exa ? { source: "stored" as const } : {}) }),
    },
    localSessionPrompt: {
      get: (id) => sessionPrompts.get(id) ?? null,
      update: (id, value) => {
        sessionPrompts.set(id, value)
        return value
      },
    },
  })
  const api = createMobileApi({ mode: "local", origin: "http://127.0.0.1:4121" }, async (url, init) => {
    expect(init.credentials).toBe("omit")
    expect(init.redirect).toBe("error")
    expect(init.headers).not.toHaveProperty("authorization")
    return app.fetch(new Request(url, init))
  })
  const workspace = createChatWorkspace(api)
  onTestFinished(() => {
    workspace.suspend()
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return { api, workspace, store }
}

test("mobile setup connects providers, refreshes models, saves instructions and council, and removes keys", async () => {
  const { api, workspace } = fixture()
  expect(await api.createProviderManagement()).toEqual({
    mode: "local",
    url: "http://127.0.0.1:4121/connect/providers",
  })
  await workspace.load()
  expect(workspace.getSnapshot().models).toEqual([])
  await api.setProviderKey("anthropic", { type: "api", key: "fixture-provider-key" })
  await api.setResearchKey("fixture-research-key")
  await workspace.load()
  expect(workspace.getSnapshot().models[0]?.selection).toEqual(model)
  expect((await api.getResearchStatus()).search).toMatchObject({ configured: true, source: "stored" })
  expect(JSON.stringify(await api.listProviders())).not.toContain("fixture-provider-key")
  const magi: MagiSettings = {
    approvalStrictness: "strict",
    melchior: { model, approvalStrictness: "lenient" },
    balthasar: { model, instructions: "Check consequences", approvalStrictness: "balanced" },
    casper: { model, approvalStrictness: "strict" },
  }
  await workspace.saveSettings({ globalSystemPrompt: "Answer in Korean", defaultModel: model, magi })
  await workspace.saveSettings({ memoryEnabled: false })
  expect(workspace.getSnapshot().settings?.memory?.enabled).toBe(false)
  await workspace.load()
  expect(workspace.getSnapshot().settings?.memory?.enabled).toBe(false)
  await expect(api.updateChatSettings({ forgetMemory: "all" })).rejects.toMatchObject({ status: 400 })
  await workspace.saveSettings({ memoryEnabled: true })
  expect(await api.getChatSettings()).toMatchObject({
    memory: { enabled: true, entries: [] },
    globalSystemPrompt: "Answer in Korean",
    defaultModel: model,
    magi,
  })
  await expect(
    api.updateChatSettings({ magi: { ...magi, approvalStrictness: "invalid" } as unknown as MagiSettings }),
  ).rejects.toMatchObject({ status: 400 })
  await expect(
    api.updateChatSettings({
      magi: { ...magi, casper: { model, approvalStrictness: "invalid" } } as unknown as MagiSettings,
    }),
  ).rejects.toMatchObject({ status: 400 })
  const topic = await workspace.createTopic("Travel")
  await workspace.saveTopicInstructions(topic.id, "Prefer trains")
  expect(workspace.getSnapshot().topics[0]?.systemPrompt).toBe("Prefer trains")
  const conversation = await api.createConversation({ topicId: topic.id })
  expect(await api.getLocalSessionInstructions(conversation.conversation.id)).toEqual({ sessionPrompt: null })
  await api.updateLocalSessionInstructions(conversation.conversation.id, "Keep this session short")
  expect(await api.getLocalSessionInstructions(conversation.conversation.id)).toEqual({
    sessionPrompt: "Keep this session short",
  })
  await workspace.saveSettings({ globalSystemPrompt: null })
  expect((await api.getChatSettings()).globalSystemPrompt).toBeUndefined()
  expect((await api.getChatSettings()).magi).toEqual(magi)
  await api.removeProviderKey("anthropic")
  await api.removeResearchKey()
  await workspace.load()
  expect(workspace.getSnapshot().models).toEqual([])
  expect((await api.getResearchStatus()).search.configured).toBe(false)
})

test("mobile binary archives round-trip conversations and topics without settings or credentials", async () => {
  const { api, workspace } = fixture()
  const target = fixture()
  const topicTarget = fixture()
  const topic = await api.createTopic({ title: "Portable topic", systemPrompt: "Topic guidance" })
  const conversation = await api.createConversation({ title: "Portable chat", topicId: topic.id })
  await workspace.saveSettings({ globalSystemPrompt: "Server-specific guidance" })
  await api.setProviderKey("anthropic", { type: "api", key: "fixture-private-key" })
  const bytes = await api.exportArchive({ conversationId: conversation.conversation.id, format: "archive" })
  expect([...bytes.slice(0, 2)]).toEqual([0x1f, 0x8b])
  const restored = await target.api.restoreArchive(bytes, false)
  if (!("conversation" in restored)) throw new Error("Expected conversation")
  expect(restored.conversation.id).toBe(conversation.conversation.id)
  expect(restored.conversation.title).toBe("Portable chat")
  const topicBytes = await api.exportArchive({ topicId: topic.id })
  const restoredTopic = await topicTarget.api.restoreArchive(topicBytes, true)
  if (!("conversations" in restoredTopic)) throw new Error("Expected topic")
  expect(restoredTopic.topic.systemPrompt).toBe("Topic guidance")
  expect(restoredTopic.conversations).toHaveLength(1)
  expect(target.store.listConversations()).toHaveLength(1)
  expect(topicTarget.store.listConversations()).toHaveLength(1)
  expect((await target.api.getChatSettings()).globalSystemPrompt).toBeUndefined()
  expect((await target.api.listProviders()).providers.some((item) => item.configured)).toBe(false)
  expect((await api.getChatSettings()).globalSystemPrompt).toBe("Server-specific guidance")
  expect(JSON.stringify(restoredTopic)).not.toContain("fixture-private-key")
  for (const format of ["json", "markdown"] as const) {
    const text = new TextDecoder().decode(
      await api.exportArchive({ conversationId: conversation.conversation.id, format }),
    )
    expect(text).toContain("Portable chat")
    expect(text).not.toContain("fixture-private-key")
  }
  await expect(api.restoreArchive(new Uint8Array([1, 2, 3]), false)).rejects.toMatchObject({ status: 400 })
})
