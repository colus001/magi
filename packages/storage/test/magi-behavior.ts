import { expect, test } from "vitest"
import {
  createEntityId,
  magiPersonas,
  type JsonValue,
  type MagiSettings,
  type ModelVariant,
  type RetryRunRequest,
} from "@magi/chat/contracts"
import { ActiveRunError, type ConversationStore } from "../src/store"
import { MagiReviewConflictError } from "@magi/chat"

export const magiSettings: MagiSettings = {
  melchior: { model: { provider: "openai", model: "gpt-5" }, variant: "high" },
  balthasar: { model: { provider: "anthropic", model: "claude-sonnet-4" } },
  casper: { model: { provider: "google", model: "gemini-2.5-pro" }, variant: "max", instructions: "Consider timing." },
}

export const magiSource = async (
  store: ConversationStore,
  options: { answer?: string; variant?: ModelVariant; evidence?: JsonValue } = {},
) => {
  const created = await store.createConversation({})
  const admitted = await store.admitPrompt("local", {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    text: "Should I start a business?",
    model: magiSettings.melchior.model,
    ...(options.variant ? { variant: options.variant } : {}),
  })
  await store.claimRun(admitted.run.id)
  if (options.evidence !== undefined) {
    await store.persistToolCalls(admitted.run.id, {
      assistantMessageId: createEntityId(),
      calls: [
        {
          partId: createEntityId(),
          toolCallId: "original-evidence",
          name: "webfetch",
          input: { url: "https://public.example/evidence" },
        },
      ],
    })
    await store.settleToolCall(admitted.run.id, { toolCallId: "original-evidence", result: options.evidence })
  }
  await store.completeRun(admitted.run.id, {
    assistantMessageId: createEntityId(),
    parts: [{ id: createEntityId(), content: { type: "text", text: options.answer ?? "Start immediately." } }],
    provider: admitted.run.model.provider,
    model: admitted.run.model.model,
    finishReason: "stop",
    usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
  })
  const request: RetryRunRequest = {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    promptMessageId: admitted.message.id,
    sourceRunId: admitted.run.id,
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: admitted.run.model,
    magi: true,
  }
  return { created, admitted, request }
}

export const magiBehavior = (getStore: () => ConversationStore) => {
  test("explicit continuation upgrades a legacy revision while preserving saved reviewers and clarification", async () => {
    const store = getStore()
    await store.updateChatSettings({ magi: magiSettings })
    const { request } = await magiSource(store, { variant: "medium" })
    const admitted = await store.retryRun("local", request)
    await store.claimRun(admitted.run.id)
    const magi = admitted.run.checkpoint!.magi!
    const reviews = magiPersonas.map((persona) => ({
      persona,
      round: "initial" as const,
      text: "Saved review",
      judgment: {
        versionId: magi.approval!.versions[0]!.id,
        verdict: persona === "casper" ? ("revise" as const) : ("approve" as const),
        reason: "Saved review",
        concerns:
          persona === "casper"
            ? [
                {
                  id: "initial:casper:concern:1",
                  problem: "Missing premise",
                  basis: "No supplied evidence",
                  impact: "Affects the conclusion",
                  requirement: "State an assumption",
                },
              ]
            : [],
      },
    }))
    const paused = await store.pauseRun(admitted.run.id, {
      expectedExecutionGeneration: 0,
      expectedCheckpointRevision: 0,
      pauseReason: "magi_review_failed",
      resumeKind: "retry-turn",
      checkpoint: {
        ...admitted.run.checkpoint!,
        magi: {
          ...magi,
          revisionFormat: undefined,
          prompts: { ...magi.prompts!, synthesis: "Legacy JSON revision prompt", questionTool: undefined },
          reviews,
          approval: {
            ...magi.approval!,
            question: { id: "legacy-question", text: "Which scope?", options: ["First stage", "Two stages"] },
          },
          response: { questionId: "legacy-question", text: "Two stages with explicit assumptions" },
        },
      },
    })
    const resumed = await store.resumeRun("local", {
      runId: paused.run.id,
      expectedCheckpointRevision: paused.run.checkpointRevision,
      idempotencyKey: createEntityId(),
    })
    expect(resumed.run.checkpoint?.magi).toMatchObject({
      revisionFormat: "markdown-v1",
      previousRevisionPrompt: "Legacy JSON revision prompt",
      reviews,
      response: { questionId: "legacy-question", text: "Two stages with explicit assumptions" },
    })
    expect(resumed.run.checkpoint?.magi?.prompts?.melchior).toBe(magi.prompts!.melchior)
    expect(resumed.run.checkpoint?.magi?.prompts?.synthesis).toContain("natural Markdown")
    expect(resumed.run.model).toEqual(admitted.run.model)
    expect(resumed.run.variant).toBe("medium")
  })
  test("approval strictness settings are validated and frozen at review admission", async () => {
    const store = getStore()
    const strict = {
      ...magiSettings,
      approvalStrictness: "strict" as const,
      melchior: { ...magiSettings.melchior, approvalStrictness: "lenient" as const },
      balthasar: { ...magiSettings.balthasar, approvalStrictness: "balanced" as const },
    }
    await store.updateChatSettings({ magi: strict })
    expect((await store.getChatSettings()).magi).toEqual(strict)
    await expect(
      Promise.resolve().then(() =>
        store.updateChatSettings({
          magi: { ...magiSettings, approvalStrictness: "invalid" } as unknown as MagiSettings,
        }),
      ),
    ).rejects.toBeInstanceOf(TypeError)
    await expect(
      Promise.resolve().then(() =>
        store.updateChatSettings({
          magi: { ...strict, casper: { ...strict.casper, approvalStrictness: "invalid" } } as unknown as MagiSettings,
        }),
      ),
    ).rejects.toBeInstanceOf(TypeError)
    const { request } = await magiSource(store)
    const admitted = await store.retryRun("local", request)
    await store.updateChatSettings({ magi: { ...magiSettings, approvalStrictness: "lenient" } })
    const retry = await store.retryRun("local", request)
    expect(retry.run.checkpoint?.magi?.settings).toEqual(strict)
    expect(retry.run.checkpoint?.magi?.prompts).toEqual(admitted.run.checkpoint?.magi?.prompts)
    for (const persona of ["melchior", "balthasar", "casper"] as const)
      expect(retry.run.checkpoint?.magi?.prompts?.[persona]).toContain(
        `Approval strictness: ${strict[persona].approvalStrictness ?? strict.approvalStrictness}.`,
      )
  })
  test("a completed review blocks resummoning its source and reviewing the synthesized answer, but exact retries replay", async () => {
    const store = getStore()
    await store.updateChatSettings({ magi: magiSettings })
    const { request } = await magiSource(store)
    const admitted = await store.retryRun("local", request)
    await store.claimRun(admitted.run.id)
    await store.completeRun(admitted.run.id, {
      assistantMessageId: createEntityId(),
      parts: [{ id: createEntityId(), content: { type: "text", text: "Reviewed recommendation" } }],
      provider: admitted.run.model.provider,
      model: admitted.run.model.model,
      finishReason: "stop",
    })
    expect((await store.retryRun("local", request)).outcome).toBe("exact-retry")
    for (const sourceRunId of [request.sourceRunId, admitted.run.id]) {
      await expect(
        Promise.resolve().then(() =>
          store.retryRun("local", {
            ...request,
            sourceRunId,
            runId: createEntityId(),
            idempotencyKey: createEntityId(),
          }),
        ),
      ).rejects.toBeInstanceOf(MagiReviewConflictError)
    }
    expect((await store.getConversation(request.conversationId))?.runs).toHaveLength(2)
  })

  test("a paused council must be continued rather than admitted again", async () => {
    const store = getStore()
    await store.updateChatSettings({ magi: magiSettings })
    const { request } = await magiSource(store)
    const admitted = await store.retryRun("local", request)
    await store.claimRun(admitted.run.id)
    await store.pauseRun(admitted.run.id, {
      expectedExecutionGeneration: 0,
      expectedCheckpointRevision: 0,
      pauseReason: "magi_review_failed",
      resumeKind: "retry-turn",
      checkpoint: admitted.run.checkpoint!,
    })
    await expect(
      Promise.resolve().then(() =>
        store.retryRun("local", { ...request, runId: createEntityId(), idempotencyKey: createEntityId() }),
      ),
    ).rejects.toBeInstanceOf(MagiReviewConflictError)
  })
  test("Magi settings are patchable and an admitted council freezes its models and instructions", async () => {
    const store = getStore()
    await store.updateChatSettings({ globalSystemPrompt: "Keep context." })
    await store.updateChatSettings({ magi: magiSettings })
    await store.updateChatSettings({ globalSystemPrompt: "Updated context." })
    expect(await store.getChatSettings()).toMatchObject({ magi: magiSettings, globalSystemPrompt: "Updated context." })
    const { request } = await magiSource(store, { variant: "medium" })
    const result = await store.retryRun("local", request)
    expect(result.run.variant).toBe("medium")
    await store.updateChatSettings({
      magi: { melchior: magiSettings.melchior, balthasar: magiSettings.melchior, casper: magiSettings.melchior },
    })
    const retry = await store.retryRun("local", request)
    expect(retry.outcome).toBe("exact-retry")
    expect(retry.run.checkpoint?.magi?.settings).toEqual(magiSettings)
    expect(retry.run.checkpoint?.magi?.prompts).toEqual(result.run.checkpoint?.magi?.prompts)
    expect(retry.run.checkpoint?.magi?.prompts?.melchior).toContain("MELCHIOR")
    expect((await store.getRun(result.run.id))?.checkpoint?.magi?.settings).toEqual(magiSettings)
    await store.updateChatSettings({ magi: null })
    expect((await store.getChatSettings()).globalSystemPrompt).toBe("Updated context.")
  })

  test("default models are validated, patchable, and clearable independently of other settings", async () => {
    const store = getStore()
    const defaultModel = magiSettings.melchior.model
    await store.updateChatSettings({ defaultModel })
    await store.updateChatSettings({ globalSystemPrompt: "Keep instructions", magi: magiSettings })
    expect((await store.getChatSettings()).defaultModel).toEqual(defaultModel)
    await expect(
      Promise.resolve().then(() =>
        store.updateChatSettings({
          defaultModel: { provider: "invalid", model: "invalid" } as unknown as typeof defaultModel,
        }),
      ),
    ).rejects.toBeInstanceOf(TypeError)
    expect((await store.getChatSettings()).defaultModel).toEqual(defaultModel)
    await store.updateChatSettings({ defaultModel: null })
    expect(await store.getChatSettings()).toMatchObject({ globalSystemPrompt: "Keep instructions", magi: magiSettings })
    expect((await store.getChatSettings()).defaultModel).toBeUndefined()
  })

  test("a council question blocks its branch and accepts exactly one revision-bound response", async () => {
    const store = getStore()
    await store.updateChatSettings({ magi: magiSettings })
    const { created, admitted, request } = await magiSource(store)
    const council = await store.retryRun("local", request)
    await store.claimRun(council.run.id)
    const paused = await store.pauseRun(council.run.id, {
      expectedExecutionGeneration: 0,
      expectedCheckpointRevision: 0,
      pauseReason: "magi_question",
      resumeKind: "action-required",
      checkpoint: {
        ...council.run.checkpoint!,
        magi: {
          ...council.run.checkpoint!.magi!,
          decision: {
            answer: "It depends.",
            summary: "Need a priority.",
            minorityReports: [],
            question: { id: "priority", text: "Which matters more?", options: ["Stability", "Speed"] },
          },
        },
      },
    })
    await expect(
      Promise.resolve().then(() =>
        store.admitPrompt("local", {
          conversationId: created.conversation.id,
          branchId: created.branch.id,
          messageId: createEntityId(),
          partId: createEntityId(),
          runId: createEntityId(),
          idempotencyKey: createEntityId(),
          text: "Another question",
          model: magiSettings.melchior.model,
        }),
      ),
    ).rejects.toBeInstanceOf(ActiveRunError)
    await expect(
      Promise.resolve().then(() =>
        store.undo({ conversationId: created.conversation.id, branchId: created.branch.id }),
      ),
    ).rejects.toBeInstanceOf(ActiveRunError)
    const response = {
      runId: council.run.id,
      idempotencyKey: createEntityId(),
      expectedCheckpointRevision: paused.run.checkpointRevision,
      magiResponse: { questionId: "priority", text: "Stability" },
    }
    await expect(
      Promise.resolve().then(() =>
        store.resumeRun("local", { ...response, magiResponse: { questionId: "wrong", text: "Speed" } }),
      ),
    ).rejects.toBeInstanceOf(TypeError)
    await expect(
      Promise.resolve().then(() => store.resumeRun("local", { ...response, magiResponse: undefined })),
    ).rejects.toBeInstanceOf(TypeError)
    const results = await Promise.allSettled([
      store.resumeRun("local", response),
      Promise.resolve().then(() => store.resumeRun("local", { ...response, idempotencyKey: createEntityId() })),
    ])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    expect((await store.resumeRun("local", response)).outcome).toBe("exact-retry")
    expect((await store.getRun(council.run.id))?.checkpoint?.magi?.response?.text).toBe("Stability")
    expect(
      (await store.getConversation(created.conversation.id))?.messages
        .filter(({ message }) => message.role === "user")
        .map(({ message }) => message.id),
    ).toEqual([admitted.message.id])
  })

  test("a waiting council can be cancelled and its branch becomes usable", async () => {
    const store = getStore()
    await store.updateChatSettings({ magi: magiSettings })
    const { request } = await magiSource(store)
    const council = await store.retryRun("local", request)
    await store.claimRun(council.run.id)
    await store.pauseRun(council.run.id, {
      expectedExecutionGeneration: 0,
      expectedCheckpointRevision: 0,
      pauseReason: "magi_question",
      resumeKind: "action-required",
      checkpoint: council.run.checkpoint!,
    })
    expect((await store.finishRun(council.run.id, { status: "cancelled" })).status).toBe("cancelled")
    expect(
      (await store.retryRun("local", { ...request, idempotencyKey: createEntityId(), runId: createEntityId() }))
        .outcome,
    ).toBe("applied")
  })
}
