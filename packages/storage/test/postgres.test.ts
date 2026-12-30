import { createHash, randomUUID } from "node:crypto"
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { gzipSync } from "node:zlib"
import { Pool } from "pg"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest"
import {
  createEntityId,
  type AdmitPromptRequest,
  type CompleteRunRequest,
  type ConversationEventRecord,
  type CreateConversationResponse,
  type MessageID,
  type PartID,
  type PersistToolCallsRequest,
  type RetryRunRequest,
  type RunID,
} from "@magi/chat/contracts"
import {
  ActiveRunError,
  ArchiveError,
  AttachmentError,
  BranchNotFoundError,
  ConversationNotFoundError,
  EntityIdConflictError,
  IdempotencyConflictError,
  RunNotFoundError,
  RunStateError,
  StorageQuotaError,
  ToolCallStateError,
  createPostgresConversationStore,
  type PostgresConversationStore,
  type PostgresConversationStoreOptions,
} from "../src"
import { SqliteConversationStore } from "../src/sqlite"
import { POSTGRES_SCHEMA_VERSION } from "../src/postgres"
import { archiveHash, decodeArchive, encodeArchive } from "../src/archive"
import { researchBehavior, researchParent } from "./research-behavior"
import { titleBehavior } from "./title-behavior"
import { topicBehavior } from "./topic-behavior"
import { videoMp4 } from "./video-fixture"
import { mediaBehavior, mediaScenarios, mediaImage } from "./media-behavior"
import { createPostgresMediaMaintenance } from "../src/media-cleanup"
import { attachmentPolicy } from "../src/attachment-policy"
import { draftAttachmentBehavior } from "./draft-behavior"
import { revertRecoveryBehavior } from "./revert-recovery-behavior"
import { magiBehavior, magiSettings } from "./magi-behavior"
import { timingBehavior } from "./timing-behavior"
import { historyBehavior } from "./history-behavior"

// Barriers pause real filesystem operations; PostgreSQL and extraction are never mocked.
const hooks = vi.hoisted(() => ({
  published: undefined as (() => Promise<void>) | undefined,
  reading: undefined as (() => Promise<void>) | undefined,
}))
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>()
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      await actual.rename(...args)
      await hooks.published?.()
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      await hooks.reading?.()
      return actual.readFile(...args)
    },
  }
})

const url = process.env.MAGI_TEST_POSTGRES_URL
describe.skipIf(!url)("PostgreSQL conversation storage", () => {
  const schema = `magi_test_${randomUUID().replaceAll("-", "")}`
  const extraSchemas: string[] = []
  let admin: Pool
  let root: string
  let ownerId: string
  let first: PostgresConversationStore
  revertRecoveryBehavior(() => first)
  magiBehavior(() => first)
  timingBehavior(() => first)
  historyBehavior(() => first)
  let peer: PostgresConversationStore
  let other: PostgresConversationStore
  const stores: PostgresConversationStore[] = []
  test("memory settlements use the owner lock and never overwrite a concurrent preference deletion", async () => {
    const { parent } = await researchParent(first, "memory")
    const entry = { id: createEntityId(), kind: "other" as const, text: "Research" }
    const write = {
      generation: parent.run.executionGeneration,
      memory: { enabled: true, revision: 1, entries: [entry] },
    }
    const save = { toolCallId: "task-1", result: { saved: true } }
    await first.settleToolCall(parent.run.id, save, write)
    expect((await peer.getChatSettings()).memory?.entries).toEqual([entry])
    expect((await other.getChatSettings()).memory?.entries).toEqual([])
    await peer.updateChatSettings({ forgetMemory: entry.id })
    await first.settleToolCall(parent.run.id, save, write)
    const stale = await first.settleToolCall(
      parent.run.id,
      { ...save, toolCallId: "task-2" },
      {
        ...write,
        memory: { ...write.memory, revision: 2 },
      },
    )
    expect(stale.result).toEqual({ saved: false })
    expect((await first.getChatSettings()).memory?.entries).toEqual([])
  })
  test("conversation search never returns another owner's titles or messages", async () => {
    const { conversation } = await first.createConversation({ title: "private itinerary" })
    const { conversation: current } = await other.createConversation({})
    await researchParent(first)
    expect(await other.searchConversations("itinerary", current.id)).toEqual([])
    expect(await other.searchConversations("Research", current.id)).toEqual([])
    expect(await peer.searchConversations("Research", conversation.id)).toHaveLength(1)
  })
  test("Magi configuration is isolated to its cloud owner", async () => {
    await first.updateChatSettings({ magi: magiSettings, defaultModel: magiSettings.melchior.model })
    expect((await other.getChatSettings()).magi).toBeUndefined()
    expect((await other.getChatSettings()).defaultModel).toBeUndefined()
    expect((await peer.getChatSettings()).defaultModel).toEqual(magiSettings.melchior.model)
  })
  test("v10 upgrades preserve settings and allow saving a council with one model for every persona", async () => {
    const fresh = `magi_test_${randomUUID().replaceAll("-", "")}`
    extraSchemas.push(fresh)
    const draft = await open(ownerId, { schema: fresh })
    await draft.updateChatSettings({ globalSystemPrompt: "Keep these instructions", magi: magiSettings })
    await draft.shutdown()
    await admin.query(`ALTER TABLE "${fresh}".magi_chat_settings DROP COLUMN default_model, DROP COLUMN memory;
      DELETE FROM "${fresh}".magi_schema_migrations WHERE version > 10`)
    const upgraded = await open(ownerId, { schema: fresh })
    expect((await upgraded.getChatSettings()).memory).toEqual({ enabled: true, entries: [], revision: 0 })
    expect(await upgraded.getChatSettings()).toMatchObject({
      globalSystemPrompt: "Keep these instructions",
      magi: magiSettings,
    })
    const member = { model: { provider: "deepseek" as const, model: "deepseek-v4.1-flash" } }
    const council = { melchior: member, balthasar: member, casper: member }
    await upgraded.updateChatSettings({ magi: council })
    await upgraded.shutdown()
    const reopened = await open(ownerId, { schema: fresh })
    expect(await reopened.getChatSettings()).toMatchObject({
      globalSystemPrompt: "Keep these instructions",
      magi: council,
    })
    expect(await (await open(randomUUID(), { schema: fresh })).getChatSettings()).not.toHaveProperty("magi")
  })
  const open = async (owner = ownerId, overrides: Partial<PostgresConversationStoreOptions> = {}) => {
    const store = await createPostgresConversationStore({
      connectionString: url,
      schema,
      ownerId: owner,
      attachmentDirectory: root,
      ...overrides,
    })
    stores.push(store)
    return store
  }
  test("draft uploads cannot cross owners and are claimed in the prompt transaction", async () => {
    let clock = Date.parse("2030-01-01T00:00:00Z")
    const isolated = await open(randomUUID(), { now: () => new Date(clock) })
    await draftAttachmentBehavior(isolated, () => {
      clock += 86_400_000
    })
    const draft = await first.uploadAttachment({ name: "private-draft.txt", bytes: Buffer.from("private") })
    expect(await other.getAttachment(draft.id)).toBeUndefined()
    await expect(other.getAttachmentMaterial(draft.id)).rejects.toBeInstanceOf(AttachmentError)
  }, 15_000)
  test.each(mediaScenarios)("temporary media: %s", async (scenario) => {
    const id = randomUUID()
    await mediaBehavior(scenario, async (now) => ({
      store: await open(id, { now }),
      blobPath: (hash) => join(root, createHash("sha256").update(id).digest("hex"), hash),
    }))
  })

  test("videos retain original bytes with owner isolation and configurable content limits", async () => {
    const created = await first.createConversation({})
    const video = await first.uploadAttachment({
      conversationId: created.conversation.id,
      name: "clip.mp4",
      bytes: videoMp4,
    })
    expect(video.mediaType).toBe("video/mp4")
    expect((await peer.getAttachmentMaterial(video.id)).bytes).toEqual(videoMp4)
    expect(await other.getAttachment(video.id)).toBeUndefined()
    await expect(other.getAttachmentMaterial(video.id)).rejects.toBeInstanceOf(AttachmentError)
    const source = new SqliteConversationStore(join(root, "video-source", "magi.db"))
    const imported = source.createConversation({})
    const importedVideo = await source.uploadAttachment({
      conversationId: imported.conversation.id,
      name: "clip.mp4",
      bytes: videoMp4,
    })
    const archive = await source.exportConversation(imported.conversation.id, "archive")
    source.close()
    const limited = await open(randomUUID(), { maxVideoBytes: videoMp4.length - 1 })
    const target = await limited.createConversation({})
    await expect(
      limited.uploadAttachment({ conversationId: target.conversation.id, name: "clip.mp4", bytes: videoMp4 }),
    ).rejects.toMatchObject({ code: "attachment_too_large" })
    await expect(limited.restoreConversation(archive)).rejects.toMatchObject({ code: "attachment_too_large" })
    expect(await limited.getConversation(imported.conversation.id)).toBeUndefined()
    const restored = await open(randomUUID())
    await restored.restoreConversation(archive)
    expect((await restored.getAttachmentMaterial(importedVideo.id)).bytes).toEqual(videoMp4)
  }, 15_000)

  test("server-wide maintenance removes inactive owners media and preserves active run pins", async () => {
    const isolated = `magi_test_${randomUUID().replaceAll("-", "")}`
    extraSchemas.push(isolated)
    let clock = Date.parse("2030-01-01T00:00:00Z")
    const now = () => new Date(clock)
    const inactiveId = randomUUID()
    const inactive = await open(inactiveId, { now, schema: isolated })
    const created = await inactive.createConversation({})
    const image = await inactive.uploadAttachment({
      conversationId: created.conversation.id,
      name: "expired.png",
      bytes: mediaImage,
    })
    await inactive.shutdown()
    const activeId = randomUUID()
    const active = await open(activeId, { now, schema: isolated })
    const other = await active.createConversation({})
    const held = await active.uploadAttachment({
      conversationId: other.conversation.id,
      name: "held.png",
      bytes: mediaImage,
    })
    const admitted = await active.admitPrompt(activeId, {
      conversationId: other.conversation.id,
      branchId: other.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "google", model: "gemini" },
      text: "Inspect",
      attachmentIds: [held.id],
    })
    clock += 86_400_000
    const maintenance = createPostgresMediaMaintenance({
      connectionString: url!,
      schema: isolated,
      attachmentDirectory: root,
      policy: attachmentPolicy(),
      now,
    })
    try {
      expect(await maintenance.cleanup()).toMatchObject({ expired: 1, removed: 1, failed: 0 })
      await expect(
        stat(join(root, createHash("sha256").update(inactiveId).digest("hex"), image.sha256)),
      ).rejects.toMatchObject({ code: "ENOENT" })
      expect((await active.getAttachmentMaterial(held.id, { runId: admitted.run.id })).bytes).toEqual(mediaImage)
      await active.finishRun(admitted.run.id, { status: "cancelled" })
      expect(await maintenance.cleanup()).toMatchObject({ expired: 1, removed: 1, failed: 0 })
    } finally {
      await maintenance.close()
    }
  })

  test("cleanup cannot race a peer same-hash publication", async () => {
    let clock = Date.parse("2030-01-01T00:00:00Z")
    const id = randomUUID()
    const writer = await open(id, { now: () => new Date(clock) })
    const collector = await open(id, { now: () => new Date(clock) })
    const firstConversation = await writer.createConversation({})
    const secondConversation = await writer.createConversation({})
    const old = await writer.uploadAttachment({
      conversationId: firstConversation.conversation.id,
      name: "old.png",
      bytes: mediaImage,
    })
    clock += 86_400_000
    const barrier = gate()
    let entered = false
    hooks.published = async () => {
      entered = true
      await barrier.promise
    }
    const uploading = writer.uploadAttachment({
      conversationId: secondConversation.conversation.id,
      name: "new.png",
      bytes: mediaImage,
    })
    try {
      await expect.poll(() => entered, { timeout: 5_000 }).toBe(true)
      expect(await collector.cleanupMedia()).toMatchObject({ expired: 0, removed: 0 })
    } finally {
      hooks.published = undefined
      barrier.release()
    }
    const current = await uploading
    expect(await collector.cleanupMedia()).toMatchObject({ expired: 1, removed: 0 })
    expect((await collector.getAttachmentMaterial(current.id)).bytes).toEqual(mediaImage)
    expect((await collector.getAttachment(old.id))?.expiredAt).toBeTruthy()
  }, 15_000)
  beforeAll(async () => {
    admin = new Pool({ connectionString: url })
    root = await mkdtemp(join(tmpdir(), "magi-pg-test-"))
  })
  researchBehavior(
    () => first,
    async () => {
      await first.shutdown()
      first = await open()
    },
  )

  titleBehavior(
    () => first,
    async () => {
      await first.shutdown()
      first = await open()
    },
  )
  topicBehavior(
    () => first,
    async () => {
      await first.shutdown()
      first = await open()
    },
  )
  test("created topic instructions remain owner-scoped", async () => {
    const topic = await first.createTopic({ title: "Private topic", systemPrompt: "Owner instructions" })
    expect(await peer.getTopic(topic.id)).toEqual(topic)
    expect(await other.getTopic(topic.id)).toBeUndefined()
    expect(await other.listTopics()).not.toContainEqual(topic)
    await expect(other.updateTopic(topic.id, { systemPrompt: "Other owner" })).rejects.toMatchObject({
      code: "topic_not_found",
    })
    expect(await first.getTopic(topic.id)).toEqual(topic)
  })

  test.each(["title-only", "topic-only", "title-and-topic", "topic-removal", "manual-topic-only"] as const)(
    "conversation metadata updates persist %s changes with the correct title source",
    async (scenario) => {
      const originalTopic = await first.createTopic({ title: "Original topic" })
      const nextTopic = await first.createTopic({ title: "Next topic" })
      const manual = scenario === "manual-topic-only"
      const created = await first.createConversation({
        topicId: originalTopic.id,
        ...(manual ? { title: "Existing manual title" } : {}),
      })
      const changesTitle = scenario === "title-only" || scenario === "title-and-topic"
      const topicId = scenario === "topic-removal" ? null : nextTopic.id
      const updated = await first.updateConversationMetadata(created.conversation.id, {
        ...(changesTitle ? { title: "  Updated title  " } : {}),
        ...(scenario !== "title-only" ? { topicId } : {}),
      })
      const title = changesTitle ? "Updated title" : created.conversation.title
      expect(updated.title).toBe(title)
      const persisted = await peer.getConversation(created.conversation.id)
      expect(persisted?.conversation.title).toBe(title)
      expect(persisted?.conversation.topicId).toBe(
        scenario === "title-only" ? originalTopic.id : (topicId ?? undefined),
      )
      const result = await admin.query(
        `SELECT title_source FROM "${schema}".magi_conversations WHERE owner_id=$1 AND id=$2`,
        [ownerId, created.conversation.id],
      )
      expect(result.rows).toEqual([{ title_source: changesTitle || manual ? "manual" : "automatic" }])
    },
  )

  test("title jobs resolve the owning run model without exposing jobs across accounts", async () => {
    const created = await first.createConversation({})
    const input = {
      ...prompt(created),
      model: { provider: "openai" as const, model: "gpt-5", protocol: "chat" as const },
    }
    const admission = await first.admitPrompt("title-owner", input)
    expect(await other.listTitleJobs()).toEqual([])
    expect(await other.claimTitleJob(created.conversation.id)).toBeUndefined()
    expect(await first.listTitleJobs()).toMatchObject([{ model: input.model, runId: admission.run.id }])
    expect(await peer.claimTitleJob(created.conversation.id)).toMatchObject({ model: input.model, status: "running" })
    await expect(
      other.completeTitleJob({
        conversationId: created.conversation.id,
        promptMessageId: admission.message.id,
        runId: admission.run.id,
        title: "Foreign title",
        status: "completed",
      }),
    ).rejects.toBeInstanceOf(ConversationNotFoundError)
    expect((await first.getConversation(created.conversation.id))?.conversation.title).toBe("New conversation")
  })

  test("research admission serializes retries and enforces owner scope", async () => {
    const { input } = await researchParent(first)
    const [a, b] = await Promise.all([first.admitResearchChild(input), peer.admitResearchChild(input)])
    expect([a.outcome, b.outcome].sort()).toEqual(["applied", "exact-retry"])
    expect(a.event).toEqual(b.event)
    const events = await first.listConversationEvents(input.conversationId)
    await expect(peer.admitResearchChild({ ...input, prompt: "Changed" })).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    )
    expect(await first.listConversationEvents(input.conversationId)).toEqual(events)
    await expect(other.admitResearchChild(input)).rejects.toBeInstanceOf(ConversationNotFoundError)
    expect(
      (await first.listConversationEvents(input.conversationId)).filter(
        (event) => event.type === "research-child-admitted",
      ),
    ).toHaveLength(1)
  })

  test("restored SQLite research children populate the owner-scoped PostgreSQL index", async () => {
    const local = new SqliteConversationStore(join(root, `${randomUUID()}.sqlite`))
    try {
      const { input } = await researchParent(local)
      const child = local.admitResearchChild(input)
      const bytes = await local.exportConversation(input.conversationId, "archive")
      const restored = await first.restoreConversation(bytes)
      expect(restored.branches).toContainEqual(child.branch)
      const index = await admin.query(
        `SELECT * FROM "${schema}".magi_research_children WHERE owner_id=$1 AND branch_id=$2`,
        [ownerId, child.branch.id],
      )
      expect(index.rows).toHaveLength(1)
      expect(index.rows[0]).toMatchObject({
        conversation_id: input.conversationId,
        parent_run_id: input.parentRunId,
        parent_tool_call_id: input.parentToolCallId,
      })
      expect(await first.restoreConversation(bytes)).toEqual(restored)
      expect(await other.getConversation(input.conversationId)).toBeUndefined()
      expect(await first.listPendingRuns()).toEqual([])
    } finally {
      await local.shutdown()
    }
  })
  beforeEach(async () => {
    ownerId = randomUUID()
    first = await open()
    peer = await open()
    other = await open(randomUUID())
  })
  afterEach(async () => {
    hooks.published = undefined
    hooks.reading = undefined
    await Promise.all(stores.splice(0).map((store) => store.shutdown()))
  })
  afterAll(async () => {
    for (const name of [schema, ...extraSchemas]) {
      if (!/^magi_test_[a-f0-9]+$/.test(name)) throw new Error("Unsafe cleanup schema")
      await admin.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`)
    }
    await admin.end()
    await rm(root, { recursive: true, force: true })
  })

  test("creates cloud conversations, persists rename/tombstones and rejects foreign mutations", async () => {
    const created = await first.createConversation({ title: "  Cloud chat  " })
    expect(created.conversation).toMatchObject({ title: "Cloud chat", syncMode: "enabled" })
    expect(await peer.getConversation(created.conversation.id)).toEqual({
      conversation: created.conversation,
      branches: [created.branch],
      messages: [],
      runs: [],
    })
    expect(await other.getConversation(created.conversation.id)).toBeUndefined()
    expect(await other.getConversationStreamState(created.conversation.id)).toBeUndefined()
    expect(await other.listConversations()).toEqual([])
    for (const action of [
      () => other.renameConversation(created.conversation.id, { title: "stolen" }),
      () => other.deleteConversation(created.conversation.id),
    ])
      await expect(action()).rejects.toBeInstanceOf(ConversationNotFoundError)
    await first.renameConversation(created.conversation.id, { title: " Renamed " })
    expect((await peer.listConversations())[0]?.title).toBe("Renamed")
    await peer.deleteConversation(created.conversation.id)
    expect(await first.getConversation(created.conversation.id)).toBeUndefined()
    expect((await first.listConversationEvents(created.conversation.id)).map((event) => event.type)).toEqual([
      "conversation-created",
      "conversation-renamed",
      "conversation-deleted",
    ])
    expect(await other.listConversationEvents(created.conversation.id)).toEqual([])
  })

  test("independent stores atomically admit exact retries and reject conflicting prompts", async () => {
    const created = await first.createConversation({})
    const input = prompt(created)
    const results = await Promise.all([first.admitPrompt("principal", input), peer.admitPrompt("principal", input)])
    expect(results.map((item) => item.outcome).sort()).toEqual(["applied", "exact-retry"])
    expect(results[0]).toEqual({ ...results[1], outcome: results[0]!.outcome })
    await expect(peer.admitPrompt("principal", { ...input, text: "changed" })).rejects.toBeInstanceOf(
      IdempotencyConflictError,
    )
    expect((await first.getConversation(created.conversation.id))?.messages).toHaveLength(1)
    expect(await peer.listConversationEvents(created.conversation.id, results[0]!.event.cursor)).toEqual([])
  })

  test("serializes independent-store competing admissions without partial writes", async () => {
    const created = await first.createConversation({})
    const results = await Promise.allSettled([
      first.admitPrompt("one", prompt(created)),
      peer.admitPrompt("two", prompt(created)),
    ])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    const rejected = results.find((result) => result.status === "rejected")
    expect(rejected?.reason).toBeInstanceOf(ActiveRunError)
    expect((await first.getConversation(created.conversation.id))?.runs).toHaveLength(1)
    expect(await first.listConversationEvents(created.conversation.id)).toHaveLength(2)
  })

  test("owner-level idempotency is serialized even across different conversations", async () => {
    const a = await first.createConversation({})
    const b = await first.createConversation({})
    const results = await Promise.allSettled([
      first.admitPrompt("same", { ...prompt(a), idempotencyKey: "same-key" }),
      peer.admitPrompt("same", { ...prompt(b), idempotencyKey: "same-key" }),
    ])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    expect(results.find((result) => result.status === "rejected")?.reason).toBeInstanceOf(IdempotencyConflictError)
  })

  test("claims once, completes idempotently across restart, and releases the branch", async () => {
    const created = await first.createConversation({})
    const admitted = await first.admitPrompt("local", prompt(created))
    await expect(first.completeRun(admitted.run.id, completion())).rejects.toBeInstanceOf(RunStateError)
    const claimed = await Promise.all([first.claimRun(admitted.run.id), peer.claimRun(admitted.run.id)])
    expect(claimed.map((item) => item.outcome).sort()).toEqual(["already-running", "claimed"])
    await expect(first.renameConversation(created.conversation.id, { title: "busy" })).rejects.toBeInstanceOf(
      ActiveRunError,
    )
    await expect(first.deleteConversation(created.conversation.id)).rejects.toBeInstanceOf(ActiveRunError)
    await expect(first.completeRun(admitted.run.id, { ...completion(), model: "wrong" })).rejects.toBeInstanceOf(
      RunStateError,
    )
    const input = completion()
    const completed = await first.completeRun(admitted.run.id, input)
    await first.shutdown()
    first = await open()
    expect(await first.completeRun(admitted.run.id, input)).toEqual(completed)
    await expect(peer.completeRun(admitted.run.id, { ...input, usage: { inputTokens: 9 } })).rejects.toBeInstanceOf(
      RunStateError,
    )
    expect(await peer.claimRun(admitted.run.id)).toMatchObject({ outcome: "terminal" })
    expect((await peer.admitPrompt("next", prompt(created))).message.sequence).toBe(2)
    expect((await first.listConversationEvents(created.conversation.id)).map((event) => event.type)).toEqual([
      "conversation-created",
      "prompt-admitted",
      "run-started",
      "run-finished",
      "prompt-admitted",
    ])
  })

  test("persists every entity ID and rolls back collisions across types and owners", async () => {
    const created = await first.createConversation({})
    const target = await other.createConversation({})
    const admitted = await first.admitPrompt("local", prompt(created))
    const ids = [
      created.conversation.id,
      created.branch.id,
      admitted.message.id,
      admitted.parts[0]!.id,
      admitted.run.id,
      admitted.event.id,
    ]
    const rows = await admin.query(`SELECT id FROM "${schema}".magi_entities WHERE id=ANY($1::text[])`, [ids])
    expect(rows.rowCount).toBe(ids.length)
    for (const id of ids)
      await expect(other.admitPrompt("collision", { ...prompt(target), runId: id as RunID })).rejects.toBeInstanceOf(
        EntityIdConflictError,
      )
    const malformed = prompt(target)
    await expect(
      other.admitPrompt("collision", { ...malformed, partId: malformed.messageId as unknown as PartID }),
    ).rejects.toBeInstanceOf(EntityIdConflictError)
    expect((await other.getConversation(target.conversation.id))?.messages).toEqual([])
    expect(await other.listConversationEvents(target.conversation.id)).toHaveLength(1)
    const bad = await open(ownerId, { createId: () => "invalid" })
    await expect(bad.createConversation({})).rejects.toBeInstanceOf(TypeError)
    const badEvent = await open(ownerId, { createId: () => created.conversation.id })
    await expect(badEvent.claimRun(admitted.run.id)).rejects.toBeInstanceOf(EntityIdConflictError)
    expect((await first.getRun(admitted.run.id))?.status).toBe("pending")
  })

  test("tool checkpoints and settlements compare full payloads and are scoped to a run", async () => {
    const created = await first.createConversation({})
    const admitted = await first.admitPrompt("local", prompt(created))
    await first.claimRun(admitted.run.id)
    const base = checkpoint()
    const call = base.calls[0]!
    const input: PersistToolCallsRequest = {
      ...base,
      providerMetadata: { provider: { parts: [null, { google: { thoughtSignature: "signed" } }, null] } },
      parts: [
        { id: createEntityId<PartID>(), content: { type: "reasoning", text: "Think" } },
        {
          id: call.partId,
          content: { type: "tool-call", toolCallId: call.toolCallId, name: call.name, input: call.input },
        },
        { id: createEntityId<PartID>(), content: { type: "text", text: "Reading" } },
      ],
    }
    const saved = await first.persistToolCalls(admitted.run.id, input)
    expect(saved.parts.map(({ content }) => content.type)).toEqual(["reasoning", "tool-call", "text"])
    expect(saved.message.providerMetadata).toEqual(input.providerMetadata)
    expect(await peer.persistToolCalls(admitted.run.id, input)).toEqual(saved)
    await expect(
      peer.persistToolCalls(admitted.run.id, { ...input, providerMetadata: { changed: true } }),
    ).rejects.toThrow()
    await expect(
      peer.persistToolCalls(admitted.run.id, { ...input, parts: [...input.parts!].reverse() }),
    ).rejects.toThrow()
    await expect(
      peer.persistToolCalls(admitted.run.id, { ...input, parts: input.parts!.slice(0, 1) }),
    ).rejects.toThrow()
    for (const calls of [
      [],
      [{ ...input.calls[0]!, name: "changed" }],
      [{ ...input.calls[0]!, partId: createEntityId<PartID>() }],
      [{ ...input.calls[0]!, providerExecuted: true }],
    ])
      await expect(peer.persistToolCalls(admitted.run.id, { ...input, calls })).rejects.toThrow()
    await expect(
      first.persistToolCalls(admitted.run.id, { ...checkpoint(), calls: input.calls }),
    ).rejects.toBeInstanceOf(ToolCallStateError)
    const settlement = { toolCallId: "call-1", result: { answer: 42 }, providerExecuted: false }
    const settled = await first.settleToolCall(admitted.run.id, settlement)
    expect(await peer.settleToolCall(admitted.run.id, settlement)).toEqual(settled)
    for (const changed of [
      { ...settlement, result: { answer: 43 } },
      { ...settlement, providerExecuted: true },
    ])
      await expect(peer.settleToolCall(admitted.run.id, changed)).rejects.toBeInstanceOf(ToolCallStateError)
    await first.completeRun(admitted.run.id, completion())
    expect(await peer.settleToolCall(admitted.run.id, settlement)).toEqual(settled)
    const next = await first.admitPrompt("next", prompt(created))
    await first.claimRun(next.run.id)
    await expect(first.settleToolCall(next.run.id, settlement)).rejects.toBeInstanceOf(ToolCallStateError)
    const nextCheckpoint = checkpoint()
    await first.persistToolCalls(next.run.id, nextCheckpoint)
    const nextSettled = await first.settleToolCall(next.run.id, { ...settlement, result: { answer: 10 } })
    expect(nextSettled.message.id).not.toBe(settled.message.id)
    const entityIds = [saved.message.id, ...saved.parts.map((part) => part.id), settled.message.id, settled.part.id]
    expect(
      (await admin.query(`SELECT id FROM "${schema}".magi_entities WHERE id=ANY($1::text[])`, [entityIds])).rowCount,
    ).toBe(entityIds.length)
  })

  test("retry is durable, preserves variants, and rejects staged or hidden prompts", async () => {
    const created = await first.createConversation({})
    const admitted = await first.admitPrompt("local", prompt(created))
    const finish = { status: "failed" as const, errorCode: "provider_failure", errorMessage: "Unavailable" }
    const failed = await first.finishRun(admitted.run.id, finish)
    expect(await peer.finishRun(admitted.run.id, finish)).toEqual(failed)
    await expect(peer.finishRun(admitted.run.id, { status: "cancelled" })).rejects.toBeInstanceOf(RunStateError)
    const retry: RetryRunRequest = {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      promptMessageId: admitted.message.id,
      sourceRunId: admitted.run.id,
      runId: createEntityId(),
      idempotencyKey: "retry",
      model: admitted.run.model,
      variant: "high",
    }
    const retried = await first.retryRun("local", retry)
    expect(retried.run).toMatchObject({ attempt: 2, retryOfRunId: admitted.run.id, variant: "high" })
    expect(await peer.retryRun("local", retry)).toEqual({ ...retried, outcome: "exact-retry" })
    await expect(peer.retryRun("local", { ...retry, variant: "low" })).rejects.toBeInstanceOf(IdempotencyConflictError)
    await first.finishRun(retried.run.id, { status: "cancelled" })
    await first.undo({ conversationId: created.conversation.id, branchId: created.branch.id })
    await expect(first.retryRun("other", { ...retry, runId: createEntityId() })).rejects.toBeInstanceOf(RunStateError)
    const next = await first.admitPrompt("next", prompt(created))
    await first.finishRun(next.run.id, { status: "cancelled" })
    await expect(first.retryRun("hidden", { ...retry, runId: createEntityId() })).rejects.toBeInstanceOf(RunStateError)
    expect((await peer.getConversation(created.conversation.id))?.messages).toHaveLength(2)
  })

  test("starts a new attempt from a paused prompt", async () => {
    const created = await first.createConversation({})
    const admitted = await first.admitPrompt("local", prompt(created))
    const running = (await first.claimRun(admitted.run.id)).run
    const paused = await first.pauseRun(running.id, {
      expectedExecutionGeneration: running.executionGeneration,
      expectedCheckpointRevision: running.checkpointRevision,
      pauseReason: "user_requested",
      resumeKind: "continue",
      checkpoint: {
        phase: "before-continuation",
        modelSteps: 1,
        toolCallCount: 0,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
      },
    })
    const retry = await first.retryRun("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      promptMessageId: admitted.message.id,
      sourceRunId: admitted.run.id,
      runId: createEntityId(),
      idempotencyKey: "retry-paused",
      model: admitted.run.model,
    })
    expect(paused.run.status).toBe("paused")
    expect(retry.run).toMatchObject({ status: "pending", attempt: 2, retryOfRunId: admitted.run.id })
    expect((await first.listConversations())[0]?.execution).toMatchObject({ runId: retry.run.id, status: "pending" })
    await first.finishRun(retry.run.id, { status: "cancelled" })
    expect((await first.listConversations())[0]?.execution).toBeUndefined()
    expect((await first.getConversation(created.conversation.id))?.runs).toHaveLength(2)
  })

  test("undo/redo survives restart and new prompts commit the staged hidden range", async () => {
    const created = await first.createConversation({})
    const input = { conversationId: created.conversation.id, branchId: created.branch.id }
    const messages = []
    for (let i = 0; i < 3; i++) {
      const admitted = await first.admitPrompt("local", prompt(created))
      await first.finishRun(admitted.run.id, { status: "cancelled" })
      messages.push(admitted.message)
    }
    expect((await first.undo(input)).boundary?.messageId).toBe(messages[2]!.id)
    expect((await first.undo(input)).boundary?.messageId).toBe(messages[1]!.id)
    expect((await peer.redo(input)).boundary?.messageId).toBe(messages[2]!.id)
    await first.shutdown()
    first = await open()
    expect((await first.redo(input)).boundary).toBeUndefined()
    await first.revert({ ...input, messageId: messages[1]!.id })
    const next = await first.admitPrompt("new", prompt(created))
    await expect(peer.undo(input)).rejects.toBeInstanceOf(ActiveRunError)
    const history = (await peer.getConversation(created.conversation.id))!.messages
    expect(history.map((item) => !!item.message.hidden)).toEqual([false, true, true, false])
    await first.finishRun(next.run.id, { status: "cancelled" })
    expect((await first.redo(input)).boundary).toBeUndefined()
    await expect(first.undo({ ...input, branchId: createEntityId() })).rejects.toBeInstanceOf(BranchNotFoundError)
  })

  test("recovery pauses only this owner's running work and preserves pending work", async () => {
    const created = await first.createConversation({})
    const pendingConversation = await first.createConversation({})
    const foreign = await other.createConversation({})
    const a = await first.admitPrompt("a", prompt(created))
    const b = await first.admitPrompt("b", prompt(pendingConversation))
    const c = await other.admitPrompt("c", prompt(foreign))
    await first.claimRun(a.run.id)
    await other.claimRun(c.run.id)
    await first.persistToolCalls(a.run.id, checkpoint())
    const messages = (await first.getConversation(created.conversation.id))!.messages
    expect(await peer.interruptRunningRuns()).toMatchObject([
      { id: a.run.id, status: "paused", pauseReason: "server_stopped", resumeKind: "retry-turn" },
    ])
    expect(await peer.interruptRunningRuns()).toEqual([])
    expect((await peer.getConversation(created.conversation.id))!.messages).toEqual(messages)
    expect(
      (await peer.listConversationEvents(created.conversation.id)).filter((event) => event.type === "run-paused"),
    ).toHaveLength(1)
    expect(await peer.listPendingRuns()).toEqual([{ conversationId: pendingConversation.conversation.id, run: b.run }])
    expect((await other.getRun(c.run.id))?.status).toBe("running")
    await expect(first.settleToolCall(a.run.id, { toolCallId: "call-1", result: true })).rejects.toBeInstanceOf(
      RunStateError,
    )
    expect(await other.getRun(a.run.id)).toBeUndefined()
    for (const action of [
      () => other.claimRun(a.run.id),
      () => other.completeRun(a.run.id, completion()),
      () => other.finishRun(a.run.id, { status: "failed" }),
      () => other.persistToolCalls(a.run.id, checkpoint()),
      () => other.settleToolCall(a.run.id, { toolCallId: "call-1", result: true }),
    ])
      await expect(action()).rejects.toBeInstanceOf(RunNotFoundError)
  })

  test("snapshot and cursor are consistent during independent-store mutation", async () => {
    const created = await first.createConversation({})
    const writer = (async () => {
      for (let i = 0; i < 15; i++) await peer.renameConversation(created.conversation.id, { title: `title-${i}` })
    })()
    for (let i = 0; i < 20; i++) {
      const state = (await first.getConversationStreamState(created.conversation.id))!
      const events = await first.listConversationEvents(created.conversation.id)
      const event = events.find((event) => event.cursor === state.cursor)!
      if (event.type === "conversation-renamed")
        expect(event.data).toMatchObject({ title: state.snapshot.conversation.title })
      else expect(state.snapshot.conversation.title).toBe("New conversation")
    }
    await writer
  })

  test("subscriptions deliver committed cross-instance events without owner leakage or duplicates", async () => {
    const received: ConversationEventRecord[] = []
    const unsubscribe = first.subscribeConversationEvents((event) => {
      received.push(event)
      throw new Error("subscriber failure")
    })
    const created = await peer.createConversation({})
    const admitted = await peer.admitPrompt("local", prompt(created))
    await other.createConversation({})
    await expect(peer.admitPrompt("local", { ...prompt(created) })).rejects.toBeInstanceOf(ActiveRunError)
    await expect.poll(() => received.length).toBe(2)
    expect(received).toEqual(await first.listConversationEvents(created.conversation.id))
    expect(received.at(-1)?.cursor).toBe(admitted.event.cursor)
    unsubscribe()
    await peer.finishRun(admitted.run.id, { status: "cancelled" })
    expect(received).toHaveLength(2)
  })

  test("attachments deduplicate, remain owner-isolated, and persist metadata/chunks in PostgreSQL", async () => {
    const created = await first.createConversation({})
    const input = {
      conversationId: created.conversation.id,
      name: "../notes.txt",
      bytes: Buffer.from("durable attachment content"),
    }
    const uploaded = await first.uploadAttachment(input)
    expect(await peer.uploadAttachment(input)).toEqual(uploaded)
    const material = await peer.getAttachmentMaterial(uploaded.id)
    expect(material.chunks).toEqual([{ text: "durable attachment content" }])
    expect(material.bytes).toEqual(input.bytes)
    expect(await other.getAttachment(uploaded.id)).toBeUndefined()
    await expect(other.getAttachmentMaterial(uploaded.id)).rejects.toBeInstanceOf(AttachmentError)
    await other.deleteAttachment(uploaded.id)
    await expect(other.uploadAttachment(input)).rejects.toBeInstanceOf(ConversationNotFoundError)
    const directory = join(root, createHash("sha256").update(ownerId).digest("hex"))
    expect((await stat(directory)).mode & 0o777).toBe(0o700)
    expect((await stat(join(directory, uploaded.sha256))).mode & 0o777).toBe(0o600)
    expect(
      (
        await admin.query(`SELECT * FROM "${schema}".magi_attachment_chunks WHERE owner_id=$1 AND attachment_id=$2`, [
          ownerId,
          uploaded.id,
        ])
      ).rows[0],
    ).toMatchObject({ text: "durable attachment content" })
    const admitted = await first.admitPrompt("attachment", {
      ...prompt(created),
      text: "",
      attachmentIds: [uploaded.id],
    })
    expect(admitted.parts[0]?.content.type).toBe("attachment")
    const unrelated = await first.createConversation({})
    const unrelatedFile = await first.uploadAttachment({ ...input, conversationId: unrelated.conversation.id })
    await expect(peer.deleteAttachment(unrelatedFile.id)).rejects.toBeInstanceOf(ActiveRunError)
    await expect(peer.deleteConversation(unrelated.conversation.id)).rejects.toBeInstanceOf(ActiveRunError)
    await first.finishRun(admitted.run.id, { status: "cancelled" })
    await first.deleteAttachment(uploaded.id)
    expect((await peer.getAttachment(uploaded.id))?.status).toBe("deleted")
    await expect(peer.getAttachmentMaterial(uploaded.id)).rejects.toBeInstanceOf(AttachmentError)
    expect((await peer.getAttachmentMaterial(unrelatedFile.id)).bytes).toEqual(input.bytes)
  })

  test("enforces per-owner attachment count and unique stored-byte quotas", async () => {
    const countLimited = await open(randomUUID(), {
      maxAttachmentBytesPerOwner: 100,
      maxAttachmentsPerOwner: 1,
    })
    const firstConversation = await countLimited.createConversation({})
    const secondConversation = await countLimited.createConversation({})
    const bytes = Buffer.from("same")
    await countLimited.uploadAttachment({ conversationId: firstConversation.conversation.id, name: "a.txt", bytes })
    await expect(
      countLimited.uploadAttachment({ conversationId: secondConversation.conversation.id, name: "b.txt", bytes }),
    ).rejects.toBeInstanceOf(StorageQuotaError)

    const bytesLimited = await open(randomUUID(), {
      maxAttachmentBytesPerOwner: 4,
      maxAttachmentsPerOwner: 10,
    })
    const conversation = await bytesLimited.createConversation({})
    await bytesLimited.uploadAttachment({ conversationId: conversation.conversation.id, name: "a.txt", bytes })
    await expect(
      bytesLimited.uploadAttachment({
        conversationId: conversation.conversation.id,
        name: "different.txt",
        bytes: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ code: "storage_quota_exceeded" })
  })

  test.each(["count", "bytes"] as const)(
    "archive restore enforces the owner %s quota atomically",
    async (limit) => {
      const fixture = await portableFixture(root)
      const limited = await open(randomUUID(), {
        maxAttachmentsPerOwner: limit === "count" ? 1 : 10,
        maxAttachmentBytesPerOwner: limit === "bytes" ? 1 : 100,
      })
      const existing = await limited.createConversation({})
      await limited.uploadAttachment({
        conversationId: existing.conversation.id,
        name: "a.txt",
        bytes: Buffer.from("x"),
      })
      await expect(limited.restoreConversation(fixture.bytes)).rejects.toBeInstanceOf(StorageQuotaError)
      expect(await limited.getConversation(fixture.conversation.id)).toBeUndefined()
      expect(await limited.getAttachment(fixture.attachment.id)).toBeUndefined()
      await limited.deleteConversation(existing.conversation.id)
      if (limit === "count") {
        expect((await limited.restoreConversation(fixture.bytes)).conversation.id).toBe(fixture.conversation.id)
        expect((await limited.restoreConversation(fixture.bytes)).conversation.id).toBe(fixture.conversation.id)
      }
    },
    15_000,
  )

  test("owner upload slots limit independent stores to two and shutdown drains cancelled uploads", async () => {
    const created = await first.createConversation({})
    const barrier = gate()
    let published = 0
    hooks.published = async () => {
      published++
      await barrier.promise
    }
    const input = { conversationId: created.conversation.id, name: "file.txt", bytes: Buffer.from("upload-slot") }
    const uploads = [
      first.uploadAttachment(input),
      peer.uploadAttachment({ ...input, bytes: Buffer.from("other-upload-slot") }),
    ]
    const settled = Promise.allSettled(uploads)
    let shutdown: Promise<void> | undefined
    try {
      // Real extraction workers can exceed the default one-second poll budget under CI load.
      await expect.poll(() => published, { timeout: 5_000 }).toBe(2)
      await expect(first.uploadAttachment(input)).rejects.toMatchObject({ code: "upload_busy" })
      let closed = false
      shutdown = first.shutdown().then(() => {
        closed = true
      })
      await expect(first.createConversation({})).rejects.toThrow("closed")
      expect(closed).toBe(false)
    } finally {
      hooks.published = undefined
      barrier.release()
      await settled
    }
    const results = await settled
    await shutdown
    expect(results[0]!.status).toBe("rejected")
    expect(results[1]!.status).toBe("fulfilled")
    expect(
      (await readdir(join(root, createHash("sha256").update(ownerId).digest("hex")))).some((name) =>
        name.includes(".tmp-"),
      ),
    ).toBe(false)
  }, 15_000)

  test("upload publication repeats conversation authorization after asynchronous extraction and file writes", async () => {
    const created = await first.createConversation({})
    const barrier = gate()
    let entered = false
    hooks.published = async () => {
      entered = true
      await barrier.promise
    }
    const uploading = first.uploadAttachment({
      conversationId: created.conversation.id,
      name: "raced.txt",
      bytes: Buffer.from("raced content"),
    })
    try {
      await expect.poll(() => entered, { timeout: 5_000 }).toBe(true)
      await peer.deleteConversation(created.conversation.id)
    } finally {
      hooks.published = undefined
      barrier.release()
      await Promise.allSettled([uploading])
    }
    await expect(uploading).rejects.toBeInstanceOf(ConversationNotFoundError)
    expect(
      (await admin.query(`SELECT * FROM "${schema}".magi_attachments WHERE owner_id=$1`, [ownerId])).rowCount,
    ).toBe(0)
  }, 15_000)

  test("shutdown drains a materialization already in progress and repeated close is safe", async () => {
    const created = await first.createConversation({})
    const attachment = await first.uploadAttachment({
      conversationId: created.conversation.id,
      name: "read.txt",
      bytes: Buffer.from("read me"),
    })
    const barrier = gate()
    let entered = false
    hooks.reading = async () => {
      entered = true
      await barrier.promise
    }
    const reading = first.getAttachmentMaterial(attachment.id)
    let shutdown: Promise<void> | undefined
    try {
      await expect.poll(() => entered, { timeout: 5_000 }).toBe(true)
      let closed = false
      shutdown = first.shutdown().then(() => {
        closed = true
      })
      expect(closed).toBe(false)
    } finally {
      hooks.reading = undefined
      barrier.release()
      await Promise.allSettled([reading])
    }
    expect((await reading).bytes).toEqual(Buffer.from("read me"))
    await shutdown
    first.close()
    await first.shutdown()
    expect((await peer.getAttachmentMaterial(attachment.id)).bytes).toEqual(Buffer.from("read me"))
  }, 15_000)

  test.each(["startup", "shutdown"] as const)(
    "peer %s does not collect an in-flight publication",
    async (phase) => {
      const created = await first.createConversation({})
      const barrier = gate()
      let published = false
      hooks.published = async () => {
        published = true
        await barrier.promise
      }
      const uploading = first.uploadAttachment({
        conversationId: created.conversation.id,
        name: "race.txt",
        bytes: Buffer.from("in flight"),
      })
      try {
        await expect.poll(() => published, { timeout: 5_000 }).toBe(true)
        if (phase === "startup") await open()
        else await peer.shutdown()
      } finally {
        hooks.published = undefined
        barrier.release()
        await Promise.allSettled([uploading])
      }
      const attachment = await uploading
      await expect(first.getAttachmentMaterial(attachment.id)).resolves.toMatchObject({
        bytes: Buffer.from("in flight"),
      })
    },
    15_000,
  )

  test("runtime shutdown reclaims cloud blobs after attachment deletion", async () => {
    const gcOwner = randomUUID()
    first = await open(gcOwner, { garbageCollectAttachments: true })
    const created = await first.createConversation({})
    const attachment = await first.uploadAttachment({
      conversationId: created.conversation.id,
      name: "delete.txt",
      bytes: Buffer.from("remove from cloud volume"),
    })
    const file = join(root, createHash("sha256").update(gcOwner).digest("hex"), attachment.sha256)
    expect((await stat(file)).isFile()).toBe(true)
    await first.deleteAttachment(attachment.id)
    expect((await stat(file)).isFile()).toBe(true)
    await first.shutdown()
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" })
  })

  test("archive restore preserves files, tools, IDs, revert history and exact retry tombstones", async () => {
    const fixture = await portableFixture(root)
    const restored = await first.restoreConversation(fixture.bytes)
    expect(restored.conversation).toMatchObject({ id: fixture.conversation.id, syncMode: "enabled" })
    expect(restored.revertBoundaries).toEqual(fixture.snapshot.revertBoundaries)
    expect(JSON.stringify(restored)).toContain("tool-result")
    expect(JSON.stringify(restored)).not.toContain("opaque-private")
    expect((await first.getAttachmentMaterial(fixture.attachment.id)).bytes).toEqual(Buffer.from("Portable file"))
    expect(await peer.restoreConversation(fixture.bytes)).toEqual(restored)
    await first.shutdown()
    first = await open()
    expect(await first.restoreConversation(fixture.bytes)).toEqual(restored)
    const exported = await decodeArchive(await first.exportConversation(restored.conversation.id, "archive"))
    expect(exported.revertHistory).toEqual((await decodeArchive(fixture.bytes)).revertHistory)
    expect(
      (await first.redo({ conversationId: restored.conversation.id, branchId: fixture.branch.id })).boundary?.messageId,
    ).toBe(fixture.lastMessageId)
    await expect(other.restoreConversation(fixture.bytes)).rejects.toBeInstanceOf(EntityIdConflictError)
    await first.deleteConversation(restored.conversation.id)
    await expect(peer.restoreConversation(fixture.bytes)).rejects.toThrow("cannot resurrect")
  })

  test("concurrent exact archive restores apply once and interrupt pending execution", async () => {
    const fixture = await portableFixture(root, true)
    const [a, b] = await Promise.all([
      first.restoreConversation(fixture.bytes),
      peer.restoreConversation(fixture.bytes),
    ])
    expect(a).toEqual(b)
    const pending = fixture.snapshot.runs.find((run) => run.status === "pending")!
    expect(a.runs.find((run) => run.id === pending.id)?.status).toBe("interrupted")
    expect(await first.listPendingRuns()).toEqual([])
    expect(await first.listConversationEvents(a.conversation.id)).toHaveLength(1)
  })

  test("archive validation and global collision preflight leave no partial metadata or blobs", async () => {
    const fixture = await portableFixture(root)
    const decoded = await decodeArchive(fixture.bytes)
    const occupied = await other.createConversation({})
    const collision = {
      ...decoded,
      snapshot: {
        ...decoded.snapshot,
        messages: decoded.snapshot.messages.map((entry, messageIndex) => ({
          ...entry,
          parts: entry.parts.map((part, partIndex) =>
            messageIndex === 0 && partIndex === 0 ? { ...part, id: occupied.conversation.id } : part,
          ),
        })),
      },
    }
    await expect(first.restoreConversation(gzipSync(JSON.stringify(collision)))).rejects.toBeInstanceOf(
      EntityIdConflictError,
    )
    await expect(
      first.restoreConversation(gzipSync(JSON.stringify({ ...decoded, version: 2 }))),
    ).rejects.toBeInstanceOf(ArchiveError)
    await expect(
      first.restoreConversation(
        gzipSync(
          JSON.stringify({ ...decoded, attachments: decoded.attachments.map((item) => ({ ...item, base64: "AAAA" })) }),
        ),
      ),
    ).rejects.toBeInstanceOf(ArchiveError)
    expect(await first.listConversations()).toEqual([])
    await expect(stat(join(root, createHash("sha256").update(ownerId).digest("hex")))).rejects.toMatchObject({
      code: "ENOENT",
    })
  })

  test("export rejects damaged files and omits opaque metadata from JSON and Markdown", async () => {
    const fixture = await portableFixture(root)
    await first.restoreConversation(fixture.bytes)
    expect(Buffer.from(await first.exportConversation(fixture.conversation.id, "json")).toString()).not.toContain(
      "opaque-private",
    )
    expect(Buffer.from(await first.exportConversation(fixture.conversation.id, "markdown")).toString()).toContain(
      "Portable",
    )
    await writeFile(
      join(root, createHash("sha256").update(ownerId).digest("hex"), fixture.attachment.sha256),
      "damaged",
    )
    await expect(first.exportConversation(fixture.conversation.id, "archive")).rejects.toThrow("damaged")
  })

  test("concurrent factories migrate only their unique schema and do not take ownership of shared pools", async () => {
    const fresh = `magi_test_${randomUUID().replaceAll("-", "")}`
    extraSchemas.push(fresh)
    const opened = await Promise.all([open(ownerId, { schema: fresh }), open(ownerId, { schema: fresh })])
    expect(await opened[0]!.listConversations()).toEqual([])
    const versions = await admin.query(`SELECT version FROM "${fresh}".magi_schema_migrations ORDER BY version`)
    expect(versions.rows).toEqual(
      Array.from({ length: POSTGRES_SCHEMA_VERSION }, (_, index) => ({ version: index + 1 })),
    )
    expect(
      (
        await admin.query("SELECT indexname FROM pg_indexes WHERE schemaname=$1 AND indexname='magi_one_active_run'", [
          fresh,
        ])
      ).rowCount,
    ).toBe(0)
    await expect(createPostgresConversationStore({ pool: admin, ownerId, schema })).rejects.toThrow("Shared pools")
    expect((await admin.query("SELECT 1 AS value")).rows).toEqual([{ value: 1 }])
  })

  test("conflicting completion and cancellation cannot both commit", async () => {
    const created = await first.createConversation({})
    const admitted = await first.admitPrompt("local", prompt(created))
    await first.claimRun(admitted.run.id)
    const results = await Promise.allSettled([
      first.completeRun(admitted.run.id, completion()),
      peer.finishRun(admitted.run.id, { status: "cancelled" }),
    ])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    expect(results.find((result) => result.status === "rejected")?.reason).toBeInstanceOf(RunStateError)
    expect(
      (await first.listConversationEvents(created.conversation.id)).filter((event) => event.type === "run-finished"),
    ).toHaveLength(1)
    const state = (await first.getConversation(created.conversation.id))!
    expect(state.messages.length).toBe(state.runs[0]!.status === "completed" ? 2 : 1)
  })

  test("upgrades a populated draft schema by backfilling missing message, part, run and event reservations", async () => {
    const fresh = `magi_test_${randomUUID().replaceAll("-", "")}`
    extraSchemas.push(fresh)
    const draft = await open(ownerId, { schema: fresh })
    const created = await draft.createConversation({})
    const input = prompt(created)
    const admitted = await draft.admitPrompt("draft", input)
    const before = await draft.getConversation(created.conversation.id)
    await draft.shutdown()
    const constraints = await admin.query<{ table_name: string; constraint_name: string }>(
      `SELECT c.relname table_name, k.conname constraint_name FROM pg_constraint k
       JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname IN ('magi_prompt_admissions','magi_retry_admissions') AND k.contype='f'`,
      [fresh],
    )
    for (const row of constraints.rows) {
      if (!/^[a-z_]+$/.test(row.table_name) || !/^[a-z_]+$/.test(row.constraint_name))
        throw new Error("Unexpected fixture identifier")
      await admin.query(`ALTER TABLE "${fresh}"."${row.table_name}" DROP CONSTRAINT "${row.constraint_name}"`)
    }
    await admin.query(`DROP TABLE "${fresh}".magi_archive_imports;
       DROP INDEX "${fresh}".magi_entity_global_id;
       ALTER TABLE "${fresh}".magi_conversations DROP CONSTRAINT IF EXISTS magi_conversations_topic_fk;
       DELETE FROM "${fresh}".magi_run_system_prompts;
       ALTER TABLE "${fresh}".magi_conversation_events DROP CONSTRAINT magi_conversation_events_owner_id_id_fkey;
       DELETE FROM "${fresh}".magi_schema_migrations WHERE version>=2;
       DELETE FROM "${fresh}".magi_entities WHERE entity_type IN ('message','part','run','event')`)
    const reopened = await open(ownerId, { schema: fresh })
    expect(await reopened.getConversation(created.conversation.id)).toEqual(before)
    expect(await reopened.admitPrompt("draft", input)).toEqual({ ...admitted, outcome: "exact-retry" })
    expect(
      (
        await admin.query(`SELECT id FROM "${fresh}".magi_entities WHERE id=ANY($1::text[])`, [
          [admitted.message.id, admitted.parts[0]!.id, admitted.run.id, admitted.event.id],
        ])
      ).rowCount,
    ).toBe(4)
  })

  test("v4 backfills run ownership for final, checkpoint, and tool-result messages", async () => {
    const fresh = `magi_test_${randomUUID().replaceAll("-", "")}`
    extraSchemas.push(fresh)
    const draft = await open(ownerId, { schema: fresh })
    const { input, parent, checkpoint } = await researchParent(draft)
    const child = await draft.admitResearchChild(input)
    await draft.claimRun(child.run.id)
    const completion = await draft.completeRun(child.run.id, {
      assistantMessageId: createEntityId(),
      provider: "openai",
      model: "gpt-5",
      finishReason: "stop",
      parts: [{ id: createEntityId(), content: { type: "text", text: "Sources" } }],
    })
    const settlement = await draft.settleToolCall(parent.run.id, { toolCallId: "task-1", result: null })
    await draft.shutdown()

    await admin.query(
      `UPDATE "${fresh}".magi_conversations AS conversation
       SET state=jsonb_set(
         conversation.state,
         '{messages}',
         (SELECT jsonb_agg(
            jsonb_set(entry, '{message}', (entry->'message') - 'runId', true) ORDER BY ordinal
          ) FROM jsonb_array_elements(conversation.state->'messages') WITH ORDINALITY AS item(entry, ordinal)),
         true
       ) WHERE owner_id=$1 AND id=$2`,
      [ownerId, input.conversationId],
    )
    // Recreate the v3 boundary, including removal of all later migration markers and DDL.
    await admin.query(`ALTER TABLE "${fresh}".magi_conversations DROP CONSTRAINT IF EXISTS magi_conversations_topic_fk;
       DELETE FROM "${fresh}".magi_schema_migrations WHERE version>=4;
       ALTER TABLE "${fresh}".magi_conversations
        DROP COLUMN title_source,
        DROP COLUMN title_generation_status,
        DROP COLUMN title_prompt_message_id,
        DROP COLUMN title_run_id,
        DROP COLUMN claimed_at`)
    expect((await admin.query(`SELECT version FROM "${fresh}".magi_schema_migrations ORDER BY version`)).rows).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
    ])

    const reopened = await open(ownerId, { schema: fresh })
    const messages = new Map(
      (await reopened.getConversation(input.conversationId))!.messages.map(({ message }) => [message.id, message]),
    )
    expect(messages.get(checkpoint.message.id)?.runId).toBe(parent.run.id)
    expect(messages.get(completion.message.id)?.runId).toBe(child.run.id)
    expect(messages.get(settlement.message.id)?.runId).toBe(parent.run.id)
    expect((await admin.query(`SELECT version FROM "${fresh}".magi_schema_migrations ORDER BY version`)).rows).toEqual(
      Array.from({ length: POSTGRES_SCHEMA_VERSION }, (_, index) => ({ version: index + 1 })),
    )
  })

  test("independent branches in one conversation do not lose concurrent state updates", async () => {
    const fixture = await portableFixture(root)
    const archive = await decodeArchive(fixture.bytes)
    const branch = {
      id: createEntityId<import("@magi/chat/contracts").BranchID>(),
      conversationId: fixture.conversation.id,
      createdAt: new Date().toISOString(),
    }
    const bytes = await encodeArchive({
      ...archive,
      snapshot: { ...archive.snapshot, branches: [...archive.snapshot.branches, branch] },
    })
    await first.restoreConversation(bytes)
    await Promise.all([
      first.admitPrompt("first", prompt(fixture)),
      peer.admitPrompt("second", prompt({ conversation: fixture.conversation, branch })),
    ])
    const state = (await first.getConversation(fixture.conversation.id))!
    expect(state.runs.filter((run) => run.status === "pending")).toHaveLength(2)
    expect(state.messages.filter((item) => item.message.branchId === branch.id)).toHaveLength(1)
  })

  test("archives enforce the aggregate extracted-text limit before publishing any files", async () => {
    const fixture = await portableFixture(root)
    const archive = await decodeArchive(fixture.bytes)
    const attachments = Array.from({ length: 5 }, (_, index) => {
      const bytes = Buffer.alloc(7 * 1024 * 1024, 65 + index)
      return {
        metadata: {
          ...fixture.attachment,
          id: createEntityId<import("@magi/chat/contracts").AttachmentID>(),
          name: `${index}.txt`,
          size: bytes.length,
          sha256: archiveHash(bytes),
        },
        base64: bytes.toString("base64"),
      }
    })
    const oversized = await encodeArchive({ ...archive, attachments: [...archive.attachments, ...attachments] })
    await expect(first.restoreConversation(oversized)).rejects.toThrow("32 MiB aggregate limit")
    expect(await first.listConversations()).toEqual([])
    expect((await admin.query(`SELECT id FROM "${schema}".magi_entities WHERE owner_id=$1`, [ownerId])).rowCount).toBe(
      0,
    )
    await expect(stat(join(root, createHash("sha256").update(ownerId).digest("hex")))).rejects.toMatchObject({
      code: "ENOENT",
    })
  }, 30_000)

  test("shutdown aborts and drains an archive restore before metadata can commit", async () => {
    const fixture = await portableFixture(root)
    const barrier = gate()
    let entered = false
    hooks.published = async () => {
      entered = true
      await barrier.promise
    }
    const restoring = first.restoreConversation(fixture.bytes)
    const result = Promise.allSettled([restoring])
    let closing: Promise<void> | undefined
    try {
      // Restore re-extracts the real attachment before reaching publication.
      await expect.poll(() => entered, { timeout: 5_000 }).toBe(true)
      let closed = false
      closing = first.shutdown().then(() => {
        closed = true
      })
      expect(closed).toBe(false)
    } finally {
      hooks.published = undefined
      barrier.release()
      await result
    }
    expect((await result)[0]!.status).toBe("rejected")
    await closing
    expect(await peer.listConversations()).toEqual([])
    expect(
      (await readdir(join(root, createHash("sha256").update(ownerId).digest("hex")))).some((name) =>
        name.includes(".tmp-"),
      ),
    ).toBe(false)
    expect((await peer.restoreConversation(fixture.bytes)).conversation.id).toBe(fixture.conversation.id)
  }, 15_000)

  test("foreign attachment references cannot enter owner prompts, and generated attachment ID collisions roll back", async () => {
    const created = await first.createConversation({})
    const foreign = await other.createConversation({})
    const file = await other.uploadAttachment({
      conversationId: foreign.conversation.id,
      name: "foreign.txt",
      bytes: Buffer.from("private"),
    })
    await expect(first.admitPrompt("local", { ...prompt(created), attachmentIds: [file.id] })).rejects.toBeInstanceOf(
      AttachmentError,
    )
    const colliding = await open(ownerId, { createId: () => file.id })
    await expect(
      colliding.uploadAttachment({
        conversationId: created.conversation.id,
        name: "collision.txt",
        bytes: Buffer.from("collision"),
      }),
    ).rejects.toBeInstanceOf(EntityIdConflictError)
    expect((await first.getConversation(created.conversation.id))?.messages).toEqual([])
    expect(
      (await admin.query(`SELECT id FROM "${schema}".magi_attachments WHERE owner_id=$1`, [ownerId])).rowCount,
    ).toBe(0)
    expect((await other.getAttachmentMaterial(file.id)).bytes).toEqual(Buffer.from("private"))
  })

  test("cancellation and unsupported uploads do not create attachment metadata", async () => {
    const created = await first.createConversation({})
    await expect(
      first.uploadAttachment({
        conversationId: created.conversation.id,
        name: "bad.exe",
        bytes: Buffer.from("not supported"),
      }),
    ).rejects.toBeInstanceOf(AttachmentError)
    const controller = new AbortController()
    controller.abort()
    await expect(
      first.uploadAttachment({
        conversationId: created.conversation.id,
        name: "cancelled.txt",
        bytes: Buffer.from("cancelled"),
        signal: controller.signal,
      }),
    ).rejects.toThrow()
    expect(
      (await admin.query(`SELECT id FROM "${schema}".magi_attachments WHERE owner_id=$1`, [ownerId])).rowCount,
    ).toBe(0)
  })
})

function prompt(created: CreateConversationResponse): AdmitPromptRequest {
  return {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    text: "Hello",
    model: { provider: "openai", model: "gpt-fixture" },
  }
}
function completion(): CompleteRunRequest {
  return {
    assistantMessageId: createEntityId(),
    provider: "openai",
    model: "gpt-fixture",
    finishReason: "stop",
    parts: [{ id: createEntityId(), content: { type: "text", text: "Reply" } }],
    usage: { inputTokens: 4, outputTokens: 2 },
    providerMetadata: { native: "opaque-private" },
  }
}
function checkpoint(): PersistToolCallsRequest {
  return {
    assistantMessageId: createEntityId(),
    calls: [{ partId: createEntityId(), toolCallId: "call-1", name: "read_value", input: { key: "answer" } }],
  }
}
function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}
async function portableFixture(root: string, pending = false) {
  const directory = await mkdtemp(join(root, "sqlite-source-"))
  const source = new SqliteConversationStore(join(directory, "magi.db"))
  try {
    const created = source.createConversation({ title: "Portable research" })
    const attachment = await source.uploadAttachment({
      conversationId: created.conversation.id,
      name: "file.txt",
      bytes: Buffer.from("Portable file"),
    })
    let lastMessageId: MessageID | undefined
    for (let i = 0; i < 3; i++) {
      const admitted = source.admitPrompt("source", { ...prompt(created), attachmentIds: [attachment.id] })
      lastMessageId = admitted.message.id
      if (pending && i === 2) continue
      source.claimRun(admitted.run.id)
      source.persistToolCalls(admitted.run.id, checkpoint())
      source.settleToolCall(admitted.run.id, { toolCallId: "call-1", result: { answer: 42 } })
      source.completeRun(admitted.run.id, completion())
    }
    if (!pending) {
      source.undo({ conversationId: created.conversation.id, branchId: created.branch.id })
      source.undo({ conversationId: created.conversation.id, branchId: created.branch.id })
    }
    const snapshot = source.getConversation(created.conversation.id)!
    return {
      ...created,
      attachment,
      snapshot,
      lastMessageId,
      bytes: await source.exportConversation(created.conversation.id, "archive"),
    }
  } finally {
    await source.shutdown()
  }
}
