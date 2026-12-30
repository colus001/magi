import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import { expect, test } from "vitest"
import type { ConversationStore } from "../src/store"

export const titleBehavior = (getStore: () => ConversationStore, reopen: () => Promise<void>) => {
  const admit = async () => {
    const store = getStore()
    const created = await store.createConversation({})
    const input: AdmitPromptRequest = {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      text: "한국의 장기 태양광 정책을 조사해줘",
      model: { provider: "openai", model: "gpt-5", protocol: "responses" },
    }
    await store.admitPrompt("title-test", input)
    return { created, input }
  }

  test("failed titles remain unchanged and can be claimed again without restart auto-retries", async () => {
    const { created, input } = await admit()
    let store = getStore()
    expect(await store.listTitleJobs()).toMatchObject([{ status: "pending", model: input.model }])
    const first = await store.claimTitleJob(created.conversation.id)
    expect(first).toMatchObject({ status: "running", model: input.model })
    expect(await store.listTitleJobs()).toMatchObject([{ status: "running", model: input.model }])
    expect(await store.claimTitleJob(created.conversation.id)).toBeUndefined()
    const before = await store.listConversationEvents(created.conversation.id)
    await store.completeTitleJob({
      conversationId: input.conversationId,
      promptMessageId: input.messageId,
      runId: input.runId,
      title: created.conversation.title,
      status: "failed",
    })
    expect((await store.getConversation(input.conversationId))?.conversation.title).toBe("New conversation")
    expect(await store.listConversationEvents(input.conversationId)).toEqual(before)
    await reopen()
    store = getStore()
    await store.recoverTitleJobs(new Date().toISOString())
    expect(await store.listTitleJobs()).toEqual([])
    expect(await store.claimTitleJob(input.conversationId)).toMatchObject({ status: "running", model: input.model })
    await store.completeTitleJob({
      conversationId: input.conversationId,
      promptMessageId: input.messageId,
      runId: input.runId,
      title: "한국 태양광 정책 조사",
      status: "completed",
    })
    expect((await store.getConversation(input.conversationId))?.conversation.title).toBe("한국 태양광 정책 조사")
    expect(await store.claimTitleJob(input.conversationId)).toBeUndefined()
    expect(
      (await store.listConversationEvents(input.conversationId)).filter((e) => e.type === "conversation-renamed"),
    ).toHaveLength(1)
  })

  test.each(["completed", "failed"] as const)(
    "manual rename fences %s title settlement and later claims",
    async (status) => {
      const { input } = await admit()
      const store = getStore()
      expect(await store.claimTitleJob(input.conversationId)).toBeDefined()
      await store.finishRun(input.runId, { status: "cancelled" })
      await store.renameConversation(input.conversationId, { title: "My title" })
      const events = await store.listConversationEvents(input.conversationId)
      expect(
        await store.completeTitleJob({
          conversationId: input.conversationId,
          promptMessageId: input.messageId,
          runId: input.runId,
          title: "Generated title",
          status,
        }),
      ).toBeUndefined()
      expect((await store.getConversation(input.conversationId))?.conversation.title).toBe("My title")
      expect(await store.claimTitleJob(input.conversationId)).toBeUndefined()
      expect(await store.listConversationEvents(input.conversationId)).toEqual(events)
    },
  )
}
