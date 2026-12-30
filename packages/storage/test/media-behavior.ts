import { existsSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { createEntityId, type ConversationID, type BranchID, type AttachmentID } from "@magi/chat/contracts"
import { expect } from "vitest"
import type { ConversationStore } from "../src/store"
import type { MediaCleanupResult } from "../src/media-lifecycle"
import { videoMp4 } from "./video-fixture"

export const mediaImage = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=",
  "base64",
)
const day = 86_400_000
export const mediaScenarios = ["expiry", "pending", "running", "shared", "reupload", "delete-failure"] as const

export const mediaBehavior = async (
  scenario: (typeof mediaScenarios)[number],
  open: (now: () => Date) => Promise<{
    store: ConversationStore & { cleanupMedia: () => Promise<MediaCleanupResult> }
    blobPath: (hash: string) => string
  }>,
) => {
  let clock = Date.parse("2030-01-01T00:00:00.000Z")
  const { store, blobPath } = await open(() => new Date(clock))
  const created = await store.createConversation({})
  const upload = (conversationId = created.conversation.id, bytes = mediaImage, name = "pixel.png") =>
    store.uploadAttachment({ conversationId, name, bytes })
  const prompt = (conversationId: ConversationID, branchId: BranchID, attachmentIds: ReadonlyArray<AttachmentID>) =>
    store.admitPrompt("local", {
      conversationId,
      branchId,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "google", model: "gemini" },
      text: "Read media",
      attachmentIds,
    })
  try {
    const original = await upload()
    expect(original.expiresAt).toBe(new Date(clock + day).toISOString())
    const path = blobPath(original.sha256)
    expect(existsSync(path)).toBe(true)
    if (scenario === "expiry") {
      clock += day - 1
      expect((await store.getAttachment(original.id))?.status).toBe("ready")
      clock++
      expect((await store.getAttachment(original.id))?.expiredAt).toBeTruthy()
      expect((await store.getAttachmentMaterial(original.id)).bytes).toBeUndefined()
      expect(existsSync(path)).toBe(true)
      expect(await store.cleanupMedia()).toMatchObject({ expired: 1, removed: 1, failed: 0 })
      expect(existsSync(path)).toBe(false)
      expect(await store.cleanupMedia()).toEqual({ expired: 0, removed: 0, failed: 0 })
    } else if (scenario === "pending" || scenario === "running") {
      const other = await store.createConversation({})
      const unused = await upload(other.conversation.id, videoMp4, "clip.mp4")
      const admission = await prompt(created.conversation.id, created.branch.id, [original.id])
      if (scenario === "running") await store.claimRun(admission.run.id)
      clock += day
      expect(await store.cleanupMedia()).toMatchObject({ expired: 1, removed: 1 })
      expect(existsSync(blobPath(unused.sha256))).toBe(false)
      expect(existsSync(path)).toBe(true)
      expect((await store.getAttachmentMaterial(original.id, { runId: admission.run.id })).bytes).toEqual(mediaImage)
      expect((await store.getAttachmentMaterial(original.id)).bytes).toBeUndefined()
      await store.finishRun(admission.run.id, { status: "cancelled" })
      expect(await store.cleanupMedia()).toMatchObject({ expired: 1, removed: 1 })
      expect(existsSync(path)).toBe(false)
    } else if (scenario === "shared") {
      clock += day / 2
      const other = await store.createConversation({})
      const shared = await upload(other.conversation.id)
      expect(shared.sha256).toBe(original.sha256)
      clock += day / 2
      expect(await store.cleanupMedia()).toMatchObject({ expired: 1, removed: 0 })
      expect(existsSync(path)).toBe(true)
      clock += day / 2
      expect(await store.cleanupMedia()).toMatchObject({ expired: 1, removed: 1 })
      expect(existsSync(path)).toBe(false)
    } else if (scenario === "reupload") {
      clock += day
      const replacement = await upload()
      expect(replacement.id).not.toBe(original.id)
      expect(replacement.expiresAt).toBe(new Date(clock + day).toISOString())
      await store.cleanupMedia()
      expect((await store.getAttachment(original.id))?.expiredAt).toBeTruthy()
      expect((await store.getAttachmentMaterial(replacement.id)).bytes).toEqual(mediaImage)
    } else {
      await rm(path)
      await mkdir(path)
      clock += day
      expect(await store.cleanupMedia()).toMatchObject({ expired: 1, failed: 1 })
      expect((await store.getAttachment(original.id))?.expiredAt).toBeTruthy()
      await rm(path, { recursive: true })
      await writeFile(path, mediaImage)
      expect(await store.cleanupMedia()).toMatchObject({ removed: 1, failed: 0 })
      expect(existsSync(path)).toBe(false)
    }
  } finally {
    await store.shutdown()
  }
}
