import { mkdtempSync, rmSync, cpSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync, gunzipSync } from "node:zlib"
import { afterEach, expect, test } from "vitest"
import { createEntityId } from "@magi/chat/contracts"
import { SqliteConversationStore } from "../src/sqlite"
import { decodeArchive } from "../src/archive"
import { researchParent } from "./research-behavior"
import { DatabaseSync } from "node:sqlite"

const roots: string[] = []
const stores: SqliteConversationStore[] = []
const open = () => {
  const root = mkdtempSync(join(tmpdir(), "magi-archive-"))
  roots.push(root)
  const store = new SqliteConversationStore(join(root, "magi.db"))
  stores.push(store)
  return { store, root }
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.shutdown()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const fixture = async () => {
  const { store } = open()
  const { conversation, branch } = store.createConversation({ title: "Portable research" })
  const attachment = await store.uploadAttachment({
    conversationId: conversation.id,
    name: "notes.md",
    bytes: Buffer.from("# Research\nORCHID is the launch code."),
  })
  const prompt = store.admitPrompt("local", {
    conversationId: conversation.id,
    branchId: branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: "archive-source",
    text: "Find the code",
    sentAt: "2026-03-08T06:59:59.000Z",
    timeZone: "America/New_York",
    model: { provider: "openai", model: "gpt-fixture" },
    attachmentIds: [attachment.id],
  })
  store.claimRun(prompt.run.id)
  store.persistToolCalls(prompt.run.id, {
    assistantMessageId: createEntityId(),
    calls: [
      {
        partId: createEntityId(),
        toolCallId: "search",
        name: "webfetch",
        input: { url: "https://example.test/evidence" },
      },
    ],
  })
  store.settleToolCall(prompt.run.id, {
    toolCallId: "search",
    result: {
      url: "https://example.test/evidence",
      finalUrl: "https://example.test/evidence",
      content: "Evidence",
      start: 0,
      end: 8,
      totalCharacters: 8,
      hasMore: false,
      sourceTruncated: false,
    },
  })
  store.completeRun(prompt.run.id, {
    assistantMessageId: createEntityId(),
    provider: "openai",
    model: "gpt-fixture",
    finishReason: "stop",
    usage: { inputTokens: 3, outputTokens: 4 },
    providerMetadata: { provider: { native: "opaque-private" } },
    parts: [{ id: createEntityId(), content: { type: "text", text: "ORCHID" } }],
  })
  return { store, conversation, branch, attachment }
}

test("research archives restore child-first ordering with valid foreign keys and no resumed execution", async () => {
  const source = open().store
  const { input } = await researchParent(source)
  const child = await source.admitResearchChild(input)
  const value = JSON.parse(gunzipSync(await source.exportConversation(input.conversationId, "archive")).toString())
  value.snapshot.branches.reverse()
  value.snapshot.runs.reverse()
  const bytes = gzipSync(JSON.stringify(value))
  const target = open()
  const restored = await target.store.restoreConversation(bytes)
  expect(restored.branches).toContainEqual(child.branch)
  expect(restored.runs.every((run) => run.status === "interrupted")).toBe(true)
  expect(target.store.listPendingRuns()).toEqual([])
  expect(await target.store.restoreConversation(bytes)).toEqual(restored)
  const inspected = new DatabaseSync(join(target.root, "magi.db"))
  try {
    expect(inspected.prepare("PRAGMA foreign_key_check").all()).toEqual([])
  } finally {
    inspected.close()
  }
})

test("research archive rejects invalid parent calls and duplicate per-run tool IDs", async () => {
  const source = open().store
  const { input } = await researchParent(source)
  await source.admitResearchChild(input)
  const bytes = await source.exportConversation(input.conversationId, "archive")
  for (const mutation of ["missing", "non-task", "foreign-branch", "foreign-run", "duplicate-call"] as const) {
    const value = JSON.parse(gunzipSync(bytes).toString())
    const branch = value.snapshot.branches.find((branch: { kind?: string }) => branch.kind === "research")
    const checkpoint = value.snapshot.messages.find((entry: { parts: Array<{ content: { type: string } }> }) =>
      entry.parts.some((part) => part.content.type === "tool-call"),
    )
    if (mutation === "missing") branch.parentToolCallId = "missing"
    if (mutation === "non-task")
      checkpoint.parts.forEach((part: { content: { name: string } }) => {
        part.content.name = "webfetch"
      })
    if (mutation === "foreign-branch") {
      checkpoint.message.branchId = branch.id
      checkpoint.message.sequence = 1
    }
    if (mutation === "foreign-run") {
      const parent = value.snapshot.runs.find((run: { id: string }) => run.id === branch.parentRunId)
      const unrelatedRunId = createEntityId()
      value.snapshot.runs.push({ ...parent, id: unrelatedRunId, assistantMessageId: undefined })
      branch.parentRunId = unrelatedRunId
    }
    if (mutation === "duplicate-call") {
      const calls = checkpoint.parts.filter((part: { content: { type: string } }) => part.content.type === "tool-call")
      calls[1].content.toolCallId = calls[0].content.toolCallId
    }
    const target = open().store
    await expect(target.restoreConversation(gzipSync(JSON.stringify(value)))).rejects.toThrow()
    expect(target.listConversations()).toEqual([])
  }
})

test("archive restores original IDs, files, normalized tools, usage and restart state without opaque metadata", async () => {
  const source = await fixture()
  const bytes = await source.store.exportConversation(source.conversation.id, "archive")
  expect(gunzipSync(bytes).toString()).not.toContain("opaque-private")
  const { store, root } = open()
  const restored = await store.restoreConversation(bytes)
  expect(restored.conversation.id).toBe(source.conversation.id)
  expect(restored.conversation.syncMode).toBe("local")
  expect(restored.messages[0]?.message).toMatchObject({
    sentAt: "2026-03-08T06:59:59.000Z",
    timeZone: "America/New_York",
  })
  expect(restored.messages.at(-1)?.message.usage).toEqual({ inputTokens: 3, outputTokens: 4 })
  expect(JSON.stringify(restored)).toContain("https://example.test/evidence")
  expect(
    restored.messages.flatMap(({ parts }) => parts).find(({ content }) => content.type === "tool-result")?.content,
  ).toMatchObject({
    result: {
      start: 0,
      end: 8,
      totalCharacters: 8,
      hasMore: false,
      sourceTruncated: false,
    },
  })
  expect((await store.getAttachmentMaterial(source.attachment.id)).bytes).toEqual(
    Buffer.from("# Research\nORCHID is the launch code."),
  )
  expect(await store.restoreConversation(bytes)).toEqual(restored)
  store.close()
  const reopened = new SqliteConversationStore(join(root, "magi.db"))
  stores.push(reopened)
  expect(await reopened.restoreConversation(bytes)).toEqual(restored)
  reopened.deleteConversation(restored.conversation.id)
  await expect(reopened.restoreConversation(bytes)).rejects.toThrow("cannot resurrect")
})

test("restore preserves staged undo and interrupts pending execution without scheduling it", async () => {
  const source = await fixture()
  source.store.undo({ conversationId: source.conversation.id, branchId: source.branch.id })
  const target = open().store
  const restored = await target.restoreConversation(
    await source.store.exportConversation(source.conversation.id, "archive"),
  )
  expect(restored.revertBoundaries).toEqual(source.store.getConversation(source.conversation.id)?.revertBoundaries)
  expect(target.redo({ conversationId: source.conversation.id, branchId: source.branch.id }).boundary).toBeUndefined()
  const pending = source.store.createConversation({})
  source.store.admitPrompt("local", {
    conversationId: pending.conversation.id,
    branchId: pending.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: "pending",
    text: "Hold",
    model: { provider: "google", model: "gemini-fixture" },
  })
  const second = await target.restoreConversation(
    await source.store.exportConversation(pending.conversation.id, "archive"),
  )
  expect(second.runs[0]?.status).toBe("interrupted")
  expect(target.listPendingRuns()).toEqual([])
})

test("archive removes server-owned pause state from interrupted runs", async () => {
  const source = open().store
  const created = source.createConversation({})
  const admitted = source.admitPrompt("local", {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: "paused",
    text: "Hold",
    model: { provider: "openai", model: "gpt-fixture" },
  })
  const running = source.claimRun(admitted.run.id).run
  source.pauseRun(running.id, {
    expectedExecutionGeneration: running.executionGeneration,
    expectedCheckpointRevision: running.checkpointRevision,
    pauseReason: "user_requested",
    resumeKind: "continue",
    checkpoint: {
      phase: "before-provider",
      modelSteps: 0,
      toolCallCount: 0,
      synthesisRequested: false,
      inactivityRetryUsed: false,
      afterSequence: 0,
      partialMessageIds: [],
    },
  })

  const exported = await decodeArchive(await source.exportConversation(created.conversation.id, "archive"))
  expect(exported.snapshot.runs[0]).toMatchObject({
    status: "interrupted",
    errorCode: "archive_paused",
  })
  expect(exported.snapshot.runs[0]?.pauseReason).toBeUndefined()
  expect(exported.snapshot.runs[0]?.resumeKind).toBeUndefined()
  expect(exported.snapshot.runs[0]?.checkpoint).toBeUndefined()

  const restored = await open().store.restoreConversation(
    await source.exportConversation(created.conversation.id, "archive"),
  )
  expect(restored.runs[0]?.pauseReason).toBeUndefined()
  expect(restored.runs[0]?.resumeKind).toBeUndefined()
})

// Multiple validation attempts plus real extraction on the final successful restore exceed 5s on loaded CI.
test("corrupt files, versions, references, cycles and collisions leave no partial conversation", async () => {
  const source = await fixture()
  const bytes = await source.store.exportConversation(source.conversation.id, "archive")
  const target = open().store
  const decoded = await decodeArchive(bytes)
  const variants = [
    { ...decoded, version: 2 },
    { ...decoded, attachments: decoded.attachments.map((a) => ({ ...a, base64: "AAAA" })) },
    {
      ...decoded,
      attachments: decoded.attachments.map((a) => ({ ...a, metadata: { ...a.metadata, name: "../../auth.json" } })),
    },
    {
      ...decoded,
      snapshot: {
        ...decoded.snapshot,
        branches: decoded.snapshot.branches.map((b) => ({ ...b, parentBranchId: b.id })),
      },
    },
    {
      ...decoded,
      snapshot: { ...decoded.snapshot, messages: [...decoded.snapshot.messages, decoded.snapshot.messages[0]] },
    },
  ]
  for (const variant of variants) {
    await expect(target.restoreConversation(gzipSync(JSON.stringify(variant)))).rejects.toThrow()
    expect(target.listConversations()).toEqual([])
  }
  await expect(source.store.restoreConversation(bytes)).rejects.toThrow("already in use")
  await expect(target.restoreConversation(bytes.subarray(0, bytes.length - 10))).rejects.toThrow()
  expect(target.listConversations()).toEqual([])
  expect((await target.restoreConversation(bytes)).conversation.id).toBe(source.conversation.id)
}, 15_000)

test("Markdown is readable and JSON excludes opaque continuation data", async () => {
  const source = await fixture()
  const markdown = Buffer.from(await source.store.exportConversation(source.conversation.id, "markdown")).toString()
  expect(markdown).toContain("# Portable research")
  expect(markdown).toContain("https://example.test/evidence")
  expect(markdown).toContain("notes.md")
  const json = Buffer.from(await source.store.exportConversation(source.conversation.id, "json")).toString()
  expect(JSON.parse(json).messages).toHaveLength(4)
  expect(json).not.toContain("opaque-private")
})

test("conversation archives omit local session instructions while restoring detached from their topic", async () => {
  const source = open().store
  const createdTopic = source.createTopic({ title: "Portable topic" })
  const topic = source.updateTopic(createdTopic.id, { systemPrompt: "Topic prompt" })
  const created = source.createConversation({ title: "Prompted", topicId: topic.id })
  source.updateLocalSessionPrompt(created.conversation.id, "Private local session instructions")
  const bytes = await source.exportConversation(created.conversation.id, "archive")
  const json = JSON.parse(Buffer.from(await source.exportConversation(created.conversation.id, "json")).toString())
  expect(gunzipSync(bytes).toString()).not.toContain("Private local session instructions")
  expect(JSON.stringify(json)).not.toContain("Private local session instructions")
  expect(json.conversation.topicId).toBeUndefined()
  expect(json.topic).toBeUndefined()
  const target = open().store
  const restored = await target.restoreConversation(bytes)
  expect(restored.conversation).not.toHaveProperty("systemPrompt")
  expect(target.getLocalSessionPrompt(restored.conversation.id)).toBeNull()
  expect(restored.topic).toBeUndefined()
})

test("topic archives round trip empty and non-empty topics", async () => {
  const source = open().store
  const createdEmpty = source.createTopic({ title: "Empty" })
  const empty = source.updateTopic(createdEmpty.id, { systemPrompt: "Empty prompt" })
  const emptyBytes = await source.exportTopic(empty.id)
  const target = open().store
  expect(await target.restoreTopic(emptyBytes)).toEqual({ topic: empty, conversations: [] })
  expect(await target.restoreTopic(emptyBytes)).toEqual({ topic: empty, conversations: [] })
  target.deleteTopic(empty.id)
  await expect(target.restoreTopic(emptyBytes)).rejects.toThrow("cannot resurrect")

  const createdPopulated = source.createTopic({ title: "Populated" })
  const populated = source.updateTopic(createdPopulated.id, { systemPrompt: "Topic prompt" })
  const created = source.createConversation({ title: "Member", topicId: populated.id })
  const topicBytes = await source.exportTopic(populated.id)
  const restored = await target.restoreTopic(topicBytes)
  expect(restored.topic).toEqual(populated)
  expect(restored.conversations[0]?.conversation).toMatchObject({ id: created.conversation.id, topicId: populated.id })
  expect(restored.conversations[0]?.conversation).not.toHaveProperty("systemPrompt")
  expect(await target.restoreTopic(topicBytes)).toEqual(restored)
  const extra = target.createConversation({ title: "Later member", topicId: populated.id })
  expect((await target.restoreTopic(topicBytes)).conversations.map(({ conversation }) => conversation.id)).toEqual([
    created.conversation.id,
  ])
  await target.deleteConversation(extra.conversation.id)
})

test("deleting a topic detaches deleted conversations but rejects live members", async () => {
  const { store } = open()
  const topic = store.createTopic({ title: "Lifecycle" })
  const member = store.createConversation({ topicId: topic.id })
  expect(() => store.deleteTopic(topic.id)).toThrow()
  store.deleteConversation(member.conversation.id)
  expect(() => store.deleteTopic(topic.id)).not.toThrow()
  expect(store.getTopic(topic.id)).toBeUndefined()
})

test("cold database and attachment backup reopens as an independent installation", async () => {
  const source = await fixture()
  const sourceDirectory = roots.at(-1)!
  source.store.close()
  const targetDirectory = mkdtempSync(join(tmpdir(), "magi-cold-restore-"))
  roots.push(targetDirectory)
  for (const name of ["magi.db", "magi.db-wal", "magi.db-shm", "attachments"]) {
    if (existsSync(join(sourceDirectory, name)))
      cpSync(join(sourceDirectory, name), join(targetDirectory, name), { recursive: true })
  }
  const restored = new SqliteConversationStore(join(targetDirectory, "magi.db"))
  stores.push(restored)
  expect(restored.getConversation(source.conversation.id)?.messages.at(-1)?.message.usage).toEqual({
    inputTokens: 3,
    outputTokens: 4,
  })
  expect(Buffer.from((await restored.getAttachmentMaterial(source.attachment.id)).bytes!).toString()).toContain(
    "ORCHID",
  )
})
