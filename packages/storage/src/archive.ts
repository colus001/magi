import { createHash } from "node:crypto"
import { gzip, gunzip } from "node:zlib"
import { promisify } from "node:util"
import { Schema } from "effect"
import {
  magiAssessmentSchema,
  magiAuditSchema,
  magiJudgmentSchema,
  magiApprovalStateSchema,
  magiValidationFailureSchema,
  magiExecutionFailureSchema,
  validateMagiRecord,
} from "@magi/chat"
import {
  attachmentMediaTypes,
  isTemporaryMedia,
  isEntityId,
  isValidSystemPrompt,
  isMessageTiming,
  isSuggestions,
  providerIds,
  modelVariants,
  magiPersonas,
  magiApprovalStrictnessLevels,
  type ConversationSnapshot,
  type AttachmentRecord,
} from "@magi/chat/contracts"

export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
const MAX_EXPANDED_BYTES = 96 * 1024 * 1024
export const MAX_TOPIC_CONVERSATIONS = 128
export const MAX_TOPIC_ATTACHMENTS = 256
export const MAX_TOPIC_ORIGINAL_BYTES = 48 * 1024 * 1024
const text = Schema.String
const id = text
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const optional = Schema.optional
const magiModel = Schema.Struct({
  provider: Schema.Literals(providerIds),
  model: text,
  protocol: optional(Schema.Literals(["responses", "chat"])),
})
const magiMember = Schema.Struct({
  model: magiModel,
  approvalStrictness: optional(Schema.Literals(magiApprovalStrictnessLevels)),
  variant: optional(Schema.Literals(modelVariants)),
  instructions: optional(text.check(Schema.isMaxLength(16_384))),
})
const magiUsage = Schema.Struct({
  inputTokens: optional(count),
  outputTokens: optional(count),
  totalTokens: optional(count),
  cachedInputTokens: optional(count),
  reasoningTokens: optional(count),
})
const magiCheckpoint = Schema.Struct({
  phase: Schema.Literals([
    "before-provider",
    "provider-in-flight",
    "provider-unknown",
    "tools",
    "before-continuation",
    "synthesis",
  ]),
  modelSteps: count,
  toolCallCount: count,
  synthesisRequested: Schema.Boolean,
  inactivityRetryUsed: Schema.Boolean,
  afterSequence: count,
  partialMessageIds: Schema.Array(id),
  magi: optional(
    Schema.Struct({
      sourceRunId: id,
      protocol: optional(Schema.Literals(["issues-v1", "approval-v1"])),
      revisionFormat: optional(Schema.Literal("markdown-v1")),
      previousRevisionPrompt: optional(text),
      approval: optional(magiApprovalStateSchema),
      settings: Schema.Struct({
        melchior: magiMember,
        balthasar: magiMember,
        casper: magiMember,
        approvalStrictness: optional(Schema.Literals(magiApprovalStrictnessLevels)),
      }),
      prompts: optional(
        Schema.Struct({
          melchior: text,
          balthasar: text,
          casper: text,
          synthesis: text,
          input: text,
          questionTool: optional(text),
        }),
      ),
      reviews: Schema.Array(
        Schema.Struct({
          persona: Schema.Literals(magiPersonas),
          text: text.check(Schema.isMaxLength(32_000)),
          assessment: optional(magiAssessmentSchema),
          round: optional(Schema.Literals(["initial", "final"])),
          judgment: optional(magiJudgmentSchema),
          usage: optional(magiUsage),
        }),
      ).check(Schema.isMaxLength(6)),
      decision: optional(
        Schema.Struct({
          answer: text,
          summary: text,
          audit: optional(magiAuditSchema),
          minorityReports: Schema.Array(Schema.Struct({ persona: Schema.Literals(magiPersonas), report: text })).check(
            Schema.isMaxLength(3),
          ),
          question: optional(
            Schema.Struct({ id: text, text, options: Schema.Array(text).check(Schema.isMaxLength(4)) }),
          ),
        }),
      ),
      response: optional(
        Schema.Struct({
          questionId: text,
          text: text.check(Schema.isMaxLength(8000)),
          sentAt: optional(text),
          timeZone: optional(text),
        }),
      ),
      usage: optional(magiUsage),
      finalUsage: optional(magiUsage),
      validationErrors: optional(Schema.Array(magiValidationFailureSchema).check(Schema.isMaxLength(4))),
      executionFailures: optional(Schema.Array(magiExecutionFailureSchema).check(Schema.isMaxLength(4))),
      rejectedUsage: optional(
        Schema.Array(Schema.Struct({ model: magiModel, usage: magiUsage })).check(Schema.isMaxLength(4)),
      ),
    }),
  ),
})
const part = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text, suggestions: optional(Schema.Array(text)) }),
  Schema.Struct({ type: Schema.Literal("reasoning"), text }),
  Schema.Struct({ type: Schema.Literal("attachment"), attachmentId: id, name: text, mediaType: text }),
  Schema.Struct({ type: Schema.Literal("citation"), url: text, title: optional(text) }),
  Schema.Struct({
    type: Schema.Literal("tool-call"),
    toolCallId: text,
    name: text,
    input: Schema.Json,
    providerExecuted: optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("tool-result"),
    toolCallId: text,
    name: text,
    result: Schema.Json,
    providerExecuted: optional(Schema.Boolean),
  }),
  Schema.Struct({ type: Schema.Literal("error"), code: text, message: text }),
])
const attachment = Schema.Struct({
  id,
  conversationId: id,
  name: text,
  mediaType: Schema.Literals(attachmentMediaTypes),
  size: count,
  sha256: text.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  status: Schema.Literals(["ready", "unsupported", "deleted"]),
  width: optional(count),
  height: optional(count),
  pageCount: optional(count),
  createdAt: text,
  expiresAt: optional(text),
  expiredAt: optional(text),
})
const snapshot = Schema.Struct({
  conversation: Schema.Struct({
    id,
    title: text,
    topicId: optional(id),
    syncMode: Schema.Literals(["local", "enabled"]),
    createdAt: text,
    updatedAt: text,
  }),
  branches: Schema.Array(
    Schema.Struct({
      id,
      conversationId: id,
      kind: optional(Schema.Literals(["conversation", "research"])),
      parentBranchId: optional(id),
      parentRunId: optional(id),
      parentToolCallId: optional(text),
      description: optional(text),
      forkedFromMessageId: optional(id),
      createdAt: text,
    }),
  ),
  messages: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({
        id,
        branchId: id,
        runId: optional(id),
        sequence: count,
        role: Schema.Literals(["user", "assistant", "tool"]),
        status: Schema.Literals(["in-progress", "complete", "failed", "interrupted"]),
        provider: optional(Schema.Literals(providerIds)),
        model: optional(text),
        finishReason: optional(text),
        usage: optional(
          Schema.Struct({
            inputTokens: optional(count),
            outputTokens: optional(count),
            totalTokens: optional(count),
            cachedInputTokens: optional(count),
            reasoningTokens: optional(count),
          }),
        ),
        createdAt: text,
        completedAt: optional(text),
        sentAt: optional(text),
        timeZone: optional(text),
        hidden: optional(Schema.Boolean),
      }),
      parts: Schema.Array(Schema.Struct({ id, messageId: id, sequence: count, content: part, createdAt: text })),
    }),
  ),
  runs: Schema.Array(
    Schema.Struct({
      id,
      branchId: id,
      promptMessageId: id,
      assistantMessageId: optional(id),
      model: Schema.Struct({
        provider: Schema.Literals(providerIds),
        model: text,
        protocol: optional(Schema.Literals(["responses", "chat"])),
      }),
      variant: optional(Schema.Literals(modelVariants)),
      attempt: count,
      retryOfRunId: optional(id),
      checkpoint: optional(magiCheckpoint),
      status: Schema.Literals(["pending", "running", "completed", "failed", "cancelled", "interrupted"]),
      errorCode: optional(text),
      errorMessage: optional(text),
      createdAt: text,
      startedAt: optional(text),
      completedAt: optional(text),
    }),
  ),
  revertBoundaries: optional(
    Schema.Array(
      Schema.Struct({ branchId: id, messageId: id, sequence: count, mode: Schema.Literals(["staged", "committed"]) }),
    ),
  ),
})
const archive = Schema.Struct({
  format: Schema.Literal("magi-conversation"),
  version: Schema.Literal(1),
  snapshot,
  attachments: Schema.Array(Schema.Struct({ metadata: attachment, base64: optional(text) })),
  revertHistory: Schema.Array(Schema.Struct({ branchId: id, sequence: count })),
})
const topicArchive = Schema.Struct({
  format: Schema.Literal("magi-topic"),
  version: Schema.Literal(1),
  topic: Schema.Struct({ id, title: text, systemPrompt: optional(text), createdAt: text, updatedAt: text }),
  conversations: Schema.Array(archive),
})
export interface ConversationArchive {
  readonly format: "magi-conversation"
  readonly version: 1
  readonly snapshot: ConversationSnapshot
  readonly attachments: ReadonlyArray<{ readonly metadata: AttachmentRecord; readonly base64?: string }>
  readonly revertHistory: ReadonlyArray<{ readonly branchId: string; readonly sequence: number }>
}
export interface TopicArchive {
  readonly format: "magi-topic"
  readonly version: 1
  readonly topic: {
    readonly id: string
    readonly title: string
    readonly systemPrompt?: string
    readonly createdAt: string
    readonly updatedAt: string
  }
  readonly conversations: ReadonlyArray<ConversationArchive>
}
export class ArchiveError extends Error {
  constructor(message = "Invalid or unsupported Magi archive") {
    super(message)
    this.name = "ArchiveError"
  }
}
export const archiveHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
export const encodeArchive = async (value: ConversationArchive) => {
  validateRelationships(value)
  const json = Buffer.from(JSON.stringify(value))
  if (json.length > MAX_EXPANDED_BYTES) throw new ArchiveError("Archive exceeds the 96 MiB expanded limit")
  const encoded = await promisify(gzip)(json)
  if (encoded.length > MAX_ARCHIVE_BYTES) throw new ArchiveError("Archive exceeds the 64 MiB compressed limit")
  return encoded
}
export const decodeArchive = async (bytes: Uint8Array): Promise<ConversationArchive> => {
  try {
    if (bytes.length > MAX_ARCHIVE_BYTES) throw new ArchiveError()
    const expanded = await promisify(gunzip)(bytes, { maxOutputLength: MAX_EXPANDED_BYTES })
    // Schema reconstructs only declared fields, excluding opaque provider metadata.
    const value = Schema.decodeUnknownSync(archive)(JSON.parse(expanded.toString("utf8"))) as ConversationArchive
    validateRelationships(value)
    return value
  } catch {
    throw new ArchiveError()
  }
}
export const encodeTopicArchive = async (value: TopicArchive) => {
  validateTopicRelationships(value)
  const json = Buffer.from(JSON.stringify(value))
  if (json.length > MAX_EXPANDED_BYTES) throw new ArchiveError("Archive exceeds the 96 MiB expanded limit")
  const encoded = await promisify(gzip)(json)
  if (encoded.length > MAX_ARCHIVE_BYTES) throw new ArchiveError("Archive exceeds the 64 MiB compressed limit")
  return encoded
}
export const decodeTopicArchive = async (bytes: Uint8Array): Promise<TopicArchive> => {
  try {
    if (bytes.length > MAX_ARCHIVE_BYTES) throw new ArchiveError()
    const expanded = await promisify(gunzip)(bytes, { maxOutputLength: MAX_EXPANDED_BYTES })
    const value = Schema.decodeUnknownSync(topicArchive)(JSON.parse(expanded.toString("utf8"))) as TopicArchive
    validateTopicRelationships(value)
    return value
  } catch {
    throw new ArchiveError()
  }
}
const validateRelationships = (value: ConversationArchive) => {
  const { conversation, branches, messages, runs } = value.snapshot
  if (
    !conversation.title.trim() ||
    conversation.title.length > 200 ||
    branches.length < 1 ||
    branches.length > 128 ||
    messages.length > 10_000 ||
    runs.length > 10_000 ||
    value.attachments.length > 64
  )
    throw new ArchiveError()
  const ids = [
    conversation.id,
    ...branches.map((b) => b.id),
    ...messages.flatMap((m) => [m.message.id, ...m.parts.map((p) => p.id)]),
    ...runs.map((r) => r.id),
    ...value.attachments.map((a) => a.metadata.id),
  ]
  if (ids.some((value) => !isEntityId(value)) || new Set(ids).size !== ids.length) throw new ArchiveError()
  const branchMap = new Map(branches.map((b) => [b.id, b]))
  const messageMap = new Map(messages.map((m) => [m.message.id, m.message]))
  const runMap = new Map(runs.map((r) => [r.id, r]))
  for (const run of runs) {
    const magi = run.checkpoint?.magi
    if (!magi) continue
    const source = runMap.get(magi.sourceRunId)
    if (
      !source ||
      source.id === run.id ||
      source.branchId !== run.branchId ||
      source.promptMessageId !== run.promptMessageId ||
      new Set(magi.reviews.map((review) => `${review.round ?? "legacy"}:${review.persona}`)).size !==
        magi.reviews.length
    )
      throw new ArchiveError()
    const original = messages.find(({ message }) => message.id === source.assistantMessageId)
    try {
      if (!original || (run.status === "completed" && magi.protocol === "issues-v1" && !magi.decision?.audit))
        throw new ArchiveError()
      if (run.status === "completed" && magi.protocol === "approval-v1") {
        const answer = messages.find(({ message }) => message.id === run.assistantMessageId)
        const answerText = answer?.parts.find(({ content }) => content.type === "text")
        if (
          !magi.decision?.answer ||
          answer?.message.role !== "assistant" ||
          answer.message.status !== "complete" ||
          answerText?.content.type !== "text" ||
          answerText.content.text !== magi.decision.answer
        )
          throw new ArchiveError()
      }
      if (
        magi.protocol === "approval-v1" &&
        (magi.approval?.versions[0]?.id !== source.assistantMessageId ||
          (run.status === "completed" && !magi.approval?.result))
      )
        throw new ArchiveError()
      validateMagiRecord(
        magi,
        original.parts.flatMap(({ content }) => (content.type === "text" ? [content.text] : [])).join("\n\n"),
      )
    } catch {
      throw new ArchiveError("Invalid council judgments or answer versions")
    }
  }
  const attachments = new Map(value.attachments.map((a) => [a.metadata.id, a.metadata]))
  for (const branch of branches) {
    if (
      branch.conversationId !== conversation.id ||
      (branch.forkedFromMessageId && !messageMap.has(branch.forkedFromMessageId))
    )
      throw new ArchiveError()
    if (
      branch.kind === "research" &&
      (!branch.parentBranchId ||
        !branch.parentRunId ||
        !branch.parentToolCallId ||
        !branch.description ||
        branch.description.length > 200)
    )
      throw new ArchiveError()
    if (branch.kind !== "research" && (branch.parentRunId || branch.parentToolCallId || branch.description))
      throw new ArchiveError()
    const seen = new Set<string>([branch.id])
    let parent = branch.parentBranchId
    while (parent) {
      if (seen.has(parent) || !branchMap.has(parent)) throw new ArchiveError()
      seen.add(parent)
      parent = branchMap.get(parent)!.parentBranchId
    }
  }
  const researchParents = new Set<string>()
  for (const branch of branches)
    if (branch.kind === "research") {
      const key = `${branch.parentRunId}:${branch.parentToolCallId}`
      if (researchParents.has(key)) throw new ArchiveError()
      researchParents.add(key)
      const parentRun = runs.find((run) => run.id === branch.parentRunId)
      if (!parentRun || parentRun.branchId !== branch.parentBranchId) throw new ArchiveError()
      if (
        !messages.some(
          ({ message, parts }) =>
            message.branchId === branch.parentBranchId &&
            message.role === "assistant" &&
            parts.some(
              ({ content }) =>
                message.runId === branch.parentRunId &&
                content.type === "tool-call" &&
                content.toolCallId === branch.parentToolCallId &&
                content.name === "task",
            ),
        )
      )
        throw new ArchiveError()
    }
  const positions = new Set<string>()
  const toolCalls = new Set<string>()
  const toolResults = new Set<string>()
  for (const { message, parts } of messages) {
    if (!isMessageTiming(message)) throw new ArchiveError("Invalid message timing metadata")
    const position = `${message.branchId}:${message.sequence}`
    if (
      !branchMap.has(message.branchId) ||
      positions.has(position) ||
      (message.runId !== undefined &&
        (message.role === "user" || runMap.get(message.runId)?.branchId !== message.branchId))
    )
      throw new ArchiveError()
    positions.add(position)
    const sequences = new Set<number>()
    for (const p of parts) {
      if (p.messageId !== message.id || sequences.has(p.sequence)) throw new ArchiveError()
      sequences.add(p.sequence)
      if (
        p.content.type === "text" &&
        p.content.suggestions !== undefined &&
        (message.role !== "assistant" || !isSuggestions(p.content.suggestions))
      )
        throw new ArchiveError()
      if ((p.content.type === "tool-call" || p.content.type === "tool-result") && message.runId !== undefined) {
        const key = `${message.runId}:${p.content.toolCallId}`
        const collection = p.content.type === "tool-call" ? toolCalls : toolResults
        if (
          (p.content.type === "tool-call" ? message.role !== "assistant" : message.role !== "tool") ||
          collection.has(key)
        )
          throw new ArchiveError()
        collection.add(key)
      }
      if (p.content.type === "attachment") {
        const metadata = attachments.get(p.content.attachmentId)
        if (!metadata || metadata.name !== p.content.name || metadata.mediaType !== p.content.mediaType)
          throw new ArchiveError()
      }
    }
  }
  if ([...toolResults].some((key) => !toolCalls.has(key))) throw new ArchiveError()
  for (const run of runs) {
    const prompt = messageMap.get(run.promptMessageId)
    const assistant = run.assistantMessageId ? messageMap.get(run.assistantMessageId) : undefined
    if (
      !branchMap.has(run.branchId) ||
      !prompt ||
      prompt.role !== "user" ||
      prompt.branchId !== run.branchId ||
      run.attempt < 1
    )
      throw new ArchiveError()
    if (
      run.assistantMessageId &&
      (assistant?.role !== "assistant" ||
        assistant.branchId !== run.branchId ||
        (assistant.runId !== undefined && assistant.runId !== run.id))
    )
      throw new ArchiveError()
    if (
      run.retryOfRunId &&
      (!runMap.has(run.retryOfRunId) ||
        runMap.get(run.retryOfRunId)!.promptMessageId !== run.promptMessageId ||
        runMap.get(run.retryOfRunId)!.attempt >= run.attempt)
    )
      throw new ArchiveError()
  }
  for (const boundary of value.snapshot.revertBoundaries ?? []) {
    const message = messageMap.get(boundary.messageId)
    if (!message || message.branchId !== boundary.branchId || message.sequence !== boundary.sequence)
      throw new ArchiveError()
  }
  for (const entry of value.revertHistory)
    if (!positions.has(`${entry.branchId}:${entry.sequence}`)) throw new ArchiveError()
  let total = 0
  for (const entry of value.attachments) {
    const metadata = entry.metadata
    if (
      ((metadata.expiresAt || metadata.expiredAt) && !isTemporaryMedia(metadata.mediaType)) ||
      [metadata.expiresAt, metadata.expiredAt].some((at) => at !== undefined && !Number.isFinite(Date.parse(at))) ||
      (metadata.expiredAt && metadata.status === "ready")
    )
      throw new ArchiveError()
    if (
      metadata.conversationId !== conversation.id ||
      metadata.size > (metadata.mediaType.startsWith("video/") ? 48 : 25) * 1024 * 1024 ||
      metadata.name.length > 255 ||
      /[\\/]/u.test(metadata.name) ||
      metadata.name.includes("\0")
    )
      throw new ArchiveError()
    if (metadata.status === "ready") {
      if (entry.base64 === undefined) throw new ArchiveError()
      const bytes = Buffer.from(entry.base64, "base64")
      total += bytes.length
      if (
        bytes.toString("base64") !== entry.base64 ||
        bytes.length !== metadata.size ||
        archiveHash(bytes) !== metadata.sha256 ||
        total > 48 * 1024 * 1024
      )
        throw new ArchiveError()
    } else if (entry.base64 !== undefined) throw new ArchiveError()
  }
}

const validateTopicRelationships = (value: TopicArchive) => {
  if (
    !isEntityId(value.topic.id) ||
    !value.topic.title.trim() ||
    value.topic.title.length > 200 ||
    (value.topic.systemPrompt !== undefined && !isValidSystemPrompt(value.topic.systemPrompt)) ||
    value.conversations.length > MAX_TOPIC_CONVERSATIONS
  )
    throw new ArchiveError()
  const ids: string[] = [value.topic.id]
  let attachmentCount = 0
  let originalBytes = 0
  for (const conversation of value.conversations) {
    validateRelationships(conversation)
    if (conversation.snapshot.conversation.topicId !== value.topic.id) throw new ArchiveError()
    ids.push(
      conversation.snapshot.conversation.id,
      ...conversation.snapshot.branches.map((entry) => entry.id),
      ...conversation.snapshot.messages.flatMap(({ message, parts }) => [message.id, ...parts.map((part) => part.id)]),
      ...conversation.snapshot.runs.map((entry) => entry.id),
      ...conversation.attachments.map((entry) => entry.metadata.id),
    )
    attachmentCount += conversation.attachments.length
    originalBytes += conversation.attachments.reduce(
      (sum, entry) => sum + (entry.metadata.status === "ready" ? entry.metadata.size : 0),
      0,
    )
  }
  if (
    attachmentCount > MAX_TOPIC_ATTACHMENTS ||
    originalBytes > MAX_TOPIC_ORIGINAL_BYTES ||
    new Set(ids).size !== ids.length
  )
    throw new ArchiveError()
}

export const conversationMarkdown = (value: ConversationSnapshot) => {
  const heading = (value: string) => value.replace(/[\r\n]/g, " ")
  return (
    `# ${heading(value.conversation.title)}\n\n` +
    value.messages
      .filter(
        ({ message }) =>
          !message.hidden &&
          !(value.revertBoundaries ?? []).some(
            (b) => b.mode === "staged" && b.branchId === message.branchId && message.sequence >= b.sequence,
          ),
      )
      .map(
        ({ message, parts }) =>
          `## ${message.role}${message.model ? ` (${heading(message.model)})` : ""}\n\n` +
          parts
            .map(({ content }) => {
              if (content.type === "text" || content.type === "reasoning") return content.text
              if (content.type === "attachment") return `Attachment: ${content.name} (${content.attachmentId})`
              if (content.type === "citation") return `Source: ${content.title ?? ""} ${content.url}`
              if (content.type === "error") return `${content.code}: ${content.message}`
              return `${content.type}: ${content.name}\n\n${JSON.stringify(content.type === "tool-call" ? content.input : content.result)}`
            })
            .join("\n\n"),
      )
      .join("\n\n") +
    "\n"
  )
}
