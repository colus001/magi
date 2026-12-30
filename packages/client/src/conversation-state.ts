import type {
  AdmitPromptRequest,
  BranchID,
  ConversationID,
  ConversationMatch,
  ConversationSnapshot,
  ConversationRecord,
  MessageRecord,
  PartContent,
  PartRecord,
  RunID,
  RunRecord,
  RunProgressEvent,
  RunProgressSnapshot,
} from "@magi/chat/contracts"
import { pauseCopy } from "./pause-copy"
import {
  isConversationMatches,
  isConversationSearchInput,
  isQuestionAnswers,
  isQuestionInput,
  magiReplacements,
} from "@magi/chat/contracts"
export * from "./interactions"

export type ProgressByRun = Readonly<Record<RunID, RunProgressSnapshot>>

// Keep the newer page authoritative, including metadata and in-flight checkpoints.
// A run can append a revision long after its original prompt.
export function mergeHistory(
  older: ConversationSnapshot | undefined,
  newer: ConversationSnapshot,
): ConversationSnapshot {
  if (
    !older?.history ||
    !newer.history ||
    newer.history.before === undefined ||
    older.conversation.id !== newer.conversation.id ||
    older.revertBoundaries?.[0]?.messageId !== newer.revertBoundaries?.[0]?.messageId ||
    older.revertBoundaries?.[0]?.mode !== newer.revertBoundaries?.[0]?.mode
  )
    return newer
  const main = mainBranchId(newer)
  const before = newer.history.before
  const previous = newer.history.previous
  if (previous && !older.messages.some(({ message }) => message.id === previous)) return newer
  const replaced = new Set(
    newer.messages.filter(({ message }) => message.role === "user").map(({ message }) => message.id),
  )
  const prompts = new Set(
    older.messages
      .filter(
        ({ message }) =>
          message.branchId === main &&
          message.role === "user" &&
          message.sequence < before &&
          !replaced.has(message.id),
      )
      .map(({ message }) => message.id),
  )
  const runs = older.runs.filter((run) => prompts.has(run.promptMessageId))
  const ids = new Set(runs.map((run) => run.id))
  const branches = older.branches.filter((branch) => branch.parentRunId && ids.has(branch.parentRunId))
  const children = new Set(branches.map((branch) => branch.id))
  return {
    ...newer,
    history: { ...newer.history, before: older.history.before, previous: older.history.previous },
    branches: [...newer.branches, ...branches],
    messages: [
      ...older.messages.filter(
        ({ message }) =>
          prompts.has(message.id) ||
          (message.runId && ids.has(message.runId)) ||
          (message.branchId === main && !message.runId && message.role !== "user" && message.sequence < before) ||
          children.has(message.branchId),
      ),
      ...newer.messages,
    ],
    runs: [...runs, ...older.runs.filter((run) => children.has(run.branchId)), ...newer.runs].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    ),
  }
}

export function prependHistory(current: ConversationSnapshot | undefined, page: ConversationSnapshot, before: number) {
  if (!current || current.history?.before !== before || page.conversation.id !== current.conversation.id) return current
  // An older server can respond with the entire conversation instead.
  return page.history ? mergeHistory(page, current) : current
}

export const isCurrentConversationSnapshot = (selectedId: ConversationID | undefined, snapshot: ConversationSnapshot) =>
  selectedId === snapshot.conversation.id

export const replaceConversation = <T extends ConversationRecord>(conversations: ReadonlyArray<T>, conversation: T) =>
  conversations.map((item) => (item.id === conversation.id ? conversation : item))

export const removeConversation = (conversations: ReadonlyArray<ConversationRecord>, id: ConversationRecord["id"]) =>
  conversations.filter((item) => item.id !== id)

export interface OptimisticPrompt {
  readonly message: MessageRecord
  readonly parts: ReadonlyArray<PartRecord>
}

export interface TranscriptMessage {
  readonly message: Omit<MessageRecord, "id"> & { readonly id: string }
  readonly parts: ReadonlyArray<
    Omit<PartRecord, "id" | "messageId"> & { readonly id: string; readonly messageId: string }
  >
  readonly optimistic?: boolean
  readonly streaming?: boolean
  readonly runId?: RunID
  readonly retryText?: string
  readonly sourceRunId?: RunID
  readonly promptMessageId?: string
  readonly paused?: boolean
  readonly pauseReason?: string
  readonly magiReview?: RunID
  readonly magiRevision?: RunID
  readonly answeredQuestions?: readonly { text: string; answer: readonly string[] | null }[]
  readonly memorySaved?: boolean
  readonly mcp?: {
    tool: string
    label: "Action declined" | "Check the result in the service before trying again." | "Tool failed" | "Tool completed"
  }
  readonly conversationSearch?: {
    readonly query: string
    readonly label:
      | "Searching conversations…"
      | "Conversation search unavailable"
      | "Past conversations"
      | "No matches."
    readonly matches: readonly ConversationMatch[]
  }
}

export interface TranscriptFlow {
  readonly key: string
  readonly runId?: RunID
  readonly items: ReadonlyArray<TranscriptMessage>
}

export const groupTranscript = (transcript: ReadonlyArray<TranscriptMessage>): ReadonlyArray<TranscriptFlow> => {
  const flows: TranscriptFlow[] = []
  const occurrences = new Map<RunID, number>()
  for (const item of transcript) {
    const runId = item.message.role === "user" ? undefined : (item.sourceRunId ?? item.runId ?? item.message.runId)
    const previous = flows.at(-1)
    if (runId && previous?.runId === runId) {
      flows[flows.length - 1] = { ...previous, items: [...previous.items, item] }
      continue
    }
    const occurrence = runId ? (occurrences.get(runId) ?? 0) + 1 : undefined
    if (runId && occurrence) occurrences.set(runId, occurrence)
    flows.push({
      key: runId ? `run:${runId}${occurrence === 1 ? "" : `:${occurrence}`}` : `message:${item.message.id}`,
      runId,
      items: [item],
    })
  }
  return flows
}

export const assistantMarkdownForClipboard = (items: ReadonlyArray<TranscriptMessage>): string =>
  items
    .filter(({ message }) => message.role === "assistant")
    .flatMap(({ parts }) => parts.flatMap(({ content }) => (content.type === "text" ? [content.text] : [])))
    .join("\n\n")

export const contextNotice = (message: Pick<MessageRecord, "providerMetadata">): string | undefined => {
  const metadata = message.providerMetadata
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || !("contextSelection" in metadata))
    return undefined
  const selection = metadata.contextSelection
  if (!selection || typeof selection !== "object" || Array.isArray(selection)) return undefined
  const omitted = "omittedMessages" in selection ? selection.omittedMessages : undefined
  const compactedMessages = "compactedMessages" in selection ? selection.compactedMessages : undefined
  const compactedSources = "compactedSources" in selection ? selection.compactedSources : undefined
  const fallback = "usedFallback" in selection && selection.usedFallback === true
  const rawDocuments = "documents" in selection ? selection.documents : undefined
  const documents = Array.isArray(rawDocuments)
    ? rawDocuments.flatMap((value: unknown) => {
        if (
          !value ||
          typeof value !== "object" ||
          !("name" in value) ||
          typeof value.name !== "string" ||
          !("selected" in value) ||
          !Array.isArray(value.selected) ||
          !("totalPassages" in value) ||
          typeof value.totalPassages !== "number"
        )
          return []
        const pages = [
          ...new Set(
            value.selected.flatMap((passage: unknown) =>
              passage && typeof passage === "object" && "page" in passage && typeof passage.page === "number"
                ? [passage.page]
                : [],
            ),
          ),
        ]
        return [
          `${value.name}: ${value.selected.length} of ${value.totalPassages} passages${pages.length ? ` (pages ${pages.join(", ")})` : ""}. ${"matched" in value && value.matched === false ? "No matching terms; overview excerpts only." : "Partial document context."}`,
        ]
      })
    : []
  const shortened =
    typeof omitted === "number" && Number.isSafeInteger(omitted) && omitted > 0
      ? `${omitted} earlier messages were not sent in full to fit this model. Saved history is unchanged.`
      : undefined
  const compacted =
    typeof compactedMessages === "number" &&
    Number.isSafeInteger(compactedMessages) &&
    compactedMessages > 0 &&
    typeof compactedSources === "number" &&
    Number.isSafeInteger(compactedSources) &&
    compactedSources > 0
      ? `Extractive excerpts from ${compactedMessages} older messages (${compactedSources} sources) may be included.`
      : undefined
  return (
    [
      shortened,
      compacted,
      ...documents,
      fallback ? "Some model limits are unknown; provider defaults apply where limits are unavailable." : undefined,
    ]
      .filter(Boolean)
      .join(" ") || undefined
  )
}

export const optimisticPrompt = (
  input: AdmitPromptRequest,
  sequence: number,
  createdAt = new Date().toISOString(),
  attachments: ReadonlyArray<{ readonly content: Extract<PartContent, { readonly type: "attachment" }> }> = [],
): OptimisticPrompt => ({
  message: {
    id: input.messageId,
    branchId: input.branchId,
    sequence,
    role: "user",
    status: "complete",
    createdAt,
    completedAt: createdAt,
    ...(input.sentAt ? { sentAt: input.sentAt } : {}),
    ...(input.timeZone ? { timeZone: input.timeZone } : {}),
  },
  parts: [
    ...(input.text
      ? [
          {
            id: input.partId,
            messageId: input.messageId,
            sequence: 0,
            content: { type: "text", text: input.text } as const,
            createdAt,
          },
        ]
      : []),
    ...attachments.map((attachment, index) => ({
      id: `${input.partId}:attachment:${attachment.content.attachmentId}` as PartRecord["id"],
      messageId: input.messageId,
      sequence: (input.text ? 1 : 0) + index,
      content: attachment.content,
      createdAt,
    })),
  ],
})

export const replaceProgress = (snapshots: ReadonlyArray<RunProgressSnapshot>): ProgressByRun =>
  Object.fromEntries(snapshots.map((snapshot) => [snapshot.runId, snapshot])) as ProgressByRun

export const mergeProgress = (progress: ProgressByRun, event: RunProgressEvent): ProgressByRun => {
  const current = progress[event.runId]
  if (current && event.sequence <= current.sequence) return progress
  if (event.type === "attachment-preparation") {
    if (!["uploading", "processing", "ready"].includes(event.text)) return progress
    return {
      ...progress,
      [event.runId]: {
        conversationId: event.conversationId,
        runId: event.runId,
        sequence: event.sequence,
        turnMessageId: event.turnMessageId,
        afterSequence: event.afterSequence,
        parts: current?.turnMessageId === event.turnMessageId ? (current?.parts ?? []) : [],
        preparation: event.text as RunProgressSnapshot["preparation"],
      },
    }
  }
  const partType = event.type === "text-delta" ? "text" : "reasoning"
  const parts = (current?.turnMessageId === event.turnMessageId ? current?.parts : undefined) ?? []
  const existing = parts.find((part) => part.id === event.partId)
  const nextPart = { id: event.partId, type: partType, text: `${existing?.text ?? ""}${event.text}` } as const
  const nextParts = existing ? parts.map((part) => (part.id === event.partId ? nextPart : part)) : [...parts, nextPart]
  return {
    ...progress,
    [event.runId]: {
      conversationId: event.conversationId,
      runId: event.runId,
      sequence: event.sequence,
      turnMessageId: event.turnMessageId,
      afterSequence: event.afterSequence,
      parts: nextParts,
    },
  }
}

export const removeProgress = (progress: ProgressByRun, runId: RunID): ProgressByRun => {
  const { [runId]: _removed, ...remaining } = progress
  return remaining as ProgressByRun
}

export const mainBranchId = (snapshot: ConversationSnapshot): BranchID | undefined =>
  snapshot.branches.find((branch) => branch.kind !== "research")?.id

export const activeMainRun = (snapshot: ConversationSnapshot | undefined): RunRecord | undefined => {
  const branchId = snapshot && mainBranchId(snapshot)
  return snapshot?.runs.find(
    (run) => run.branchId === branchId && (run.status === "pending" || run.status === "running"),
  )
}

export const latestPausedMainRun = (snapshot: ConversationSnapshot | undefined): RunRecord | undefined => {
  const branchId = snapshot && mainBranchId(snapshot)
  if (!snapshot || !branchId) return undefined
  const latestByPrompt = new Map<string, RunRecord>()
  const messages = new Map(snapshot.messages.map(({ message }) => [message.id, message]))
  const boundary = snapshot.revertBoundaries?.find((item) => item.branchId === branchId && item.mode === "staged")
  for (const run of snapshot.runs) {
    if (run.branchId !== branchId) continue
    const prompt = messages.get(run.promptMessageId)
    if (!prompt || prompt.hidden || (boundary && prompt.sequence >= boundary.sequence)) continue
    const current = latestByPrompt.get(run.promptMessageId)
    if (
      !current ||
      run.attempt > current.attempt ||
      (run.attempt === current.attempt && run.createdAt > current.createdAt)
    )
      latestByPrompt.set(run.promptMessageId, run)
  }
  const latest = [...latestByPrompt.values()].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.attempt - a.attempt || b.id.localeCompare(a.id),
  )[0]
  return latest?.status === "paused" ? latest : undefined
}

// Durable Markdown, MAGI replacements and tool pairings do not change between deltas.
const projections = new WeakMap<
  ConversationSnapshot,
  {
    branchId?: BranchID
    optimistic?: OptimisticPrompt
    rows: ReadonlyArray<TranscriptMessage>
    streaming: number[]
    saved: Set<string>
  }
>()

export const projectTranscript = (
  snapshot: ConversationSnapshot,
  progress: ProgressByRun,
  optimistic: OptimisticPrompt | undefined,
  branchId?: BranchID,
): ReadonlyArray<TranscriptMessage> => {
  let base = projections.get(snapshot)
  if (!base || base.branchId !== branchId || base.optimistic !== optimistic) {
    const rows = projectSaved(snapshot, optimistic, branchId)
    base = {
      branchId,
      optimistic,
      rows,
      streaming: rows.flatMap((item, index) => (item.streaming ? [index] : [])),
      saved: new Set(snapshot.messages.map(({ message }) => message.id)),
    }
    projections.set(snapshot, base)
  }
  let updated: TranscriptMessage[] | undefined
  let reorder = false
  for (const index of base.streaming) {
    const item = base.rows[index]!
    const active = item.runId && progress[item.runId]
    if (!active || (active.turnMessageId && base.saved.has(active.turnMessageId))) continue
    const id = active.turnMessageId ?? item.message.id
    const sequence = Math.max(item.message.sequence, (active.afterSequence ?? -1) + 0.5)
    reorder ||= sequence !== item.message.sequence
    updated ??= [...base.rows]
    updated[index] = {
      ...item,
      message: { ...item.message, id, sequence },
      parts: active.parts.map((part, sequence) => ({
        id: active.turnMessageId ? part.id : `progress:${item.runId}:${part.id}`,
        messageId: id,
        sequence,
        content: { type: part.type, text: part.text },
        createdAt: item.message.createdAt,
      })),
    }
  }
  if (reorder) updated?.sort((a, b) => a.message.sequence - b.message.sequence)
  return updated ?? base.rows
}

const projectSaved = (
  snapshot: ConversationSnapshot,
  optimistic: OptimisticPrompt | undefined,
  branchId?: BranchID,
): ReadonlyArray<TranscriptMessage> => {
  const stagedBoundaries = new Map(
    snapshot.revertBoundaries
      ?.filter((boundary) => boundary.mode === "staged")
      .map((boundary) => [boundary.branchId, boundary.sequence]),
  )
  const completedReviews = magiReplacements(snapshot)
  const reviewsByOriginal = new Map(completedReviews.map(({ original, run }) => [original.message.id, run.id]))
  const reviewsByAnswer = new Map(completedReviews.map((review) => [review.answer.message.id, review]))
  const durable: ReadonlyArray<TranscriptMessage> = snapshot.messages
    .filter(({ message }) => {
      if (
        branchId
          ? message.branchId !== branchId
          : snapshot.branches.find((branch) => branch.id === message.branchId)?.kind === "research"
      )
        return false
      if (message.hidden) return false
      const boundary = stagedBoundaries.get(message.branchId)
      return boundary === undefined || message.sequence < boundary
    })
    .flatMap((entry) => {
      const magiReview = reviewsByOriginal.get(entry.message.id)
      if (magiReview) return [{ ...entry, magiReview }]
      const review = reviewsByAnswer.get(entry.message.id)
      if (!review) return [entry]
      const originalText = assistantMarkdownForClipboard([review.original])
      const editedText = review.run.checkpoint?.magi?.decision?.answer ?? assistantMarkdownForClipboard([entry])
      if (editedText === originalText) return []
      return [
        {
          ...entry,
          magiRevision: review.run.id,
          parts: entry.parts.filter(({ sequence, content }) => sequence === 0 || content.type !== "text"),
        },
      ]
    })
  const withOptimistic =
    optimistic && !durable.some(({ message }) => message.id === optimistic.message.id)
      ? [...durable, { message: optimistic.message, parts: optimistic.parts, optimistic: true }]
      : durable
  const latestRuns = new Map<string, (typeof snapshot.runs)[number]>()
  snapshot.runs.forEach((run) => {
    const current = latestRuns.get(run.promptMessageId)
    if (!current || run.attempt > current.attempt || run.createdAt > current.createdAt)
      latestRuns.set(run.promptMessageId, run)
  })
  const runMessages = snapshot.runs.flatMap((run): ReadonlyArray<TranscriptMessage> => {
    if (run.checkpoint?.magi) return []
    if (run.status === "paused" && run.pauseReason === "question" && run.checkpoint?.question) return []
    if (latestRuns.get(run.promptMessageId)?.id !== run.id) return []
    if ((run.assistantMessageId && run.status !== "paused") || run.status === "completed") return []
    const prompt = withOptimistic.find(({ message }) => message.id === run.promptMessageId)
    if (!prompt) return []
    const retryText = prompt?.parts.find(({ content }) => content.type === "text")?.content
    const text = retryText?.type === "text" ? retryText.text : undefined
    const streaming = run.status === "pending" || run.status === "running"
    const messageId = `progress:${run.id}`
    const nextPromptSequence = Math.min(
      Infinity,
      ...durable
        .filter(
          ({ message }) =>
            message.branchId === run.branchId && message.role === "user" && message.sequence > prompt.message.sequence,
        )
        .map(({ message }) => message.sequence),
    )
    const paused = run.status === "paused"
    const status = run.status === "failed" ? "failed" : "interrupted"
    const statusMessage =
      run.errorMessage ??
      (paused
        ? pauseCopy(run.pauseReason)
        : run.status === "cancelled"
          ? "Response stopped."
          : run.status === "interrupted"
            ? "Response interrupted before completion."
            : "Response failed before completion.")
    return [
      {
        message: {
          id: messageId,
          branchId: run.branchId,
          sequence:
            Math.max(
              prompt.message.sequence,
              ...durable
                .filter(
                  ({ message }) =>
                    message.branchId === run.branchId &&
                    message.sequence > prompt.message.sequence &&
                    message.sequence < nextPromptSequence,
                )
                .map(({ message }) => message.sequence),
            ) + 0.5,
          role: "assistant",
          status: streaming ? "in-progress" : status,
          provider: run.model.provider,
          model: run.model.model,
          createdAt: run.startedAt ?? run.createdAt,
        },
        parts: streaming
          ? []
          : [
              {
                id: `progress:${run.id}:error`,
                messageId: `progress:${run.id}`,
                sequence: 0,
                content: { type: "error", code: run.errorCode ?? run.status, message: statusMessage },
                createdAt: run.completedAt ?? run.createdAt,
              },
            ],
        streaming,
        runId: run.id,
        sourceRunId: run.id,
        promptMessageId: run.promptMessageId,
        ...(paused ? { paused: true, pauseReason: run.pauseReason } : {}),
        ...(text ? { retryText: text } : {}),
      },
    ]
  })
  const ordered = [...withOptimistic, ...runMessages].sort(
    (left, right) => left.message.sequence - right.message.sequence || left.message.id.localeCompare(right.message.id),
  )
  // Results settle the preceding checkpoint in the same branch, not every call
  // with that provider ID in the conversation. Key the pairing by durable part ID.
  const pending = new Map<string, string>()
  const results = new Map<string, TranscriptMessage["parts"][number]>()
  const pairedResults = new Set<string>()
  for (const item of ordered) {
    const branchKey = `${item.message.branchId}:`
    if (item.message.role === "user") {
      for (const key of pending.keys()) if (key.startsWith(branchKey)) pending.delete(key)
    }
    for (const part of item.parts) {
      const content = part.content
      if (content.type !== "tool-call" && content.type !== "tool-result") continue
      const key = `${branchKey}${content.toolCallId}`
      if (content.type === "tool-call") pending.set(key, part.id)
      else {
        const callPartId = pending.get(key)
        if (!callPartId) continue
        results.set(callPartId, part)
        pairedResults.add(part.id)
        pending.delete(key)
      }
    }
  }
  return ordered.flatMap((item): TranscriptMessage[] => {
    const parts = item.parts.filter((part) => !pairedResults.has(part.id))
    if (!parts.length && item.parts.length) return []
    if (!parts.some(({ content }) => content.type === "tool-call")) return [{ ...item, parts }]
    const entries: TranscriptMessage[] = []
    const owner = owningRun(snapshot, item.message)
    for (const part of parts) {
      const result = part.content.type === "tool-call" ? results.get(part.id) : undefined
      if (
        part.content.type === "tool-call" &&
        (part.content.name === "mcp_call" || part.content.name === "mcp_tools")
      ) {
        const input = part.content.input
        const value = result?.content.type === "tool-result" && result.content.result
        if (
          value &&
          typeof value === "object" &&
          input &&
          typeof input === "object" &&
          "tool" in input &&
          typeof input.tool === "string"
        ) {
          const error = "error" in value ? value.error : undefined
          entries.push({
            ...item,
            sourceRunId: owner?.id,
            message: { ...item.message, id: `${item.message.id}:${part.id}` },
            parts: [],
            mcp: {
              tool: part.content.name === "mcp_tools" ? "mcp_tools" : input.tool.slice(0, 128),
              label:
                error === "mcp_rejected"
                  ? "Action declined"
                  : error === "mcp_outcome_unknown" || error === "mcp_interrupted_outcome_unknown"
                    ? "Check the result in the service before trying again."
                    : error || ("failed" in value && value.failed)
                      ? "Tool failed"
                      : "Tool completed",
            },
          })
        }
        continue
      }
      if (part.content.type === "tool-call" && part.content.name === "memory") {
        const value =
          result?.content.type === "tool-result" && result.content.name === "memory" && result.content.result
        if (value && typeof value === "object" && "saved" in value && typeof value.saved === "boolean")
          entries.push({
            ...item,
            sourceRunId: owner?.id,
            message: { ...item.message, id: `${item.message.id}:${part.id}` },
            parts: [],
            memorySaved: value.saved,
          })
        continue
      }
      if (part.content.type === "tool-call" && part.content.name === "search_conversations") {
        const value =
          result?.content.type === "tool-result" && result.content.name === part.content.name && result.content.result
        const matches = value && typeof value === "object" && "matches" in value && value.matches
        const query = isConversationSearchInput(part.content.input) ? part.content.input.query.trim() : ""
        const pending = !result && owner?.status === "running"
        const valid = query !== "" && isConversationMatches(matches)
        entries.push({
          ...item,
          sourceRunId: owner?.id,
          message: { ...item.message, id: `${item.message.id}:${part.id}` },
          parts: [],
          conversationSearch: {
            query,
            label: pending
              ? "Searching conversations…"
              : !valid
                ? "Conversation search unavailable"
                : matches.length
                  ? "Past conversations"
                  : "No matches.",
            matches: valid ? matches : [],
          },
        })
        continue
      }
      if (part.content.type === "tool-call" && part.content.name === "suggestion") continue
      if (part.content.type === "tool-call" && part.content.name === "question") {
        const value = result?.content.type === "tool-result" && result.content.result
        const answers = value && typeof value === "object" && "answers" in value && value.answers
        if (isQuestionInput(part.content.input) && isQuestionAnswers(answers)) {
          entries.push({
            ...item,
            sourceRunId: owner?.id,
            message: { ...item.message, id: `${item.message.id}:${part.id}` },
            parts: [],
            answeredQuestions: part.content.input.questions.map(({ text }, index) => ({
              text,
              answer: answers[index] ?? null,
            })),
          })
        }
        continue
      }
      entries.push({
        ...item,
        ...(owner ? { sourceRunId: owner.id } : {}),
        message: { ...item.message, id: `${item.message.id}:${part.id}` },
        parts: result ? [part, result] : [part],
      })
    }
    return entries
  })
}

const owningRun = (snapshot: ConversationSnapshot, message: TranscriptMessage["message"]): RunRecord | undefined => {
  if (message.runId) return snapshot.runs.find((run) => run.id === message.runId && run.branchId === message.branchId)
  const prompt = snapshot.messages
    .filter(
      (item) =>
        item.message.branchId === message.branchId &&
        item.message.role === "user" &&
        item.message.sequence <= message.sequence,
    )
    .sort((a, b) => b.message.sequence - a.message.sequence)[0]?.message
  // Snapshots do not carry checkpoint run IDs. Prompt identity and the run's
  // execution interval distinguish attempts without assigning old calls to a retry.
  const candidates = snapshot.runs.filter(
    (run) =>
      run.branchId === message.branchId &&
      run.promptMessageId === prompt?.id &&
      (run.startedAt ?? run.createdAt) <= message.createdAt &&
      (!run.completedAt || message.createdAt <= run.completedAt),
  )
  // Millisecond timestamps can overlap at a retry boundary. Do not guess and
  // expose a different task's child; a settled result supplies its explicit ID.
  return candidates.length === 1 ? candidates[0] : undefined
}
