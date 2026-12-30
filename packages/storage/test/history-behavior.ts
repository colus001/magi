import { createEntityId } from "@magi/chat/contracts"
import { expect, test } from "vitest"
import type { ConversationStore } from "../src/store"
import { researchParent } from "./research-behavior"
import { magiSource } from "./magi-behavior"

export const historyBehavior = (getStore: () => ConversationStore) => {
  test("conversation search gives one bounded literal match per other visible conversation", async () => {
    const store = getStore()
    const { conversation: current } = await store.createConversation({ title: "Busan" })
    const { created, request } = await magiSource(store, {
      answer: `${"가".repeat(330)}🚉${"가".repeat(88)} BUSAN 50%_할인 password=sensitive ${"끝".repeat(300)}`,
      evidence: "private-payload",
    })
    const search = (query: string) => store.searchConversations(query, current.id)
    const found = await search("busan")
    expect(found).toHaveLength(1)
    expect(found[0]?.conversationId).toBe(created.conversation.id)
    expect(found[0]?.excerpt).toContain("BUSAN 50%_할인 password=[REDACTED]")
    expect(found[0]?.excerpt?.length).toBeLessThanOrEqual(320)
    expect(found[0]?.excerpt).not.toMatch(/[\uD800-\uDFFF]/u)
    expect(await search("%_할인")).toMatchObject([{ conversationId: created.conversation.id }])
    expect(await search("%_없는")).toEqual([])
    expect(await search("private-payload")).toEqual([])
    expect(await search("start a business")).toMatchObject([{ excerpt: "Should I start a business?" }])
    const target = { conversationId: request.conversationId, branchId: request.branchId }
    await store.undo(target)
    expect(await search("busan")).toEqual([])
    expect(await search("start a business")).toEqual([])
    await store.redo(target)
    expect(await search("busan")).toMatchObject([{ conversationId: created.conversation.id }])
    await store.undo(target)
    await store.admitPrompt("local", {
      ...target,
      runId: createEntityId(),
      messageId: createEntityId(),
      partId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: request.model,
      text: "Different prompt",
    })
    expect(await search("busan")).toEqual([])
    expect(await search("start a business")).toEqual([])
    await expect(Promise.resolve().then(() => search("  "))).rejects.toThrow(TypeError)
  })

  test("search excludes research work, deleted chats and limits title matches to the five most recent", async () => {
    const store = getStore()
    const { conversation } = await store.createConversation({})
    const { conversation: removed } = await store.createConversation({ title: "Archived vacation" })
    await store.deleteConversation(removed.id)
    expect(await store.searchConversations("vacation", conversation.id)).toEqual([])
    const { input } = await researchParent(store)
    await store.admitResearchChild(input)
    expect(await store.searchConversations("Find sources", conversation.id)).toEqual([])
    for (let i = 0; i < 7; i++) await store.createConversation({ title: `Vacation ${i}` })
    const expected = (await store.listConversations()).filter((item) => item.title.startsWith("Vacation")).slice(0, 5)
    expect(await store.searchConversations("vacation", conversation.id)).toEqual(
      expected.map(({ id, title, updatedAt }) => ({ conversationId: id, title, updatedAt })),
    )
  })

  test("exclusive history pages preserve complete turns across concurrent appends and undo", async () => {
    const store = getStore()
    const { conversation, branch } = await store.createConversation({})
    const id = conversation.id
    const append = async () => {
      const { run } = await store.admitPrompt("local", {
        conversationId: id,
        branchId: branch.id,
        messageId: createEntityId(),
        partId: createEntityId(),
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        model: { provider: "openai", model: "fixture" },
        text: "prompt",
      })
      await store.claimRun(run.id)
      await store.completeRun(run.id, {
        assistantMessageId: createEntityId(),
        provider: "openai",
        model: "fixture",
        finishReason: "stop",
        parts: [{ id: createEntityId(), content: { type: "text", text: "answer" } }],
      })
    }
    for (let i = 0; i < 6; i++) await append()
    const full = (await store.getConversationStreamState(id))!
    const recent = (await store.getConversationStreamState(id, {}))!
    expect(recent.cursor).toEqual(full.cursor)
    expect(recent.snapshot.messages).toEqual(full.snapshot.messages.slice(-6))
    expect(recent.snapshot.runs).toEqual(full.snapshot.runs.slice(-3))
    expect(recent.snapshot.history?.before).toBe(6)
    const detail = (await store.getConversationStreamState(id, { target: full.snapshot.runs[0]!.id }))!
    expect(detail.snapshot.messages).toEqual([...full.snapshot.messages.slice(0, 2), ...recent.snapshot.messages])
    expect(detail.snapshot.history).toEqual(recent.snapshot.history)
    await append()
    const older = (await store.getConversationStreamState(id, { before: recent.snapshot.history?.before }))!
    expect(older.snapshot.messages).toEqual(full.snapshot.messages.slice(0, 6))
    expect(older.snapshot.history?.before).toBeUndefined()
    expect((await store.getConversationStreamState(id, { latestOnly: true }))?.snapshot.messages).toHaveLength(2)
    await store.undo({ conversationId: id, branchId: branch.id })
    expect((await store.getConversationStreamState(id, {}))?.snapshot.messages).toEqual(recent.snapshot.messages)
  })

  test("a research branch and tool checkpoint belong to the parent turn", async () => {
    const store = getStore()
    const { input } = await researchParent(store)
    await store.admitResearchChild(input)
    const full = await store.getConversationStreamState(input.conversationId)
    const page = await store.getConversationStreamState(input.conversationId, {})
    expect(page?.snapshot.messages).toEqual(full?.snapshot.messages)
    expect(page?.snapshot.runs).toEqual(full?.snapshot.runs)
    expect(page?.snapshot.branches).toEqual(full?.snapshot.branches)
  })
}
