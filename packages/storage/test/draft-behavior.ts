import { expect } from "vitest"
import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import type { ConversationStore } from "../src/store"
import type { MediaCleanupResult } from "../src/media-lifecycle"
import { mediaImage } from "./media-behavior"

export const draftAttachmentBehavior = async (
  store: ConversationStore & { cleanupMedia: () => Promise<MediaCleanupResult> },
  advance: () => void,
) => {
  const image = await store.uploadAttachment({ name: "draft.png", bytes: mediaImage })
  const text = await store.uploadAttachment({ name: "draft.txt", bytes: Buffer.from("Unsent document") })
  expect(image.conversationId).toBeUndefined()
  expect(text.conversationId).toBeUndefined()
  expect(image.expiresAt).toBeTruthy()
  expect(text.expiresAt).toBeTruthy()
  expect(await store.listConversations()).toEqual([])
  const created = await store.createConversation({})
  const input: AdmitPromptRequest = {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: { provider: "google", model: "gemini" },
    text: "Read attached files",
    attachmentIds: [image.id, text.id],
  }
  expect((await store.admitPrompt("local", input)).outcome).toBe("applied")
  expect((await store.getAttachment(image.id))?.conversationId).toBe(created.conversation.id)
  expect((await store.getAttachment(text.id))?.expiresAt).toBeUndefined()
  expect((await store.admitPrompt("local", input)).outcome).toBe("exact-retry")
  const foreign = await store.createConversation({})
  await expect(
    Promise.resolve().then(() =>
      store.admitPrompt("local", {
        ...input,
        conversationId: foreign.conversation.id,
        branchId: foreign.branch.id,
        messageId: createEntityId(),
        partId: createEntityId(),
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
      }),
    ),
  ).rejects.toMatchObject({ code: "attachment_not_ready" })
  await store.finishRun(input.runId, { status: "cancelled" })
  const abandoned = await store.uploadAttachment({ name: "abandoned.txt", bytes: Buffer.from("abandoned bytes") })
  advance()
  await store.cleanupMedia()
  expect((await store.getAttachmentMaterial(abandoned.id)).bytes).toBeUndefined()
  expect((await store.getAttachmentMaterial(text.id)).bytes).toEqual(Buffer.from("Unsent document"))
}
