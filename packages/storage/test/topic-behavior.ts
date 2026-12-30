import { createEntityId, MAX_SYSTEM_PROMPT_BYTES } from "@magi/chat/contracts"
import { expect, test } from "vitest"
import type { ConversationStore } from "../src/store"

export function topicBehavior(getStore: () => ConversationStore, reopen: () => Promise<void>) {
  test("creates topic instructions with the title, restores them, and snapshots them on prompt admission", async () => {
    const instructions = "Cite sources.\n한국어로 답해 주세요."
    const topic = await getStore().createTopic({ title: "  Research  ", systemPrompt: `  ${instructions}  ` })
    expect(topic).toMatchObject({ title: "Research", systemPrompt: instructions })
    await reopen()
    const store = getStore()
    expect(await store.getTopic(topic.id)).toEqual(topic)
    expect(await store.listTopics()).toContainEqual(topic)
    const created = await store.createConversation({ topicId: topic.id })
    const admission = await store.admitPrompt("topic-test", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "openai", model: "gpt-5" },
      text: "A question inside the topic",
    })
    expect((await store.getRunSystemPrompt(admission.run.id))?.topic).toBe(instructions)
    await store.updateTopic(topic.id, { systemPrompt: "Later instructions" })
    expect((await store.getRunSystemPrompt(admission.run.id))?.topic).toBe(instructions)
  })

  test("topic creation normalizes empty instructions and accepts title-only requests", async () => {
    const store = getStore()
    for (const input of [{ title: "No instructions" }, { title: "Blank instructions", systemPrompt: " \n " }]) {
      const topic = await store.createTopic(input)
      expect(topic).not.toHaveProperty("systemPrompt")
      expect(await store.getTopic(topic.id)).toEqual(topic)
    }
  })

  test("oversized topic instructions fail before creating a partial topic", async () => {
    const store = getStore()
    const before = await store.listTopics()
    await expect(
      (async () => store.createTopic({ title: "Rejected", systemPrompt: "x".repeat(MAX_SYSTEM_PROMPT_BYTES + 1) }))(),
    ).rejects.toThrow(TypeError)
    expect(await store.listTopics()).toEqual(before)
  })
}
