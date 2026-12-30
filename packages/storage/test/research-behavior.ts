import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import { expect, test } from "vitest"
import {
  BranchNotFoundError,
  ConversationNotFoundError,
  IdempotencyConflictError,
  ToolCallStateError,
  type ConversationStore,
} from "../src/store"

export const researchParent = async (store: ConversationStore, name = "task") => {
  const created = await store.createConversation({})
  const prompt: AdmitPromptRequest = {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    text: "Research",
    model: { provider: "openai", model: "gpt-5", protocol: "responses" },
  }
  const parent = await store.admitPrompt("local", prompt)
  await store.claimRun(parent.run.id)
  const checkpoint = await store.persistToolCalls(parent.run.id, {
    assistantMessageId: createEntityId(),
    calls: ["task-1", "task-2"].map((toolCallId) => ({
      partId: createEntityId(),
      toolCallId,
      name,
      input: { description: "Research", prompt: "Find sources" },
    })),
  })
  const input = {
    conversationId: created.conversation.id,
    parentBranchId: created.branch.id,
    parentRunId: parent.run.id,
    parentToolCallId: "task-1",
    description: "Research",
    prompt: "Find sources",
    model: parent.run.model,
  }
  return { created, parent, checkpoint, input, prompt }
}

export const researchBehavior = (getStore: () => ConversationStore, reopen: () => Promise<void>) => {
  test("research retries replay the original event after completion and restart without mutation", async () => {
    let store = getStore()
    const { input, parent, checkpoint } = await researchParent(store)
    expect(checkpoint.message.runId).toBe(parent.run.id)
    const child = await store.admitResearchChild(input)
    await store.claimRun(child.run.id)
    const completion = await store.completeRun(child.run.id, {
      assistantMessageId: createEntityId(),
      provider: "openai",
      model: "gpt-5",
      finishReason: "stop",
      parts: [{ id: createEntityId(), content: { type: "text", text: "Sources" } }],
    })
    expect(completion.message.runId).toBe(child.run.id)
    const settlement = await store.settleToolCall(parent.run.id, {
      toolCallId: "task-1",
      result: { answer: "Sources" },
    })
    expect(settlement.message.runId).toBe(parent.run.id)
    await store.finishRun(parent.run.id, { status: "interrupted" })
    await reopen()
    store = getStore()
    const before = await store.getConversationStreamState(input.conversationId)
    const events = await store.listConversationEvents(input.conversationId)
    const replay = await store.admitResearchChild(input)
    expect(replay).toMatchObject({ outcome: "exact-retry", branch: child.branch, event: child.event })
    expect(await store.getConversationStreamState(input.conversationId)).toEqual(before)
    expect(await store.listConversationEvents(input.conversationId)).toEqual(events)
    for (const change of [
      { prompt: "Changed" },
      { description: "Changed" },
      { model: { ...input.model, model: "different" } },
      { variant: "high" as const },
    ])
      await expect(
        Promise.resolve().then(() => store.admitResearchChild({ ...input, ...change })),
      ).rejects.toBeInstanceOf(IdempotencyConflictError)
    expect(await store.listConversationEvents(input.conversationId)).toEqual(events)
  })

  test("new research admission requires an active parent and an unsettled task", async () => {
    const store = getStore()
    for (const state of ["terminal", "settled", "not-task", "deleted"] as const) {
      const { input, parent } = await researchParent(store, state === "not-task" ? "webfetch" : "task")
      if (state === "settled") await store.settleToolCall(parent.run.id, { toolCallId: "task-1", result: null })
      if (state === "terminal" || state === "deleted") await store.finishRun(parent.run.id, { status: "cancelled" })
      if (state === "deleted") await store.deleteConversation(input.conversationId)
      const events = await store.listConversationEvents(input.conversationId)
      await expect(Promise.resolve().then(() => store.admitResearchChild(input))).rejects.toBeInstanceOf(
        state === "deleted" ? ConversationNotFoundError : ToolCallStateError,
      )
      expect(await store.listConversationEvents(input.conversationId)).toEqual(events)
      if (state === "settled" || state === "not-task") await store.finishRun(parent.run.id, { status: "cancelled" })
    }
  })

  test("one recovery pass interrupts running parents and pending/running children only", async () => {
    let store = getStore()
    const { input, parent } = await researchParent(store)
    const pending = await store.admitResearchChild(input)
    const running = await store.admitResearchChild({ ...input, parentToolCallId: "task-2" })
    await store.claimRun(running.run.id)
    const unrelated = await store.createConversation({ title: "Unchanged" })
    const before = await store.getConversationStreamState(unrelated.conversation.id)
    await reopen()
    store = getStore()
    expect((await store.interruptRunningRuns()).map((run) => run.id).sort()).toEqual(
      [parent.run.id, pending.run.id, running.run.id].sort(),
    )
    expect(await store.listPendingRuns()).toEqual([])
    expect(await store.getConversationStreamState(unrelated.conversation.id)).toEqual(before)
    expect(await store.interruptRunningRuns()).toEqual([])
    await store.deleteConversation(input.conversationId)
  })

  test("settled parent tasks make pending children ineligible in both stores", async () => {
    const store = getStore()
    const { input, parent } = await researchParent(store)
    const child = await store.admitResearchChild(input)
    expect((await store.listPendingRuns()).map(({ run }) => run.id)).toContain(child.run.id)
    await store.settleToolCall(parent.run.id, { toolCallId: input.parentToolCallId, result: null })
    expect(await store.listPendingRuns()).toEqual([])
  })

  test("research branches reject normal prompt and retry admission", async () => {
    const store = getStore()
    const { input, prompt } = await researchParent(store)
    const child = await store.admitResearchChild(input)
    await store.finishRun(child.run.id, { status: "failed" })
    const events = await store.listConversationEvents(input.conversationId)
    await expect(
      Promise.resolve().then(() =>
        store.admitPrompt("local", {
          ...prompt,
          branchId: child.branch.id,
          messageId: createEntityId(),
          partId: createEntityId(),
          runId: createEntityId(),
          idempotencyKey: createEntityId(),
        }),
      ),
    ).rejects.toBeInstanceOf(BranchNotFoundError)
    await expect(
      Promise.resolve().then(() =>
        store.retryRun("local", {
          conversationId: input.conversationId,
          branchId: child.branch.id,
          sourceRunId: child.run.id,
          promptMessageId: child.message.id,
          runId: createEntityId(),
          idempotencyKey: createEntityId(),
          model: input.model,
        }),
      ),
    ).rejects.toBeInstanceOf(BranchNotFoundError)
    expect(await store.listConversationEvents(input.conversationId)).toEqual(events)
  })
}
