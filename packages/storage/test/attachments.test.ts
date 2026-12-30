import { existsSync, mkdtempSync, rmSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createEntityId, type ConversationID } from "@magi/chat/contracts"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { AttachmentError, SqliteConversationStore } from "../src"
import { videoMp4 } from "./video-fixture"

describe("local attachments", () => {
  let directory: string
  let store: SqliteConversationStore
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "magi-attachments-"))
    store = new SqliteConversationStore(join(directory, "magi.db"))
  })
  afterEach(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  test("validates, deduplicates, persists chunks, and deletes the private blob", async () => {
    const conversation = store.createConversation({})
    const input = {
      conversationId: conversation.conversation.id,
      name: "notes.txt",
      bytes: new TextEncoder().encode("hello attachment"),
    }
    const first = await store.uploadAttachment(input)
    const second = await store.uploadAttachment(input)
    expect(second).toEqual(first)
    expect((await store.getAttachmentMaterial(first.id)).chunks[0]?.text).toBe("hello attachment")
    store.close()
    store = new SqliteConversationStore(join(directory, "magi.db"))
    expect(store.getAttachment(first.id)).toMatchObject({ sha256: first.sha256, status: "ready" })
    store.deleteAttachment(first.id)
    await expect(store.getAttachmentMaterial(first.id)).rejects.toThrow(AttachmentError)
  })

  test("sniffs video content, preserves original bytes across restart, and restores a video archive", async () => {
    const created = store.createConversation({})
    const video = await store.uploadAttachment({
      conversationId: created.conversation.id,
      name: "clip.mp4",
      bytes: videoMp4,
    })
    expect(video).toMatchObject({ mediaType: "video/mp4", size: videoMp4.length, status: "ready" })
    expect((await store.getAttachmentMaterial(video.id)).bytes).toEqual(videoMp4)
    expect((await store.getAttachmentMaterial(video.id, { includeBytes: false })).bytes).toBeUndefined()
    expect((await store.getAttachmentMaterial(video.id)).chunks).toEqual([])
    const archive = await store.exportConversation(created.conversation.id, "archive")
    store.close()
    store = new SqliteConversationStore(join(directory, "magi.db"))
    expect((await store.getAttachmentMaterial(video.id)).bytes).toEqual(videoMp4)
    const restored = new SqliteConversationStore(join(directory, "restored", "magi.db"))
    try {
      await restored.restoreConversation(archive)
      expect((await restored.getAttachmentMaterial(video.id)).bytes).toEqual(videoMp4)
    } finally {
      restored.close()
    }
    await expect(
      store.uploadAttachment({
        conversationId: created.conversation.id,
        name: "fake.mp4",
        bytes: Buffer.from("not a video"),
      }),
    ).rejects.toBeInstanceOf(AttachmentError)
  })

  test("enforces a configured video limit on upload and archive restore", async () => {
    const created = store.createConversation({})
    await store.uploadAttachment({ conversationId: created.conversation.id, name: "clip.mp4", bytes: videoMp4 })
    const archive = await store.exportConversation(created.conversation.id, "archive")
    store.close()
    store = new SqliteConversationStore(join(directory, "magi.db"), { maxVideoBytes: videoMp4.length - 1 })
    await expect(
      store.uploadAttachment({ conversationId: created.conversation.id, name: "again.mp4", bytes: videoMp4 }),
    ).rejects.toMatchObject({ code: "attachment_too_large" })
    const limited = new SqliteConversationStore(join(directory, "limited", "magi.db"), {
      maxVideoBytes: videoMp4.length - 1,
    })
    try {
      await expect(limited.restoreConversation(archive)).rejects.toMatchObject({ code: "attachment_too_large" })
      expect(limited.listConversations()).toEqual([])
    } finally {
      limited.close()
    }
  })

  test("a raised video limit permits videos beyond the document upload ceiling", async () => {
    store.close()
    store = new SqliteConversationStore(join(directory, "magi.db"), { maxVideoBytes: 30 * 1024 * 1024 })
    const created = store.createConversation({})
    const bytes = Buffer.alloc(26 * 1024 * 1024)
    videoMp4.copy(bytes)
    bytes.writeUInt32BE(bytes.length - videoMp4.length, videoMp4.length)
    bytes.write("free", videoMp4.length + 4)
    const video = await store.uploadAttachment({ conversationId: created.conversation.id, name: "large.mp4", bytes })
    expect(video.size).toBe(bytes.length)
    expect(Buffer.from((await store.getAttachmentMaterial(video.id)).bytes!).equals(bytes)).toBe(true)
    await expect(
      store.uploadAttachment({
        conversationId: created.conversation.id,
        name: "large.txt",
        bytes: Buffer.alloc(bytes.length, 65),
      }),
    ).rejects.toMatchObject({ code: "attachment_too_large" })
  }, 15_000)

  test("rejects malformed, unsupported, oversized, and foreign inputs", async () => {
    const first = store.createConversation({})
    const second = store.createConversation({})
    await expect(
      store.uploadAttachment({
        conversationId: first.conversation.id,
        name: "x.png",
        bytes: new TextEncoder().encode("not an image"),
      }),
    ).rejects.toThrow(AttachmentError)
    await expect(
      store.uploadAttachment({
        conversationId: first.conversation.id,
        name: "x.bin",
        bytes: new Uint8Array(25 * 1024 * 1024 + 1),
      }),
    ).rejects.toThrow("25 MiB")
    const attachment = await store.uploadAttachment({
      conversationId: first.conversation.id,
      name: "x.txt",
      bytes: new TextEncoder().encode("private"),
    })
    const prompt = {
      conversationId: second.conversation.id,
      branchId: second.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: "foreign",
      model: { provider: "openai", model: "gpt-5" },
      text: "",
      attachmentIds: [attachment.id],
    } as never
    expect(() => store.admitPrompt("local", prompt)).toThrow(AttachmentError)
  })

  test("does not write a blob for a missing conversation", async () => {
    const missingConversation = createEntityId<ConversationID>()

    await expect(
      store.uploadAttachment({
        conversationId: missingConversation,
        name: "orphan.txt",
        bytes: new TextEncoder().encode("must not persist"),
      }),
    ).rejects.toThrow("Conversation not found")

    expect(readdirSync(join(directory, "attachments")).filter((name) => /^[a-f0-9]{64}$/.test(name))).toEqual([])
  })

  test("restart preserves original bytes and chunks; deleting one owner preserves a shared blob", async () => {
    const first = store.createConversation({})
    const second = store.createConversation({})
    const bytes = new TextEncoder().encode("shared document\r\noriginal bytes")
    const a = await store.uploadAttachment({ conversationId: first.conversation.id, name: "a.txt", bytes })
    const b = await store.uploadAttachment({ conversationId: second.conversation.id, name: "b.txt", bytes })
    expect(a.id).not.toBe(b.id)
    expect(a.sha256).toBe(b.sha256)
    store.close()
    store = new SqliteConversationStore(join(directory, "magi.db"))
    expect(store.getAttachment(a.id)).toEqual(a)
    expect((await store.getAttachmentMaterial(b.id)).chunks).toEqual([{ text: "shared document\r\noriginal bytes" }])
    expect((await store.getAttachmentMaterial(b.id)).bytes).toEqual(Buffer.from(bytes))
    store.deleteAttachment(a.id)
    expect((await store.getAttachmentMaterial(b.id)).bytes).toEqual(Buffer.from(bytes))
    expect(existsSync(join(directory, "attachments", b.sha256))).toBe(true)
    store.close()
    store = new SqliteConversationStore(join(directory, "magi.db"))
    expect(store.getAttachment(a.id)?.status).toBe("deleted")
    await expect(store.getAttachmentMaterial(a.id)).rejects.toThrow(AttachmentError)
    store.deleteAttachment(b.id)
    expect(existsSync(join(directory, "attachments", b.sha256))).toBe(true)
    store.close()
    store = new SqliteConversationStore(join(directory, "magi.db"))
    expect(existsSync(join(directory, "attachments", b.sha256))).toBe(false)
  })

  test.each([false, true])(
    "a deleted upload can be uploaded again without reviving the old reference (v6 migration=%s)",
    async (migrate) => {
      const created = store.createConversation({})
      const input = {
        conversationId: created.conversation.id,
        name: "again.txt",
        bytes: new TextEncoder().encode("again"),
      }
      const first = await store.uploadAttachment(input)
      if (migrate) {
        store.close()
        const database = new DatabaseSync(join(directory, "magi.db"))
        database.exec(
          "DROP TABLE archive_imports; DROP INDEX attachment_hash; CREATE UNIQUE INDEX attachment_hash ON attachments(conversation_id, sha256); PRAGMA user_version = 6;",
        )
        database.close()
        store = new SqliteConversationStore(join(directory, "magi.db"))
        expect(store.getAttachment(first.id)).toEqual(first)
      }
      store.deleteAttachment(first.id)
      const second = await store.uploadAttachment(input)
      expect(second.id).not.toBe(first.id)
      expect(store.getAttachment(first.id)?.status).toBe("deleted")
      expect((await store.getAttachmentMaterial(second.id)).bytes).toEqual(Buffer.from(input.bytes))
    },
  )
})
