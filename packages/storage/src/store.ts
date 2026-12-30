import type {
  AdmitPromptRequest,
  AdmitPromptResponse,
  ClaimRunResponse,
  CompleteRunRequest,
  CompleteRunResponse,
  ConversationEventRecord,
  ConversationID,
  AttachmentID,
  AttachmentRecord,
  ConversationRecord,
  ConversationListItem,
  ConversationMatch,
  ConversationSnapshot,
  ConversationStreamState,
  CreateConversationRequest,
  CreateConversationResponse,
  RenameConversationRequest,
  FinishRunRequest,
  PauseRunRequest,
  PauseRunResponse,
  RequestPauseRunRequest,
  RequestPauseRunResponse,
  ResumeRunRequest,
  ResumeRunResponse,
  SaveRunCheckpointRequest,
  PersistToolCallsRequest,
  PersistToolCallsResponse,
  RunID,
  RunRecord,
  RetryRunRequest,
  RetryRunResponse,
  RevertRequest,
  RevertResponse,
  SettleToolCallRequest,
  SettleToolCallResponse,
  AdmitResearchChildRequest,
  AdmitResearchChildResponse,
  ConversationTitleJob,
  ConversationTitleGenerationStatus,
  MessageID,
  ChatSettings,
  TopicID,
  TopicRecord,
  CreateTopicRequest,
  UpdateTopicRequest,
  UpdateChatSettingsRequest,
  UpdateConversationRequest,
  SystemPromptSnapshot,
} from "@magi/chat/contracts"

export class ConversationNotFoundError extends Error {
  readonly code = "conversation_not_found"

  constructor(readonly conversationId: ConversationID) {
    super(`Conversation not found: ${conversationId}`)
    this.name = "ConversationNotFoundError"
  }
}

export class BranchNotFoundError extends Error {
  readonly code = "branch_not_found"

  constructor(readonly branchId: string) {
    super(`Branch not found: ${branchId}`)
    this.name = "BranchNotFoundError"
  }
}

export class ActiveRunError extends Error {
  readonly code = "active_run"

  constructor(readonly branchId: string) {
    super(`Branch already has an active run: ${branchId}`)
    this.name = "ActiveRunError"
  }
}

export class IdempotencyConflictError extends Error {
  readonly code = "idempotency_conflict"

  constructor(readonly key: string) {
    super(`Idempotency key was reused with a different prompt: ${key}`)
    this.name = "IdempotencyConflictError"
  }
}

export class RunStateError extends Error {
  readonly code = "invalid_run_state"

  constructor(
    readonly runId: RunID,
    readonly status: RunRecord["status"],
  ) {
    super(`Run ${runId} cannot transition from ${status}`)
    this.name = "RunStateError"
  }
}

export class EntityIdConflictError extends Error {
  readonly code = "entity_id_conflict"

  constructor(readonly id: string) {
    super(`Entity ID is already in use: ${id}`)
    this.name = "EntityIdConflictError"
  }
}

export class RunNotFoundError extends Error {
  readonly code = "run_not_found"

  constructor(readonly runId: RunID) {
    super(`Run not found: ${runId}`)
    this.name = "RunNotFoundError"
  }
}

export class TopicNotFoundError extends Error {
  readonly code = "topic_not_found"
  constructor(readonly topicId: TopicID) {
    super(`Topic not found: ${topicId}`)
    this.name = "TopicNotFoundError"
  }
}

export class TopicNotEmptyError extends Error {
  readonly code = "topic_not_empty"
  constructor(readonly topicId: TopicID) {
    super(`Topic is not empty: ${topicId}`)
    this.name = "TopicNotEmptyError"
  }
}

export class MessageNotFoundError extends Error {
  readonly code = "message_not_found"

  constructor(readonly messageId: string) {
    super(`Message not found: ${messageId}`)
    this.name = "MessageNotFoundError"
  }
}

export class ToolCallStateError extends Error {
  readonly code = "tool_call_state"

  constructor(
    readonly toolCallId: string,
    message: string,
  ) {
    super(message)
    this.name = "ToolCallStateError"
  }
}

export class AttachmentError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "AttachmentError"
  }
}

export class StorageQuotaError extends Error {
  readonly code = "storage_quota_exceeded"

  constructor(message: string) {
    super(message)
    this.name = "StorageQuotaError"
  }
}

export interface AttachmentInput {
  readonly conversationId?: ConversationID
  readonly name: string
  readonly bytes: Uint8Array
  readonly signal?: AbortSignal
}

export interface AttachmentMaterial {
  readonly metadata: AttachmentRecord
  readonly chunks: ReadonlyArray<{ readonly text: string; readonly page?: number }>
  readonly bytes?: Uint8Array
}

export interface PendingRun {
  readonly conversationId: ConversationID
  readonly run: RunRecord
}

export type StorageResult<T> = T | Promise<T>

export interface TranscriptPage {
  readonly before?: number
  readonly latestOnly?: boolean
  readonly target?: string
}

export interface ConversationStore {
  exportConversation(id: ConversationID, format: "archive" | "json" | "markdown"): StorageResult<Uint8Array>
  restoreConversation(bytes: Uint8Array): StorageResult<ConversationSnapshot>
  exportTopic(id: TopicID): StorageResult<Uint8Array>
  restoreTopic(
    bytes: Uint8Array,
  ): StorageResult<{ readonly topic: TopicRecord; readonly conversations: ReadonlyArray<ConversationSnapshot> }>
  createConversation(input: CreateConversationRequest): StorageResult<CreateConversationResponse>
  listConversations(): StorageResult<ReadonlyArray<ConversationListItem>>
  searchConversations(query: string, exclude: ConversationID): StorageResult<readonly ConversationMatch[]>
  getConversation(id: ConversationID): StorageResult<ConversationSnapshot | undefined>
  getConversationForRun(id: RunID): StorageResult<ConversationSnapshot | undefined>
  hasConversation(id: ConversationID): StorageResult<boolean>
  getConversationStreamState(
    id: ConversationID,
    page?: TranscriptPage,
  ): StorageResult<ConversationStreamState | undefined>
  renameConversation(id: ConversationID, input: RenameConversationRequest): StorageResult<ConversationRecord>
  updateConversationMetadata(id: ConversationID, input: UpdateConversationRequest): StorageResult<ConversationRecord>
  deleteConversation(id: ConversationID): StorageResult<void>
  createTopic(input: CreateTopicRequest): StorageResult<TopicRecord>
  listTopics(): StorageResult<ReadonlyArray<TopicRecord>>
  getTopic(id: TopicID): StorageResult<TopicRecord | undefined>
  updateTopic(id: TopicID, input: UpdateTopicRequest): StorageResult<TopicRecord>
  deleteTopic(id: TopicID): StorageResult<void>
  getChatSettings(): StorageResult<ChatSettings>
  updateChatSettings(input: UpdateChatSettingsRequest): StorageResult<ChatSettings>
  getRun(id: RunID): StorageResult<RunRecord | undefined>
  getRunSystemPrompt(id: RunID): StorageResult<SystemPromptSnapshot | undefined>
  requestPauseRun(input: RequestPauseRunRequest): StorageResult<RequestPauseRunResponse>
  pauseRun(runId: RunID, input: PauseRunRequest): StorageResult<PauseRunResponse>
  resumeRun(principal: string, input: ResumeRunRequest): StorageResult<ResumeRunResponse>
  saveRunCheckpoint(runId: RunID, input: SaveRunCheckpointRequest): StorageResult<RunRecord>
  listPendingRuns(): StorageResult<ReadonlyArray<PendingRun>>
  admitPrompt(principal: string, input: AdmitPromptRequest): StorageResult<AdmitPromptResponse>
  listTitleJobs(): StorageResult<ReadonlyArray<ConversationTitleJob>>
  recoverTitleJobs(staleBefore: string): StorageResult<void>
  claimTitleJob(conversationId: ConversationID): StorageResult<ConversationTitleJob | undefined>
  completeTitleJob(input: {
    readonly conversationId: ConversationID
    readonly promptMessageId: MessageID
    readonly runId: RunID
    readonly title: string
    readonly status: Exclude<ConversationTitleGenerationStatus, "none" | "pending" | "running">
  }): StorageResult<ConversationRecord | undefined>
  // The parent run/tool pair identifies one immutable admission. Exact retries replay
  // its original event even after settlement; new admissions require a running task.
  admitResearchChild(input: AdmitResearchChildRequest): StorageResult<AdmitResearchChildResponse>
  uploadAttachment(input: AttachmentInput): StorageResult<AttachmentRecord>
  getAttachment(id: AttachmentID): StorageResult<AttachmentRecord | undefined>
  getAttachmentMaterial(
    id: AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): StorageResult<AttachmentMaterial>
  deleteAttachment(id: AttachmentID): StorageResult<void>
  retryRun(principal: string, input: RetryRunRequest): StorageResult<RetryRunResponse>
  undo(input: RevertRequest): StorageResult<RevertResponse>
  redo(input: RevertRequest): StorageResult<RevertResponse>
  revert(input: RevertRequest): StorageResult<RevertResponse>
  claimRun(id: RunID): StorageResult<ClaimRunResponse>
  completeRun(id: RunID, input: CompleteRunRequest): StorageResult<CompleteRunResponse>
  persistToolCalls(id: RunID, input: PersistToolCallsRequest): StorageResult<PersistToolCallsResponse>
  settleToolCall(
    id: RunID,
    input: SettleToolCallRequest,
    write?: import("@magi/chat").MemoryWrite,
  ): StorageResult<SettleToolCallResponse>
  finishRun(id: RunID, input: FinishRunRequest): StorageResult<RunRecord>
  interruptRunningRuns(): StorageResult<ReadonlyArray<RunRecord>>
  listConversationEvents(
    conversationId: ConversationID,
    afterCursor?: number,
  ): StorageResult<ReadonlyArray<ConversationEventRecord>>
  subscribeConversationEvents(listener: (event: ConversationEventRecord) => void): () => void
  shutdown(): StorageResult<void>
  close(): void
}
