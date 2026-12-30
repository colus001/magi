import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { describe, expect, test } from "vitest"
import { SqliteConversationStore } from "../src/sqlite"
import { mediaBehavior, mediaScenarios, mediaImage } from "./media-behavior"
import { draftAttachmentBehavior } from "./draft-behavior"

describe("SQLite temporary media", () => {
  test("draft uploads are owner-scoped, claimed exactly once on admission, and abandoned drafts expire", async () => {
    const root = await mkdtemp(join(tmpdir(), "magi-draft-"))
    let clock = Date.parse("2030-01-01T00:00:00Z")
    const store = new SqliteConversationStore(join(root, "magi.db"), { now: () => new Date(clock) })
    try {
      await draftAttachmentBehavior(store, () => {
        clock += 86_400_000
      })
    } finally {
      await store.shutdown()
      await rm(root, { recursive: true, force: true })
    }
  })
  test.each(mediaScenarios)("%s", async (scenario) => {
    const root = await mkdtemp(join(tmpdir(), "magi-media-"))
    try {
      await mediaBehavior(scenario, async (now) => ({
        store: new SqliteConversationStore(join(root, "magi.db"), { now }),
        blobPath: (hash) => join(root, "attachments", hash),
      }))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  test("restored originals receive a fresh target deadline; expired originals stay expired in an archive", async () => {
    const root = await mkdtemp(join(tmpdir(), "magi-media-archive-"))
    let clock = Date.parse("2030-01-01T00:00:00Z")
    const source = new SqliteConversationStore(join(root, "source", "magi.db"), { now: () => new Date(clock) })
    const target = new SqliteConversationStore(join(root, "target", "magi.db"), { now: () => new Date(clock) })
    const expiredTarget = new SqliteConversationStore(join(root, "expired", "magi.db"), { now: () => new Date(clock) })
    try {
      const created = source.createConversation({})
      const image = await source.uploadAttachment({
        conversationId: created.conversation.id,
        name: "photo.png",
        bytes: mediaImage,
      })
      const archive = await source.exportConversation(created.conversation.id, "archive")
      clock += 86_400_000
      await target.restoreConversation(archive)
      expect(target.getAttachment(image.id)?.expiresAt).toBe(new Date(clock + 86_400_000).toISOString())
      await source.cleanupMedia()
      const expired = await source.exportConversation(created.conversation.id, "archive")
      await expiredTarget.restoreConversation(expired)
      expect(expiredTarget.getAttachment(image.id)?.expiredAt).toBeTruthy()
      expect((await expiredTarget.getAttachmentMaterial(image.id)).bytes).toBeUndefined()
    } finally {
      await Promise.all([source.shutdown(), target.shutdown(), expiredTarget.shutdown()])
      await rm(root, { recursive: true, force: true })
    }
  })
})
