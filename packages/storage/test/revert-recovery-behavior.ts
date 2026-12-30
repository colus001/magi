import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import { expect, test } from "vitest"
import { ActiveRunError, MessageNotFoundError, type ConversationStore } from "../src/store"
import { researchParent } from "./research-behavior"

export const revertRecoveryBehavior = (getStore: () => ConversationStore) => {
  test("a saved question reserves the branch and preserves the accepted answer across interruption", async () => {
    const store = getStore()
    const { conversation, branch } = await store.createConversation({})
    const request = (): AdmitPromptRequest => ({
      conversationId: conversation.id,
      branchId: branch.id,
      text: "Plan a trip",
      model: { provider: "openai", model: "gpt-5" },
      idempotencyKey: createEntityId(),
      runId: createEntityId(),
      messageId: createEntityId(),
      partId: createEntityId(),
    })
    const input = request()
    await store.admitPrompt("local", input)
    const { run } = await store.claimRun(input.runId)
    const toolCallId = "ask-city"
    const questions = [{ text: "Where?", options: ["Seoul", "Busan"], multiple: false, recommended: 0 }]
    await store.persistToolCalls(run.id, {
      assistantMessageId: createEntityId(),
      calls: [{ toolCallId, partId: createEntityId(), name: "question", input: { questions } }],
    })
    const paused = await store.pauseRun(run.id, {
      expectedCheckpointRevision: run.checkpointRevision,
      expectedExecutionGeneration: run.executionGeneration,
      pauseReason: "question",
      resumeKind: "action-required",
      checkpoint: {
        phase: "tools",
        modelSteps: 1,
        toolCallCount: 1,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
        question: { toolCallId, questions },
      },
    })
    await expect(Promise.resolve().then(() => store.admitPrompt("local", request()))).rejects.toBeInstanceOf(
      ActiveRunError,
    )
    const resume = {
      runId: run.id,
      expectedCheckpointRevision: paused.run.checkpointRevision,
      idempotencyKey: createEntityId(),
    }
    await expect(Promise.resolve().then(() => store.resumeRun("local", resume))).rejects.toBeInstanceOf(TypeError)
    const answered = { ...resume, questionResponse: { toolCallId, answers: [null] } }
    expect((await store.resumeRun("local", answered)).outcome).toBe("applied")
    expect((await store.resumeRun("local", answered)).outcome).toBe("exact-retry")
    await store.claimRun(run.id)
    const interrupted = await store.interruptRunningRuns()
    expect(interrupted.find((item) => item.id === run.id)?.checkpoint).toMatchObject({
      phase: "tools",
      question: { toolCallId, answers: [null] },
    })
  })

  test("a terminal newer prompt does not expose an older paused run in the conversation list", async () => {
    const store = getStore()
    const { input, parent, prompt } = await researchParent(store)
    const running = (await store.getConversation(input.conversationId))!.runs.find((run) => run.id === parent.run.id)!
    await store.pauseRun(running.id, {
      expectedCheckpointRevision: running.checkpointRevision,
      expectedExecutionGeneration: running.executionGeneration,
      pauseReason: "user_requested",
      resumeKind: "continue",
      checkpoint: {
        phase: "before-continuation",
        modelSteps: 1,
        toolCallCount: 0,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
      },
    })
    const execution = async () =>
      (await store.listConversations()).find(({ id }) => id === input.conversationId)?.execution
    expect(await execution()).toMatchObject({ runId: running.id, status: "paused" })
    const next = await store.admitPrompt("local", {
      ...prompt,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      text: "A newer question",
    })
    expect(await execution()).toMatchObject({ runId: next.run.id, status: "pending" })
    await store.claimRun(next.run.id)
    await store.completeRun(next.run.id, {
      assistantMessageId: createEntityId(),
      provider: "openai",
      model: "gpt-5",
      finishReason: "stop",
      parts: [{ id: createEntityId(), content: { type: "text", text: "Done" } }],
    })
    expect(await execution()).toBeUndefined()
    expect((await store.getConversation(input.conversationId))?.runs.find((run) => run.id === running.id)?.status).toBe(
      "paused",
    )
  })

  test("a paused research child does not override its terminal parent in the conversation list", async () => {
    const store = getStore()
    const { input, parent } = await researchParent(store)
    const child = await store.admitResearchChild(input)
    const running = (await store.claimRun(child.run.id)).run
    await store.pauseRun(running.id, {
      expectedCheckpointRevision: running.checkpointRevision,
      expectedExecutionGeneration: running.executionGeneration,
      pauseReason: "provider_transport_failed",
      resumeKind: "retry-turn",
      checkpoint: {
        phase: "before-provider",
        modelSteps: 0,
        toolCallCount: 0,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
      },
    })
    expect((await store.listConversations()).find(({ id }) => id === input.conversationId)?.execution).toMatchObject({
      runId: parent.run.id,
      status: "running",
    })
    await store.finishRun(parent.run.id, { status: "cancelled" })
    expect((await store.listConversations()).find(({ id }) => id === input.conversationId)?.execution).toBeUndefined()
  })

  test("rejects resume of staged and committed prompts, restores resume after Redo, and admits replacement prompts", async () => {
    const store = getStore()
    for (const operation of ["redo", "replace"] as const) {
      const created = await store.createConversation({})
      const input: AdmitPromptRequest = {
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        messageId: createEntityId(),
        partId: createEntityId(),
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        model: { provider: "openai" as const, model: "fixture" },
        text: "Original",
      }
      const admitted = await store.admitPrompt("local", input)
      const running = (await store.claimRun(admitted.run.id)).run
      const paused = await store.pauseRun(running.id, {
        expectedCheckpointRevision: running.checkpointRevision,
        expectedExecutionGeneration: running.executionGeneration,
        pauseReason: "provider_transport_failed",
        resumeKind: "retry-turn",
        checkpoint: {
          phase: "before-provider",
          modelSteps: 0,
          toolCallCount: 0,
          synthesisRequested: false,
          inactivityRetryUsed: false,
          afterSequence: 0,
          partialMessageIds: [],
        },
      })
      await store.undo({ conversationId: input.conversationId, branchId: input.branchId })
      expect((await store.listConversations()).find(({ id }) => id === input.conversationId)?.execution).toBeUndefined()
      const resume = {
        runId: running.id,
        idempotencyKey: createEntityId(),
        expectedCheckpointRevision: paused.run.checkpointRevision,
      }
      await expect(Promise.resolve().then(() => store.resumeRun("local", resume))).rejects.toBeInstanceOf(
        MessageNotFoundError,
      )
      if (operation === "redo") {
        await store.redo({ conversationId: input.conversationId, branchId: input.branchId })
        expect((await store.listConversations()).find(({ id }) => id === input.conversationId)?.execution?.status).toBe(
          "paused",
        )
        expect((await store.resumeRun("local", resume)).run.status).toBe("pending")
      } else {
        const replacement = await store.admitPrompt("local", {
          ...input,
          messageId: createEntityId(),
          partId: createEntityId(),
          runId: createEntityId(),
          idempotencyKey: createEntityId(),
          text: "Replacement",
        })
        await store.finishRun(replacement.run.id, { status: "cancelled" })
        expect(
          (await store.listConversations()).find(({ id }) => id === input.conversationId)?.execution,
        ).toBeUndefined()
        await expect(Promise.resolve().then(() => store.resumeRun("local", resume))).rejects.toBeInstanceOf(
          MessageNotFoundError,
        )
      }
    }
  })
}
