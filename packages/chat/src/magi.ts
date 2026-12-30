import { LLM, Message, ToolCallPart, type LLMResponse } from "@magi/llm"
import {
  createEntityId,
  magiPersonas,
  magiApprovalProtocol,
  type ConversationID,
  type MagiCheckpoint,
  type MagiAnswerVersion,
  type MagiReviewRound,
  type MagiExecutionFailure,
  type MessageID,
  type ModelSelection,
  type ModelVariant,
  type PartID,
  type RunCheckpoint,
  type RunRecord,
  type TokenUsage,
} from "./contracts"
import type { ConversationRunnerOptions } from "./runner"
import { projectHistory } from "./runner"
import { resolveModel } from "./model-resolver"
import { prepareDocumentContext } from "./document-context"
import { ContextWindowExceededError, estimateSystemPromptTokens } from "./context-selection"
import { classifyProviderFailure } from "./provider-failure"
import { providerOptionsForVariant } from "./variants"
import { currentTimeContext, userTimeZoneForRun } from "./time-context"
import {
  decodeMagiJudgment,
  decodeMagiRevision,
  decodeMagiMarkdownRevision,
  magiQuestionToolName,
  magiQuestionInputSchema,
  deriveMagiResult,
  decisionForApproval,
  judgmentsFor,
  MagiValidationError,
  validateMagiRecord,
  magiOpinionText,
} from "./magi-review"

const stepMessages = {
  model_unsupported: "The configured model is unavailable for this provider or account.",
  attachment_expired: "Original media expired. Reattach it before requesting review.",
  attachment_unsupported: "The configured model cannot read the answer's attachments.",
  magi_output_limit: "The model response exceeded the review output limit.",
  magi_unexpected_tool_call: "The model returned a tool call although review tools are disabled.",
}
class MagiStepError extends Error {
  constructor(readonly code: keyof typeof stepMessages) {
    super(stepMessages[code])
    this.name = "MagiStepError"
  }
}
const usageSum = (items: ReadonlyArray<TokenUsage | undefined>): TokenUsage =>
  Object.fromEntries(
    (["inputTokens", "outputTokens", "totalTokens", "cachedInputTokens", "reasoningTokens"] as const).flatMap((key) => {
      const values = items.flatMap((usage) => (usage?.[key] === undefined ? [] : [usage[key]]))
      return values.length ? [[key, values.reduce((sum, value) => sum + value, 0)]] : []
    }),
  )

export const executeMagi = async (input: {
  readonly options: ConversationRunnerOptions
  readonly run: RunRecord
  readonly conversationId: ConversationID
  readonly system: ReadonlyArray<string>
  readonly signal: AbortSignal
  readonly save: (checkpoint: RunCheckpoint) => Promise<RunRecord>
  readonly pause: (reason: string) => Promise<RunRecord>
  readonly pauseRequested: () => Promise<boolean>
}) => {
  const { options, run, conversationId, signal } = input
  let checkpoint = run.checkpoint!
  let magi = checkpoint.magi!
  if (magi.protocol !== magiApprovalProtocol) return input.pause("magi_review_upgrade_required")
  const prompts = magi.prompts
  if (!prompts) return input.pause("magi_review_upgrade_required")
  // Parallel reviewers share one durable checkpoint; serialize its revisions.
  let writes = Promise.resolve()
  const save = (
    update: (state: MagiCheckpoint) => MagiCheckpoint,
    phase: RunCheckpoint["phase"] = "before-continuation",
  ) => {
    const task = writes.then(async () => {
      magi = update(magi)
      checkpoint = { ...checkpoint, phase, magi }
      await input.save(checkpoint)
    })
    writes = task
    return task
  }
  const validate = async <Value>(
    decode: () => Value,
    attempted: {
      model: ModelSelection
      usage?: TokenUsage
      output: string
      finishReason: LLMResponse["finishReason"]
      stage: "review" | "synthesis"
      persona?: import("./contracts").MagiPersona
      versionId: string
    },
  ): Promise<Value> => {
    try {
      if (
        attempted.finishReason === "length" ||
        attempted.finishReason === "content-filter" ||
        attempted.finishReason === "error"
      )
        throw new MagiValidationError({
          stage: attempted.stage,
          persona: attempted.persona,
          versionId: attempted.versionId,
          code: `magi_output_${attempted.finishReason}`,
          message:
            attempted.finishReason === "length"
              ? "The model reached its output token limit before finishing the review response. Completed steps are preserved."
              : "The model did not finish the review response successfully. Completed steps are preserved.",
        })
      return decode()
    } catch (error) {
      if (error instanceof MagiValidationError) {
        error.diagnostics = { outputCharacters: attempted.output.length, finishReason: attempted.finishReason }
        await save((state) => {
          const rejected = state.rejectedUsage ?? []
          const prior = rejected.find(
            (entry) =>
              entry.model.provider === attempted.model.provider &&
              entry.model.model === attempted.model.model &&
              entry.model.protocol === attempted.model.protocol,
          )
          return {
            ...state,
            ...(attempted.usage
              ? {
                  rejectedUsage: prior
                    ? rejected.map((entry) =>
                        entry === prior
                          ? { model: entry.model, usage: usageSum([entry.usage, attempted.usage]) }
                          : entry,
                      )
                    : [...rejected, { model: attempted.model, usage: attempted.usage }],
                }
              : {}),
            validationErrors: [
              ...(state.validationErrors ?? []).filter(
                (failure) =>
                  failure.stage !== error.failure.stage ||
                  failure.persona !== error.failure.persona ||
                  failure.versionId !== error.failure.versionId,
              ),
              error.failure,
            ].slice(-4),
          }
        })
      }
      throw error
    }
  }
  const atStep = async <Value>(
    step: Pick<MagiExecutionFailure, "stage" | "persona" | "versionId" | "model">,
    work: () => Promise<Value>,
  ): Promise<Value> => {
    try {
      return await work()
    } catch (error) {
      if (signal.aborted) throw error
      const classified = classifyProviderFailure(error)
      const cause =
        error instanceof MagiValidationError
          ? error.failure
          : error instanceof MagiStepError
            ? error
            : error instanceof ContextWindowExceededError
              ? { code: error.code, message: "This review step exceeds the selected model's context window." }
              : error instanceof DOMException && error.name === "ProviderInactivityError"
                ? {
                    code: "provider_inactivity_timeout",
                    message: "The model stopped producing events during this review step.",
                  }
                : step.stage === "finalization"
                  ? {
                      code: "magi_finalization_failed",
                      message:
                        "The saved review result could not be published. Continue to retry finalization without repeating completed judgments.",
                    }
                  : classified
      const failure: MagiExecutionFailure = {
        ...step,
        code: cause.code,
        message: cause.message,
        ...(classified.status ? { status: classified.status } : {}),
        ...(classified.providerCode ? { providerCode: classified.providerCode } : {}),
      }
      await save((state) => ({
        ...state,
        executionFailures: [
          ...(state.executionFailures ?? []).filter(
            (entry) =>
              entry.stage !== step.stage || entry.persona !== step.persona || entry.versionId !== step.versionId,
          ),
          failure,
        ].slice(-4),
      }))
      throw error
    }
  }
  const invoke = async (
    selection: ModelSelection,
    instructions: string,
    material: unknown,
    variant?: ModelVariant,
    clarification?: { readonly enabled: boolean },
  ): Promise<LLMResponse> => {
    signal.throwIfAborted()
    if (options.isModelAllowed && !(await options.isModelAllowed(selection)))
      throw new MagiStepError("model_unsupported")
    // Reload authoritative context independently for every provider invocation.
    const snapshot = await options.persistence.getConversation(conversationId)
    if (!snapshot) throw new TypeError("Conversation not found")
    const references: import("./document-context").AttachmentReference[] = []
    const history = await projectHistory(snapshot, run.branchId, run.promptMessageId, selection, references, run.id)
    const mediaTypes: string[] = []
    const latestAttachments = new Set(
      snapshot.messages
        .find(({ message }) => message.id === run.promptMessageId)
        ?.parts.flatMap(({ content }) => (content.type === "attachment" ? [content.attachmentId] : [])),
    )
    for (const reference of [
      ...new Map(references.toReversed().map((entry) => [entry.attachmentId, entry])).values(),
    ].slice(0, 16)) {
      if (!reference.mediaType.startsWith("image/") && !reference.mediaType.startsWith("video/")) continue
      const material = await options.persistence.getAttachmentMaterial?.(reference.attachmentId, {
        includeBytes: false,
        runId: run.id,
      })
      if (material?.metadata.expiredAt) {
        if (latestAttachments.has(reference.attachmentId)) throw new MagiStepError("attachment_expired")
        continue
      }
      mediaTypes.push(reference.mediaType)
    }
    if (options.isAttachmentAllowed && !(await options.isAttachmentAllowed(selection, mediaTypes)))
      throw new MagiStepError("attachment_unsupported")
    const timeZone = userTimeZoneForRun(snapshot, run)
    const system = [...input.system, instructions, currentTimeContext(timeZone)]
    const question = magi.approval?.question
    const questionCallId = magi.approval?.questionCallId
    const includeQuestionTool =
      !!prompts.questionTool && clarification && (clarification.enabled || (!!questionCallId && !!magi.response))
    const messages = [
      ...history,
      ...(clarification && question && questionCallId && magi.response
        ? [
            Message.assistant([
              ToolCallPart.make({
                id: questionCallId,
                name: magiQuestionToolName,
                input: { text: question.text, options: [...question.options] },
              }),
            ]),
            Message.tool({
              id: questionCallId,
              name: magiQuestionToolName,
              result: { text: magi.response.text, sentAt: magi.response.sentAt, timeZone: magi.response.timeZone },
              resultType: "json",
            }),
          ]
        : []),
      Message.user(`${prompts.input}\n${JSON.stringify(material)}`),
    ]
    const context = await prepareDocumentContext(
      messages,
      references,
      options.persistence.getAttachmentMaterial
        ? (id, extra) => Promise.resolve(options.persistence.getAttachmentMaterial!(id, { ...extra, runId: run.id }))
        : undefined,
      await options.contextLimits?.(selection),
      options.limits?.maxOutputTokens,
      signal,
      estimateSystemPromptTokens(system),
    )
    const configurations =
      typeof options.providerConfigurations === "function"
        ? options.providerConfigurations()
        : options.providerConfigurations
    const providerOptions = providerOptionsForVariant(selection, variant)
    system[system.length - 1] = currentTimeContext(timeZone)
    const request = LLM.request({
      id: run.id,
      model: resolveModel(selection, configurations ?? {}, conversationId),
      system: system.map((value) => ({ type: "text" as const, text: value })),
      messages: context.messages,
      tools: includeQuestionTool
        ? [{ name: magiQuestionToolName, description: prompts.questionTool!, inputSchema: magiQuestionInputSchema }]
        : [],
      toolChoice: { type: clarification?.enabled ? "auto" : "none" },
      generation: { maxTokens: context.maxOutputTokens },
      ...(providerOptions ? { providerOptions } : {}),
      ...(selection.provider === "openai" ? { http: { headers: { "session-id": conversationId } } } : {}),
    })
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = true
    let size = 0
    let rejectInvocation!: (reason: unknown) => void
    const interrupted = new Promise<never>((_, reject) => {
      rejectInvocation = reject
    })
    const abort = () => {
      controller.abort(signal.reason)
      rejectInvocation(signal.reason)
    }
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const reason = new DOMException("Magi provider stopped producing events", "ProviderInactivityError")
        controller.abort(reason)
        rejectInvocation(reason)
      }, options.limits?.providerInactivityMs ?? 300_000)
    }
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
    arm()
    try {
      const response = await Promise.race([
        options.providerTurn(request, controller.signal, (event) => {
          if (!active) return
          arm()
          if (event.type === "text-delta" || event.type === "reasoning-delta") size += event.text.length
          if (size > Math.min(options.limits?.maxOutputCharacters ?? 64_000, 64_000)) {
            const reason = new MagiStepError("magi_output_limit")
            controller.abort(reason)
            rejectInvocation(reason)
          }
        }),
        interrupted,
      ])
      if (JSON.stringify(response.message).length > 128_000) throw new MagiStepError("magi_output_limit")
      if (!clarification && response.message.content.some((part) => part.type === "tool-call"))
        throw new MagiStepError("magi_unexpected_tool_call")
      return response
    } finally {
      active = false
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
    }
  }
  const snapshot = await options.persistence.getConversation(conversationId)
  const source = snapshot?.runs.find((candidate) => candidate.id === magi.sourceRunId)
  const original = snapshot?.messages.find(({ message }) => message.id === source?.assistantMessageId)
  if (!snapshot || !source || !original) throw new TypeError("Magi source answer is missing")
  const originalSources = original.parts.flatMap(({ content }) => (content.type === "citation" ? [content] : []))
  const originalEvidence = snapshot.messages
    .filter(
      ({ message }) =>
        message.runId === source.id &&
        message.branchId === run.branchId &&
        message.role === "tool" &&
        message.status === "complete" &&
        !message.hidden &&
        message.sequence <= original.message.sequence,
    )
    .flatMap(({ parts }) => parts.flatMap(({ content }) => (content.type === "tool-result" ? [content] : [])))
  const originalText = original.parts
    .flatMap(({ content }) => (content.type === "text" ? [content.text] : []))
    .join("\n\n")
  validateMagiRecord(magi, originalText)
  const originalVersion = magi.approval!.versions[0]!
  if (originalVersion.id !== original.message.id) throw new TypeError("Magi original version does not match its source")
  const reviewVersion = async (version: MagiAnswerVersion, round: MagiReviewRound) => {
    const pending = magiPersonas.filter(
      (persona) => !judgmentsFor(magi.reviews, round, version.id).some((review) => review.persona === persona),
    )
    if (!pending.length) return
    await save((state) => state, "provider-in-flight")
    const results = await Promise.allSettled(
      pending.map((persona) =>
        atStep(
          {
            stage: round === "initial" ? "initial-review" : "final-review",
            persona,
            versionId: version.id,
            model: magi.settings[persona].model,
          },
          async () => {
            const member = magi.settings[persona]
            const previous = judgmentsFor(magi.reviews, "initial", originalVersion.id).find(
              (review) => review.persona === persona,
            )?.judgment
            const ownConcerns = new Set(previous?.concerns.map((concern) => concern.id))
            const response = await invoke(
              member.model,
              [prompts[persona], member.instructions].filter(Boolean).join("\n\n"),
              {
                reviewRound: round,
                answerVersion: version,
                originalSources,
                originalEvidence,
                ...(round === "final"
                  ? {
                      originalVersion,
                      previousJudgment: previous,
                      revisionSummary: magi.approval!.revision!.summary,
                      originalConcerns: previous?.concerns ?? [],
                      responses: magi.approval!.revision!.resolutions?.filter((resolution) =>
                        ownConcerns.has(resolution.concernId),
                      ),
                      ...(magi.response
                        ? {
                            userResponse: magi.response.text,
                            userResponseTiming: { sentAt: magi.response.sentAt, timeZone: magi.response.timeZone },
                          }
                        : {}),
                    }
                  : {}),
              },
              member.variant,
            )
            const output = response.message.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n")
            const judgment = await validate(() => decodeMagiJudgment(output, version, persona, round), {
              model: member.model,
              usage: response.usage,
              output,
              finishReason: response.finishReason,
              stage: "review",
              persona,
              versionId: version.id,
            })
            await save((state) => ({
              ...state,
              reviews: [
                ...state.reviews,
                {
                  persona,
                  round,
                  judgment,
                  text: judgment.reason,
                  ...(response.usage ? { usage: response.usage } : {}),
                },
              ],
              validationErrors: state.validationErrors?.filter(
                (failure) => failure.persona !== persona || failure.versionId !== version.id,
              ),
              executionFailures: state.executionFailures?.filter(
                (failure) => failure.persona !== persona || failure.versionId !== version.id,
              ),
            }))
          },
        ),
      ),
    )
    await writes
    const failed = results.find((result) => result.status === "rejected")
    if (failed?.status === "rejected") throw failed.reason
  }
  if (await input.pauseRequested()) return input.pause("user_requested")
  await reviewVersion(originalVersion, "initial")
  if (await input.pauseRequested()) return input.pause("user_requested")
  const initialResult = deriveMagiResult(magi.reviews, originalVersion, "initial")
  if (initialResult.status !== "approved" && !magi.approval!.revision) {
    if (magi.approval!.question && !magi.response) return input.pause("magi_question")
    const revision = await atStep({ stage: "revision", model: run.model, versionId: originalVersion.id }, async () => {
      const markdown = magi.revisionFormat === "markdown-v1"
      const canAskUser =
        markdown &&
        !!prompts.questionTool &&
        !magi.response &&
        !magi.approval!.question &&
        checkpoint.toolCallCount < (options.limits?.maxToolCalls ?? 32) &&
        (await options.supportsToolCalling?.(run.model)) === true
      await save((state) => state, "provider-in-flight")
      const response = await invoke(
        run.model,
        prompts.synthesis,
        {
          originalVersion,
          ...(markdown ? { canAskUser } : {}),
          originalSources,
          originalEvidence,
          judgments: judgmentsFor(magi.reviews, "initial", originalVersion.id).map(({ persona, judgment }) => ({
            persona,
            judgment,
          })),
          ...(magi.response
            ? {
                userResponse: magi.response.text,
                question: magi.approval!.question?.text,
                userResponseTiming: { sentAt: magi.response.sentAt, timeZone: magi.response.timeZone },
              }
            : {}),
        },
        run.variant,
        markdown ? { enabled: canAskUser } : undefined,
      )
      const output = response.message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("")
        .trim()
      const revision = await validate(
        () =>
          markdown
            ? {
                summary: undefined,
                resolutions: undefined,
                question: undefined,
                questionCallId: undefined,
                ...decodeMagiMarkdownRevision(response, originalVersion.id, canAskUser),
              }
            : {
                questionCallId: undefined,
                ...decodeMagiRevision(
                  output,
                  originalVersion,
                  magi.reviews,
                  !magi.response && !magi.approval!.question,
                ),
              },
        {
          model: run.model,
          usage: response.usage,
          output,
          finishReason: response.finishReason,
          stage: "synthesis",
          versionId: originalVersion.id,
        },
      )
      const revisedVersion: MagiAnswerVersion =
        revision.answer === originalVersion.text
          ? originalVersion
          : { id: createEntityId(), kind: "revised", text: revision.answer }
      if (revision.questionCallId) checkpoint = { ...checkpoint, toolCallCount: checkpoint.toolCallCount + 1 }
      await save((state) => ({
        ...state,
        approval: revision.question
          ? {
              ...state.approval!,
              question: revision.question,
              questionSummary: revision.summary,
              ...(revision.questionCallId ? { questionCallId: revision.questionCallId } : {}),
            }
          : {
              ...state.approval!,
              versions: revisedVersion === originalVersion ? [originalVersion] : [originalVersion, revisedVersion],
              revision: {
                sourceVersionId: originalVersion.id,
                versionId: revisedVersion.id,
                summary: revision.summary,
                // Older readers iterate this collection; empty means no structured report was generated.
                resolutions: revision.resolutions ?? [],
              },
            },
        usage: usageSum([state.usage, response.usage]),
        ...(revision.question
          ? {}
          : { finalUsage: revisedVersion.kind === "original" ? original.message.usage : response.usage }),
        validationErrors: state.validationErrors?.filter((failure) => failure.stage !== "synthesis"),
        executionFailures: state.executionFailures?.filter((failure) => failure.stage !== "revision"),
      }))
      return revision
    })
    if (revision.question) return input.pause((await input.pauseRequested()) ? "user_requested" : "magi_question")
  }
  const round = magi.approval!.revision ? "final" : "initial"
  const version = magi.approval!.versions.find(
    (entry) => entry.id === (magi.approval!.revision?.versionId ?? originalVersion.id),
  )!
  if (round === "final") {
    if (await input.pauseRequested()) return input.pause("user_requested")
    await reviewVersion(version, "final")
  }
  if (await input.pauseRequested()) return input.pause("user_requested")
  return atStep({ stage: "finalization", versionId: version.id }, async () => {
    const result = deriveMagiResult(magi.reviews, version, round)
    await save((state) => ({
      ...state,
      approval: { ...state.approval!, result },
      decision: decisionForApproval(state.approval!, state.reviews, result),
      ...(version.kind === "original" ? { finalUsage: original.message.usage } : {}),
      executionFailures: state.executionFailures?.filter((failure) => failure.stage !== "finalization"),
    }))
    validateMagiRecord(magi, originalText)
    if (await input.pauseRequested()) return input.pause("user_requested")
    signal.throwIfAborted()
    const decision = magi.decision!
    const textParts = [
      decision.answer,
      `**MAGI ${result.status} · ${result.counts.approve}/3 approved · version ${result.versionId}**\n\n${decision.summary}`,
      ...decision.minorityReports.map(
        (report) => `**${report.persona.toUpperCase()} · Minority report**\n\n${report.report}`,
      ),
      ...(magi.approval!.revision
        ? judgmentsFor(magi.reviews, result.round, version.id)
            .filter((review) => review.judgment!.verdict === "approve")
            .map(
              (review) =>
                `**Final supporting opinion: ${review.persona.toUpperCase()}**\n\n${magiOpinionText(review.judgment!)}`,
            )
        : []),
      ...(magi.approval!.revision?.resolutions?.map((resolution) => {
        const concern = magi.reviews
          .filter((review) => review.round === "initial")
          .flatMap((review) => review.judgment!.concerns)
          .find((entry) => entry.id === resolution.concernId)!
        return `**Original concern: ${resolution.status}**\n\n${concern.problem}\n\n${resolution.reason}`
      }) ?? []),
    ]
    return (
      await options.persistence.completeRun(run.id, {
        assistantMessageId: createEntityId<MessageID>(),
        parts: textParts
          .filter(Boolean)
          .map((value) => ({ id: createEntityId<PartID>(), content: { type: "text" as const, text: value } })),
        provider: run.model.provider,
        model: run.model.model,
        finishReason: "stop",
        ...(magi.finalUsage ? { usage: magi.finalUsage } : {}),
      })
    ).run
  })
}
