import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { builtInSystemPrompt } from "@magi/chat"
import {
  createEntityId,
  type AdmitPromptRequest,
  type CompleteRunRequest,
  type EntityID,
  type MessageID,
  type PartID,
  type RunID,
} from "@magi/chat/contracts"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { removePostV4Schema } from "./migration-fixture"
import { researchBehavior, researchParent } from "./research-behavior"
import { titleBehavior } from "./title-behavior"
import { topicBehavior } from "./topic-behavior"
import { revertRecoveryBehavior } from "./revert-recovery-behavior"
import { magiBehavior } from "./magi-behavior"
import { timingBehavior } from "./timing-behavior"
import { historyBehavior } from "./history-behavior"
import {
  ActiveRunError,
  EntityIdConflictError,
  IdempotencyConflictError,
  RunStateError,
  SqliteConversationStore,
} from "../src"

describe("SQLite conversation storage", () => {
  let directory: string
  let path: string
  let store: SqliteConversationStore

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "magi-storage-"))
    path = join(directory, "magi.sqlite")
    store = new SqliteConversationStore(path)
  })

  afterEach(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  researchBehavior(
    () => store,
    async () => {
      store.close()
      store = new SqliteConversationStore(path)
    },
  )
  revertRecoveryBehavior(() => store)
  magiBehavior(() => store)
  timingBehavior(() => store)
  historyBehavior(() => store)

  titleBehavior(
    () => store,
    async () => {
      store.close()
      store = new SqliteConversationStore(path)
    },
  )
  topicBehavior(
    () => store,
    async () => {
      store.close()
      store = new SqliteConversationStore(path)
    },
  )

  test("creates a local conversation and restores it after restart", () => {
    const created = store.createConversation({ title: "  Durable chat  " })

    expect(created.conversation).toMatchObject({ title: "Durable chat", syncMode: "local" })
    expect(created.branch.conversationId).toBe(created.conversation.id)

    store.close()
    store = new SqliteConversationStore(path)

    expect(store.listConversations()).toEqual([created.conversation])
    expect(store.getConversation(created.conversation.id)).toEqual({
      conversation: created.conversation,
      branches: [created.branch],
      messages: [],
      runs: [],
    })
  })

  test("restores the default model after restart", () => {
    const defaultModel = { provider: "openai", model: "gpt-fixture", protocol: "responses" } as const
    store.updateChatSettings({ defaultModel })
    store.close()
    store = new SqliteConversationStore(path)
    expect(store.getChatSettings().defaultModel).toEqual(defaultModel)
  })

  test("persists topics, layered settings, and private run prompt snapshots", () => {
    const createdTopic = store.createTopic({ title: "Research" })
    const topic = store.updateTopic(createdTopic.id, { systemPrompt: "Topic rules" })
    store.updateChatSettings({ globalSystemPrompt: "Global rules" })
    const created = store.createConversation({ title: "Layered", topicId: topic.id })
    expect(store.getConversation(created.conversation.id)?.topic).toEqual(topic)
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    expect(store.getRunSystemPrompt(admitted.run.id)).toEqual({
      builtIn: builtInSystemPrompt,
      global: "Global rules",
      topic: "Topic rules",
    })
    expect(() => store.deleteTopic(topic.id)).toThrow()
  })

  test("one local conversation adds session instructions after global without changing earlier runs or other conversations", () => {
    store.updateChatSettings({ globalSystemPrompt: "Global rules" })
    const created = store.createConversation({})
    const other = store.createConversation({})
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    expect(store.getLocalSessionPrompt(created.conversation.id)).toBeNull()
    expect(store.getRunSystemPrompt(first.run.id)).toMatchObject({
      builtIn: builtInSystemPrompt,
      global: "Global rules",
    })
    expect(() => store.updateLocalSessionPrompt(created.conversation.id, "  ")).toThrow(TypeError)
    expect(() => store.updateLocalSessionPrompt(created.conversation.id, "x".repeat(16 * 1024 + 1))).toThrow(TypeError)
    expect(store.updateLocalSessionPrompt(created.conversation.id, "  Session rules  ")).toBe("Session rules")

    store.close()
    store = new SqliteConversationStore(path)
    expect(store.getLocalSessionPrompt(created.conversation.id)).toBe("Session rules")
    expect(store.getLocalSessionPrompt(other.conversation.id)).toBeNull()
    expect(store.getRunSystemPrompt(first.run.id)?.global).toBe("Global rules")
    expect(store.getRunSystemPrompt(first.run.id)?.session).toBeUndefined()
    store.finishRun(first.run.id, { status: "failed", errorCode: "provider_failure" })
    const retried = store.retryRun("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      promptMessageId: first.message.id,
      sourceRunId: first.run.id,
      runId: createEntityId<RunID>(),
      idempotencyKey: "session-retry",
      model: { provider: "openai", model: "gpt-5" },
    })
    expect(store.getRunSystemPrompt(retried.run.id)).toMatchObject({
      builtIn: builtInSystemPrompt,
      global: "Global rules",
      session: "Session rules",
    })
    const otherRun = store.admitPrompt("local", {
      ...prompt(other.conversation.id, other.branch.id),
      idempotencyKey: "other-conversation",
    })
    expect(store.getRunSystemPrompt(otherRun.run.id)?.global).toBe("Global rules")

    expect(store.updateLocalSessionPrompt(created.conversation.id, null)).toBeNull()
    expect(store.getRunSystemPrompt(retried.run.id)?.session).toBe("Session rules")
    expect(store.getRunSystemPrompt(first.run.id)?.global).toBe("Global rules")
    expect(() => store.getLocalSessionPrompt(createEntityId())).toThrow()
  })

  test("research children retain the parent's session snapshot after the session instructions change", async () => {
    store.updateChatSettings({ globalSystemPrompt: "Original global" })
    const { input, parent } = await researchParent(store)
    store.updateLocalSessionPrompt(input.conversationId, "Later session rule")
    const child = await store.admitResearchChild(input)
    expect(store.getRunSystemPrompt(parent.run.id)?.global).toBe("Original global")
    expect(store.getRunSystemPrompt(child.run.id)?.global).toBe("Original global")
    expect(store.getRunSystemPrompt(child.run.id)?.session).toBeUndefined()
  })

  test("research recovery rolls back as a unit and publishes only the terminalized snapshot", async () => {
    const { input, parent } = await researchParent(store)
    const child = store.admitResearchChild(input)
    const before = store.getConversationStreamState(input.conversationId)
    store.close()
    let ids = 0
    store = new SqliteConversationStore(path, { createId: () => (++ids === 2 ? parent.run.id : createEntityId()) })
    expect(() => store.interruptRunningRuns()).toThrow(EntityIdConflictError)
    expect(store.getConversationStreamState(input.conversationId)).toEqual(before)
    store.close()
    store = new SqliteConversationStore(path)
    const statuses: string[][] = []
    store.subscribeConversationEvents(() => {
      statuses.push(store.getConversation(input.conversationId)!.runs.map((run) => run.status))
    })
    expect(store.interruptRunningRuns().map((run) => run.id)).toEqual([parent.run.id, child.run.id])
    expect(statuses).toEqual([
      ["paused", "paused"],
      ["paused", "paused"],
    ])
  })

  test("renames and tombstones conversations transactionally", () => {
    const created = store.createConversation({ title: "Before" })
    const renamed = store.renameConversation(created.conversation.id, { title: "  After  " })

    expect(renamed.title).toBe("After")
    expect(store.listConversationEvents(created.conversation.id).map((event) => event.type)).toEqual([
      "conversation-created",
      "conversation-renamed",
    ])
    store.deleteConversation(created.conversation.id)
    expect(store.listConversations()).toEqual([])
    expect(store.getConversation(created.conversation.id)).toBeUndefined()
    expect(store.listConversationEvents(created.conversation.id).at(-1)?.type).toBe("conversation-deleted")
    expect(() => store.renameConversation(created.conversation.id, { title: "Again" })).toThrow(
      "Conversation not found",
    )
  })

  test("rejects rename and deletion while a run is active", () => {
    const created = store.createConversation({})
    store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))

    expect(() => store.renameConversation(created.conversation.id, { title: "Nope" })).toThrow(ActiveRunError)
    expect(() => store.deleteConversation(created.conversation.id)).toThrow(ActiveRunError)
  })

  test("persists pause checkpoints and resumes idempotently after restart", () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admitted.run.id)
    expect(() =>
      store.saveRunCheckpoint(admitted.run.id, {
        expectedExecutionGeneration: admitted.run.executionGeneration,
        expectedCheckpointRevision: 1,
        checkpoint: {
          phase: "tools",
          modelSteps: 1,
          toolCallCount: 1,
          synthesisRequested: false,
          inactivityRetryUsed: false,
          afterSequence: 1,
          partialMessageIds: [],
        },
      }),
    ).toThrow()
    const saved = store.saveRunCheckpoint(admitted.run.id, {
      expectedExecutionGeneration: admitted.run.executionGeneration,
      expectedCheckpointRevision: admitted.run.checkpointRevision,
      checkpoint: {
        phase: "tools",
        modelSteps: 1,
        toolCallCount: 1,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 1,
        partialMessageIds: [],
      },
    })
    expect(() =>
      store.saveRunCheckpoint(admitted.run.id, {
        checkpoint: saved.checkpoint!,
        expectedExecutionGeneration: 99,
        expectedCheckpointRevision: saved.checkpointRevision,
      }),
    ).toThrow()
    expect(() => store.requestPauseRun({ runId: admitted.run.id, expectedExecutionGeneration: 99 })).toThrow()
    store.requestPauseRun({ runId: admitted.run.id, expectedExecutionGeneration: admitted.run.executionGeneration })
    expect(() =>
      store.pauseRun(admitted.run.id, {
        expectedExecutionGeneration: admitted.run.executionGeneration,
        expectedCheckpointRevision: admitted.run.checkpointRevision,
        pauseReason: "stale",
        resumeKind: "continue",
        checkpoint: {
          phase: "tools",
          modelSteps: 1,
          toolCallCount: 1,
          synthesisRequested: false,
          inactivityRetryUsed: false,
          afterSequence: 1,
          partialMessageIds: [],
        },
      }),
    ).toThrow()
    const paused = store.pauseRun(admitted.run.id, {
      expectedExecutionGeneration: saved.executionGeneration,
      expectedCheckpointRevision: saved.checkpointRevision,
      pauseReason: "user_requested",
      resumeKind: "continue",
      checkpoint: {
        phase: "before-continuation",
        modelSteps: 2,
        toolCallCount: 1,
        synthesisRequested: false,
        inactivityRetryUsed: true,
        afterSequence: 3,
        partialMessageIds: [],
      },
    })
    expect(store.listPendingRuns()).toEqual([])
    store.close()
    store = new SqliteConversationStore(path)
    const resumed = store.resumeRun("local", {
      runId: admitted.run.id,
      idempotencyKey: "resume-1",
      expectedCheckpointRevision: paused.run.checkpointRevision,
    })
    expect(resumed.run).toMatchObject({ status: "pending", executionGeneration: 1, checkpointRevision: 3 })
    expect(
      store.resumeRun("local", {
        runId: admitted.run.id,
        idempotencyKey: "resume-1",
        expectedCheckpointRevision: paused.run.checkpointRevision,
      }),
    ).toMatchObject({ outcome: "exact-retry", event: resumed.event })
  })

  test("atomically stores an interrupted partial assistant response on pause", () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const running = store.claimRun(admitted.run.id).run
    const partial = {
      assistantMessageId: createEntityId<MessageID>(),
      parts: [{ id: createEntityId<PartID>(), content: { type: "text" as const, text: "partial" } }],
      provider: running.model.provider,
      model: running.model.model,
    }
    const input = {
      expectedExecutionGeneration: running.executionGeneration,
      expectedCheckpointRevision: running.checkpointRevision,
      pauseReason: "user_requested",
      resumeKind: "continue" as const,
      checkpoint: {
        phase: "provider-in-flight" as const,
        modelSteps: 1,
        toolCallCount: 0,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
      },
      partialResponse: partial,
    }
    const paused = store.pauseRun(running.id, input)
    expect(paused.run.assistantMessageId).toBeUndefined()
    expect(store.getConversation(created.conversation.id)?.messages.at(-1)).toMatchObject({
      message: { id: partial.assistantMessageId, runId: running.id, status: "interrupted", finishReason: "error" },
      parts: partial.parts,
    })
    expect(paused.run.checkpoint?.partialMessageIds).toEqual([partial.assistantMessageId])
    expect(store.pauseRun(running.id, input)).toEqual(paused)
    expect(() =>
      store.pauseRun(running.id, {
        ...input,
        partialResponse: { ...partial, parts: [{ ...partial.parts[0]!, content: { type: "text", text: "changed" } }] },
      }),
    ).toThrow()
    const other = store.createConversation({})
    const mismatched = store.admitPrompt("local", {
      ...prompt(other.conversation.id, other.branch.id),
      idempotencyKey: "model-mismatch",
    })
    const otherRunning = store.claimRun(mismatched.run.id).run
    expect(() =>
      store.pauseRun(otherRunning.id, {
        ...input,
        expectedExecutionGeneration: otherRunning.executionGeneration,
        expectedCheckpointRevision: otherRunning.checkpointRevision,
        partialResponse: {
          ...partial,
          assistantMessageId: createEntityId<MessageID>(),
          provider: "anthropic",
          model: otherRunning.model.model,
        },
      }),
    ).toThrow()
  })

  test("atomically admits a prompt and returns its recorded result on retry", () => {
    const created = store.createConversation({})
    const input = prompt(created.conversation.id, created.branch.id)
    const first = store.admitPrompt("local", input)

    store.close()
    store = new SqliteConversationStore(path)
    const retry = store.admitPrompt("local", input)

    expect(first.outcome).toBe("applied")
    expect(retry).toEqual({ ...first, outcome: "exact-retry" })
    expect(store.getConversation(created.conversation.id)).toMatchObject({
      messages: [{ message: first.message, parts: [first.part] }],
      runs: [first.run],
    })
    expect(store.listConversationEvents(created.conversation.id).map((event) => event.type)).toEqual([
      "conversation-created",
      "prompt-admitted",
    ])
  })

  test("checkpoints tool calls before dispatch and settles results idempotently", () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admission.run.id)
    const checkpoint = store.persistToolCalls(admission.run.id, {
      assistantMessageId: createEntityId<MessageID>(),
      calls: [
        {
          partId: createEntityId<PartID>(),
          toolCallId: "call-1",
          name: "read_value",
          input: { key: "answer" },
        },
      ],
    })

    expect(checkpoint.message.role).toBe("assistant")
    expect(store.getConversation(created.conversation.id)?.messages.at(-1)).toMatchObject({
      message: { role: "assistant" },
      parts: [{ content: { type: "tool-call", toolCallId: "call-1" } }],
    })
    const settled = store.settleToolCall(admission.run.id, {
      toolCallId: "call-1",
      result: { type: "json", value: { answer: 42 } },
    })
    expect(
      store.settleToolCall(admission.run.id, {
        toolCallId: "call-1",
        result: { type: "json", value: { answer: 42 } },
      }),
    ).toEqual(settled)
    expect(settled.message.role).toBe("tool")
    expect(store.getConversation(created.conversation.id)?.messages.at(-1)?.parts[0]?.content).toMatchObject({
      type: "tool-result",
      toolCallId: "call-1",
    })
  })

  test("checkpoints ordered visible parts and rejects changed checkpoint retries", () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admission.run.id)
    const call = { partId: createEntityId<PartID>(), toolCallId: "read", name: "read_page", input: null }
    const input = {
      assistantMessageId: createEntityId<MessageID>(),
      calls: [call],
      providerMetadata: { provider: { parts: [null, { google: { thoughtSignature: "signed" } }, null] } },
      parts: [
        { id: createEntityId<PartID>(), content: { type: "reasoning" as const, text: "Think" } },
        {
          id: call.partId,
          content: { type: "tool-call" as const, toolCallId: call.toolCallId, name: call.name, input: call.input },
        },
        { id: createEntityId<PartID>(), content: { type: "text" as const, text: "Reading" } },
      ],
    }
    const saved = store.persistToolCalls(admission.run.id, input)
    expect(saved.parts.map(({ content }) => content.type)).toEqual(["reasoning", "tool-call", "text"])
    expect(saved.message.providerMetadata).toEqual(input.providerMetadata)
    expect(store.persistToolCalls(admission.run.id, input)).toEqual(saved)
    expect(() => store.persistToolCalls(admission.run.id, { ...input, providerMetadata: { changed: true } })).toThrow()
    expect(() => store.persistToolCalls(admission.run.id, { ...input, parts: [...input.parts].reverse() })).toThrow()
    expect(() =>
      store.persistToolCalls(admission.run.id, {
        ...input,
        parts: input.parts.map((part) =>
          part.content.type === "text" ? { ...part, content: { ...part.content, text: "Changed" } } : part,
        ),
      }),
    ).toThrow()
    expect(() => store.persistToolCalls(admission.run.id, { ...input, parts: input.parts.slice(0, 1) })).toThrow()
  })

  test("does not make a running tool checkpoint eligible after restart", () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admission.run.id)
    store.persistToolCalls(admission.run.id, {
      assistantMessageId: createEntityId<MessageID>(),
      calls: [{ partId: createEntityId<PartID>(), toolCallId: "ambiguous-1", name: "side_effect", input: null }],
    })

    store.close()
    store = new SqliteConversationStore(path)
    expect(store.interruptRunningRuns()).toMatchObject([
      { id: admission.run.id, status: "paused", resumeKind: "retry-turn" },
    ])
    expect(() =>
      store.settleToolCall(admission.run.id, { toolCallId: "ambiguous-1", result: { type: "json", value: true } }),
    ).toThrow()
  })

  test("rejects idempotency key reuse with a different prompt", () => {
    const created = store.createConversation({})
    const input = prompt(created.conversation.id, created.branch.id)
    store.admitPrompt("local", input)

    expect(() => store.admitPrompt("local", { ...input, text: "Different prompt" })).toThrow(IdempotencyConflictError)
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
    expect(store.listConversationEvents(created.conversation.id)).toHaveLength(2)
  })

  test("retries a failed prompt without creating another user message", () => {
    const created = store.createConversation({})
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(first.run.id)
    store.finishRun(first.run.id, { status: "failed", errorCode: "provider_failure" })

    const retry = store.retryRun("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      promptMessageId: first.message.id,
      sourceRunId: first.run.id,
      runId: createEntityId<RunID>(),
      idempotencyKey: "retry-1",
      model: { provider: "openai", model: "gpt-5" },
      variant: "high",
    })

    expect(retry.run).toMatchObject({ attempt: 2, retryOfRunId: first.run.id, variant: "high" })
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
    expect(
      store.retryRun("local", {
        conversationId: created.conversation.id,
        branchId: created.branch.id,
        promptMessageId: first.message.id,
        sourceRunId: first.run.id,
        runId: retry.run.id,
        idempotencyKey: "retry-1",
        model: { provider: "openai", model: "gpt-5" },
        variant: "high",
      }),
    ).toMatchObject({ outcome: "exact-retry" })
  })

  test("starts a new attempt from a paused prompt", () => {
    const created = store.createConversation({})
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const running = store.claimRun(first.run.id).run
    const paused = store.pauseRun(running.id, {
      expectedExecutionGeneration: running.executionGeneration,
      expectedCheckpointRevision: running.checkpointRevision,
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
    const retry = store.retryRun("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      promptMessageId: first.message.id,
      sourceRunId: first.run.id,
      runId: createEntityId<RunID>(),
      idempotencyKey: "retry-paused",
      model: first.run.model,
    })
    expect(paused.run.status).toBe("paused")
    expect(retry.run).toMatchObject({ status: "pending", attempt: 2, retryOfRunId: first.run.id })
    expect(store.listConversations()[0]?.execution).toMatchObject({ runId: retry.run.id, status: "pending" })
    store.finishRun(retry.run.id, { status: "cancelled" })
    expect(store.listConversations()[0]?.execution).toBeUndefined()
    expect(store.getConversation(created.conversation.id)?.runs).toHaveLength(2)
  })

  test("rejects retry for completed and reverted prompts", () => {
    const completedConversation = store.createConversation({})
    const completed = store.admitPrompt(
      "local",
      prompt(completedConversation.conversation.id, completedConversation.branch.id),
    )
    store.claimRun(completed.run.id)
    store.completeRun(completed.run.id, completion())
    expect(() =>
      store.retryRun("local", {
        conversationId: completedConversation.conversation.id,
        branchId: completedConversation.branch.id,
        promptMessageId: completed.message.id,
        sourceRunId: completed.run.id,
        runId: createEntityId<RunID>(),
        idempotencyKey: "retry-completed",
        model: completed.run.model,
      }),
    ).toThrow(RunStateError)

    const revertedConversation = store.createConversation({})
    const reverted = store.admitPrompt(
      "local",
      prompt(revertedConversation.conversation.id, revertedConversation.branch.id, {
        idempotencyKey: "reverted-prompt",
      }),
    )
    store.finishRun(reverted.run.id, { status: "failed" })
    store.undo({
      conversationId: revertedConversation.conversation.id,
      branchId: revertedConversation.branch.id,
    })
    expect(() =>
      store.retryRun("local", {
        conversationId: revertedConversation.conversation.id,
        branchId: revertedConversation.branch.id,
        promptMessageId: reverted.message.id,
        sourceRunId: reverted.run.id,
        runId: createEntityId<RunID>(),
        idempotencyKey: "retry-reverted",
        model: reverted.run.model,
      }),
    ).toThrow(RunStateError)
  })

  test("stages undo, redoes it, and commits hidden history on a new prompt", () => {
    const created = store.createConversation({})
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(first.run.id)
    store.finishRun(first.run.id, { status: "failed" })
    const second = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { idempotencyKey: "prompt-2" }),
    )
    store.finishRun(second.run.id, { status: "cancelled" })

    const undone = store.undo({
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: second.message.id,
    })
    expect(undone.boundary).toMatchObject({ messageId: second.message.id, mode: "staged" })
    expect(
      store.redo({ conversationId: created.conversation.id, branchId: created.branch.id }).boundary,
    ).toBeUndefined()
    store.undo({ conversationId: created.conversation.id, branchId: created.branch.id, messageId: second.message.id })
    const third = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { idempotencyKey: "prompt-3" }),
    )
    expect(
      store.getConversation(created.conversation.id)?.messages.find(({ message }) => message.id === second.message.id)
        ?.message.hidden,
    ).toBe(true)
    expect(
      store.getConversation(created.conversation.id)?.messages.find(({ message }) => message.id === third.message.id)
        ?.message.hidden,
    ).toBeUndefined()
  })

  test("redoes one step after repeated undo", () => {
    const created = store.createConversation({})
    const messages = ["one", "two", "three"].map((text, index) => {
      const admitted = store.admitPrompt(
        "local",
        prompt(created.conversation.id, created.branch.id, { text, idempotencyKey: `undo-${index}` }),
      )
      store.finishRun(admitted.run.id, { status: "cancelled" })
      return admitted.message
    })
    store.undo({ conversationId: created.conversation.id, branchId: created.branch.id, messageId: messages[2].id })
    store.undo({ conversationId: created.conversation.id, branchId: created.branch.id })
    expect(store.redo({ conversationId: created.conversation.id, branchId: created.branch.id }).boundary).toMatchObject(
      { messageId: messages[2].id },
    )
  })

  test("allows only one active run per branch without partial writes", () => {
    const created = store.createConversation({})
    store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))

    expect(() =>
      store.admitPrompt("local", prompt(created.conversation.id, created.branch.id, { idempotencyKey: "prompt-2" })),
    ).toThrow(ActiveRunError)
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
    expect(store.getConversation(created.conversation.id)?.runs).toHaveLength(1)
    expect(store.listConversationEvents(created.conversation.id)).toHaveLength(2)
  })

  test("releases a branch after a run reaches a terminal state", () => {
    const created = store.createConversation({})
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))

    expect(store.claimRun(first.run.id)).toMatchObject({ outcome: "claimed", run: { status: "running" } })
    expect(store.claimRun(first.run.id)).toMatchObject({ outcome: "already-running" })
    const output = completion()
    const finished = store.completeRun(first.run.id, output)
    expect(store.completeRun(first.run.id, output)).toEqual(finished)

    const second = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { idempotencyKey: "prompt-2" }),
    )
    expect(second.message.sequence).toBe(2)
    expect(store.listConversationEvents(created.conversation.id).map((event) => event.type)).toEqual([
      "conversation-created",
      "prompt-admitted",
      "run-started",
      "run-finished",
      "prompt-admitted",
    ])
  })

  test("rejects completion metadata that does not match the selected model", () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admitted.run.id)

    expect(() => store.completeRun(admitted.run.id, { ...completion(), model: "different-model" })).toThrow(
      RunStateError,
    )
    expect(store.getRun(admitted.run.id)?.status).toBe("running")
  })

  test("recovers interrupted runs and discovers safe pending work after restart", () => {
    const created = store.createConversation({})
    const interrupted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(interrupted.run.id)
    store.close()
    store = new SqliteConversationStore(path)

    expect(store.interruptRunningRuns()).toMatchObject([
      { id: interrupted.run.id, status: "paused", pauseReason: "server_stopped", resumeKind: "retry-turn" },
    ])
    const pending = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { idempotencyKey: "prompt-2" }),
    )
    expect(store.listPendingRuns()).toEqual([{ conversationId: created.conversation.id, run: pending.run }])
  })

  test("migrates a version-one database without losing existing records", () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admitted.run.id)
    store.finishRun(admitted.run.id, { status: "failed", errorCode: "provider_failure" })
    const beforeMigration = store.getConversation(created.conversation.id)
    const beforeEvents = store.listConversationEvents(created.conversation.id)
    store.close()
    const database = new DatabaseSync(path)
    removePostV4Schema(database)
    database.exec(`
      ALTER TABLE runs DROP COLUMN completion_event_id;
      ALTER TABLE runs DROP COLUMN completion_fingerprint;
      PRAGMA user_version = 1;
    `)
    database.close()

    store = new SqliteConversationStore(path)
    expect(store.getConversation(created.conversation.id)?.conversation).toMatchObject({
      id: created.conversation.id,
      title: created.conversation.title,
      syncMode: created.conversation.syncMode,
      createdAt: created.conversation.createdAt,
    })
    expect(store.getRun(admitted.run.id)).toMatchObject({ status: "failed", errorCode: "provider_failure" })
    expect(store.getConversation(created.conversation.id)).toEqual(beforeMigration)
    expect(store.listConversationEvents(created.conversation.id)).toEqual(beforeEvents)
  })

  test("migrates a version-two database to accept expanded providers", () => {
    const created = store.createConversation({})
    store.close()
    const database = new DatabaseSync(path)
    removePostV4Schema(database)
    database.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN;
      CREATE TABLE runs_v2 (
        id TEXT PRIMARY KEY REFERENCES entity_ids(id),
        branch_id TEXT NOT NULL REFERENCES branches(id),
        prompt_message_id TEXT NOT NULL REFERENCES messages(id),
        assistant_message_id TEXT REFERENCES messages(id),
        status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled', 'interrupted')),
        provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic', 'google')),
        model TEXT NOT NULL,
        protocol TEXT,
        error_code TEXT,
        error_message TEXT,
        completion_fingerprint TEXT,
        completion_event_id TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT
      ) STRICT;
      DROP TABLE runs;
      ALTER TABLE runs_v2 RENAME TO runs;
      CREATE UNIQUE INDEX one_active_run_per_branch
        ON runs(branch_id) WHERE status IN ('pending', 'running');
      PRAGMA user_version = 2;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `)
    database.close()

    store = new SqliteConversationStore(path)
    const admitted = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, {
        model: { provider: "openrouter", model: "openai/gpt-5", protocol: "chat" },
      }),
    )

    expect(admitted.run.model).toEqual({ provider: "openrouter", model: "openai/gpt-5", protocol: "chat" })
  })

  test("migrates version-three event constraints for retry and revert events", () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.finishRun(admitted.run.id, { status: "failed" })
    store.close()
    const database = new DatabaseSync(path)
    removePostV4Schema(database)
    database.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN;
      CREATE TABLE conversation_events_v3 (
        cursor INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE REFERENCES entity_ids(id),
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        type TEXT NOT NULL CHECK (type IN ('conversation-created', 'prompt-admitted', 'run-started', 'run-finished')),
        data_json TEXT NOT NULL CHECK (json_valid(data_json)),
        created_at TEXT NOT NULL
      ) STRICT;
      INSERT INTO conversation_events_v3 SELECT * FROM conversation_events;
      DROP TABLE conversation_events;
      ALTER TABLE conversation_events_v3 RENAME TO conversation_events;
      PRAGMA user_version = 3;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `)
    database.close()

    store = new SqliteConversationStore(path)
    expect(store.undo({ conversationId: created.conversation.id, branchId: created.branch.id }).boundary).toMatchObject(
      { messageId: admitted.message.id },
    )
    expect(store.listConversationEvents(created.conversation.id).at(-1)?.type).toBe("revert-staged")
  })

  test("repairs an incomplete version-four schema", () => {
    const created = store.createConversation({})
    store.close()
    const database = new DatabaseSync(path)
    removePostV4Schema(database)
    database.exec(`
      DROP TABLE branch_revert_history;
      ALTER TABLE messages DROP COLUMN hidden;
      PRAGMA user_version = 4;
    `)
    database.close()

    store = new SqliteConversationStore(path)

    expect(store.getConversation(created.conversation.id)?.conversation.id).toBe(created.conversation.id)
    const repaired = new DatabaseSync(path, { readOnly: true })
    expect(
      repaired
        .prepare("PRAGMA table_info(messages)")
        .all()
        .some((row) => row.name === "hidden"),
    ).toBe(true)
    expect(
      repaired.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'branch_revert_history'").get(),
    ).toBeDefined()
    repaired.close()
  })

  test("recovers a staged version-four event table", () => {
    const created = store.createConversation({})
    const beforeEvents = store.listConversationEvents(created.conversation.id)
    store.close()
    const database = new DatabaseSync(path)
    removePostV4Schema(database)
    database.exec(`
      ALTER TABLE conversation_events RENAME TO conversation_events_v4;
      PRAGMA user_version = 4;
    `)
    database.close()

    store = new SqliteConversationStore(path)

    expect(store.listConversationEvents(created.conversation.id)).toEqual(beforeEvents)
    const repaired = new DatabaseSync(path, { readOnly: true })
    expect(
      repaired.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'conversation_events'").get(),
    ).toBeDefined()
    expect(
      repaired.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'conversation_events_v4'").get(),
    ).toBeUndefined()
    repaired.close()
  })

  test("rejects malformed IDs before starting a transaction", () => {
    const created = store.createConversation({})
    const input = prompt(created.conversation.id, created.branch.id)

    expect(() => store.admitPrompt("local", { ...input, runId: "bad-id" } as AdmitPromptRequest)).toThrow(TypeError)
    expect(store.getConversation(created.conversation.id)?.messages).toEqual([])
    expect(store.listConversationEvents(created.conversation.id)).toHaveLength(1)
  })

  test("enforces global uniqueness across entity types", () => {
    const created = store.createConversation({})
    const input = prompt(created.conversation.id, created.branch.id)

    expect(() => store.admitPrompt("local", { ...input, partId: input.messageId as unknown as PartID })).toThrow(
      EntityIdConflictError,
    )
    expect(store.getConversation(created.conversation.id)?.messages).toEqual([])
    expect(store.listConversationEvents(created.conversation.id)).toHaveLength(1)
  })

  test("validates IDs supplied by the store ID factory", () => {
    store.close()
    store = new SqliteConversationStore(path, { createId: () => "invalid" as EntityID })

    expect(() => store.createConversation({})).toThrow(TypeError)
    expect(store.listConversations()).toEqual([])
  })

  test("updates conversation recency as a run progresses", () => {
    store.close()
    let now = new Date("2026-01-01T00:00:00.000Z")
    store = new SqliteConversationStore(path, { now: () => now })
    const created = store.createConversation({})
    now = new Date("2026-01-01T00:01:00.000Z")
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    now = new Date("2026-01-01T00:02:00.000Z")
    store.claimRun(admitted.run.id)

    expect(store.getConversation(created.conversation.id)?.conversation.updatedAt).toBe(now.toISOString())
  })

  test("rolls back message and part writes when run creation fails", () => {
    const firstConversation = store.createConversation({})
    const first = store.admitPrompt("local", prompt(firstConversation.conversation.id, firstConversation.branch.id))
    store.claimRun(first.run.id)
    store.completeRun(first.run.id, completion())
    const secondConversation = store.createConversation({})

    expect(() =>
      store.admitPrompt(
        "local",
        prompt(secondConversation.conversation.id, secondConversation.branch.id, {
          idempotencyKey: "duplicate-run",
          runId: first.run.id,
        }),
      ),
    ).toThrow()
    expect(store.getConversation(secondConversation.conversation.id)?.messages).toEqual([])
    expect(store.getConversation(secondConversation.conversation.id)?.runs).toEqual([])
    expect(store.listConversationEvents(secondConversation.conversation.id)).toHaveLength(1)
  })

  test("reads durable events after an acknowledged cursor", () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))

    expect(store.listConversationEvents(created.conversation.id, admitted.event.cursor)).toEqual([])
    expect(store.listConversationEvents(created.conversation.id, admitted.event.cursor - 1)).toEqual([admitted.event])
  })

  test("publishes conversation events only after their transaction commits", () => {
    const published: Array<string> = []
    const unsubscribe = store.subscribeConversationEvents((event) => {
      published.push(event.type)
      expect(store.listConversationEvents(event.conversationId).at(-1)).toEqual(event)
    })
    const created = store.createConversation({})
    const input = prompt(created.conversation.id, created.branch.id)

    store.admitPrompt("local", input)
    expect(() =>
      store.admitPrompt("local", {
        ...input,
        idempotencyKey: "conflict",
        runId: input.messageId as unknown as RunID,
      }),
    ).toThrow()
    unsubscribe()

    expect(published).toEqual(["conversation-created", "prompt-admitted"])
  })

  test("admits one durable research child per parent task checkpoint", () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admission.run.id)
    store.persistToolCalls(admission.run.id, {
      assistantMessageId: createEntityId<MessageID>(),
      calls: [
        {
          partId: createEntityId<PartID>(),
          toolCallId: "task-1",
          name: "task",
          input: { description: "Research", prompt: "Find sources" },
        },
      ],
    })
    const input = {
      conversationId: created.conversation.id,
      parentBranchId: created.branch.id,
      parentRunId: admission.run.id,
      parentToolCallId: "task-1",
      description: "Research",
      prompt: "Find sources",
      model: admission.run.model,
    }
    const first = store.admitResearchChild(input)
    const second = store.admitResearchChild(input)
    expect(second.outcome).toBe("exact-retry")
    expect(second.branch.id).toBe(first.branch.id)
    expect(
      store.getConversation(created.conversation.id)?.branches.filter((branch) => branch.kind === "research"),
    ).toHaveLength(1)
  })
})

const prompt = (
  conversationId: AdmitPromptRequest["conversationId"],
  branchId: AdmitPromptRequest["branchId"],
  overrides: Partial<AdmitPromptRequest> = {},
): AdmitPromptRequest => ({
  conversationId,
  branchId,
  messageId: createEntityId<MessageID>(),
  partId: createEntityId<PartID>(),
  runId: createEntityId<RunID>(),
  idempotencyKey: "prompt-1",
  model: { provider: "openai", model: "gpt-5", protocol: "responses" },
  text: "Hello, Magi",
  ...overrides,
})

const completion = (): CompleteRunRequest => ({
  assistantMessageId: createEntityId<MessageID>(),
  parts: [{ id: createEntityId<PartID>(), content: { type: "text", text: "Hello back" } }],
  provider: "openai",
  model: "gpt-5",
  finishReason: "stop",
  usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
})
