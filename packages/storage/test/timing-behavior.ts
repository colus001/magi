import { expect, test } from "vitest"
import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import { decodeArchive } from "../src/archive"
import { IdempotencyConflictError, type ConversationStore } from "../src/store"

export const timingBehavior = (getStore: () => ConversationStore) => {
  test("UTC send time and IANA zone survive exact retries, model retries, and archive encoding", async () => {
    const store = getStore()
    const created = await store.createConversation({})
    const input: AdmitPromptRequest = {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "openai", model: "fixture" },
      text: "What does tomorrow mean?",
      sentAt: "2026-03-08T06:59:59.000Z",
      timeZone: "America/New_York",
    }
    const admitted = await store.admitPrompt("local", input)
    expect(admitted.message).toMatchObject({ sentAt: input.sentAt, timeZone: input.timeZone })
    expect((await store.admitPrompt("local", input)).message).toEqual(admitted.message)
    for (const change of [{ sentAt: "2026-03-08T07:00:01.000Z" }, { timeZone: "Asia/Seoul" }])
      await expect(
        Promise.resolve().then(() => store.admitPrompt("local", { ...input, ...change })),
      ).rejects.toBeInstanceOf(IdempotencyConflictError)
    await store.claimRun(admitted.run.id)
    await store.finishRun(admitted.run.id, { status: "failed" })
    await store.retryRun("local", {
      conversationId: input.conversationId,
      branchId: input.branchId,
      sourceRunId: admitted.run.id,
      promptMessageId: input.messageId,
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "google", model: "fixture" },
    })
    expect((await store.getConversation(input.conversationId))?.messages[0]?.message).toEqual(admitted.message)
    const archive = await decodeArchive(await store.exportConversation(input.conversationId, "archive"))
    expect(archive.snapshot.messages[0]?.message).toMatchObject({ sentAt: input.sentAt, timeZone: input.timeZone })
  })

  test("legacy callers remain valid but malformed UTC or IANA timing is rejected before admission", async () => {
    const store = getStore()
    const { conversation, branch } = await store.createConversation({})
    const input: AdmitPromptRequest = {
      conversationId: conversation.id,
      branchId: branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "openai", model: "fixture" },
      text: "Hello",
    }
    for (const metadata of [
      { sentAt: "2026-02-30T12:00:00Z" },
      { sentAt: "2026-11-18T14:32:00+09:00" },
      { timeZone: "+09:00" },
      { timeZone: "Mars/Olympus" },
    ])
      await expect(
        Promise.resolve().then(() => store.admitPrompt("local", { ...input, ...metadata })),
      ).rejects.toBeInstanceOf(TypeError)
    expect((await store.getConversation(conversation.id))?.messages).toEqual([])
    const admitted = await store.admitPrompt("local", input)
    expect(admitted.message.sentAt).toBeUndefined()
    expect(admitted.message.timeZone).toBeUndefined()
  })
}
