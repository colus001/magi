import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ActiveRunError, SqliteConversationStore } from "../src"

const hooks = vi.hoisted(() => ({ published: undefined as (() => Promise<void>) | undefined }))
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>()
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      await actual.rename(...args)
      const hook = hooks.published
      hooks.published = undefined
      await hook?.()
    },
  }
})

let directory: string
let store: SqliteConversationStore
const bytes = new TextEncoder().encode("shared lifecycle content")
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "magi-lifecycle-"))
  store = new SqliteConversationStore(join(directory, "magi.db"))
})
afterEach(() => {
  hooks.published = undefined
  store.close()
  rmSync(directory, { recursive: true, force: true })
})
function restart() {
  store.close()
  store = new SqliteConversationStore(join(directory, "magi.db"))
}
function publicationBarrier() {
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>((resolve) => {
    enter = resolve
  })
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  hooks.published = () => {
    enter()
    return released
  }
  return { entered, release }
}

test.each(["attachment", "conversation"])("%s deletion cannot unlink a concurrent same-hash upload", async (kind) => {
  const owner = store.createConversation({})
  const target = store.createConversation({})
  const old = await store.uploadAttachment({ conversationId: owner.conversation.id, name: "old.txt", bytes })
  const barrier = publicationBarrier()
  const uploading = store.uploadAttachment({ conversationId: target.conversation.id, name: "new.txt", bytes })
  await barrier.entered
  try {
    if (kind === "attachment") store.deleteAttachment(old.id)
    else store.deleteConversation(owner.conversation.id)
    expect(existsSync(join(directory, "attachments", old.sha256))).toBe(true)
  } finally {
    barrier.release()
  }
  const ready = await uploading
  restart()
  expect((await store.getAttachmentMaterial(ready.id)).bytes).toEqual(Buffer.from(bytes))
})

test("concurrent same-conversation uploads deduplicate at publication", async () => {
  const owner = store.createConversation({})
  const input = { conversationId: owner.conversation.id, name: "same.txt", bytes }
  const barrier = publicationBarrier()
  const first = store.uploadAttachment(input)
  await barrier.entered
  const second = store.uploadAttachment(input)
  let settled = false
  void second.then(() => {
    settled = true
  })
  try {
    await Promise.resolve()
    expect(settled).toBe(false)
  } finally {
    barrier.release()
  }
  const result = await second
  expect(await first).toEqual(result)
  expect(readdirSync(join(directory, "attachments")).filter((name) => !name.startsWith(".magi-owner"))).toEqual([
    result.sha256,
  ])
})

test.each([false, true])(
  "failed publication defers orphan cleanup without harming another owner (shared=%s)",
  async (shared) => {
    const owner = store.createConversation({})
    const barrier = publicationBarrier()
    const uploading = store.uploadAttachment({ conversationId: owner.conversation.id, name: "fail.txt", bytes })
    const rejected = expect(uploading).rejects.toThrow("Conversation not found")
    await barrier.entered
    let survivor: ReturnType<typeof store.uploadAttachment> | undefined
    try {
      store.deleteConversation(owner.conversation.id)
      if (shared) {
        const other = store.createConversation({})
        survivor = store.uploadAttachment({ conversationId: other.conversation.id, name: "keep.txt", bytes })
      }
    } finally {
      barrier.release()
    }
    await rejected
    const ready = await survivor
    expect(readdirSync(join(directory, "attachments")).filter((name) => !name.startsWith(".magi-owner"))).toHaveLength(
      1,
    )
    restart()
    if (ready) expect((await store.getAttachmentMaterial(ready.id)).bytes).toEqual(Buffer.from(bytes))
    else
      expect(readdirSync(join(directory, "attachments")).filter((name) => !name.startsWith(".magi-owner"))).toEqual([])
  },
)

test.each(["pending", "running"])(
  "%s runs protect prompt, prior history, and conservatively other conversations across restart",
  async (status) => {
    const owner = store.createConversation({})
    const other = store.createConversation({})
    const history = await store.uploadAttachment({ conversationId: owner.conversation.id, name: "history.txt", bytes })
    const unrelated = await store.uploadAttachment({ conversationId: other.conversation.id, name: "other.txt", bytes })
    const admit = (attachmentIds: AdmitPromptRequest["attachmentIds"]) =>
      store.admitPrompt("local", {
        conversationId: owner.conversation.id,
        branchId: owner.branch.id,
        messageId: createEntityId(),
        partId: createEntityId(),
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        model: { provider: "openai", model: "gpt-5" },
        text: "read history",
        attachmentIds,
      })
    const first = admit([history.id])
    expect(() => store.deleteAttachment(history.id)).toThrow(ActiveRunError)
    store.finishRun(first.run.id, { status: "cancelled" })
    const run = admit([]).run
    if (status === "running") store.claimRun(run.id)
    const orphan = join(directory, "attachments", "a".repeat(64))
    writeFileSync(orphan, "orphan")
    restart()
    expect(existsSync(orphan)).toBe(true)
    for (const attachment of [history, unrelated]) {
      expect(() => store.deleteAttachment(attachment.id)).toThrow(ActiveRunError)
      expect(() => store.deleteConversation(attachment.conversationId!)).toThrow(ActiveRunError)
      expect(store.getAttachment(attachment.id)).toEqual(attachment)
      expect((await store.getAttachmentMaterial(attachment.id)).chunks).toEqual([
        { text: new TextDecoder().decode(bytes) },
      ])
    }
    store.finishRun(run.id, { status: "cancelled" })
    store.deleteAttachment(history.id)
    restart()
    expect(existsSync(orphan)).toBe(false)
    expect((await store.getAttachmentMaterial(unrelated.id)).bytes).toEqual(Buffer.from(bytes))
  },
)

test("startup removes abandoned hash/temp files only, and is repeatable", () => {
  const blobs = join(directory, "attachments")
  mkdirSync(blobs, { recursive: true })
  const hash = "b".repeat(64)
  writeFileSync(join(blobs, hash), "uncommitted blob")
  writeFileSync(join(blobs, `${hash}.tmp-${createEntityId()}`), "interrupted write")
  writeFileSync(join(blobs, "unrecognized.txt"), "leave alone")
  mkdirSync(join(blobs, "c".repeat(64)))
  restart()
  expect(
    readdirSync(blobs)
      .filter((name) => !name.startsWith(".magi-owner"))
      .sort(),
  ).toEqual(["c".repeat(64), "unrecognized.txt"])
  restart()
  expect(readdirSync(blobs).filter((name) => !name.startsWith(".magi-owner"))).toHaveLength(2)
})

test("materialization already started survives logical deletion", async () => {
  const owner = store.createConversation({})
  const attachment = await store.uploadAttachment({ conversationId: owner.conversation.id, name: "read.txt", bytes })
  const reading = store.getAttachmentMaterial(attachment.id)
  store.deleteAttachment(attachment.id)
  expect((await reading).bytes).toEqual(Buffer.from(bytes))
  await expect(store.getAttachmentMaterial(attachment.id)).rejects.toThrow("missing or deleted")
})
