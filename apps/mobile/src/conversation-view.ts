import {
  createEntityId,
  type AdmitPromptRequest,
  type AttachmentRecord,
  type ConversationID,
  type ConversationSnapshot,
  type MessageID,
  type MessageTiming,
  type ModelSelection,
  type ModelVariant,
  type PartID,
  type QuestionAnswers,
  type ResumeRunRequest,
  type RunID,
} from "@magi/chat/contracts"
import {
  activeMainRun,
  latestPausedMainRun,
  pendingQuestion,
  mainBranchId,
  mergeProgress,
  mergeHistory,
  prependHistory,
  optimisticPrompt,
  replaceProgress,
  type OptimisticPrompt,
  type ProgressByRun,
} from "@magi/client/conversation-state"
import {
  parseConversationEvent,
  parseConversationStreamSnapshot,
  parseRunProgressEvent,
  parseRunProgressSnapshot,
  type ConversationStreamEvent,
} from "@magi/client/stream"
import { CloudSignInError } from "./cloud-auth"
import { MobileApiError, type MobileApi } from "./mobile-api"
import { AttachmentError } from "./attachment-uploads"
import { captureMessageTime } from "./message-time"

export interface ConversationViewState {
  readonly answering?: boolean
  readonly snapshot?: ConversationSnapshot
  readonly progress: ProgressByRun
  readonly optimistic?: OptimisticPrompt
  readonly pending?: { readonly request: AdmitPromptRequest; readonly status: "sending" | "uncertain" }
  readonly connection: "connecting" | "connected" | "reconnecting" | "suspended" | "error"
  readonly error?: string
}

export const chatErrorMessage = (reason: unknown) =>
  reason instanceof MobileApiError || reason instanceof CloudSignInError || reason instanceof AttachmentError
    ? reason.message
    : "The connection was interrupted. Reconnect to reload the saved conversation."

export const createConversationView = (
  id: ConversationID,
  api: MobileApi,
  randomBytes?: () => Uint8Array,
  snapshot?: ConversationSnapshot,
) => {
  let state: ConversationViewState = { snapshot, progress: {}, connection: "suspended" }
  const listeners = new Set<() => void>()
  let generation = 0
  let refreshVersion = 0
  let controller: AbortController | undefined
  let cursor: number | undefined
  let loadingBefore: number | undefined
  let receipt: ResumeRunRequest | undefined
  const update = (value: Partial<ConversationViewState>) => {
    state = { ...state, ...value }
    listeners.forEach((notify) => notify())
  }
  const completedRun = (runId: RunID) =>
    state.snapshot?.runs.some((run) => run.id === runId && run.status === "completed")
  const accept = (page: ConversationSnapshot) => {
    const snapshot = mergeHistory(state.snapshot, page)
    if (snapshot.conversation.id !== id) throw new TypeError("Conversation response belongs to another conversation")
    const admitted =
      state.pending &&
      snapshot.messages.some(({ message }) => message.id === state.pending?.request.messageId) &&
      snapshot.runs.some((run) => run.id === state.pending?.request.runId)
    const completed = new Set(snapshot.runs.filter((run) => run.status === "completed").map((run) => run.id))
    update({
      snapshot,
      progress: Object.fromEntries(
        Object.values(state.progress)
          .filter((progress) => !completed.has(progress.runId))
          .map((progress) => [progress.runId, progress]),
      ),
      ...(admitted ? { pending: undefined, optimistic: undefined } : {}),
    })
  }
  const refresh = async (page: "recent" | "latest" = "recent") => {
    const version = ++refreshVersion
    const current = generation
    const snapshot = await api.getConversation(id, controller?.signal, page)
    if (current === generation && version === refreshVersion) accept(snapshot)
  }
  const onEvent = (event: ConversationStreamEvent) => {
    if (event.event === "snapshot") {
      const next = parseConversationStreamSnapshot(event.data)
      if (next.conversation.conversation.id !== id || (cursor !== undefined && next.cursor < cursor)) return
      refreshVersion++
      cursor = next.cursor
      accept(next.conversation)
      update({
        progress: replaceProgress(
          next.progress.filter((item) => item.conversationId === id && !completedRun(item.runId)),
        ),
        connection: "connected",
        error: undefined,
      })
    } else if (event.event === "change") {
      const next = parseConversationEvent(event.data)
      if (next.conversationId !== id || (cursor !== undefined && next.cursor <= cursor)) return
      cursor = next.cursor
      const current = generation
      void refresh(
        next.type === "prompt-admitted" || next.type === "retry-admitted" || next.type === "revert-staged"
          ? "recent"
          : "latest",
      ).catch((reason: unknown) => {
        if (current === generation && !controller?.signal.aborted) update({ error: chatErrorMessage(reason) })
      })
    } else if (event.event === "progress") {
      const next = parseRunProgressEvent(event.data)
      if (next.conversationId === id && !completedRun(next.runId))
        update({ progress: mergeProgress(state.progress, next) })
    } else if (event.event === "progress-snapshot") {
      const next = parseRunProgressSnapshot(event.data)
      if (
        next.conversationId === id &&
        !completedRun(next.runId) &&
        (state.progress[next.runId]?.sequence ?? -1) <= next.sequence
      )
        update({ progress: { ...state.progress, [next.runId]: next } })
    }
  }
  const suspend = () => {
    generation++
    refreshVersion++
    controller?.abort()
    controller = undefined
    loadingBefore = undefined
    update({
      connection: "suspended",
      ...(state.pending ? { pending: { ...state.pending, status: "uncertain" as const } } : {}),
    })
  }
  const start = () => {
    suspend()
    const current = generation
    const active = new AbortController()
    controller = active
    // Foreground recovery starts with an authoritative recent window.
    cursor = undefined
    update({ connection: "connecting", error: undefined })
    void (async () => {
      while (!active.signal.aborted && current === generation) {
        try {
          await api.streamConversation(
            id,
            cursor,
            active.signal,
            () => {
              if (current === generation) update({ connection: "connected", error: undefined })
            },
            (event) => {
              if (current === generation && !active.signal.aborted) onEvent(event)
            },
          )
        } catch (reason) {
          if (active.signal.aborted || current !== generation) return
          if (
            reason instanceof CloudSignInError ||
            (reason instanceof MobileApiError && [401, 403, 404].includes(reason.status))
          ) {
            update({ connection: "error", error: chatErrorMessage(reason) })
            return
          }
          update({ error: chatErrorMessage(reason) })
        }
        if (active.signal.aborted || current !== generation) return
        update({ connection: "reconnecting" })
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            active.signal.removeEventListener("abort", done)
            resolve()
          }
          const timer = setTimeout(done, 1_000)
          active.signal.addEventListener("abort", done, { once: true })
        })
      }
    })()
  }
  const admit = async (request: AdmitPromptRequest) => {
    let admitted = false
    update({ pending: { request, status: "sending" }, error: undefined })
    try {
      await api.admitPrompt(request)
      admitted = true
      if (controller && !controller.signal.aborted) await refresh()
      return true
    } catch (reason) {
      if (
        !admitted &&
        reason instanceof MobileApiError &&
        [400, 401, 403, 404, 409, 413, 422].includes(reason.status) &&
        state.pending?.request.messageId === request.messageId
      ) {
        update({ pending: undefined, optimistic: undefined, error: chatErrorMessage(reason) })
        void refresh().catch(() => undefined)
        return false
      }
      // Admission may have committed. Keep the exact IDs/model/key for an explicit
      // retry, and let a durable snapshot settle it without another submission.
      if (state.pending?.request.messageId === request.messageId)
        update({ pending: { request, status: "uncertain" }, error: chatErrorMessage(reason) })
      void refresh().catch(() => undefined)
      return true
    }
  }
  return {
    subscribe: (notify: () => void) => {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    getSnapshot: () => state,
    loadOlder: async () => {
      const before = state.snapshot?.history?.before
      if (!controller || before === undefined || loadingBefore !== undefined) return
      loadingBefore = before
      const current = generation
      try {
        const page = await api.getConversation(id, controller.signal, before)
        if (current === generation) update({ snapshot: prependHistory(state.snapshot, page, before) })
      } catch (reason) {
        if (current === generation) update({ error: chatErrorMessage(reason) })
      } finally {
        if (current === generation) loadingBefore = undefined
      }
    },
    start,
    suspend,
    send: async (
      text: string,
      model: ModelSelection,
      attachments: ReadonlyArray<AttachmentRecord> = [],
      variant?: ModelVariant,
      timing: MessageTiming = captureMessageTime(),
    ) => {
      const branchId = state.snapshot && mainBranchId(state.snapshot)
      if (
        !branchId ||
        (!text.trim() && !attachments.length) ||
        state.pending ||
        activeMainRun(state.snapshot) ||
        pendingQuestion(latestPausedMainRun(state.snapshot))
      )
        return false
      const request: AdmitPromptRequest = {
        conversationId: id,
        branchId,
        text: text.trim(),
        ...timing,
        model,
        ...(variant ? { variant } : {}),
        ...(attachments.length ? { attachmentIds: attachments.map((attachment) => attachment.id) } : {}),
        messageId: createEntityId<MessageID>(Date.now(), randomBytes?.()),
        partId: createEntityId<PartID>(Date.now(), randomBytes?.()),
        runId: createEntityId<RunID>(Date.now(), randomBytes?.()),
        idempotencyKey: createEntityId(Date.now(), randomBytes?.()),
      }
      const sequence =
        Math.max(
          -1,
          ...state
            .snapshot!.messages.filter(({ message }) => message.branchId === branchId)
            .map(({ message }) => message.sequence),
        ) + 1
      update({
        optimistic: optimisticPrompt(
          request,
          sequence,
          undefined,
          attachments.map((attachment) => ({
            content: {
              type: "attachment",
              attachmentId: attachment.id,
              name: attachment.name,
              mediaType: attachment.mediaType,
            },
          })),
        ),
      })
      return await admit(request)
    },
    retryAdmission: async () => {
      const pending = state.pending
      if (pending?.status === "uncertain" && !(await admit(pending.request))) return pending.request.text
    },
    respond: async (toolCallId: string, answers?: QuestionAnswers) => {
      const run = latestPausedMainRun(state.snapshot)
      if (!run || state.answering || pendingQuestion(run)?.toolCallId !== toolCallId) return
      const current = generation
      update({ answering: true, error: undefined })
      try {
        if (answers) {
          const questionResponse = { toolCallId, answers }
          if (
            receipt?.runId !== run.id ||
            receipt.expectedCheckpointRevision !== run.checkpointRevision ||
            JSON.stringify(receipt.questionResponse) !== JSON.stringify(questionResponse)
          ) {
            receipt = {
              runId: run.id,
              questionResponse,
              expectedCheckpointRevision: run.checkpointRevision,
              idempotencyKey: createEntityId(Date.now(), randomBytes?.()),
            }
          }
          await api.resumeRun(receipt)
        } else await api.cancelRun(run.id)
        if (current === generation) await refresh()
      } catch (reason) {
        if (current === generation) update({ error: chatErrorMessage(reason) })
      } finally {
        update({ answering: false })
      }
    },
    stop: async () => {
      const run = activeMainRun(state.snapshot)
      if (!run) return
      const current = generation
      try {
        await api.cancelRun(run.id)
        if (current === generation) await refresh()
      } catch (reason) {
        if (current === generation) update({ error: chatErrorMessage(reason) })
      }
    },
  }
}
