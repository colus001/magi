import {
  LLM,
  LLMEvent,
  Message,
  type LLMEvent as ProviderEvent,
  type LLMRequest,
  LLMResponse,
  type ProviderMetadata,
  ToolCallPart,
  type ToolDefinition,
  ToolResultPart,
  type Usage,
} from "@magi/llm"
import {
  createEntityId,
  projectMagiMessages,
  isExecutableProviderId,
  isJsonValue,
  isQuestionInput,
  questionOptions,
  type BranchID,
  type ClaimRunResponse,
  type CompleteRunRequest,
  type CompleteRunResponse,
  type ConversationID,
  type ConversationMatch,
  type ConversationSnapshot,
  type FinishRunRequest,
  type JsonValue,
  type MessageID,
  type ModelSelection,
  type PartContent,
  type PartID,
  type PauseRunRequest,
  type PreferenceMemory,
  type RunCheckpoint,
  type RunID,
  type RunProgressEvent,
  type RunRecord,
  type SystemPromptSnapshot,
  type TokenUsage,
} from "./contracts"
import { resolveModel, type ProviderConfigurations } from "./model-resolver"
import { prepareDocumentContext, type AttachmentReference } from "./document-context"
import { providerOptionsForVariant } from "./variants"
import { currentTimeContext, messageTimeContext, userTimeZoneForRun } from "./time-context"
import { classifyProviderFailure, type ProviderFailure } from "./provider-failure"
export { classifyProviderFailure, type ProviderFailure } from "./provider-failure"
import {
  ContextWindowExceededError,
  estimateSystemPromptTokens,
  type ContextLimits,
  type ContextSelection,
} from "./context-selection"
import { prompt } from "./prompt"
import { isBrowserTool } from "./browser"
import { executeMagi } from "./magi"
import { interactionResult, questionTool, suggestionTool, suggestionPrompts } from "./interactions"
import { conversationSearchTool, searchConversations } from "./conversation-search"
import { memoryContext, memoryTool, remember, type MemoryWrite } from "./memory"
import { isMcpTool, mcpTools, type McpRuntime } from "./mcp"

type PersistenceResult<T> = T | Promise<T>

export interface ConversationRunPersistence {
  getChatSettings?(): PersistenceResult<import("./contracts").ChatSettings>
  searchConversations?(query: string, exclude: ConversationID): PersistenceResult<readonly ConversationMatch[]>
  getConversation(id: ConversationID): PersistenceResult<ConversationSnapshot | undefined>
  getRun(id: RunID): PersistenceResult<RunRecord | undefined>
  getRunSystemPrompt?(id: RunID): PersistenceResult<SystemPromptSnapshot | undefined>
  claimRun(id: RunID): PersistenceResult<ClaimRunResponse>
  requestPauseRun(
    input: import("./contracts").RequestPauseRunRequest,
  ): PersistenceResult<import("./contracts").RequestPauseRunResponse>
  pauseRun(id: RunID, input: PauseRunRequest): PersistenceResult<import("./contracts").PauseRunResponse>
  saveRunCheckpoint(id: RunID, input: import("./contracts").SaveRunCheckpointRequest): PersistenceResult<RunRecord>
  completeRun(id: RunID, input: CompleteRunRequest): PersistenceResult<CompleteRunResponse>
  persistToolCalls?(
    id: RunID,
    input: import("./contracts").PersistToolCallsRequest,
  ): PersistenceResult<import("./contracts").PersistToolCallsResponse>
  settleToolCall?(
    id: RunID,
    input: import("./contracts").SettleToolCallRequest,
    write?: MemoryWrite,
  ): PersistenceResult<import("./contracts").SettleToolCallResponse>
  finishRun(id: RunID, input: FinishRunRequest): PersistenceResult<RunRecord>
  getAttachmentMaterial?(
    id: import("./contracts").AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): PersistenceResult<AttachmentMaterial>
}

interface AttachmentMaterial {
  readonly metadata: import("./contracts").AttachmentRecord
  readonly chunks: ReadonlyArray<{ readonly text: string; readonly page?: number }>
  readonly bytes?: Uint8Array
}
type ProjectedContent =
  Awaited<ReturnType<typeof Message.make>>["content"] extends ReadonlyArray<infer Part> ? Part : never

export type ProviderTurn = (
  request: LLMRequest,
  signal: AbortSignal,
  publish: (event: ProviderEvent) => void,
  prepare?: (stage: import("./contracts").AttachmentPreparationStage) => void,
) => Promise<LLMResponse>

export type ToolDispatcher = (
  call: Pick<ToolCallPart, "id" | "name" | "input">,
  signal: AbortSignal,
  context?: ToolDispatcherContext,
) => Promise<{
  readonly result: JsonValue
  readonly providerExecuted?: boolean
}>

export interface ToolDispatcherContext {
  readonly conversationId: ConversationID
  readonly parentRunId: RunID
  readonly parentBranchId: BranchID
  readonly parentModel: ModelSelection
  readonly parentVariant?: import("./contracts").ModelVariant
}

export interface WorkCapacity {
  acquire(signal: AbortSignal): Promise<() => void>
}

export interface RunFailure extends ProviderFailure {
  readonly runId: RunID
  readonly conversationId?: ConversationID
  readonly provider?: string
  readonly model?: string
  readonly checkpointPhase?: RunCheckpoint["phase"]
  readonly executionGeneration?: number
  readonly checkpointRevision?: number
  readonly modelSteps?: number
  readonly toolCallCount?: number
}

export interface ConversationRunnerOptions {
  readonly persistence: ConversationRunPersistence
  readonly providerTurn: ProviderTurn
  readonly publishProgress?: (event: RunProgressEvent) => void
  readonly onFailure?: (failure: RunFailure, error?: unknown) => void | Promise<void>
  readonly providerConfigurations?: ProviderConfigurations | (() => ProviderConfigurations)
  readonly isModelAllowed?: (selection: ModelSelection) => boolean | Promise<boolean>
  readonly supportsToolCalling?: (selection: ModelSelection) => boolean | Promise<boolean>
  readonly isAttachmentAllowed?: (
    selection: ModelSelection,
    mediaTypes: ReadonlyArray<string>,
  ) => boolean | Promise<boolean>
  readonly contextLimits?: (selection: ModelSelection) => Promise<Partial<ContextLimits> | undefined>
  readonly tools?: ReadonlyArray<ToolDefinition.Input>
  readonly toolDefinitions?: () => ReadonlyArray<ToolDefinition.Input>
  readonly parallelToolNames?: ReadonlySet<string>
  readonly maxParallelToolCalls?: number
  readonly dispatchTool?: ToolDispatcher
  readonly mcp?: McpRuntime
  readonly capacity?: WorkCapacity
  readonly limits?: {
    readonly providerInactivityMs?: number
    readonly maxOutputCharacters?: number
    readonly maxOutputTokens?: number
    readonly maxModelSteps?: number
    readonly maxToolCalls?: number
    readonly maxToolOutputCharacters?: number
  }
}

export class ConversationRunner {
  readonly #options: ConversationRunnerOptions
  readonly #persistence: ConversationRunPersistence
  readonly #providerTurn: ProviderTurn
  readonly #onFailure: ConversationRunnerOptions["onFailure"]
  readonly #publishProgress: ((event: RunProgressEvent) => void) | undefined
  readonly #providerConfigurations: ProviderConfigurations | (() => ProviderConfigurations)
  readonly #isModelAllowed: (selection: ModelSelection) => boolean | Promise<boolean>
  readonly #isAttachmentAllowed: (
    selection: ModelSelection,
    mediaTypes: ReadonlyArray<string>,
  ) => boolean | Promise<boolean>
  readonly #contextLimits: (selection: ModelSelection) => Promise<Partial<ContextLimits> | undefined>
  readonly #providerInactivityMs: number
  readonly #maxOutputCharacters: number
  readonly #maxOutputTokens: number | undefined
  readonly #tools: ReadonlyArray<ToolDefinition.Input>
  readonly #toolDefinitions: (() => ReadonlyArray<ToolDefinition.Input>) | undefined
  readonly #parallelToolNames: ReadonlySet<string>
  readonly #maxParallelToolCalls: number
  readonly #dispatchTool: ToolDispatcher | undefined
  readonly #capacity: WorkCapacity | undefined
  readonly #maxModelSteps: number
  readonly #maxToolCalls: number
  readonly #maxToolOutputCharacters: number
  readonly #tasks = new Map<RunID, Promise<RunRecord>>()
  readonly #controllers = new Map<RunID, AbortController>()
  readonly #pauseRequests = new Set<RunID>()

  constructor(options: ConversationRunnerOptions) {
    this.#options = options
    this.#persistence = options.persistence
    this.#providerTurn = options.providerTurn
    this.#onFailure = options.onFailure
    this.#publishProgress = options.publishProgress
    this.#providerConfigurations = options.providerConfigurations ?? {}
    this.#isModelAllowed = options.isModelAllowed ?? (() => true)
    this.#isAttachmentAllowed = options.isAttachmentAllowed ?? (() => true)
    this.#contextLimits = options.contextLimits ?? (async () => undefined)
    this.#providerInactivityMs = options.limits?.providerInactivityMs ?? 300_000
    this.#maxOutputCharacters = options.limits?.maxOutputCharacters ?? 1_000_000
    this.#maxOutputTokens = options.limits?.maxOutputTokens
    this.#tools = options.tools ?? []
    this.#toolDefinitions = options.toolDefinitions
    this.#parallelToolNames = options.parallelToolNames ?? new Set()
    this.#maxParallelToolCalls = Math.max(1, Math.floor(options.maxParallelToolCalls ?? 1))
    this.#dispatchTool = options.dispatchTool
    this.#capacity = options.capacity
    this.#maxModelSteps = options.limits?.maxModelSteps ?? 8
    this.#maxToolCalls = options.limits?.maxToolCalls ?? 32
    this.#maxToolOutputCharacters = options.limits?.maxToolOutputCharacters ?? 1_000_000
  }

  execute(conversationId: ConversationID, runId: RunID, signal?: AbortSignal): Promise<RunRecord> {
    const active = this.#tasks.get(runId)
    if (active) return active

    const task = this.#execute(conversationId, runId, signal)
    this.#tasks.set(runId, task)
    task.then(
      () => this.#tasks.delete(runId),
      (error: unknown) => {
        this.#reportFailure(runId, { ...classifyProviderFailure(error), code: "run_unhandled_failure" }, error)
        this.#tasks.delete(runId)
      },
    )
    return task
  }

  schedule(conversationId: ConversationID, runId: RunID) {
    void this.execute(conversationId, runId).catch(() => undefined)
  }

  cancel(runId: RunID) {
    const controller = this.#controllers.get(runId)
    if (!controller) return false
    controller.abort(new DOMException("Run cancelled", "AbortError"))
    return true
  }

  async requestPause(runId: RunID, expectedExecutionGeneration: number) {
    const result = await this.#persistence.requestPauseRun({ runId, expectedExecutionGeneration })
    if (result.run.status === "pending" || result.run.status === "running") this.#pauseRequests.add(runId)
    return result.run
  }

  isActive() {
    return this.#tasks.size > 0
  }

  async shutdown() {
    this.#controllers.forEach((controller) => controller.abort(new DOMException("Server stopped", "InterruptedError")))
    await Promise.allSettled(this.#tasks.values())
  }

  async #execute(conversationId: ConversationID, runId: RunID, signal?: AbortSignal): Promise<RunRecord> {
    const controller = new AbortController()
    const abort = () => controller.abort(signal?.reason)
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) abort()
    try {
      return await this.#executeWithController(conversationId, runId, controller)
    } finally {
      signal?.removeEventListener("abort", abort)
    }
  }

  async #executeWithController(
    conversationId: ConversationID,
    runId: RunID,
    controller: AbortController,
  ): Promise<RunRecord> {
    this.#controllers.set(runId, controller)
    let releaseCapacity: (() => void) | undefined
    try {
      if (controller.signal.aborted) {
        this.#controllers.delete(runId)
        return this.#finishAborted(runId, controller.signal)
      }
      releaseCapacity = await this.#capacity?.acquire(controller.signal)
    } catch (error) {
      this.#controllers.delete(runId)
      if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
      return this.#fail(runId, "run_capacity_failed", "Run capacity could not be acquired", error)
    }
    let claim: ClaimRunResponse
    try {
      claim = await this.#persistence.claimRun(runId)
    } catch (error) {
      releaseCapacity?.()
      this.#controllers.delete(runId)
      return this.#fail(runId, "run_claim_failed", "Conversation execution could not be claimed", error)
    }
    if (claim.outcome !== "claimed") {
      releaseCapacity?.()
      this.#controllers.delete(runId)
      return claim.run
    }

    let system: ReadonlyArray<string>
    try {
      const snapshot = await this.#persistence.getRunSystemPrompt?.(runId)
      system = [snapshot?.builtIn, snapshot?.global, snapshot?.topic, snapshot?.session].filter(
        (value): value is string => Boolean(value),
      )
    } catch (error) {
      releaseCapacity?.()
      this.#controllers.delete(runId)
      return this.#fail(runId, "system_prompt_load_failed", "Run instructions could not be loaded", error)
    }

    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })
    })
    void aborted.catch(() => undefined)
    let modelSteps = 0
    let progressSequence = 0
    let toolCallCount = 0
    let synthesisRequested = false
    let executionGeneration = claim.run.executionGeneration
    let checkpointRevision = claim.run.checkpointRevision
    const restored = claim.run.checkpoint
    if (restored) {
      modelSteps = restored.modelSteps
      toolCallCount = restored.toolCallCount
      synthesisRequested = restored.synthesisRequested
    }
    let inactivityRetryUsed = restored?.inactivityRetryUsed ?? false
    let checkpoint: RunCheckpoint = restored ?? {
      phase: "before-provider",
      modelSteps: 0,
      toolCallCount: 0,
      synthesisRequested: false,
      inactivityRetryUsed: false,
      afterSequence: 0,
      partialMessageIds: [],
    }
    let resumedToolCheckpoint = false
    let skipNextStepIncrement = false
    let diagnosticModel = claim.run.model
    const saveCheckpoint = async (next: RunCheckpoint) => {
      const saved = await this.#persistence.saveRunCheckpoint(runId, {
        expectedExecutionGeneration: executionGeneration,
        expectedCheckpointRevision: checkpointRevision,
        checkpoint: next,
      })
      executionGeneration = saved.executionGeneration
      checkpointRevision = saved.checkpointRevision
      checkpoint = next
      return saved
    }
    const pause = async (
      reason: string,
      resumeKind: PauseRunRequest["resumeKind"],
      partialResponse?: PauseRunRequest["partialResponse"],
      phase: RunCheckpoint["phase"] = checkpoint.phase,
      failure?: ProviderFailure,
      error?: unknown,
    ) => {
      if (reason !== "user_requested" && reason !== "magi_question" && reason !== "question")
        this.#reportFailure(
          runId,
          {
            message: "Run paused",
            classification: reason,
            module: "ConversationRunner",
            method: "execute",
            phase: "unknown",
            ...failure,
            code: failure?.classification === "MagiValidation" ? failure.code : reason,
            conversationId,
            provider: diagnosticModel.provider,
            model: diagnosticModel.model,
            checkpointPhase: phase,
            executionGeneration,
            checkpointRevision,
            modelSteps,
            toolCallCount,
          },
          error,
        )
      const nextCheckpoint = {
        ...checkpoint,
        phase,
        ...(partialResponse
          ? { partialMessageIds: [...new Set([...checkpoint.partialMessageIds, partialResponse.assistantMessageId])] }
          : {}),
      }
      const paused = await this.#persistence.pauseRun(runId, {
        expectedExecutionGeneration: executionGeneration,
        expectedCheckpointRevision: checkpointRevision,
        pauseReason: reason,
        resumeKind,
        checkpoint: nextCheckpoint,
        ...(partialResponse ? { partialResponse } : {}),
      })
      this.#pauseRequests.delete(runId)
      return paused.run
    }
    const pauseRequested = async () => {
      if (this.#pauseRequests.has(runId)) return true
      const current = await this.#persistence.getRun(runId)
      if (current?.pauseRequested) {
        this.#pauseRequests.add(runId)
        return true
      }
      return false
    }
    const recentToolBatches: string[] = []
    const recentToolCalls: string[] = []
    try {
      if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
      if (checkpoint.magi) {
        try {
          return await executeMagi({
            options: this.#options,
            run: claim.run,
            conversationId,
            system,
            signal: controller.signal,
            save: saveCheckpoint,
            pauseRequested,
            pause: (reason) =>
              pause(
                reason,
                reason === "magi_question" || reason === "magi_review_upgrade_required"
                  ? "action-required"
                  : "continue",
              ),
          })
        } catch (error) {
          if (error instanceof ContextWindowExceededError)
            return await pause(
              error.code,
              "action-required",
              undefined,
              checkpoint.phase,
              classifyProviderFailure(error),
              error,
            )
          if (
            controller.signal.aborted &&
            !(controller.signal.reason instanceof DOMException && controller.signal.reason.name === "InterruptedError")
          )
            return this.#finishAborted(runId, controller.signal)
          return await pause(
            controller.signal.aborted ? "server_stopped" : "magi_review_failed",
            "retry-turn",
            undefined,
            checkpoint.phase,
            classifyProviderFailure(error),
            error,
          )
        }
      }
      while (true) {
        if (skipNextStepIncrement) skipNextStepIncrement = false
        else modelSteps += 1
        if (modelSteps > this.#maxModelSteps)
          return this.#fail(runId, "model_steps_exceeded", "Model step limit exceeded")
        const synthesisTurn = synthesisRequested || modelSteps === this.#maxModelSteps
        if (await pauseRequested()) return await pause("user_requested", "continue")
        const snapshot = await this.#persistence.getConversation(conversationId)
        if (!snapshot) return this.#fail(runId, "conversation_not_found", "Conversation not found")
        const run = snapshot.runs.find((candidate) => candidate.id === runId)
        if (!run || run.branchId !== claim.run.branchId)
          return this.#fail(runId, "run_projection_failed", "Run is not present in its conversation")
        diagnosticModel = run.model
        const mainBranch = snapshot.branches.some((branch) => branch.id === run.branchId && branch.kind !== "research")
        const durableCalls = snapshot.messages
          .filter(({ message }) => message.runId === runId && message.role === "assistant")
          .flatMap(({ parts }) => parts.flatMap(({ content }) => (content.type === "tool-call" ? [content] : [])))
        let memory: PreferenceMemory | undefined
        const source =
          mainBranch && !durableCalls.length
            ? snapshot.messages
                .find(
                  ({ message }) =>
                    message.id === run.promptMessageId &&
                    message.role === "user" &&
                    !message.hidden &&
                    message.branchId === run.branchId,
                )
                ?.parts.flatMap(({ content }) => (content.type === "text" ? [content.text] : []))
                .join("\n")
            : undefined
        const context = {
          conversationId,
          parentRunId: runId,
          parentBranchId: claim.run.branchId,
          parentModel: run.model,
          ...(run.variant ? { parentVariant: run.variant } : {}),
        }
        const mcp = mainBranch ? this.#options.mcp : undefined
        const dispatch = async (
          call: Pick<ToolCallPart, "id" | "name" | "input" | "providerExecuted">,
          request?: LLMRequest,
        ): Promise<Awaited<ReturnType<ToolDispatcher>> & { write?: MemoryWrite }> => {
          if (isMcpTool(call.name)) {
            const pending = checkpoint.question
            const approval = pending?.approval
            if (
              !request &&
              mcp &&
              !call.providerExecuted &&
              call.name === "mcp_call" &&
              pending?.toolCallId === call.id &&
              approval &&
              !approval.started
            ) {
              if (pending.answers?.[0]?.[0] !== "approve") return { result: { error: "mcp_rejected" } }
              // Consume the approval durably before sending any bytes of the change.
              await saveCheckpoint({
                ...checkpoint,
                question: { ...pending, approval: { ...approval, started: true } },
              })
              return { result: await mcp.execute(approval, controller.signal) }
            }
            return { result: { error: request ? "mcp_send_one_action_per_turn" : "mcp_interrupted_outcome_unknown" } }
          }
          // Only the live first turn may create preferences. Interrupted calls never replay.
          if (call.name === memoryTool.name) {
            const next =
              source && memory && !call.providerExecuted && request?.tools.some((tool) => tool.name === call.name)
                ? remember(memory, call.input, source)
                : undefined
            return next
              ? { result: { saved: true }, write: { generation: executionGeneration, memory: next } }
              : { result: { saved: false } }
          }
          const interaction = interactionResult(
            call.name,
            call.input,
            call.id,
            request ? undefined : checkpoint.question,
          )
          if (interaction) return interaction
          if (call.name === conversationSearchTool.name) {
            const allowed =
              mainBranch &&
              !call.providerExecuted &&
              (request
                ? request.tools.some((tool) => tool.name === call.name)
                : !!(await this.#options.supportsToolCalling?.(run.model)))
            return searchConversations(this.#persistence, conversationId, call.input, allowed)
          }
          if (!request && isBrowserTool(call.name))
            return {
              result: {
                error: "browser_interrupted",
                message: "Recovered browser action was not replayed; its outcome or temporary session is unknown.",
              },
            }
          return this.#dispatchTool!(call, controller.signal, context)
        }
        const settle = async (toolCallId: string, dispatched: Awaited<ReturnType<typeof dispatch>>) => {
          if (JSON.stringify(dispatched.result).length > this.#maxToolOutputCharacters)
            throw new Error("Tool output exceeded its size limit")
          await this.#persistence.settleToolCall!(
            runId,
            {
              toolCallId,
              result: dispatched.result,
              ...(dispatched.providerExecuted === undefined ? {} : { providerExecuted: dispatched.providerExecuted }),
            },
            dispatched.write,
          )
        }
        if (
          checkpoint.phase === "tools" &&
          !resumedToolCheckpoint &&
          this.#dispatchTool &&
          this.#persistence.settleToolCall
        ) {
          resumedToolCheckpoint = true
          const settled = new Set(
            snapshot.messages
              .filter(({ message }) => message.runId === runId && message.role === "tool")
              .flatMap(({ parts }) =>
                parts.flatMap(({ content }) => (content.type === "tool-result" ? [content.toolCallId] : [])),
              ),
          )
          for (const call of durableCalls) {
            if (settled.has(call.toolCallId)) continue
            if (await pauseRequested()) return await pause("user_requested", "continue", undefined, "tools")
            await settle(
              call.toolCallId,
              await dispatch({
                id: call.toolCallId,
                name: call.name,
                input: call.input,
                providerExecuted: call.providerExecuted,
              }),
            )
            settled.add(call.toolCallId)
          }
          inactivityRetryUsed = false
          await saveCheckpoint({
            ...checkpoint,
            phase: "before-continuation",
            question: undefined,
            modelSteps,
            toolCallCount,
            synthesisRequested,
            inactivityRetryUsed,
          })
          if (await pauseRequested()) return await pause("user_requested", "continue")
          skipNextStepIncrement = true
          continue
        }

        let messages: ReadonlyArray<Message>
        const references: AttachmentReference[] = []
        try {
          messages = await Promise.race([
            projectHistory(snapshot, run.branchId, run.promptMessageId, run.model, references, run.id),
            aborted,
          ])
        } catch (error) {
          if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
          return this.#fail(
            runId,
            "history_projection_failed",
            "Conversation history cannot be sent to this model",
            error,
          )
        }

        let model: ReturnType<typeof resolveModel>
        try {
          if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
          if (!(await Promise.race([this.#isModelAllowed(run.model), aborted])))
            return await pause("model_unsupported", "action-required", undefined, "before-provider")
          const mediaTypes: string[] = []
          const latestIds = new Set(
            snapshot.messages
              .find(({ message }) => message.id === run.promptMessageId)
              ?.parts.flatMap(({ content }) => (content.type === "attachment" ? [content.attachmentId] : [])),
          )
          for (const reference of [
            ...new Map(references.toReversed().map((ref) => [ref.attachmentId, ref])).values(),
          ].slice(0, 16)) {
            if (!reference.mediaType.startsWith("image/") && !reference.mediaType.startsWith("video/")) continue
            const material = await this.#persistence.getAttachmentMaterial?.(reference.attachmentId, {
              includeBytes: false,
              runId: run.id,
            })
            if (material?.metadata.expiredAt) {
              if (latestIds.has(reference.attachmentId))
                return this.#fail(
                  runId,
                  "attachment_expired",
                  "Original media expired. Upload it again and send a new message.",
                )
              continue
            }
            mediaTypes.push(reference.mediaType)
          }
          if (!(await Promise.race([this.#isAttachmentAllowed(run.model, mediaTypes), aborted])))
            return await pause("attachment_unsupported", "action-required", undefined, "before-provider")
          const configurations =
            typeof this.#providerConfigurations === "function"
              ? this.#providerConfigurations()
              : this.#providerConfigurations
          model = resolveModel(run.model, configurations, conversationId)
        } catch (error) {
          if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
          return await pause(
            "model_resolution_failed",
            "action-required",
            undefined,
            "before-provider",
            classifyProviderFailure(error),
            error,
          )
        }
        let request: LLMRequest
        let contextSelection: ContextSelection
        const priorSuggestion = durableCalls.find((call) => call.name === "suggestion")
        let suggestions = suggestionPrompts(priorSuggestion?.input)
        try {
          if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
          const limits = await Promise.race([this.#contextLimits(run.model), aborted])
          const timeZone = userTimeZoneForRun(snapshot, run)
          if (mainBranch) memory = (await this.#persistence.getChatSettings?.())?.memory
          const turnSystem = [...system, ...memoryContext(memory), currentTimeContext(timeZone)]
          contextSelection = await Promise.race([
            prepareDocumentContext(
              messages,
              references,
              this.#persistence.getAttachmentMaterial
                ? async (id, options) =>
                    await this.#persistence.getAttachmentMaterial!(id, { ...options, runId: run.id })
                : undefined,
              limits,
              this.#maxOutputTokens,
              controller.signal,
              estimateSystemPromptTokens(turnSystem),
            ),
            aborted,
          ])
          turnSystem[turnSystem.length - 1] = currentTimeContext(timeZone)
          const tools = synthesisTurn ? [] : [...(this.#toolDefinitions?.() ?? this.#tools)]
          if (
            !synthesisTurn &&
            this.#dispatchTool &&
            this.#persistence.persistToolCalls &&
            this.#persistence.settleToolCall &&
            mainBranch &&
            (await this.#options.supportsToolCalling?.(run.model))
          ) {
            if (!durableCalls.some((call) => call.name === "question")) tools.push(questionTool)
            if (!priorSuggestion) tools.push(suggestionTool)
            if (this.#persistence.searchConversations) tools.push(conversationSearchTool)
            if (source?.trim() && memory?.enabled) tools.push(memoryTool)
            if (mcp) tools.push(...mcpTools(mcp.servers()))
          }
          request = LLM.request({
            id: run.id,
            model,
            system: turnSystem.map((text) => ({ type: "text" as const, text })),
            messages: synthesisTurn
              ? [...contextSelection.messages, Message.assistant(prompt("final-synthesis"))]
              : contextSelection.messages,
            tools,
            ...(synthesisTurn ? { toolChoice: { type: "none" as const } } : {}),
            generation: { maxTokens: contextSelection.maxOutputTokens },
            ...(providerOptionsForVariant(run.model, run.variant)
              ? { providerOptions: providerOptionsForVariant(run.model, run.variant) }
              : {}),
            ...(run.model.provider === "openai" ? { http: { headers: { "session-id": conversationId } } } : {}),
          })
        } catch (error) {
          if (error instanceof ContextWindowExceededError)
            return await pause(
              error.code,
              "action-required",
              undefined,
              "before-provider",
              classifyProviderFailure(error),
              error,
            )
          if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
          return await pause(
            "request_preparation_failed",
            "retry-turn",
            undefined,
            "before-provider",
            classifyProviderFailure(error),
            error,
          )
        }

        let response: LLMResponse
        let outputCharacters = 0
        const turnMessageId = createEntityId<MessageID>()
        const afterSequence = Math.max(
          -1,
          ...snapshot.messages
            .filter(({ message }) => message.branchId === run.branchId)
            .map(({ message }) => message.sequence),
        )
        checkpoint = { ...checkpoint, afterSequence }
        let outputLimitExceeded = false
        let observedEvent = false
        const partial = new Map<string, { id: PartID; type: "text" | "reasoning"; text: string }>()
        const invoke = async () => {
          if (await pauseRequested()) return undefined
          observedEvent = false
          await saveCheckpoint({
            ...checkpoint,
            phase: "provider-in-flight",
            modelSteps,
            toolCallCount,
            synthesisRequested,
            inactivityRetryUsed,
          })
          let timer: ReturnType<typeof setTimeout> | undefined
          let rejectWatchdog!: (reason: unknown) => void
          let invocationActive = true
          const invocation = new AbortController()
          const abortInvocation = () => invocation.abort(controller.signal.reason)
          controller.signal.addEventListener("abort", abortInvocation, { once: true })
          const watchdog = new Promise<never>((_, reject) => {
            rejectWatchdog = reject
            const arm = () => {
              timer = setTimeout(() => {
                // The watchdog owns only this provider invocation.
                invocation.abort(new DOMException("Provider produced no events", "ProviderInactivityError"))
                rejectWatchdog(new DOMException("Provider produced no events", "ProviderInactivityError"))
              }, this.#providerInactivityMs)
            }
            arm()
          })
          try {
            return (await Promise.race([
              this.#providerTurn(
                request,
                invocation.signal,
                (event) => {
                  if (!invocationActive || controller.signal.aborted) return
                  observedEvent = true
                  if (timer !== undefined) clearTimeout(timer)
                  // Reset synchronously for every event, including usage and tool events.
                  timer = setTimeout(() => {
                    const reason = new DOMException("Provider produced no events", "ProviderInactivityError")
                    invocation.abort(reason)
                    rejectWatchdog(reason)
                  }, this.#providerInactivityMs)
                  if (!LLMEvent.is.textDelta(event) && !LLMEvent.is.reasoningDelta(event)) return
                  const prior = partial.get(event.id)
                  const text = `${prior?.text ?? ""}${event.text}`
                  if (outputCharacters + event.text.length > this.#maxOutputCharacters) {
                    outputLimitExceeded = true
                    const reason = new DOMException("Provider response exceeded its size limit", "OutputLimitError")
                    invocation.abort(reason)
                    rejectWatchdog(reason)
                    return
                  }
                  outputCharacters += event.text.length
                  partial.set(event.id, {
                    id: prior?.id ?? createEntityId<PartID>(),
                    type: event.type === "text-delta" ? "text" : "reasoning",
                    text,
                  })
                  this.#publishProgress?.({
                    conversationId,
                    runId,
                    sequence: ++progressSequence,
                    type: event.type,
                    partId: partial.get(event.id)!.id,
                    turnMessageId,
                    afterSequence,
                    text: event.text,
                  })
                },
                (stage) => {
                  if (!invocationActive || controller.signal.aborted) return
                  this.#publishProgress?.({
                    conversationId,
                    runId,
                    sequence: ++progressSequence,
                    type: "attachment-preparation",
                    partId: "preparation",
                    turnMessageId,
                    afterSequence,
                    text: stage,
                  })
                },
              ),
              watchdog,
              aborted,
            ])) as LLMResponse
          } finally {
            invocationActive = false
            if (timer !== undefined) clearTimeout(timer)
            controller.signal.removeEventListener("abort", abortInvocation)
          }
        }
        for (;;) {
          try {
            if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
            const invoked = await invoke()
            if (!invoked) return await pause("user_requested", "continue")
            response = invoked
            break
          } catch (error) {
            if (controller.signal.aborted) {
              if (
                controller.signal.reason instanceof DOMException &&
                controller.signal.reason.name === "InterruptedError"
              ) {
                const parts = [...partial.values()].map(({ id, type, text }) => ({ id, content: { type, text } }))
                return await pause(
                  "server_stopped",
                  "continue",
                  parts.length
                    ? { assistantMessageId: turnMessageId, parts, provider: run.model.provider, model: model.id }
                    : undefined,
                  "provider-unknown",
                )
              }
              return this.#finishAborted(runId, controller.signal)
            }
            const inactivity = error instanceof DOMException && error.name === "ProviderInactivityError"
            if (inactivity && !observedEvent && !inactivityRetryUsed && !(await pauseRequested())) {
              inactivityRetryUsed = true
              await saveCheckpoint({
                ...checkpoint,
                phase: "before-provider",
                modelSteps,
                toolCallCount,
                synthesisRequested,
                inactivityRetryUsed,
              })
              continue
            }
            const boundedPartial: NonNullable<PauseRunRequest["partialResponse"]>["parts"] = [...partial.values()].map(
              ({ id, type, text }) => ({ id, content: { type, text } }),
            )
            if (outputLimitExceeded)
              return await pause(
                "response_too_large",
                "continue",
                boundedPartial.length
                  ? {
                      assistantMessageId: turnMessageId,
                      parts: boundedPartial,
                      provider: run.model.provider,
                      model: model.id,
                    }
                  : undefined,
              )
            if (inactivity)
              return await pause(
                "provider_inactivity_timeout",
                observedEvent || boundedPartial.length ? "continue" : "retry-turn",
                boundedPartial.length
                  ? {
                      assistantMessageId: turnMessageId,
                      parts: boundedPartial,
                      provider: run.model.provider,
                      model: model.id,
                    }
                  : undefined,
              )
            const failure = classifyProviderFailure(error)
            return await pause(
              failure.code,
              boundedPartial.length ? "continue" : "retry-turn",
              boundedPartial.length
                ? {
                    assistantMessageId: turnMessageId,
                    parts: boundedPartial,
                    provider: run.model.provider,
                    model: model.id,
                  }
                : undefined,
              checkpoint.phase,
              failure,
              error,
            )
          }
        }

        if (outputLimitExceeded)
          return await pause(
            "response_too_large",
            "continue",
            partial.size
              ? {
                  assistantMessageId: turnMessageId,
                  parts: [...partial.values()].map(({ id, type, text }) => ({ id, content: { type, text } })),
                  provider: run.model.provider,
                  model: model.id,
                }
              : undefined,
          )
        if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
        const toolParts = response.message.content.filter((part): part is ToolCallPart => part.type === "tool-call")
        const single = toolParts.length === 1 && !toolParts[0]?.providerExecuted ? toolParts[0] : undefined
        // A trailing suggestion decorates the streamed answer without another provider turn.
        const trailingSuggestion =
          response.finishReason === "tool-calls" &&
          single?.name === "suggestion" &&
          request.tools.some((tool) => tool.name === "suggestion") &&
          response.message.content.some((part) => part.type === "text" && part.text.trim())
        if (trailingSuggestion) suggestions = suggestionPrompts(single.input)
        if (response.finishReason !== "tool-calls" || trailingSuggestion)
          await saveCheckpoint({
            ...checkpoint,
            phase: "before-continuation",
            modelSteps,
            toolCallCount,
            synthesisRequested,
            inactivityRetryUsed,
          })
        if (response.finishReason === "tool-calls" && !trailingSuggestion) {
          const priorCallIds = new Set(
            snapshot.messages.flatMap(({ parts }) =>
              parts.flatMap(({ content }) => (content.type === "tool-call" ? [content.toolCallId] : [])),
            ),
          )
          const calls = toolParts.map((call) => {
            // Stream-local provider IDs may repeat on a later turn. Checkpoints
            // and normalized history require distinct, paired durable identities.
            const id = priorCallIds.has(call.id) ? `call_${createEntityId()}` : call.id
            priorCallIds.add(id)
            return id === call.id ? call : ToolCallPart.make({ ...call, id })
          })
          if (calls.length === 0)
            return this.#fail(runId, "response_projection_failed", "Provider returned no tool calls")
          const callKeys = calls.map((call) => `${call.name}:${canonicalJson(call.input)}`)
          const batchKey = canonicalJson(callKeys)
          const repeatedCall = callKeys.some((key) => recentToolCalls.at(-1) === key && recentToolCalls.at(-2) === key)
          const repeatedBatch = recentToolBatches.at(-1) === batchKey && recentToolBatches.at(-2) === batchKey
          if (repeatedCall || repeatedBatch) {
            synthesisRequested = true
            continue
          }
          if (calls.length > this.#maxToolCalls - toolCallCount || toolCallCount === this.#maxToolCalls) {
            synthesisRequested = true
            continue
          }
          toolCallCount += calls.length
          if (!this.#persistence.persistToolCalls || !this.#persistence.settleToolCall || !this.#dispatchTool)
            return this.#fail(runId, "tool_runtime_unavailable", "Tool execution is not configured")
          try {
            let callIndex = 0
            const continuation = responseMetadata(
              response.message.metadata,
              response.message.native,
              response.message.content,
            )
            const partIds = streamedPartIds(response, partial)
            const parts = response.message.content.map((content, index) => ({
              id: partIds.get(index) ?? createEntityId<PartID>(),
              content: responsePart(content.type === "tool-call" ? calls[callIndex++]! : content),
            }))
            if (JSON.stringify(parts).length > this.#maxOutputCharacters)
              return this.#fail(runId, "response_too_large", "Provider response exceeded its size limit")
            await this.#persistence.persistToolCalls(runId, {
              assistantMessageId: turnMessageId,
              parts,
              ...(continuation === undefined ? {} : { providerMetadata: { provider: continuation } }),
              calls: calls.map((call) => ({
                partId: parts.find(({ content }) => content.type === "tool-call" && content.toolCallId === call.id)!.id,
                toolCallId: call.id,
                name: call.name,
                input: requireJson(call.input),
                ...(call.providerExecuted === undefined ? {} : { providerExecuted: call.providerExecuted }),
              })),
            })
            const question = calls.length === 1 ? calls[0] : undefined
            if (
              mcp &&
              question &&
              isMcpTool(question.name) &&
              !question.providerExecuted &&
              question.id.trim() &&
              question.id.length <= 512 &&
              request.tools.some((tool) => tool.name === question.name)
            ) {
              await saveCheckpoint({ ...checkpoint, phase: "tools", modelSteps, toolCallCount })
              const prepared = await mcp.prepare(question.name, question.input, controller.signal)
              if ("approval" in prepared) {
                checkpoint = {
                  ...checkpoint,
                  question: {
                    toolCallId: question.id,
                    approval: prepared.approval,
                    questions: [
                      { text: prepared.approval.tool, options: ["approve", "reject"], recommended: 0, multiple: false },
                    ],
                  },
                }
                return await pause("question", "action-required")
              }
              await settle(question.id, prepared)
              await saveCheckpoint({ ...checkpoint, phase: "before-continuation", inactivityRetryUsed: false })
              inactivityRetryUsed = false
              continue
            }
            if (
              question?.name === "question" &&
              !question.providerExecuted &&
              request.tools.some((tool) => tool.name === "question") &&
              isQuestionInput(question.input) &&
              question.id.trim() &&
              question.id.length <= 512
            ) {
              checkpoint = {
                ...checkpoint,
                phase: "tools",
                modelSteps,
                toolCallCount,
                question: {
                  toolCallId: question.id,
                  // Previously shipped clients require string choices to recognize a pending question.
                  questions: question.input.questions.map((item) => {
                    if (typeof item.options[0] === "string") return item
                    const choices = questionOptions(item)
                    return {
                      ...item,
                      options: choices.map(({ label }) => label),
                      optionDescriptions: choices.map(({ description }) => description),
                    }
                  }),
                },
              }
              return await pause("question", "action-required")
            }
            await saveCheckpoint({
              ...checkpoint,
              phase: "tools",
              modelSteps,
              toolCallCount,
              synthesisRequested,
              inactivityRetryUsed,
            })
            if (await pauseRequested()) return await pause("user_requested", "continue")
            const parallel = calls.every((call) => this.#parallelToolNames.has(call.name))
            let nextCall = 0
            let firstError: unknown
            const executeCall = async (call: (typeof calls)[number]) => {
              try {
                await settle(call.id, await dispatch(call, request))
              } catch (error) {
                this.#reportFailure(runId, { ...classifyProviderFailure(error), code: "tool_execution_failed" }, error)
                firstError ??= error
              }
            }
            const worker = async () => {
              while (!controller.signal.aborted) {
                if (await pauseRequested()) return
                if (firstError instanceof DOMException && firstError.name === "ResearchPausedError") return
                const call = calls[nextCall++]
                if (!call) return
                await executeCall(call)
              }
            }
            const workerCount = parallel ? Math.min(this.#maxParallelToolCalls, calls.length) : 1
            await Promise.all(Array.from({ length: workerCount }, () => worker()))
            if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
            if (await pauseRequested()) return await pause("user_requested", "continue", undefined, "tools")
            if (firstError instanceof DOMException && firstError.name === "ResearchPausedError")
              return await pause(
                (await pauseRequested()) ? "user_requested" : "research_paused",
                "continue",
                undefined,
                "tools",
              )
            if (firstError !== undefined) {
              if (firstError instanceof Error && firstError.message === "Tool output exceeded its size limit")
                return await pause("tool_output_too_large", "action-required", undefined, "tools")
              return await pause("tool_execution_failed", "retry-turn", undefined, "tools")
            }
            inactivityRetryUsed = false
            await saveCheckpoint({
              ...checkpoint,
              phase: "before-continuation",
              modelSteps,
              toolCallCount,
              synthesisRequested,
              inactivityRetryUsed,
            })
            if (await pauseRequested()) return await pause("user_requested", "continue")
            recentToolBatches.push(batchKey)
            if (recentToolBatches.length > 2) recentToolBatches.shift()
            recentToolCalls.push(...callKeys)
            if (recentToolCalls.length > 2) recentToolCalls.splice(0, recentToolCalls.length - 2)
            continue
          } catch (error) {
            if (controller.signal.aborted) return this.#finishAborted(runId, controller.signal)
            this.#reportFailure(runId, { ...classifyProviderFailure(error), code: "tool_execution_failed" }, error)
            return await pause("tool_execution_failed", "retry-turn", undefined, "tools")
          }
        }

        let completion: CompleteRunRequest
        try {
          completion = projectResponse(
            response,
            model.provider,
            model.id,
            turnMessageId,
            partial,
            contextSelection,
            suggestions,
            trailingSuggestion,
          )
        } catch (error) {
          return this.#fail(runId, "response_projection_failed", "Provider response could not be persisted", error)
        }
        if (
          completion.parts.reduce((size, part) => size + visibleCharacters(part.content), 0) > this.#maxOutputCharacters
        )
          return await pause("response_too_large", "continue")
        if (JSON.stringify(completion).length > this.#maxOutputCharacters)
          return await pause("response_too_large", "continue")
        return (await this.#persistence.completeRun(runId, completion)).run
      }
    } catch (error) {
      const current = await this.#persistence.getRun(runId)
      if (current && current.status !== "pending" && current.status !== "running") return current
      if (error instanceof DOMException && error.name === "InterruptedError")
        return await pause("server_stopped", "continue")
      return this.#fail(runId, "run_execution_failed", "Conversation execution failed", error)
    } finally {
      releaseCapacity?.()
      this.#controllers.delete(runId)
    }
  }

  async #fail(runId: RunID, errorCode: string, errorMessage: string, error?: unknown) {
    this.#reportFailure(
      runId,
      {
        classification: errorCode,
        module: "ConversationRunner",
        method: "execute",
        phase: "unknown",
        ...(error === undefined ? {} : classifyProviderFailure(error)),
        code: errorCode,
        message: errorMessage,
      },
      error,
    )
    return await this.#persistence.finishRun(runId, { status: "failed", errorCode, errorMessage })
  }

  #reportFailure(runId: RunID, failure: Omit<RunFailure, "runId">, error?: unknown) {
    try {
      void Promise.resolve(this.#onFailure?.({ ...failure, runId }, error)).catch(() => undefined)
    } catch {
      // Diagnostics must not change durable settlement or cause another provider call.
    }
  }

  async #finishAborted(runId: RunID, signal: AbortSignal) {
    this.#reportFailure(runId, {
      ...classifyProviderFailure(signal.reason),
      code:
        signal.reason instanceof DOMException && signal.reason.name === "InterruptedError"
          ? "server_stopped"
          : "run_cancelled",
    })
    if (signal.reason instanceof DOMException && signal.reason.name === "InterruptedError") {
      const current = await this.#persistence.getRun(runId)
      if (current?.checkpoint)
        return (
          await this.#persistence.pauseRun(runId, {
            expectedExecutionGeneration: current.executionGeneration,
            expectedCheckpointRevision: current.checkpointRevision,
            pauseReason: "server_stopped",
            resumeKind: "continue",
            checkpoint: current.checkpoint,
          })
        ).run
    }
    if (signal.reason instanceof DOMException && signal.reason.name === "InterruptedError")
      return await this.#persistence.finishRun(runId, {
        status: "interrupted",
        errorCode: "server_stopped",
        errorMessage: "Execution was interrupted when the server stopped",
      })
    return await this.#persistence.finishRun(runId, { status: "cancelled", errorCode: "run_cancelled" })
  }
}

export const projectHistory = async (
  snapshot: ConversationSnapshot,
  branchId: BranchID,
  promptMessageId: MessageID | undefined,
  targetModel: ModelSelection,
  references: AttachmentReference[],
  runId: RunID,
) => {
  const boundary = snapshot.revertBoundaries?.find((item) => item.branchId === branchId)
  const promptMessage = promptMessageId
    ? snapshot.messages.find(({ message }) => message.id === promptMessageId)?.message
    : undefined
  const branchMessages = projectMagiMessages(snapshot).filter(({ message }) => message.branchId === branchId)
  const answered = new Set(
    branchMessages.flatMap(({ message, parts }) =>
      parts.flatMap(({ content }) =>
        content.type === "tool-result" && (content.name === "question" || isMcpTool(content.name))
          ? [`${message.runId}:${content.toolCallId}`]
          : [],
      ),
    ),
  )
  const activeRun = snapshot.runs.find((run) => run.id === runId)
  const partialMessageIds = new Set(activeRun?.checkpoint?.partialMessageIds ?? [])
  const projected = await Promise.all(
    branchMessages
      .filter(
        ({ message, parts }) =>
          // Never forward an orphaned question from a cancelled wait.
          !parts.some(
            ({ content }) =>
              content.type === "tool-call" &&
              (content.name === "question" || isMcpTool(content.name)) &&
              !answered.has(`${message.runId}:${content.toolCallId}`),
          ) &&
          (message.status === "complete" || (message.status === "interrupted" && partialMessageIds.has(message.id))) &&
          message.hidden !== true &&
          (boundary === undefined || boundary.mode !== "staged" || message.sequence < boundary.sequence) &&
          (promptMessage === undefined ||
            message.sequence <= promptMessage.sequence ||
            partialMessageIds.has(message.id) ||
            (message.runId === runId &&
              (message.role === "tool" || (message.role === "assistant" && message.finishReason === "tool-calls")))),
      )
      .map(async ({ message, parts }) => {
        const content: Array<ProjectedContent> = []
        for (const { content: part } of parts) {
          if (part.type === "text" || part.type === "reasoning") content.push({ type: part.type, text: part.text })
          else if (part.type === "attachment") {
            references.push(part)
            content.push({ type: "text", text: `[Attachment reference: ${part.name} (${part.attachmentId})]` })
          } else if (part.type === "tool-call")
            content.push({
              type: "tool-call",
              id: part.toolCallId,
              name: part.name,
              input: part.input,
              ...(part.providerExecuted === undefined ? {} : { providerExecuted: part.providerExecuted }),
            })
          else if (part.type === "tool-result")
            content.push(
              ToolResultPart.make({
                id: part.toolCallId,
                name: part.name,
                result: part.result,
                ...(part.providerExecuted === undefined ? {} : { providerExecuted: part.providerExecuted }),
              }),
            )
          else if (part.type === "citation")
            content.push({ type: "text", text: `[Source: ${part.title ?? part.url}]\n${part.url}` })
          else throw new TypeError(`Unsupported durable history part: ${part.type}`)
        }
        if (message.role === "user") content.push({ type: "text", text: messageTimeContext(message) })
        const continuation =
          message.status === "interrupted" ? undefined : compatibleContinuation(message, targetModel, content.length)
        return Message.make({
          id: message.id,
          role: message.role,
          content: content.map((part, index) => {
            const providerMetadata = continuation?.parts[index]
            const encrypted = continuation?.encrypted[index]
            return {
              ...part,
              ...(providerMetadata === undefined ? {} : { providerMetadata }),
              ...(part.type === "reasoning" && encrypted !== undefined ? { encrypted } : {}),
            }
          }),
          ...(continuation?.metadata === undefined ? {} : { metadata: continuation.metadata }),
          ...(continuation?.native === undefined ? {} : { native: continuation.native }),
        })
      }),
  )
  return activeRun?.checkpoint &&
    (activeRun.checkpoint.phase === "provider-in-flight" || activeRun.checkpoint.phase === "provider-unknown") &&
    activeRun.checkpoint.partialMessageIds.length
    ? [...projected, Message.system(prompt("continue-after-pause"))]
    : projected
}

const compatibleContinuation = (
  message: ConversationSnapshot["messages"][number]["message"],
  targetModel: ModelSelection,
  partCount: number,
):
  | {
      readonly metadata?: Record<string, unknown>
      readonly native?: Record<string, unknown>
      readonly parts: ReadonlyArray<ProviderMetadata | undefined>
      readonly encrypted: ReadonlyArray<string | undefined>
    }
  | undefined => {
  if (
    message.role !== "assistant" ||
    message.provider !== targetModel.provider ||
    message.model !== targetModel.model ||
    !isRecord(message.providerMetadata)
  )
    return undefined

  const provider = recordValue(message.providerMetadata.provider)
  if (!provider) return undefined
  const metadata = recordValue(provider.metadata)
  const native = recordValue(provider.native)
  const storedParts = provider.parts
  const storedEncrypted = provider.encrypted
  const encrypted =
    Array.isArray(storedEncrypted) && storedEncrypted.length === partCount
      ? storedEncrypted.map((value) => (typeof value === "string" ? value : undefined))
      : []
  const parts =
    Array.isArray(storedParts) &&
    storedParts.length === partCount &&
    storedParts.every((part) => part === null || isOptionalProviderMetadata(part))
      ? storedParts.map((part) => part ?? undefined)
      : Array<ProviderMetadata | undefined>(partCount).fill(undefined)

  if (
    metadata === undefined &&
    native === undefined &&
    parts.every((part) => part === undefined) &&
    encrypted.every((value) => value === undefined)
  )
    return undefined
  return {
    ...(metadata === undefined ? {} : { metadata }),
    ...(native === undefined ? {} : { native }),
    parts,
    encrypted,
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (isRecord(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`
  return JSON.stringify(value) ?? "null"
}

const recordValue = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined)

const isProviderMetadata = (value: unknown): value is ProviderMetadata =>
  isRecord(value) && Object.values(value).every((entry) => isRecord(entry))

const isOptionalProviderMetadata = (value: unknown): value is ProviderMetadata | undefined =>
  value === undefined || isProviderMetadata(value)

const projectResponse = (
  response: LLMResponse,
  provider: string,
  model: string,
  assistantMessageId: MessageID,
  partial: ReadonlyMap<string, { readonly id: PartID }>,
  contextSelection?: ContextSelection,
  suggestions?: readonly string[],
  trailingSuggestion = false,
): CompleteRunRequest => {
  const providerMetadata = trailingSuggestion
    ? undefined
    : responseMetadata(response.message.metadata, response.message.native, response.message.content)
  const partIds = streamedPartIds(response, partial)
  const lastText = response.message.content.findLastIndex((content) => content.type === "text" && !!content.text.trim())
  return {
    assistantMessageId,
    parts: response.message.content.flatMap((content, index) =>
      trailingSuggestion && content.type === "tool-call"
        ? []
        : [
            {
              id: partIds.get(index) ?? createEntityId<PartID>(),
              content:
                suggestions && index === lastText && content.type === "text"
                  ? { type: "text" as const, text: content.text, suggestions }
                  : responsePart(content),
            },
          ],
    ),
    provider: providerSelection(provider),
    model,
    finishReason: trailingSuggestion ? "stop" : response.finishReason,
    ...(response.usage ? { usage: responseUsage(response.usage) } : {}),
    ...(providerMetadata === undefined && contextSelection === undefined
      ? {}
      : {
          providerMetadata: optionalJson({
            ...(providerMetadata === undefined ? {} : { provider: providerMetadata }),
            ...(contextSelection === undefined
              ? {}
              : {
                  contextSelection: {
                    inputTokens: contextSelection.inputTokens,
                    maxOutputTokens: contextSelection.maxOutputTokens,
                    omittedMessages: contextSelection.omittedMessages,
                    compactedMessages: contextSelection.compactedMessages,
                    compactedSources: contextSelection.compactedSources,
                    ...(contextSelection.documents
                      ? {
                          documents: contextSelection.documents.map((document) => ({
                            ...document,
                            selected: document.selected.map((passage) => ({ ...passage })),
                          })),
                        }
                      : {}),
                    usedFallback: contextSelection.usedFallback,
                  },
                }),
          }),
        }),
  }
}

// The canonical event reducer maps block identity to content slots, including
// empty starts and interleaved tool calls. Never infer identity from text equality.
const streamedPartIds = (response: LLMResponse, partial: ReadonlyMap<string, { readonly id: PartID }>) => {
  const state = response.events.reduce(LLMResponse.reduce, LLMResponse.empty())
  return new Map(
    [...Object.entries(state.textParts), ...Object.entries(state.reasoningParts)].flatMap(([blockId, part]) => {
      const streamed = partial.get(blockId)
      return streamed ? [[part.contentIndex, streamed.id] as const] : []
    }),
  )
}

const responsePart = (content: LLMResponse["message"]["content"][number]): PartContent => {
  switch (content.type) {
    case "text":
      return { type: "text", text: content.text }
    case "reasoning":
      return { type: "reasoning", text: content.text }
    case "tool-call":
      return {
        type: "tool-call",
        toolCallId: content.id,
        name: content.name,
        input: requireJson(content.input),
        ...(content.providerExecuted === undefined ? {} : { providerExecuted: content.providerExecuted }),
      }
    case "tool-result":
      return {
        type: "tool-result",
        toolCallId: content.id,
        name: content.name,
        result: requireJson(content.result),
        ...(content.providerExecuted === undefined ? {} : { providerExecuted: content.providerExecuted }),
      }
    case "media":
      throw new TypeError("Provider-generated media is not supported in local chat yet")
  }
}

const responseUsage = (usage: Usage): TokenUsage => ({
  ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
  ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
  ...(usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
  ...(usage.cacheReadInputTokens === undefined && usage.cacheWriteInputTokens === undefined
    ? {}
    : { cachedInputTokens: (usage.cacheReadInputTokens ?? 0) + (usage.cacheWriteInputTokens ?? 0) }),
  ...(usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens }),
})

const responseMetadata = (
  metadata: Readonly<Record<string, unknown>> | undefined,
  native: Readonly<Record<string, unknown>> | undefined,
  content: LLMResponse["message"]["content"],
) => {
  const parts = content.map((part) => ("providerMetadata" in part ? part.providerMetadata : undefined))
  const encrypted = content.map((part) => (part.type === "reasoning" ? part.encrypted : undefined))
  if (
    metadata === undefined &&
    native === undefined &&
    parts.every((part) => part === undefined) &&
    encrypted.every((value) => value === undefined)
  )
    return undefined
  return optionalJson({
    ...(metadata === undefined ? {} : { metadata }),
    ...(native === undefined ? {} : { native }),
    ...(parts.every((part) => part === undefined) ? {} : { parts }),
    ...(encrypted.every((value) => value === undefined) ? {} : { encrypted }),
  })
}

const providerSelection = (provider: string): ModelSelection["provider"] => {
  if (isExecutableProviderId(provider)) return provider
  throw new TypeError(`Unsupported provider: ${provider}`)
}

const requireJson = (value: unknown): JsonValue => {
  const json = optionalJson(value)
  if (json === undefined) throw new TypeError("Value is not JSON-serializable")
  return json
}

const optionalJson = (value: unknown): JsonValue | undefined => {
  const encoded = JSON.stringify(value)
  if (encoded === undefined) return undefined
  const parsed: unknown = JSON.parse(encoded)
  return isJsonValue(parsed) ? parsed : undefined
}

const visibleCharacters = (content: PartContent) =>
  content.type === "text" || content.type === "reasoning" ? content.text.length : 0
