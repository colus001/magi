import { DatabaseSync } from "node:sqlite"
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"
import { readdirSync, unlinkSync } from "node:fs"
import { access, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import {
  builtInSystemPrompt,
  createMagiCheckpoint,
  magiRetryModelMatches,
  resumedCheckpoint,
  emptyMemory,
  editMemory,
  type MemoryWrite,
  type PreferenceMemory,
} from "@magi/chat"
import { extractAttachment } from "./attachment-extraction.js"
import { conversationMatch } from "./conversation-search.js"
import { attachmentPolicy } from "./attachment-policy.js"
import { MediaFileLocks, mediaExpiry, mediaProcessId, type MediaCleanupResult } from "./media-lifecycle.js"
import { acquireLocalOwnership } from "./local-ownership.js"
import {
  ArchiveError,
  archiveHash,
  decodeArchive,
  decodeTopicArchive,
  encodeArchive,
  encodeTopicArchive,
  conversationMarkdown,
  type ConversationArchive,
} from "./archive.js"
import {
  assertAdmitPromptRequest,
  conversationSearchLimit,
  isConversationSearchInput,
  assertCompleteRunRequest,
  assertCreateConversationRequest,
  assertCreateTopicRequest,
  assertUpdateTopicRequest,
  assertUpdateChatSettingsRequest,
  assertUpdateConversationRequest,
  assertRenameConversationRequest,
  assertFinishRunRequest,
  assertPauseRunRequest,
  assertResumeRunRequest,
  assertRequestPauseRunRequest,
  assertSaveRunCheckpointRequest,
  isPersistToolCallsRequest,
  toolCheckpointParts,
  isSettleToolCallRequest,
  assertRetryRunRequest,
  assertRevertRequest,
  createEntityId,
  isEntityId,
  isValidSystemPrompt,
  attachmentByteLimit,
  expiredAttachment,
  attachmentExpired,
  runAttachmentIds,
  providerIds,
  type AdmitPromptRequest,
  type AdmitPromptResponse,
  type BranchID,
  type BranchRecord,
  type ClaimRunResponse,
  type CompleteRunRequest,
  type CompleteRunResponse,
  type ConversationEventRecord,
  type ConversationID,
  type AttachmentID,
  type AttachmentRecord,
  type ConversationRecord,
  type ConversationListItem,
  type ConversationSnapshot,
  type ConversationStreamState,
  type CreateConversationRequest,
  type CreateConversationResponse,
  type RenameConversationRequest,
  type EntityID,
  type EventID,
  type ExecutableProviderID,
  type FinishRunRequest,
  type PauseRunRequest,
  type PauseRunResponse,
  type RequestPauseRunResponse,
  type ResumeRunRequest,
  type ResumeRunResponse,
  type RequestPauseRunRequest,
  type SaveRunCheckpointRequest,
  type JsonValue,
  type MessageID,
  type MessageRecord,
  type MessageWithParts,
  type ModelSelection,
  type PartContent,
  type PartID,
  type PartRecord,
  type RunID,
  type RunRecord,
  type RetryRunRequest,
  type RetryRunResponse,
  type RevertBoundary,
  type RevertRequest,
  type RevertResponse,
  type TokenUsage,
  type PersistToolCallsRequest,
  type SettleToolCallRequest,
  type AdmitResearchChildRequest,
  type AdmitResearchChildResponse,
  type ConversationTitleJob,
  type ConversationTitleGenerationStatus,
  type TopicID,
  type TopicRecord,
  type ChatSettings,
  type SystemPromptSnapshot,
  type CreateTopicRequest,
  type UpdateTopicRequest,
  type UpdateChatSettingsRequest,
  type UpdateConversationRequest,
} from "@magi/chat/contracts"
import { fingerprint } from "./fingerprint.js"
import {
  ActiveRunError,
  BranchNotFoundError,
  ConversationNotFoundError,
  EntityIdConflictError,
  IdempotencyConflictError,
  MessageNotFoundError,
  RunNotFoundError,
  RunStateError,
  ToolCallStateError,
  AttachmentError,
  TopicNotFoundError,
  TopicNotEmptyError,
  type AttachmentInput,
  type AttachmentMaterial,
  type ConversationStore,
  type TranscriptPage,
} from "./store.js"

type SqlValue = null | number | bigint | string | Uint8Array
type SqlRow = Record<string, SqlValue>

export interface SqliteConversationStoreOptions {
  readonly now?: () => Date
  readonly createId?: () => EntityID
  readonly attachmentDirectory?: string
  readonly maxVideoBytes?: number
  readonly mediaRetentionSeconds?: number
}

export const SQLITE_SCHEMA_VERSION = 25

export class SqliteConversationStore implements ConversationStore {
  readonly attachmentPolicy
  readonly #database: DatabaseSync
  readonly #now: () => Date
  readonly #createId: () => EntityID
  readonly #attachmentDirectory: string
  readonly #eventListeners = new Set<(event: ConversationEventRecord) => void>()
  readonly #transactionContext = new AsyncLocalStorage<boolean>()
  #transactionEvents: Array<ConversationEventRecord> | undefined
  readonly #releaseOwnership: () => void
  readonly #uploads = new Set<Promise<AttachmentRecord>>()
  readonly #archives = new Set<Promise<unknown>>()
  readonly #reads = new Set<Promise<AttachmentMaterial>>()
  readonly #shutdown = new AbortController()
  readonly #mediaLocks = new MediaFileLocks()
  #cleaning?: Promise<MediaCleanupResult>
  #closed = false

  constructor(path: string, options: SqliteConversationStoreOptions = {}) {
    this.attachmentPolicy = attachmentPolicy(options.maxVideoBytes, options.mediaRetentionSeconds)
    this.#now = options.now ?? (() => new Date())
    this.#createId = options.createId ?? createEntityId
    this.#attachmentDirectory = options.attachmentDirectory ?? join(dirname(path), "attachments")
    this.#releaseOwnership =
      path === ":memory:" ? () => {} : acquireLocalOwnership([dirname(path), this.#attachmentDirectory])
    let database: DatabaseSync | undefined
    try {
      database = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 5_000 })
      this.#database = database
      for (let migration = 0; migration <= SQLITE_SCHEMA_VERSION; migration++) {
        this.#migrate()
        if (this.#database.prepare("PRAGMA user_version").get()?.user_version === SQLITE_SCHEMA_VERSION) break
      }
      if (this.#database.prepare("PRAGMA user_version").get()?.user_version !== SQLITE_SCHEMA_VERSION)
        throw new Error("SQLite migration did not reach the current schema; attachment cleanup was not started")
      this.#database.exec(`
        CREATE INDEX IF NOT EXISTS conversation_branches ON branches(conversation_id,kind);
        CREATE INDEX IF NOT EXISTS visible_prompts ON messages(branch_id,sequence) WHERE role='user' AND hidden=0;
        CREATE INDEX IF NOT EXISTS prompt_runs ON runs(prompt_message_id);
        CREATE INDEX IF NOT EXISTS run_messages ON messages(run_id);
        CREATE INDEX IF NOT EXISTS branch_recent_runs ON runs(branch_id,(status IN ('pending','running')) DESC,created_at DESC,attempt DESC,id DESC);
        CREATE INDEX IF NOT EXISTS conversation_cursor ON conversation_events(conversation_id,cursor);
      `)
      this.#database
        .prepare(
          "UPDATE attachments SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ',created_at,?) WHERE expires_at IS NULL AND (media_type LIKE 'image/%' OR media_type LIKE 'video/%')",
        )
        .run(`+${this.attachmentPolicy.mediaRetentionSeconds} seconds`)
      this.#database.prepare("DELETE FROM media_run_pins WHERE process_id<>?").run(mediaProcessId)
      this.#collectAttachmentOrphans()
    } catch (error) {
      database?.close()
      this.#releaseOwnership()
      throw error
    }
  }

  createConversation(input: CreateConversationRequest): CreateConversationResponse {
    assertCreateConversationRequest(input)
    const createdAt = this.#now().toISOString()
    const conversation: ConversationRecord = {
      id: this.#createId() as ConversationID,
      title: input.title?.trim() || "New conversation",
      ...(input.topicId ? { topicId: input.topicId } : {}),
      syncMode: "local",
      createdAt,
      updatedAt: createdAt,
    }
    const branch: BranchRecord = {
      id: this.#createId() as BranchID,
      conversationId: conversation.id,
      createdAt,
    }

    return this.#transaction(() => {
      this.#reserveEntityId(conversation.id, "conversation")
      this.#reserveEntityId(branch.id, "branch")
      if (input.topicId && !this.#database.prepare("SELECT id FROM topics WHERE id = ?").get(input.topicId))
        throw new TopicNotFoundError(input.topicId)
      this.#database
        .prepare(
          `INSERT INTO conversations (id, title, topic_id, sync_mode, created_at, updated_at, title_source, title_generation_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'none')`,
        )
        .run(
          conversation.id,
          conversation.title,
          conversation.topicId ?? null,
          conversation.syncMode,
          conversation.createdAt,
          conversation.updatedAt,
          input.title?.trim() ? "manual" : "automatic",
        )
      this.#database
        .prepare(
          `INSERT INTO branches (id, conversation_id, parent_branch_id, forked_from_message_id, created_at)
           VALUES (?, ?, NULL, NULL, ?)`,
        )
        .run(branch.id, branch.conversationId, branch.createdAt)
      this.#insertEvent(
        conversation.id,
        "conversation-created",
        { conversationId: conversation.id, branchId: branch.id },
        createdAt,
      )
      return { conversation, branch }
    })
  }

  #archiveOperation<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#shutdown.signal.aborted || this.#archives.size || this.#uploads.size || this.#cleaning)
      return Promise.reject(new ArchiveError("Another archive operation is active or Magi is closing"))
    const task = operation()
    this.#archives.add(task)
    void task.finally(() => this.#archives.delete(task)).catch(() => {})
    return task
  }

  exportConversation(id: ConversationID, format: "archive" | "json" | "markdown"): Promise<Uint8Array> {
    return this.#archiveOperation(async () => {
      const snapshot = this.getConversation(id)
      if (!snapshot) throw new ConversationNotFoundError(id)
      const { topic: _topic, ...detachedSnapshot } = snapshot
      const clean: ConversationSnapshot = {
        ...detachedSnapshot,
        conversation: {
          ...snapshot.conversation,
          topicId: undefined,
        },
        runs: snapshot.runs.map((run) =>
          run.status === "paused"
            ? {
                ...run,
                status: "interrupted",
                pauseRequested: false,
                pauseReason: undefined,
                resumeKind: undefined,
                errorCode: "archive_paused",
                errorMessage: "Paused execution is not portable",
                completedAt: this.#now().toISOString(),
                checkpoint: run.checkpoint?.magi ? run.checkpoint : undefined,
              }
            : { ...run, checkpoint: run.checkpoint?.magi ? run.checkpoint : undefined },
        ),
        messages: snapshot.messages.map(({ message, parts }) => {
          const { providerMetadata: _opaque, ...visible } = message
          return { message: visible, parts }
        }),
      }
      if (format === "markdown") return Buffer.from(conversationMarkdown(clean))
      if (format === "json") return Buffer.from(JSON.stringify(clean, null, 2))
      const metadata = this.#database
        .prepare("SELECT * FROM attachments WHERE conversation_id = ? ORDER BY created_at, id")
        .all(id)
        .map((row) => expiredAttachment(mapAttachment(row), this.#now().getTime()))
      if (
        metadata.length > 64 ||
        metadata.filter((a) => a.status === "ready").reduce((sum, a) => sum + a.size, 0) > 48 * 1024 * 1024
      )
        throw new ArchiveError("Portable archives support at most 64 attachments and 48 MiB of original files")
      const revertHistory = this.#database
        .prepare(
          "SELECT branch_id, sequence FROM branch_revert_history WHERE branch_id IN (SELECT id FROM branches WHERE conversation_id = ?) ORDER BY id",
        )
        .all(id)
        .map((row) => ({ branchId: requiredString(row, "branch_id"), sequence: requiredNumber(row, "sequence") }))
      const attachments: Array<ConversationArchive["attachments"][number]> = []
      for (const record of metadata) {
        this.#shutdown.signal.throwIfAborted()
        const bytes =
          record.status === "ready" ? await readFile(join(this.#attachmentDirectory, record.sha256)) : undefined
        if (bytes && (bytes.length !== record.size || archiveHash(bytes) !== record.sha256))
          throw new ArchiveError("Attachment file is missing or damaged")
        attachments.push({ metadata: record, ...(bytes ? { base64: bytes.toString("base64") } : {}) })
      }
      return encodeArchive({ format: "magi-conversation", version: 1, snapshot: clean, attachments, revertHistory })
    })
  }

  restoreConversation(bytes: Uint8Array): Promise<ConversationSnapshot> {
    return this.#archiveOperation(async () => {
      const fingerprint = archiveHash(bytes)
      const value = await decodeArchive(bytes)
      const existing = this.#database
        .prepare("SELECT conversation_id FROM archive_imports WHERE fingerprint = ?")
        .get(fingerprint)
      if (existing) {
        const snapshot = this.getConversation(requiredEntityId<ConversationID>(existing, "conversation_id"))
        if (!snapshot)
          throw new ArchiveError("This archive was previously restored and deleted; it cannot resurrect deleted data")
        return snapshot
      }
      const { conversation, branches, messages, runs } = value.snapshot
      // Validate collisions before any blob is published; the transaction repeats
      // all reservations after asynchronous extraction to close publication races.
      const ids = [
        conversation.id,
        ...branches.map((b) => b.id),
        ...messages.flatMap((m) => [m.message.id, ...m.parts.map((p) => p.id)]),
        ...runs.map((r) => r.id),
        ...value.attachments.map((a) => a.metadata.id),
      ]
      for (const id of ids)
        if (this.#database.prepare("SELECT id FROM entity_ids WHERE id = ?").get(id))
          throw new EntityIdConflictError(id)
      const materials = new Map<AttachmentID, Awaited<ReturnType<typeof extractAttachment>>>()
      let extractedBytes = 0
      const deadline = AbortSignal.any([this.#shutdown.signal, AbortSignal.timeout(120_000)])
      for (const attachment of value.attachments) {
        deadline.throwIfAborted()
        if (attachment.metadata.status !== "ready") continue
        const original = Buffer.from(attachment.base64!, "base64")
        const extracted = await extractAttachment(
          original,
          attachment.metadata.name,
          deadline,
          30_000,
          this.attachmentPolicy.maxVideoBytes,
        )
        extractedBytes += extracted.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0)
        if (extractedBytes > 32 * 1024 * 1024)
          throw new ArchiveError("Restored extracted text exceeds the 32 MiB aggregate limit")
        if (extracted.mediaType !== attachment.metadata.mediaType)
          throw new ArchiveError("Attachment content does not match its declared type")
        materials.set(attachment.metadata.id, extracted)
      }
      for (const attachment of value.attachments) {
        deadline.throwIfAborted()
        if (attachment.metadata.status !== "ready") continue
        const blob = join(this.#attachmentDirectory, attachment.metadata.sha256)
        const temporary = `${blob}.tmp-${this.#createId()}`
        await mkdir(this.#attachmentDirectory, { recursive: true, mode: 0o700 })
        await writeFile(temporary, Buffer.from(attachment.base64!, "base64"), { mode: 0o600 })
        await rename(temporary, blob)
      }
      return this.#transaction(() => {
        deadline.throwIfAborted()
        this.#database.exec("PRAGMA defer_foreign_keys = ON")
        this.#reserveEntityId(conversation.id, "conversation")
        this.#database
          .prepare("INSERT INTO conversations(id,title,sync_mode,created_at,updated_at) VALUES (?,?,'local',?,?)")
          .run(conversation.id, conversation.title, conversation.createdAt, conversation.updatedAt)
        for (const branch of branches) {
          this.#reserveEntityId(branch.id, "branch")
          this.#database
            .prepare(
              "INSERT INTO branches(id,conversation_id,parent_branch_id,parent_run_id,parent_tool_call_id,kind,description,forked_from_message_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
            )
            .run(
              branch.id,
              conversation.id,
              branch.parentBranchId ?? null,
              branch.parentRunId ?? null,
              branch.parentToolCallId ?? null,
              branch.kind ?? "conversation",
              branch.description ?? null,
              branch.forkedFromMessageId ?? null,
              branch.createdAt,
            )
        }
        for (const { message, parts } of messages) {
          this.#reserveEntityId(message.id, "message")
          this.#database
            .prepare(
              "INSERT INTO messages(id,branch_id,run_id,sequence,role,status,provider,model,finish_reason,usage_json,hidden,created_at,completed_at,sent_at,time_zone) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            )
            .run(
              message.id,
              message.branchId,
              message.runId ?? null,
              message.sequence,
              message.role,
              message.status === "in-progress" ? "interrupted" : message.status,
              message.provider ?? null,
              message.model ?? null,
              message.finishReason ?? null,
              message.usage ? JSON.stringify(message.usage) : null,
              message.hidden ? 1 : 0,
              message.createdAt,
              message.completedAt ?? null,
              message.sentAt ?? null,
              message.timeZone ?? null,
            )
          for (const part of parts) {
            this.#reserveEntityId(part.id, "part")
            this.#database
              .prepare("INSERT INTO parts(id,message_id,sequence,type,content_json,created_at) VALUES (?,?,?,?,?,?)")
              .run(part.id, message.id, part.sequence, part.content.type, JSON.stringify(part.content), part.createdAt)
          }
        }
        for (const run of runs) {
          this.#reserveEntityId(run.id, "run")
          const interrupted = run.status === "pending" || run.status === "running" || run.status === "paused"
          const archivedRun =
            run.status === "paused"
              ? {
                  ...run,
                  status: "interrupted" as const,
                  pauseRequested: false,
                  pauseReason: undefined,
                  resumeKind: undefined,
                  checkpoint: run.checkpoint?.magi ? run.checkpoint : undefined,
                  errorCode: "archive_paused",
                  errorMessage: "Paused execution is not portable",
                }
              : run
          this.#database
            .prepare(
              "INSERT INTO runs(id,branch_id,prompt_message_id,assistant_message_id,status,provider,model,variant,attempt,retry_of_run_id,protocol,error_code,error_message,created_at,started_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            )
            .run(
              run.id,
              run.branchId,
              run.promptMessageId,
              archivedRun.assistantMessageId ?? null,
              interrupted ? "interrupted" : archivedRun.status,
              run.model.provider,
              run.model.model,
              run.variant ?? null,
              run.attempt,
              run.retryOfRunId ?? null,
              run.model.protocol ?? null,
              interrupted ? "archive_restored" : (archivedRun.errorCode ?? null),
              interrupted ? "Restored execution is never resumed automatically" : (archivedRun.errorMessage ?? null),
              archivedRun.createdAt,
              archivedRun.startedAt ?? null,
              interrupted ? this.#now().toISOString() : (run.completedAt ?? null),
            )
          if (run.checkpoint?.magi)
            this.#database
              .prepare("UPDATE runs SET checkpoint_json=? WHERE id=?")
              .run(JSON.stringify(run.checkpoint), run.id)
        }
        for (const { metadata } of value.attachments) {
          this.#reserveEntityId(metadata.id, "attachment")
          const material = materials.get(metadata.id)
          this.#database
            .prepare(
              "INSERT INTO attachments(id,conversation_id,name,media_type,size,sha256,status,width,height,page_count,storage_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            )
            .run(
              metadata.id,
              conversation.id,
              metadata.name,
              metadata.mediaType,
              metadata.size,
              metadata.sha256,
              metadata.status,
              material?.width ?? null,
              material?.height ?? null,
              material?.pageCount ?? null,
              metadata.sha256,
              metadata.createdAt,
            )
          material?.chunks.forEach((chunk, index) =>
            this.#database
              .prepare("INSERT INTO attachment_chunks(attachment_id,sequence,page,text) VALUES (?,?,?,?)")
              .run(metadata.id, index, chunk.page ?? null, chunk.text),
          )
          this.#database
            .prepare("UPDATE attachments SET expires_at=?,expired_at=?,purged_at=? WHERE id=?")
            .run(
              metadata.status === "ready"
                ? (mediaExpiry(this.attachmentPolicy, metadata.mediaType, this.#now().toISOString()) ?? null)
                : (metadata.expiresAt ?? null),
              metadata.expiredAt ?? null,
              metadata.status === "ready" ? null : this.#now().toISOString(),
              metadata.id,
            )
        }
        for (const boundary of value.snapshot.revertBoundaries ?? [])
          this.#database
            .prepare(
              "INSERT INTO branch_revert_state(branch_id,staged_boundary_sequence,committed_boundary_sequence) VALUES (?,?,?)",
            )
            .run(
              boundary.branchId,
              boundary.mode === "staged" ? boundary.sequence : null,
              boundary.mode === "committed" ? boundary.sequence : null,
            )
        for (const history of value.revertHistory)
          this.#database
            .prepare("INSERT INTO branch_revert_history(branch_id,sequence) VALUES (?,?)")
            .run(history.branchId, history.sequence)
        this.#database
          .prepare("INSERT INTO archive_imports(fingerprint,conversation_id) VALUES (?,?)")
          .run(fingerprint, conversation.id)
        this.#insertEvent(conversation.id, "conversation-created", { restored: true }, this.#now().toISOString())
        return this.#getConversation(conversation.id)!
      })
    })
  }

  exportTopic(id: TopicID): Promise<Uint8Array> {
    return (async () => {
      const topic = this.getTopic(id)
      if (!topic) throw new TopicNotFoundError(id)
      const conversations = this.#database
        .prepare("SELECT id FROM conversations WHERE topic_id=? AND deleted_at IS NULL ORDER BY created_at,id")
        .all(id)
      const archives: ConversationArchive[] = []
      for (const row of conversations) {
        const conversationId = requiredEntityId<ConversationID>(row, "id")
        const bytes = await this.exportConversation(conversationId, "archive")
        const archive = await decodeArchive(bytes)
        archives.push({
          ...archive,
          snapshot: { ...archive.snapshot, conversation: { ...archive.snapshot.conversation, topicId: id as TopicID } },
        })
      }
      return encodeTopicArchive({ format: "magi-topic", version: 1, topic, conversations: archives })
    })()
  }

  restoreTopic(
    bytes: Uint8Array,
  ): Promise<{ readonly topic: TopicRecord; readonly conversations: ReadonlyArray<ConversationSnapshot> }> {
    return (async () => {
      const value = await decodeTopicArchive(bytes)
      const fingerprint = archiveHash(bytes)
      const existing = this.#database
        .prepare("SELECT topic_id,conversation_ids_json FROM topic_archive_imports WHERE fingerprint=?")
        .get(fingerprint)
      if (existing) {
        const topic = this.getTopic(requiredEntityId<TopicID>(existing, "topic_id"))
        if (!topic)
          throw new ArchiveError("This archive was previously restored and deleted; it cannot resurrect deleted data")
        const manifest = JSON.parse(requiredString(existing, "conversation_ids_json")) as string[]
        const conversations = manifest.map((id) => {
          const row = this.#database.prepare("SELECT deleted_at FROM conversations WHERE id=?").get(id)
          if (!row || row.deleted_at)
            throw new ArchiveError("This archive was previously restored and deleted; it cannot resurrect deleted data")
          return this.getConversation(id as ConversationID)!
        })
        return { topic, conversations }
      }
      const ids = [
        value.topic.id,
        ...value.conversations.flatMap((entry) => [
          entry.snapshot.conversation.id,
          ...entry.snapshot.branches.map((branch) => branch.id),
          ...entry.snapshot.messages.flatMap(({ message, parts }) => [message.id, ...parts.map((part) => part.id)]),
          ...entry.snapshot.runs.map((run) => run.id),
          ...entry.attachments.map(({ metadata }) => metadata.id),
        ]),
      ]
      for (const entityId of ids)
        if (this.#database.prepare("SELECT id FROM entity_ids WHERE id=?").get(entityId))
          throw new EntityIdConflictError(entityId)
      return this.#transactionAsync(async () => {
        this.#reserveEntityId(value.topic.id as EntityID, "topic")
        this.#database
          .prepare("INSERT INTO topics(id,title,system_prompt,created_at,updated_at) VALUES (?,?,?,?,?)")
          .run(
            value.topic.id,
            value.topic.title,
            value.topic.systemPrompt ?? null,
            value.topic.createdAt,
            value.topic.updatedAt,
          )
        const conversations: ConversationSnapshot[] = []
        for (const entry of value.conversations) {
          const restored = await this.restoreConversation(
            await encodeArchive({
              ...entry,
              snapshot: { ...entry.snapshot, conversation: { ...entry.snapshot.conversation, topicId: undefined } },
            }),
          )
          this.updateConversationMetadata(restored.conversation.id, { topicId: value.topic.id as TopicID })
          conversations.push(this.getConversation(restored.conversation.id)!)
        }
        this.#database
          .prepare("INSERT INTO topic_archive_imports(fingerprint,topic_id,conversation_ids_json) VALUES (?,?,?)")
          .run(fingerprint, value.topic.id, JSON.stringify(conversations.map(({ conversation }) => conversation.id)))
        return { topic: this.getTopic(value.topic.id as TopicID)!, conversations }
      })
    })()
  }

  searchConversations(query: string, exclude: ConversationID) {
    if (!isConversationSearchInput({ query })) throw new TypeError("Invalid conversation search")
    const term = query.trim()
    const rows = this.#database
      .prepare(
        `
      SELECT c.id, c.title, c.updated_at, (
        SELECT json_extract(p.content_json, '$.text')
        FROM branches b JOIN messages m ON m.branch_id=b.id JOIN parts p ON p.message_id=m.id
        LEFT JOIN branch_revert_state s ON s.branch_id=b.id
        LEFT JOIN runs r ON r.id=m.run_id
        WHERE b.conversation_id=c.id AND b.kind='conversation'
          AND m.hidden=0 AND m.status='complete' AND m.role IN ('user','assistant')
          AND (s.staged_boundary_sequence IS NULL OR m.sequence<s.staged_boundary_sequence)
          AND p.type='text' AND (p.sequence=0 OR json_extract(r.checkpoint_json,'$.magi') IS NULL)
          AND instr(lower(json_extract(p.content_json,'$.text')),lower($term))>0
        ORDER BY m.sequence DESC, p.sequence LIMIT 1
      ) AS body
      FROM conversations c WHERE c.deleted_at IS NULL AND c.id<>$exclude
        AND (instr(lower(c.title),lower($term))>0 OR body IS NOT NULL)
      ORDER BY c.updated_at DESC,c.id DESC LIMIT $limit
    `,
      )
      .all({ term, exclude, limit: conversationSearchLimit })
    return rows.map((row) =>
      conversationMatch(
        requiredEntityId<ConversationID>(row, "id"),
        requiredString(row, "title"),
        requiredString(row, "updated_at"),
        optionalString(row, "body"),
        term,
      ),
    )
  }

  listConversations(): ReadonlyArray<ConversationListItem> {
    const conversations = this.#database
      .prepare("SELECT * FROM conversations WHERE deleted_at IS NULL ORDER BY updated_at DESC, id DESC")
      .all()
      .map(mapConversation)
    const runs = this.#database
      .prepare(
        `SELECT latest.*, branches.conversation_id FROM branches JOIN runs latest ON latest.id=(
          SELECT runs.id FROM runs WHERE runs.branch_id=branches.id
          AND EXISTS (
            SELECT 1 FROM messages prompt
            LEFT JOIN branch_revert_state revert_state ON revert_state.branch_id = prompt.branch_id
            WHERE prompt.id = runs.prompt_message_id AND prompt.hidden = 0
              AND (revert_state.staged_boundary_sequence IS NULL OR prompt.sequence < revert_state.staged_boundary_sequence)
          )
          AND NOT EXISTS (
            SELECT 1 FROM runs newer
            WHERE newer.prompt_message_id=runs.prompt_message_id AND newer.branch_id=runs.branch_id
            AND (newer.attempt,newer.created_at,newer.id)>(runs.attempt,runs.created_at,runs.id)
          )
          ORDER BY runs.status IN ('pending','running') DESC,runs.created_at DESC,runs.attempt DESC,runs.id DESC LIMIT 1)
       WHERE branches.conversation_id IN (SELECT id FROM conversations WHERE deleted_at IS NULL)
          AND branches.kind = 'conversation' AND latest.status IN ('pending','running','paused')`,
      )
      .all()
    const latest = new Map<string, RunRecord>()
    for (const row of runs) {
      const conversationId = requiredString(row, "conversation_id")
      const run = mapRun(row)
      const prior = latest.get(conversationId)
      if (!prior || runRank(run) > runRank(prior)) latest.set(conversationId, run)
    }
    return conversations.map((conversation) => {
      const run = latest.get(conversation.id)
      return run && (run.status === "pending" || run.status === "running" || run.status === "paused")
        ? { ...conversation, execution: executionStatus(run) }
        : conversation
    })
  }

  createTopic(input: CreateTopicRequest): TopicRecord {
    assertCreateTopicRequest(input)
    const now = this.#now().toISOString()
    const systemPrompt = input.systemPrompt?.trim()
    const topic: TopicRecord = {
      id: this.#createId() as TopicID,
      title: input.title.trim(),
      ...(systemPrompt ? { systemPrompt } : {}),
      createdAt: now,
      updatedAt: now,
    }
    return this.#transaction(() => {
      this.#reserveEntityId(topic.id, "topic")
      this.#database
        .prepare("INSERT INTO topics (id,title,system_prompt,created_at,updated_at) VALUES (?,?,?,?,?)")
        .run(topic.id, topic.title, topic.systemPrompt ?? null, now, now)
      return topic
    })
  }

  listTopics(): ReadonlyArray<TopicRecord> {
    return this.#database.prepare("SELECT * FROM topics ORDER BY updated_at DESC,id DESC").all().map(mapTopic)
  }

  getTopic(id: TopicID): TopicRecord | undefined {
    if (!isEntityId(id)) throw new TypeError("Invalid topic ID")
    const row = this.#database.prepare("SELECT * FROM topics WHERE id = ?").get(id)
    return row ? mapTopic(row) : undefined
  }

  updateTopic(id: TopicID, input: UpdateTopicRequest): TopicRecord {
    if (!isEntityId(id)) throw new TypeError("Invalid topic ID")
    assertUpdateTopicRequest(input)
    return this.#transaction(() => {
      const current = this.#database.prepare("SELECT * FROM topics WHERE id = ?").get(id)
      if (!current) throw new TopicNotFoundError(id)
      const updatedAt = this.#now().toISOString()
      this.#database
        .prepare("UPDATE topics SET title=COALESCE(?,title),system_prompt=?,updated_at=? WHERE id=?")
        .run(
          input.title?.trim() ?? null,
          input.systemPrompt === undefined
            ? (optionalString(current, "system_prompt") ?? null)
            : input.systemPrompt?.trim() || null,
          updatedAt,
          id,
        )
      return mapTopic(this.#database.prepare("SELECT * FROM topics WHERE id = ?").get(id)!)
    })
  }

  deleteTopic(id: TopicID): void {
    if (!isEntityId(id)) throw new TypeError("Invalid topic ID")
    this.#transaction(() => {
      if (!this.#database.prepare("SELECT id FROM topics WHERE id = ?").get(id)) throw new TopicNotFoundError(id)
      if (
        this.#database.prepare("SELECT id FROM conversations WHERE topic_id = ? AND deleted_at IS NULL LIMIT 1").get(id)
      )
        throw new TopicNotEmptyError(id)
      this.#database
        .prepare("UPDATE conversations SET topic_id=NULL WHERE topic_id=? AND deleted_at IS NOT NULL")
        .run(id)
      this.#database.prepare("DELETE FROM topics WHERE id = ?").run(id)
      this.#database.prepare("DELETE FROM entity_ids WHERE id = ?").run(id)
    })
  }

  getChatSettings(): ChatSettings {
    const row = this.#database.prepare("SELECT * FROM chat_settings WHERE id = 1").get()
    if (!row) throw new Error("Chat settings row is missing")
    return {
      memory: (optionalJson(row, "memory_json") as PreferenceMemory | undefined) ?? emptyMemory,
      ...(optionalString(row, "global_system_prompt")
        ? { globalSystemPrompt: optionalString(row, "global_system_prompt") }
        : {}),
      updatedAt: requiredString(row, "updated_at"),
      ...(optionalJson(row, "magi_json") ? { magi: optionalJson(row, "magi_json") as ChatSettings["magi"] } : {}),
      ...(optionalJson(row, "default_model_json")
        ? { defaultModel: optionalJson(row, "default_model_json") as ModelSelection }
        : {}),
    }
  }

  updateChatSettings(input: UpdateChatSettingsRequest): ChatSettings {
    assertUpdateChatSettingsRequest(input)
    const updatedAt = this.#now().toISOString()
    return this.#transaction(() => {
      if (input.memoryEnabled !== undefined || input.forgetMemory !== undefined)
        this.#writeMemory(editMemory(this.getChatSettings().memory!, input), updatedAt)
      this.#database
        .prepare(
          `UPDATE chat_settings SET
      global_system_prompt=CASE WHEN ? THEN ? ELSE global_system_prompt END,
      magi_json=CASE WHEN ? THEN ? ELSE magi_json END,
      default_model_json=CASE WHEN ? THEN ? ELSE default_model_json END,updated_at=? WHERE id=1`,
        )
        .run(
          Number(input.globalSystemPrompt !== undefined),
          input.globalSystemPrompt?.trim() || null,
          Number(input.magi !== undefined),
          input.magi ? JSON.stringify(input.magi) : null,
          Number(input.defaultModel !== undefined),
          input.defaultModel ? JSON.stringify(input.defaultModel) : null,
          updatedAt,
        )
      return this.getChatSettings()
    })
  }

  #writeMemory(memory: PreferenceMemory, at: string) {
    this.#database
      .prepare("UPDATE chat_settings SET memory_json=?,updated_at=? WHERE id=1")
      .run(JSON.stringify(memory), at)
  }

  getLocalSessionPrompt(id: ConversationID): string | null {
    if (!isEntityId(id)) throw new TypeError("Invalid conversation ID")
    if (!this.#database.prepare("SELECT id FROM conversations WHERE id=? AND deleted_at IS NULL").get(id))
      throw new ConversationNotFoundError(id)
    return (
      optionalString(
        this.#database
          .prepare("SELECT system_prompt FROM conversation_session_prompts WHERE conversation_id=?")
          .get(id) ?? {},
        "system_prompt",
      ) ?? null
    )
  }

  updateLocalSessionPrompt(id: ConversationID, value: string | null): string | null {
    if (!isEntityId(id)) throw new TypeError("Invalid conversation ID")
    if (value !== null && (!isValidSystemPrompt(value) || !value.trim()))
      throw new TypeError("Invalid conversation instructions")
    return this.#transaction(() => {
      if (!this.#database.prepare("SELECT id FROM conversations WHERE id=? AND deleted_at IS NULL").get(id))
        throw new ConversationNotFoundError(id)
      if (value === null)
        this.#database.prepare("DELETE FROM conversation_session_prompts WHERE conversation_id=?").run(id)
      else
        this.#database
          .prepare(
            "INSERT INTO conversation_session_prompts(conversation_id,system_prompt) VALUES (?,?) ON CONFLICT(conversation_id) DO UPDATE SET system_prompt=excluded.system_prompt",
          )
          .run(id, value.trim())
      return this.getLocalSessionPrompt(id)
    })
  }

  updateConversationMetadata(id: ConversationID, input: UpdateConversationRequest): ConversationRecord {
    if (!isEntityId(id)) throw new TypeError("Invalid conversation ID")
    assertUpdateConversationRequest(input)
    return this.#transaction(() => {
      const current = this.#database.prepare("SELECT * FROM conversations WHERE id=? AND deleted_at IS NULL").get(id)
      if (!current) throw new ConversationNotFoundError(id)
      if (
        input.topicId !== undefined &&
        input.topicId !== null &&
        !this.#database.prepare("SELECT id FROM topics WHERE id=?").get(input.topicId)
      )
        throw new TopicNotFoundError(input.topicId)
      if (
        input.topicId !== undefined &&
        this.#database
          .prepare(
            "SELECT runs.id FROM runs JOIN branches ON branches.id=runs.branch_id WHERE branches.conversation_id=? AND runs.status IN ('pending','running','paused') LIMIT 1",
          )
          .get(id)
      )
        throw new ActiveRunError(id)
      const updatedAt = this.#now().toISOString()
      this.#database
        .prepare(
          "UPDATE conversations SET title=COALESCE(?,title),topic_id=?,updated_at=?,title_source=CASE WHEN ? IS NULL THEN title_source ELSE 'manual' END WHERE id=?",
        )
        .run(
          input.title?.trim() ?? null,
          input.topicId === undefined ? (optionalString(current, "topic_id") ?? null) : input.topicId,
          updatedAt,
          input.title ?? null,
          id,
        )
      return mapConversation(this.#database.prepare("SELECT * FROM conversations WHERE id=?").get(id)!)
    })
  }

  renameConversation(id: ConversationID, input: RenameConversationRequest): ConversationRecord {
    if (!isEntityId(id)) throw new TypeError("Invalid conversation ID")
    assertRenameConversationRequest(input)
    return this.#transaction(() => {
      const row = this.#database.prepare("SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL").get(id)
      if (!row) throw new ConversationNotFoundError(id)
      if (
        this.#database
          .prepare(
            "SELECT runs.id FROM runs JOIN branches ON branches.id = runs.branch_id WHERE branches.conversation_id = ? AND runs.status IN ('pending', 'running')",
          )
          .get(id)
      )
        throw new ActiveRunError(id)
      const updatedAt = this.#now().toISOString()
      const title = input.title.trim()
      this.#database
        .prepare(
          "UPDATE conversations SET title = ?, updated_at = ?, title_source = 'manual', title_generation_status = CASE WHEN title_generation_status IN ('pending','running') THEN 'completed' ELSE title_generation_status END WHERE id = ?",
        )
        .run(title, updatedAt, id)
      this.#insertEvent(id, "conversation-renamed", { conversationId: id, title }, updatedAt)
      return mapConversation(this.#database.prepare("SELECT * FROM conversations WHERE id = ?").get(id)!)
    })
  }

  deleteConversation(id: ConversationID): void {
    if (!isEntityId(id)) throw new TypeError("Invalid conversation ID")
    this.#transaction(() => {
      if (!this.#database.prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL").get(id))
        throw new ConversationNotFoundError(id)
      if (
        this.#database
          .prepare(
            "SELECT runs.id FROM runs JOIN branches ON branches.id = runs.branch_id WHERE branches.conversation_id = ? AND runs.status IN ('pending', 'running')",
          )
          .get(id)
      )
        throw new ActiveRunError(id)
      const updatedAt = this.#now().toISOString()
      this.#assertAttachmentsIdle(id)
      this.#insertEvent(id, "conversation-deleted", { conversationId: id }, updatedAt)
      this.#database
        .prepare("UPDATE conversations SET deleted_at = ?, updated_at = ? WHERE id = ?")
        .run(updatedAt, updatedAt, id)
      this.#database.prepare("UPDATE attachments SET status = 'deleted' WHERE conversation_id = ?").run(id)
    })
  }

  getConversation(id: ConversationID): ConversationSnapshot | undefined {
    return this.#readTransaction(() => this.#getConversation(id))
  }

  hasConversation(id: ConversationID) {
    return Boolean(this.#database.prepare("SELECT 1 FROM conversations WHERE id=? AND deleted_at IS NULL").get(id))
  }

  getConversationStreamState(id: ConversationID, page?: TranscriptPage): ConversationStreamState | undefined {
    if (!isEntityId(id)) throw new TypeError("Invalid conversation ID")
    return this.#readTransaction(() => {
      const snapshot = page ? this.#transcriptPage(id, page) : this.#getConversation(id)
      if (!snapshot) return undefined
      const row = this.#database
        .prepare("SELECT COALESCE(MAX(cursor), 0) AS cursor FROM conversation_events WHERE conversation_id = ?")
        .get(id)
      if (!row) throw new Error("Failed to read conversation event cursor")
      return { cursor: requiredNumber(row, "cursor"), snapshot }
    })
  }

  getRun(id: RunID): RunRecord | undefined {
    if (!isEntityId(id)) throw new TypeError("Invalid run ID")
    const row = this.#database
      .prepare(
        `SELECT runs.* FROM runs
         JOIN branches ON branches.id = runs.branch_id
         JOIN conversations ON conversations.id = branches.conversation_id
         WHERE runs.id = ? AND conversations.deleted_at IS NULL`,
      )
      .get(id)
    return row ? mapRun(row) : undefined
  }

  getRunSystemPrompt(id: RunID): SystemPromptSnapshot | undefined {
    if (!isEntityId(id)) throw new TypeError("Invalid run ID")
    const row = this.#database.prepare("SELECT snapshot_json FROM run_system_prompts WHERE run_id=?").get(id)
    return row ? (JSON.parse(requiredString(row, "snapshot_json")) as SystemPromptSnapshot) : undefined
  }

  getConversationForRun(id: RunID): ConversationSnapshot | undefined {
    if (!isEntityId(id)) throw new TypeError("Invalid run ID")
    const row = this.#database
      .prepare(
        `SELECT branches.conversation_id FROM runs
         JOIN branches ON branches.id = runs.branch_id
         JOIN conversations ON conversations.id = branches.conversation_id
         WHERE runs.id = ? AND conversations.deleted_at IS NULL`,
      )
      .get(id)
    return row ? this.#getConversation(requiredEntityId<ConversationID>(row, "conversation_id")) : undefined
  }

  listPendingRuns() {
    return this.#database
      .prepare(
        `SELECT runs.*, branches.conversation_id FROM runs
          JOIN branches ON branches.id = runs.branch_id
           WHERE runs.status = 'pending' AND branches.conversation_id IN (SELECT id FROM conversations WHERE deleted_at IS NULL)
              AND (branches.kind = 'conversation' OR EXISTS (SELECT 1 FROM runs parent JOIN tool_calls ON tool_calls.run_id = parent.id AND tool_calls.tool_call_id = branches.parent_tool_call_id AND tool_calls.status = 'running' AND tool_calls.name = 'task' WHERE parent.id = branches.parent_run_id AND parent.status = 'running'))
           ORDER BY runs.created_at, runs.id`,
      )
      .all()
      .map((row) => ({ conversationId: requiredEntityId<ConversationID>(row, "conversation_id"), run: mapRun(row) }))
  }

  listTitleJobs(): ReadonlyArray<ConversationTitleJob> {
    return this.#database
      .prepare(
        `SELECT c.*, r.provider, r.model, r.protocol FROM conversations c JOIN runs r ON r.id = c.title_run_id WHERE c.deleted_at IS NULL AND c.title_generation_status IN ('pending','running') ORDER BY c.updated_at, c.id`,
      )
      .all()
      .map(mapTitleJob)
  }

  recoverTitleJobs(staleBefore: string): void {
    this.#database
      .prepare(
        "UPDATE conversations SET title_generation_status = 'pending', claimed_at = NULL WHERE deleted_at IS NULL AND title_generation_status = 'running' AND claimed_at < ?",
      )
      .run(staleBefore)
  }

  claimTitleJob(conversationId: ConversationID): ConversationTitleJob | undefined {
    return this.#transaction(() => {
      const at = this.#now().toISOString()
      const row = this.#database
        .prepare(
          "SELECT c.*, r.provider, r.model, r.protocol FROM conversations c JOIN runs r ON r.id = c.title_run_id WHERE c.id = ? AND c.deleted_at IS NULL AND c.title_source = 'automatic' AND c.title_generation_status IN ('pending','failed')",
        )
        .get(conversationId)
      if (!row) return undefined
      this.#database
        .prepare(
          "UPDATE conversations SET title_generation_status = 'running', claimed_at = ? WHERE id = ? AND title_generation_status IN ('pending','failed')",
        )
        .run(at, conversationId)
      return mapTitleJob({ ...row, title_generation_status: "running", claimed_at: at })
    })
  }

  completeTitleJob(input: {
    conversationId: ConversationID
    promptMessageId: MessageID
    runId: RunID
    title: string
    status: Exclude<ConversationTitleGenerationStatus, "none" | "pending" | "running">
  }): ConversationRecord | undefined {
    return this.#transaction(() => {
      const row = this.#database
        .prepare(
          "SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL AND title_source = 'automatic' AND title_generation_status = 'running' AND title_prompt_message_id = ? AND title_run_id = ?",
        )
        .get(input.conversationId, input.promptMessageId, input.runId)
      if (!row) return undefined
      const at = this.#now().toISOString()
      this.#database
        .prepare(
          "UPDATE conversations SET title = ?, title_generation_status = ?, claimed_at = NULL, updated_at = ? WHERE id = ?",
        )
        .run(input.title, input.status, at, input.conversationId)
      if (input.status === "completed")
        this.#insertEvent(
          input.conversationId,
          "conversation-renamed",
          { conversationId: input.conversationId, title: input.title },
          at,
        )
      return mapConversation(
        this.#database.prepare("SELECT * FROM conversations WHERE id = ?").get(input.conversationId)!,
      )
    })
  }

  requestPauseRun(input: RequestPauseRunRequest): RequestPauseRunResponse {
    assertRequestPauseRunRequest(input)
    const runId = input.runId
    return this.#transaction(() => {
      const run = this.#requireRun(runId)
      if (run.executionGeneration !== input.expectedExecutionGeneration) throw new RunStateError(runId, run.status)
      if (run.status !== "pending" && run.status !== "running") return { run }
      if (run.pauseRequested) return { run }
      const at = this.#now().toISOString()
      this.#database
        .prepare("UPDATE runs SET pause_requested = 1 WHERE id = ? AND status IN ('pending','running')")
        .run(runId)
      const event = this.#insertEvent(
        this.#conversationIdForBranch(run.branchId),
        "run-pause-requested",
        { runId, expectedExecutionGeneration: input.expectedExecutionGeneration },
        at,
      )
      return { run: { ...run, pauseRequested: true }, event }
    })
  }

  pauseRun(runId: RunID, input: PauseRunRequest): PauseRunResponse {
    if (!isEntityId(runId)) throw new TypeError("Invalid run ID")
    assertPauseRunRequest(input)
    return this.#transactionEvents
      ? this.#pauseRun(runId, input)
      : this.#transaction(() => this.#pauseRun(runId, input))
  }

  #pauseRun(runId: RunID, input: PauseRunRequest): PauseRunResponse {
    const run = this.#requireRun(runId)
    if (run.status === "paused") {
      const requestedCheckpoint = input.partialResponse
        ? {
            ...input.checkpoint,
            partialMessageIds: [...input.checkpoint.partialMessageIds, input.partialResponse.assistantMessageId],
          }
        : input.checkpoint
      if (
        run.pauseReason === input.pauseReason &&
        run.resumeKind === input.resumeKind &&
        run.checkpoint &&
        fingerprint(run.checkpoint) === fingerprint(requestedCheckpoint) &&
        (!input.partialResponse || this.#partialResponseMatches(input.partialResponse))
      )
        return { run, event: this.#latestRunEvent(runId, "run-paused") }
      throw new RunStateError(runId, run.status)
    }
    if (run.status !== "pending" && run.status !== "running") throw new RunStateError(runId, run.status)
    if (
      run.executionGeneration !== input.expectedExecutionGeneration ||
      run.checkpointRevision !== input.expectedCheckpointRevision
    )
      throw new RunStateError(runId, run.status)
    const at = this.#now().toISOString()
    let partialMessageId: MessageID | undefined
    if (input.partialResponse) {
      if (
        run.status !== "running" ||
        input.partialResponse.provider !== run.model.provider ||
        input.partialResponse.model !== run.model.model
      )
        throw new RunStateError(runId, run.status)
      partialMessageId = input.partialResponse.assistantMessageId
      this.#reserveEntityId(partialMessageId, "message")
      input.partialResponse.parts.forEach((part) => this.#reserveEntityId(part.id, "part"))
      const sequence = requiredNumber(
        this.#database
          .prepare("SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM messages WHERE branch_id = ?")
          .get(run.branchId)!,
        "sequence",
      )
      this.#database
        .prepare(
          "INSERT INTO messages (id,branch_id,run_id,sequence,role,status,provider,model,finish_reason,created_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          partialMessageId,
          run.branchId,
          runId,
          sequence,
          "assistant",
          "interrupted",
          input.partialResponse.provider,
          input.partialResponse.model,
          "error",
          at,
          at,
        )
      const insertPart = this.#database.prepare(
        "INSERT INTO parts (id,message_id,sequence,type,content_json,created_at) VALUES (?,?,?,?,?,?)",
      )
      input.partialResponse.parts.forEach((part, index) =>
        insertPart.run(part.id, partialMessageId!, index, part.content.type, JSON.stringify(part.content), at),
      )
    }
    const checkpoint = partialMessageId
      ? { ...input.checkpoint, partialMessageIds: [...input.checkpoint.partialMessageIds, partialMessageId] }
      : input.checkpoint
    const next = {
      ...run,
      status: "paused" as const,
      pauseRequested: false,
      pauseReason: input.pauseReason,
      resumeKind: input.resumeKind,
      checkpointRevision: run.checkpointRevision + 1,
      checkpoint,
    }
    this.#database
      .prepare(
        "UPDATE runs SET status='paused', pause_requested=0, pause_reason=?, resume_kind=?, checkpoint_revision=checkpoint_revision+1, checkpoint_json=? WHERE id=? AND status IN ('pending','running')",
      )
      .run(input.pauseReason, input.resumeKind, JSON.stringify(checkpoint), runId)
    const event = this.#insertEvent(
      this.#conversationIdForBranch(run.branchId),
      "run-paused",
      { runId, checkpointRevision: next.checkpointRevision, reason: input.pauseReason },
      at,
    )
    return { run: next, event }
  }

  #partialResponseMatches(input: NonNullable<PauseRunRequest["partialResponse"]>) {
    const message = this.#database.prepare("SELECT * FROM messages WHERE id=?").get(input.assistantMessageId)
    if (
      !message ||
      requiredString(message, "provider") !== input.provider ||
      requiredString(message, "model") !== input.model ||
      requiredString(message, "finish_reason") !== "error"
    )
      return false
    const parts = this.#database
      .prepare("SELECT * FROM parts WHERE message_id=? ORDER BY sequence")
      .all(input.assistantMessageId)
      .map(mapPart)
    return (
      fingerprint(parts.map(({ id, content }) => ({ id, content }))) ===
      fingerprint(input.parts.map((part) => ({ id: part.id, content: part.content })))
    )
  }

  saveRunCheckpoint(runId: RunID, input: SaveRunCheckpointRequest): RunRecord {
    if (!isEntityId(runId)) throw new TypeError("Invalid run ID")
    assertSaveRunCheckpointRequest(input)
    return this.#transaction(() => {
      const run = this.#requireRun(runId)
      if (
        run.status !== "running" ||
        run.executionGeneration !== input.expectedExecutionGeneration ||
        run.checkpointRevision !== input.expectedCheckpointRevision
      )
        throw new RunStateError(runId, run.status)
      this.#database
        .prepare(
          "UPDATE runs SET checkpoint_revision=checkpoint_revision+1, checkpoint_json=? WHERE id=? AND status='running' AND execution_generation=? AND checkpoint_revision=?",
        )
        .run(
          JSON.stringify(input.checkpoint),
          runId,
          input.expectedExecutionGeneration,
          input.expectedCheckpointRevision,
        )
      return { ...run, checkpoint: input.checkpoint, checkpointRevision: run.checkpointRevision + 1 }
    })
  }

  resumeRun(principal: string, input: ResumeRunRequest): ResumeRunResponse {
    if (!principal.length) throw new TypeError("Principal must not be empty")
    if (!isEntityId(input.runId)) throw new TypeError("Invalid run ID")
    assertResumeRunRequest(input)
    return this.#transaction(() => {
      const prior = this.#database
        .prepare("SELECT * FROM run_resume_admissions WHERE principal=? AND idempotency_key=?")
        .get(principal, input.idempotencyKey)
      if (prior) {
        if (
          requiredString(prior, "run_id") !== input.runId ||
          requiredString(prior, "fingerprint") !== fingerprint(input)
        )
          throw new IdempotencyConflictError(input.idempotencyKey)
        const event = this.#requireEvent(requiredEntityId<EventID>(prior, "event_id"))
        return { outcome: "exact-retry", run: this.#requireRun(input.runId), event }
      }
      const run = this.#requireRun(input.runId)
      if (run.status !== "paused" || run.checkpointRevision !== input.expectedCheckpointRevision)
        throw new RunStateError(input.runId, run.status)
      const prompt = this.#database
        .prepare("SELECT sequence, hidden FROM messages WHERE id = ?")
        .get(run.promptMessageId)
      const boundary = optionalNumber(
        this.#database
          .prepare("SELECT staged_boundary_sequence FROM branch_revert_state WHERE branch_id = ?")
          .get(run.branchId),
        "staged_boundary_sequence",
      )
      if (
        !prompt ||
        requiredNumber(prompt, "hidden") === 1 ||
        (boundary !== undefined && requiredNumber(prompt, "sequence") >= boundary)
      )
        throw new MessageNotFoundError(run.promptMessageId)
      if (
        this.#database
          .prepare(
            "SELECT id FROM runs WHERE branch_id=? AND id<>? AND (status IN ('pending','running') OR (status='paused' AND pause_reason IN ('magi_question','question')))",
          )
          .get(run.branchId, run.id)
      )
        throw new ActiveRunError(run.branchId)
      const at = this.#now().toISOString()
      const next = {
        ...run,
        status: "pending" as const,
        checkpoint: resumedCheckpoint(run, input),
        executionGeneration: run.executionGeneration + 1,
        checkpointRevision: run.checkpointRevision + 1,
        pauseRequested: false,
      }
      this.#database
        .prepare(
          "UPDATE runs SET status='pending', execution_generation=execution_generation+1, checkpoint_revision=checkpoint_revision+1, pause_requested=0,checkpoint_json=? WHERE id=?",
        )
        .run(next.checkpoint ? JSON.stringify(next.checkpoint) : null, input.runId)
      const event = this.#insertEvent(
        this.#conversationIdForBranch(run.branchId),
        "run-resumed",
        {
          runId: input.runId,
          checkpointRevision: next.checkpointRevision,
          executionGeneration: next.executionGeneration,
        },
        at,
      )
      this.#database
        .prepare(
          "INSERT INTO run_resume_admissions(principal,idempotency_key,fingerprint,run_id,event_id,created_at) VALUES (?,?,?,?,?,?)",
        )
        .run(principal, input.idempotencyKey, fingerprint(input), input.runId, event.id, at)
      return { outcome: "applied", run: next, event }
    })
  }

  interruptRunningRuns(): ReadonlyArray<RunRecord> {
    return this.#transaction(() => {
      const ids = this.#database
        .prepare(
          "SELECT runs.id FROM runs JOIN branches ON branches.id = runs.branch_id WHERE branches.conversation_id IN (SELECT id FROM conversations WHERE deleted_at IS NULL) AND (runs.status = 'running' OR (runs.status = 'pending' AND branches.kind = 'research')) ORDER BY runs.created_at, runs.id",
        )
        .all()
        .map((row) => requiredEntityId<RunID>(row, "id"))
      return ids.map((id) => {
        const run = this.#requireRun(id)
        return this.#pauseRun(id, {
          expectedExecutionGeneration: run.executionGeneration,
          expectedCheckpointRevision: run.checkpointRevision,
          pauseReason: "server_stopped",
          resumeKind: "retry-turn",
          checkpoint: run.checkpoint?.question
            ? run.checkpoint
            : {
                phase: "provider-unknown",
                modelSteps: 0,
                toolCallCount: 0,
                synthesisRequested: false,
                inactivityRetryUsed: false,
                afterSequence: 0,
                partialMessageIds: [],
                ...(run.checkpoint?.magi ? { magi: run.checkpoint.magi } : {}),
              },
        }).run
      })
    })
  }

  admitPrompt(principal: string, input: AdmitPromptRequest): AdmitPromptResponse {
    assertAdmitPromptRequest(input)
    if (principal.length === 0) throw new TypeError("Principal must not be empty")

    const requestFingerprint = fingerprint({
      conversationId: input.conversationId,
      branchId: input.branchId,
      messageId: input.messageId,
      partId: input.partId,
      runId: input.runId,
      model: input.model,
      variant: input.variant,
      text: input.text,
      sentAt: input.sentAt,
      timeZone: input.timeZone,
      attachmentIds: input.attachmentIds ?? [],
    })

    return this.#transaction(() => {
      const recorded = this.#database
        .prepare(
          `SELECT fingerprint, message_id, part_id, run_id, event_id FROM prompt_admissions
           WHERE principal = ? AND operation = 'prompt.admit' AND idempotency_key = ?`,
        )
        .get(principal, input.idempotencyKey)
      if (recorded) {
        if (requiredString(recorded, "fingerprint") !== requestFingerprint)
          throw new IdempotencyConflictError(input.idempotencyKey)
        return {
          outcome: "exact-retry",
          message: this.#requireMessage(requiredEntityId<MessageID>(recorded, "message_id")),
          parts: this.#database
            .prepare("SELECT * FROM parts WHERE message_id = ? ORDER BY sequence")
            .all(requiredEntityId<MessageID>(recorded, "message_id"))
            .map(mapPart),
          part: this.#requirePart(requiredEntityId<PartID>(recorded, "part_id")),
          run: this.#requireRun(requiredEntityId<RunID>(recorded, "run_id")),
          event: this.#requireEvent(requiredEntityId<EventID>(recorded, "event_id")),
        }
      }

      const branch = this.#database
        .prepare("SELECT conversation_id, kind FROM branches WHERE id = ?")
        .get(input.branchId)
      if (branch?.kind === "research") throw new BranchNotFoundError(input.branchId)
      if (!branch || requiredString(branch, "conversation_id") !== input.conversationId)
        throw new BranchNotFoundError(input.branchId)
      if (
        !this.#database
          .prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL")
          .get(input.conversationId)
      )
        throw new ConversationNotFoundError(input.conversationId)
      if (
        this.#database
          .prepare(
            "SELECT id FROM runs WHERE branch_id = ? AND (status IN ('pending', 'running') OR (status='paused' AND pause_reason IN ('magi_question','question')))",
          )
          .get(input.branchId)
      )
        throw new ActiveRunError(input.branchId)

      const createdAt = this.#now().toISOString()
      this.#commitStagedRevert(input.branchId)
      const sequenceRow = this.#database
        .prepare("SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM messages WHERE branch_id = ?")
        .get(input.branchId)
      if (!sequenceRow) throw new Error("Failed to allocate message sequence")

      const message: MessageRecord = {
        id: input.messageId,
        branchId: input.branchId,
        sequence: requiredNumber(sequenceRow, "sequence"),
        role: "user",
        status: "complete",
        createdAt,
        completedAt: createdAt,
        ...(input.sentAt ? { sentAt: input.sentAt } : {}),
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      }
      const parts: PartRecord[] = []
      if (input.text.length > 0)
        parts.push({
          id: input.partId,
          messageId: input.messageId,
          sequence: 0,
          content: { type: "text", text: input.text },
          createdAt,
        })
      const attachmentIds = input.attachmentIds ?? []
      attachmentIds.forEach((attachmentId, index) => {
        const row = this.#database
          .prepare(
            "SELECT * FROM attachments WHERE id = ? AND (conversation_id = ? OR conversation_id IS NULL) AND status = 'ready' AND (expires_at IS NULL OR expires_at>?)",
          )
          .get(attachmentId, input.conversationId, this.#now().toISOString())
        if (!row) throw new AttachmentError("attachment_not_ready", "Attachment is missing, deleted, or not ready")
        this.#database
          .prepare(
            "UPDATE attachments SET conversation_id=?,expires_at=CASE WHEN media_type LIKE 'image/%' OR media_type LIKE 'video/%' THEN expires_at ELSE NULL END WHERE id=? AND conversation_id IS NULL",
          )
          .run(input.conversationId, attachmentId)
        parts.push({
          id: index === 0 && input.text.length === 0 ? input.partId : (this.#createId() as PartID),
          messageId: input.messageId,
          sequence: parts.length,
          content: {
            type: "attachment",
            attachmentId: attachmentId as AttachmentID,
            name: requiredString(row, "name"),
            mediaType: requiredString(row, "media_type") as AttachmentRecord["mediaType"],
          },
          createdAt,
        })
      })
      if (parts.length === 0) throw new AttachmentError("empty_prompt", "Prompt must contain text or an attachment")
      const part = parts[0]!
      const run: RunRecord = {
        id: input.runId,
        branchId: input.branchId,
        promptMessageId: input.messageId,
        model: input.model,
        ...(input.variant ? { variant: input.variant } : {}),
        attempt: 1,
        status: "pending",
        pauseRequested: false,
        checkpointRevision: 0,
        executionGeneration: 0,
        createdAt,
      }

      this.#reserveEntityId(message.id, "message")
      parts.forEach((item) => this.#reserveEntityId(item.id, "part"))
      this.#reserveEntityId(run.id, "run")
      this.#database
        .prepare(
          `INSERT INTO messages
             (id, branch_id, sequence, role, status, provider, model, finish_reason, usage_json,
               provider_metadata_json, created_at, completed_at, sent_at, time_zone)
            VALUES (?, ?, ?, 'user', 'complete', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.branchId,
          message.sequence,
          message.createdAt,
          message.completedAt ?? null,
          message.sentAt ?? null,
          message.timeZone ?? null,
        )
      const insertPromptPart = this.#database.prepare(
        "INSERT INTO parts (id, message_id, sequence, type, content_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      parts.forEach((item) =>
        insertPromptPart.run(
          item.id,
          item.messageId,
          item.sequence,
          item.content.type,
          JSON.stringify(item.content),
          item.createdAt,
        ),
      )
      this.#database
        .prepare(
          `INSERT INTO runs
              (id, branch_id, prompt_message_id, assistant_message_id, status, provider, model, variant, attempt, retry_of_run_id, protocol,
               error_code, error_message, created_at, started_at, completed_at)
            VALUES (?, ?, ?, NULL, 'pending', ?, ?, ?, 1, NULL, ?, NULL, NULL, ?, NULL, NULL)`,
        )
        .run(
          run.id,
          run.branchId,
          run.promptMessageId,
          run.model.provider,
          run.model.model,
          run.variant ?? null,
          modelProtocol(run.model),
          run.createdAt,
        )
      this.#storeRunSystemPrompt(run.id, input.conversationId)
      this.#database
        .prepare(
          "UPDATE conversations SET title_generation_status='pending', title_prompt_message_id=?, title_run_id=? WHERE id=? AND title_source='automatic' AND title_generation_status='none'",
        )
        .run(message.id, run.id, input.conversationId)
      this.#database
        .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .run(createdAt, input.conversationId)

      const event = this.#insertEvent(
        input.conversationId,
        "prompt-admitted",
        {
          messageId: message.id,
          partId: part.id,
          partIds: parts.map((item) => item.id),
          runId: run.id,
          model: modelJson(run.model),
          ...(run.variant ? { variant: run.variant } : {}),
          text: input.text,
          attachmentIds,
        },
        createdAt,
      )
      this.#database
        .prepare(
          `INSERT INTO prompt_admissions
             (principal, operation, idempotency_key, fingerprint, message_id, part_id, run_id, event_id, created_at)
           VALUES (?, 'prompt.admit', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(principal, input.idempotencyKey, requestFingerprint, message.id, part.id, run.id, event.id, createdAt)

      return { outcome: "applied", message, part, parts, run, event }
    })
  }

  admitResearchChild(input: AdmitResearchChildRequest): AdmitResearchChildResponse {
    if (!isEntityId(input.conversationId) || !isEntityId(input.parentBranchId) || !isEntityId(input.parentRunId))
      throw new TypeError("Invalid research parent relationship")
    if (!input.parentToolCallId || !input.description.trim() || input.description.length > 200)
      throw new TypeError("Invalid research child description")
    if (!input.prompt.trim() || input.prompt.length > 4_000) throw new TypeError("Invalid research child prompt")
    return this.#transaction(() => {
      if (
        !this.#database
          .prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL")
          .get(input.conversationId)
      )
        throw new ConversationNotFoundError(input.conversationId)
      const parent = this.#database.prepare("SELECT * FROM branches WHERE id = ?").get(input.parentBranchId)
      const run = this.#database
        .prepare("SELECT * FROM runs WHERE id = ? AND branch_id = ?")
        .get(input.parentRunId, input.parentBranchId)
      const tool = this.#database
        .prepare("SELECT * FROM tool_calls WHERE run_id = ? AND tool_call_id = ? AND status = 'running'")
        .get(input.parentRunId, input.parentToolCallId)
      if (!parent || requiredString(parent, "conversation_id") !== input.conversationId || !run)
        throw new ToolCallStateError(input.parentToolCallId, "Research child requires a running parent tool checkpoint")
      const existing = this.#database
        .prepare("SELECT * FROM branches WHERE parent_run_id = ? AND parent_tool_call_id = ? AND kind = 'research'")
        .get(input.parentRunId, input.parentToolCallId)
      if (existing) {
        const snapshot = this.#getConversation(input.conversationId)
        const branch = snapshot?.branches.find((item) => item.id === requiredEntityId<BranchID>(existing, "id"))
        const childRun = snapshot?.runs.find((item) => item.branchId === branch?.id)
        const message = childRun && snapshot?.messages.find((item) => item.message.id === childRun.promptMessageId)
        if (!snapshot || !branch || !childRun || !message) throw new Error("Research child checkpoint is inconsistent")
        const eventRow = this.#database
          .prepare(
            "SELECT id, data_json FROM conversation_events WHERE conversation_id = ? AND type = 'research-child-admitted' AND json_extract(data_json, '$.branchId') = ? ORDER BY cursor LIMIT 1",
          )
          .get(input.conversationId, branch.id)
        if (!eventRow) throw new ToolCallStateError(input.parentToolCallId, "Research child event is missing")
        const data = JSON.parse(requiredString(eventRow, "data_json")) as { fingerprint?: string }
        if (data.fingerprint !== fingerprint(input)) throw new IdempotencyConflictError(input.parentToolCallId)
        return {
          outcome: "exact-retry",
          branch,
          message: message.message,
          parts: message.parts,
          run: childRun,
          event: this.#requireEvent(requiredEntityId<EventID>(eventRow, "id")),
        }
      }
      if (run.status !== "running" || !tool || tool.name !== "task")
        throw new ToolCallStateError(input.parentToolCallId, "Research child requires a running parent task checkpoint")
      const now = this.#now().toISOString()
      const branch: BranchRecord = {
        id: this.#createId() as BranchID,
        conversationId: input.conversationId,
        kind: "research",
        parentBranchId: input.parentBranchId,
        parentRunId: input.parentRunId,
        parentToolCallId: input.parentToolCallId,
        description: input.description,
        createdAt: now,
      }
      const message: MessageRecord = {
        id: this.#createId() as MessageID,
        branchId: branch.id,
        sequence: 0,
        role: "user",
        status: "complete",
        createdAt: now,
        completedAt: now,
      }
      const part: PartRecord = {
        id: this.#createId() as PartID,
        messageId: message.id,
        sequence: 0,
        content: { type: "text", text: input.prompt },
        createdAt: now,
      }
      const childRun: RunRecord = {
        id: this.#createId() as RunID,
        branchId: branch.id,
        promptMessageId: message.id,
        model: input.model,
        ...(input.variant ? { variant: input.variant } : {}),
        attempt: 1,
        status: "pending",
        pauseRequested: false,
        checkpointRevision: 0,
        executionGeneration: 0,
        createdAt: now,
      }
      this.#reserveEntityId(branch.id, "branch")
      this.#reserveEntityId(message.id, "message")
      this.#reserveEntityId(part.id, "part")
      this.#reserveEntityId(childRun.id, "run")
      this.#database
        .prepare(
          "INSERT INTO branches (id,conversation_id,parent_branch_id,parent_run_id,parent_tool_call_id,kind,description,created_at) VALUES (?,?,?,?,?,?,?,?)",
        )
        .run(
          branch.id,
          input.conversationId,
          input.parentBranchId,
          input.parentRunId,
          input.parentToolCallId,
          "research",
          input.description,
          now,
        )
      this.#database
        .prepare(
          "INSERT INTO messages (id,branch_id,sequence,role,status,created_at,completed_at) VALUES (?,?,0,'user','complete',?,?)",
        )
        .run(message.id, branch.id, now, now)
      this.#database
        .prepare("INSERT INTO parts (id,message_id,sequence,type,content_json,created_at) VALUES (?,?,0,'text',?,?)")
        .run(part.id, message.id, JSON.stringify(part.content), now)
      this.#database
        .prepare(
          "INSERT INTO runs (id,branch_id,prompt_message_id,status,provider,model,variant,attempt,protocol,created_at) VALUES (?,?,?,'pending',?,?,?,1,?,?)",
        )
        .run(
          childRun.id,
          branch.id,
          message.id,
          input.model.provider,
          input.model.model,
          input.variant ?? null,
          modelProtocol(input.model),
          now,
        )
      const parentSnapshot = this.getRunSystemPrompt(input.parentRunId)
      this.#database
        .prepare("INSERT INTO run_system_prompts(run_id,snapshot_json) VALUES (?,?)")
        .run(childRun.id, JSON.stringify(parentSnapshot ?? this.#effectiveSystemPrompt(input.conversationId)))
      this.#database.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now, input.conversationId)
      const event = this.#insertEvent(
        input.conversationId,
        "research-child-admitted",
        {
          branchId: branch.id,
          runId: childRun.id,
          parentRunId: input.parentRunId,
          parentToolCallId: input.parentToolCallId,
          description: input.description,
          fingerprint: fingerprint(input),
        },
        now,
      )
      return { outcome: "applied", branch, message, parts: [part], run: childRun, event }
    })
  }

  uploadAttachment(input: AttachmentInput): Promise<AttachmentRecord> {
    if (this.#shutdown.signal.aborted)
      return Promise.reject(new AttachmentError("store_closing", "Magi is shutting down"))
    if (this.#uploads.size >= 2 || this.#archives.size)
      return Promise.reject(new AttachmentError("upload_busy", "Two attachments are already processing; retry shortly"))
    const task = this.#uploadAttachment({
      ...input,
      signal: input.signal ? AbortSignal.any([input.signal, this.#shutdown.signal]) : this.#shutdown.signal,
    })
    this.#uploads.add(task)
    void task.finally(() => this.#uploads.delete(task)).catch(() => {})
    return task
  }

  async #uploadAttachment(input: AttachmentInput): Promise<AttachmentRecord> {
    const maxBytes = Math.max(this.attachmentPolicy.maxDocumentBytes, this.attachmentPolicy.maxVideoBytes)
    if ((input.conversationId !== undefined && !isEntityId(input.conversationId)) || input.bytes.byteLength > maxBytes)
      throw new AttachmentError("attachment_too_large", `Attachment exceeds the ${maxBytes / (1024 * 1024)} MiB limit`)
    if (
      input.conversationId !== undefined &&
      !this.#database
        .prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL")
        .get(input.conversationId)
    )
      throw new ConversationNotFoundError(input.conversationId)
    // PDF parsing may detach the supplied ArrayBuffer; retain an owned copy for storage.
    const bytes = new Uint8Array(input.bytes)
    const id = this.#createId() as AttachmentID
    const hash = createHash("sha256").update(bytes).digest("hex")
    return this.#mediaLocks.use(hash, () => this.#publishAttachment(input, bytes, id, hash))
  }

  async #publishAttachment(
    input: AttachmentInput,
    bytes: Uint8Array,
    id: AttachmentID,
    hash: string,
  ): Promise<AttachmentRecord> {
    const duplicate = this.#database
      .prepare(
        "SELECT * FROM attachments WHERE conversation_id = ? AND sha256 = ? AND status = 'ready' AND (expires_at IS NULL OR expires_at>?)",
      )
      .get(input.conversationId ?? null, hash, this.#now().toISOString())
    if (duplicate) {
      const record = mapAttachment(duplicate)
      if (record.size > attachmentByteLimit(this.attachmentPolicy, record.mediaType))
        throw new AttachmentError("attachment_too_large", "Attachment exceeds this server's file size limit")
      return record
    }
    if (
      this.#database
        .prepare(
          "SELECT 1 FROM attachments a JOIN media_run_pins p ON p.attachment_id=a.id JOIN runs r ON r.id=p.run_id WHERE a.conversation_id=? AND a.sha256=? AND a.status='ready' AND p.process_id=? AND r.status IN ('pending','running')",
        )
        .get(input.conversationId ?? null, hash, mediaProcessId)
    )
      throw new AttachmentError(
        "attachment_in_use",
        "This media is in use by an active response; retry after it finishes",
      )
    const { mediaType, width, height, pageCount, chunks } = await extractAttachment(
      bytes,
      input.name,
      input.signal,
      30_000,
      this.attachmentPolicy.maxVideoBytes,
    )
    input.signal?.throwIfAborted()
    await mkdir(this.#attachmentDirectory, { recursive: true, mode: 0o700 })
    const blob = join(this.#attachmentDirectory, hash)
    try {
      await writeFile(`${blob}.tmp-${id}`, bytes, { mode: 0o600 })
      await rename(`${blob}.tmp-${id}`, blob)
    } catch {
      try {
        await unlink(`${blob}.tmp-${id}`)
      } catch {}
      try {
        await access(blob)
      } catch {
        throw new AttachmentError("attachment_write_failed", "Attachment could not be stored safely")
      }
    }
    const createdAt = this.#now().toISOString()
    const expiresAt =
      input.conversationId === undefined
        ? new Date(Date.parse(createdAt) + this.attachmentPolicy.mediaRetentionSeconds * 1000).toISOString()
        : mediaExpiry(this.attachmentPolicy, mediaType, createdAt)
    const record: AttachmentRecord = {
      id,
      conversationId: input.conversationId,
      name: input.name.replace(/[\\/]/g, "_").replaceAll("\0", "").slice(0, 255) || "attachment",
      mediaType,
      size: bytes.byteLength,
      sha256: hash,
      status: "ready",
      ...(width ? { width, height } : {}),
      ...(pageCount ? { pageCount } : {}),
      createdAt,
      ...(expiresAt ? { expiresAt } : {}),
    }
    return this.#transaction(() => {
      input.signal?.throwIfAborted()
      if (
        input.conversationId !== undefined &&
        !this.#database
          .prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL")
          .get(input.conversationId)
      )
        throw new ConversationNotFoundError(input.conversationId)
      // Another upload may have committed while this upload was writing the same hash.
      const duplicate = this.#database
        .prepare(
          "SELECT * FROM attachments WHERE conversation_id = ? AND sha256 = ? AND status = 'ready' AND (expires_at IS NULL OR expires_at>?)",
        )
        .get(input.conversationId ?? null, hash, this.#now().toISOString())
      if (duplicate) return mapAttachment(duplicate)
      this.#database
        .prepare(
          "UPDATE attachments SET status='deleted',expired_at=expires_at WHERE conversation_id=? AND sha256=? AND status='ready' AND expires_at<=?",
        )
        .run(input.conversationId ?? null, hash, this.#now().toISOString())
      this.#reserveEntityId(id, "attachment")
      this.#database
        .prepare(
          "INSERT INTO attachments (id, conversation_id, name, media_type, size, sha256, status, width, height, page_count, storage_key, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?)",
        )
        .run(
          id,
          record.conversationId ?? null,
          record.name,
          record.mediaType,
          record.size,
          record.sha256,
          record.width ?? null,
          record.height ?? null,
          record.pageCount ?? null,
          hash,
          createdAt,
          expiresAt ?? null,
        )
      chunks.forEach((chunk, index) =>
        this.#database
          .prepare("INSERT INTO attachment_chunks (attachment_id, sequence, page, text) VALUES (?, ?, ?, ?)")
          .run(id, index, chunk.page ?? null, chunk.text),
      )
      return record
    })
  }

  getAttachment(id: AttachmentID): AttachmentRecord | undefined {
    const row = this.#database.prepare("SELECT * FROM attachments WHERE id = ?").get(id)
    return row ? expiredAttachment(mapAttachment(row), this.#now().getTime()) : undefined
  }
  getAttachmentMaterial(
    id: AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): Promise<AttachmentMaterial> {
    if (this.#shutdown.signal.aborted)
      return Promise.reject(new AttachmentError("store_closing", "Magi is shutting down"))
    const task = this.#getAttachmentMaterial(id, options)
    this.#reads.add(task)
    void task.finally(() => this.#reads.delete(task)).catch(() => {})
    return task
  }

  async #getAttachmentMaterial(
    id: AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): Promise<AttachmentMaterial> {
    const row = this.#database.prepare("SELECT * FROM attachments WHERE id=?").get(id)
    if (!row) throw new AttachmentError("attachment_not_ready", "Attachment is missing or deleted")
    return this.#mediaLocks.use(requiredString(row, "sha256"), () => this.#readAttachment(id, options))
  }

  async #readAttachment(
    id: AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): Promise<AttachmentMaterial> {
    const row = this.#database.prepare("SELECT * FROM attachments WHERE id=?").get(id)
    const metadata = row ? mapAttachment(row) : undefined
    const pinned =
      options?.runId &&
      this.#database
        .prepare(
          "SELECT 1 FROM media_run_pins p JOIN runs r ON r.id=p.run_id WHERE p.run_id=? AND p.attachment_id=? AND p.process_id=? AND r.status IN ('pending','running')",
        )
        .get(options.runId, id, mediaProcessId)
    if (metadata && attachmentExpired(metadata, this.#now().getTime()) && !(metadata.status === "ready" && pinned))
      return { metadata: expiredAttachment(metadata, this.#now().getTime()), chunks: [] }
    if (!metadata || metadata.status !== "ready")
      throw new AttachmentError("attachment_not_ready", "Attachment is missing or deleted")
    const rows = this.#database
      .prepare("SELECT page, text FROM attachment_chunks WHERE attachment_id = ? ORDER BY sequence")
      .all(id)
    const chunks = rows.map((row) => ({
      text: requiredString(row, "text"),
      ...(optionalNumber(row, "page") === undefined ? {} : { page: optionalNumber(row, "page") }),
    }))
    const bytes =
      options?.includeBytes === false ? undefined : await readFile(join(this.#attachmentDirectory, metadata.sha256))
    return { metadata, chunks, bytes }
  }
  deleteAttachment(id: AttachmentID) {
    const record = this.getAttachment(id)
    if (!record || record.status === "deleted") return
    this.#transaction(() => {
      if (record.conversationId) this.#assertAttachmentsIdle(record.conversationId)
      this.#database.prepare("UPDATE attachments SET status = 'deleted' WHERE id = ?").run(id)
    })
  }

  cleanupMedia(): Promise<MediaCleanupResult> {
    if (this.#shutdown.signal.aborted)
      return Promise.reject(new AttachmentError("store_closing", "Magi is shutting down"))
    if (this.#cleaning) return this.#cleaning
    const task = this.#cleanupMedia()
    this.#cleaning = task
    void task
      .finally(() => {
        this.#cleaning = undefined
      })
      .catch(() => {})
    return task
  }

  async #cleanupMedia(): Promise<MediaCleanupResult> {
    const result = { expired: 0, removed: 0, failed: 0 }
    if (this.#archives.size || this.#transactionEvents) return result
    const candidates = this.#database
      .prepare(
        "SELECT DISTINCT sha256 FROM attachments WHERE expires_at IS NOT NULL AND ((status='ready' AND expires_at<=?) OR (status='deleted' AND purged_at IS NULL)) LIMIT 128",
      )
      .all(this.#now().toISOString())
    for (const row of candidates) {
      const hash = requiredString(row, "sha256")
      if (!/^[a-f0-9]{64}$/.test(hash)) {
        result.failed++
        continue
      }
      if (this.#mediaLocks.busy(hash)) continue
      await this.#mediaLocks.use(hash, async () => {
        const at = this.#now().toISOString()
        result.expired += Number(
          this.#transaction(() =>
            this.#database
              .prepare(
                "UPDATE attachments SET status='deleted',expired_at=expires_at WHERE sha256=? AND status='ready' AND expires_at<=? AND NOT EXISTS (SELECT 1 FROM media_run_pins p JOIN runs r ON r.id=p.run_id WHERE p.attachment_id=attachments.id AND p.process_id=? AND r.status IN ('pending','running'))",
              )
              .run(hash, at, mediaProcessId),
          ).changes,
        )
        if (this.#database.prepare("SELECT 1 FROM attachments WHERE sha256=? AND status='ready'").get(hash)) {
          this.#database
            .prepare(
              "UPDATE attachments SET purged_at=? WHERE sha256=? AND status='deleted' AND expires_at IS NOT NULL",
            )
            .run(at, hash)
          return
        }
        try {
          await unlink(join(this.#attachmentDirectory, hash))
          result.removed++
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            result.failed++
            return
          }
        }
        this.#database
          .prepare("UPDATE attachments SET purged_at=? WHERE sha256=? AND status='deleted' AND expires_at IS NOT NULL")
          .run(at, hash)
      })
    }
    return result
  }

  #assertAttachmentsIdle(conversationId: ConversationID) {
    // User-directed deletion also covers documents and tool references outside media pins.
    if (this.#database.prepare("SELECT id FROM runs WHERE status IN ('pending', 'running') LIMIT 1").get())
      throw new ActiveRunError(conversationId)
  }

  #collectAttachmentOrphans() {
    // Startup only: no uploads or materialization can overlap reference checks and unlink.
    // A single store must exclusively own this database and attachment directory.
    if (this.#database.prepare("SELECT id FROM runs WHERE status IN ('pending', 'running') LIMIT 1").get()) return
    let entries
    try {
      entries = readdirSync(this.#attachmentDirectory, { withFileTypes: true })
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return
      throw error
    }
    const referenced = this.#database.prepare(
      "SELECT id FROM attachments WHERE sha256 = ? AND status = 'ready' LIMIT 1",
    )
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const hash = /^[a-f0-9]{64}$/.test(entry.name)
      const temporary = /^[a-f0-9]{64}\.tmp-/.test(entry.name) && isEntityId(entry.name.slice(69))
      if ((!hash && !temporary) || (hash && referenced.get(entry.name))) continue
      unlinkSync(join(this.#attachmentDirectory, entry.name))
    }
  }

  retryRun(principal: string, input: RetryRunRequest): RetryRunResponse {
    assertRetryRunRequest(input)
    const requestFingerprint = fingerprint(input)
    return this.#transaction(() => {
      const recorded = this.#database
        .prepare(
          "SELECT fingerprint, run_id, event_id FROM retry_admissions WHERE principal = ? AND idempotency_key = ?",
        )
        .get(principal, input.idempotencyKey)
      if (recorded) {
        if (requiredString(recorded, "fingerprint") !== requestFingerprint)
          throw new IdempotencyConflictError(input.idempotencyKey)
        return {
          outcome: "exact-retry",
          run: this.#requireRun(requiredEntityId<RunID>(recorded, "run_id")),
          event: this.#requireEvent(requiredEntityId<EventID>(recorded, "event_id")),
        }
      }
      const source = this.#requireRun(input.sourceRunId)
      if (
        source.branchId !== input.branchId ||
        source.promptMessageId !== input.promptMessageId ||
        !magiRetryModelMatches(input, source) ||
        (input.magi
          ? source.status !== "completed"
          : source.status !== "failed" &&
            source.status !== "cancelled" &&
            source.status !== "interrupted" &&
            source.status !== "paused")
      )
        throw new RunStateError(source.id, source.status)
      const branch = this.#database
        .prepare("SELECT conversation_id, kind FROM branches WHERE id = ?")
        .get(input.branchId)
      if (branch?.kind === "research") throw new BranchNotFoundError(input.branchId)
      if (!branch || requiredString(branch, "conversation_id") !== input.conversationId)
        throw new BranchNotFoundError(input.branchId)
      if (
        !this.#database
          .prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL")
          .get(input.conversationId)
      )
        throw new ConversationNotFoundError(input.conversationId)
      if (
        this.#database
          .prepare(
            "SELECT id FROM runs WHERE branch_id = ? AND (status IN ('pending', 'running') OR (status='paused' AND pause_reason IN ('magi_question','question')))",
          )
          .get(input.branchId)
      )
        throw new ActiveRunError(input.branchId)
      const prompt = this.#database
        .prepare("SELECT sequence, role, status, hidden FROM messages WHERE id = ? AND branch_id = ?")
        .get(input.promptMessageId, input.branchId)
      const staged = optionalNumber(
        this.#database
          .prepare("SELECT staged_boundary_sequence FROM branch_revert_state WHERE branch_id = ?")
          .get(input.branchId),
        "staged_boundary_sequence",
      )
      if (
        !prompt ||
        requiredString(prompt, "role") !== "user" ||
        requiredString(prompt, "status") !== "complete" ||
        requiredNumber(prompt, "hidden") === 1 ||
        (staged !== undefined && requiredNumber(prompt, "sequence") >= staged)
      )
        throw new RunStateError(source.id, source.status)
      const createdAt = this.#now().toISOString()
      const attemptRow = this.#database
        .prepare("SELECT COALESCE(MAX(attempt), 0) + 1 AS attempt FROM runs WHERE prompt_message_id = ?")
        .get(input.promptMessageId)
      const attempt = requiredNumber(attemptRow!, "attempt")
      const variant = input.magi ? source.variant : input.variant
      const run: RunRecord = {
        id: input.runId,
        branchId: input.branchId,
        promptMessageId: input.promptMessageId,
        model: input.model,
        ...(variant ? { variant } : {}),
        attempt,
        retryOfRunId: source.id,
        status: "pending",
        pauseRequested: false,
        checkpointRevision: 0,
        executionGeneration: 0,
        createdAt,
        ...(input.magi
          ? {
              checkpoint: createMagiCheckpoint(
                this.getChatSettings().magi,
                source,
                this.getConversation(input.conversationId)!,
              ),
            }
          : {}),
      }
      this.#reserveEntityId(run.id, "run")
      this.#database
        .prepare(
          `INSERT INTO runs (id, branch_id, prompt_message_id, assistant_message_id, status, provider, model, variant, attempt, retry_of_run_id, protocol, error_code, error_message, created_at, started_at, completed_at) VALUES (?, ?, ?, NULL, 'pending', ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL)`,
        )
        .run(
          run.id,
          run.branchId,
          run.promptMessageId,
          run.model.provider,
          run.model.model,
          run.variant ?? null,
          run.attempt,
          source.id,
          modelProtocol(run.model),
          run.createdAt,
        )
      this.#database
        .prepare("INSERT INTO run_system_prompts(run_id,snapshot_json) VALUES (?,?)")
        .run(run.id, JSON.stringify(this.#effectiveSystemPrompt(input.conversationId)))
      if (run.checkpoint)
        this.#database
          .prepare("UPDATE runs SET checkpoint_json=? WHERE id=?")
          .run(JSON.stringify(run.checkpoint), run.id)
      const event = this.#insertEvent(
        input.conversationId,
        "retry-admitted",
        {
          runId: run.id,
          sourceRunId: source.id,
          promptMessageId: run.promptMessageId,
          model: modelJson(run.model),
          ...(run.variant ? { variant: run.variant } : {}),
        },
        createdAt,
      )
      this.#database
        .prepare(
          "INSERT INTO retry_admissions (principal, idempotency_key, fingerprint, run_id, event_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(principal, input.idempotencyKey, requestFingerprint, run.id, event.id, createdAt)
      this.#database
        .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .run(createdAt, input.conversationId)
      return { outcome: "applied", run, event }
    })
  }

  undo(input: RevertRequest): RevertResponse {
    return this.#stageRevert(input, "undo")
  }
  redo(input: RevertRequest): RevertResponse {
    return this.#stageRevert(input, "redo")
  }
  revert(input: RevertRequest): RevertResponse {
    return this.#stageRevert(input, "revert")
  }

  #stageRevert(input: RevertRequest, operation: "undo" | "redo" | "revert"): RevertResponse {
    assertRevertRequest(input)
    return this.#transaction(() => {
      if (
        this.#database
          .prepare(
            "SELECT id FROM runs WHERE branch_id = ? AND (status IN ('pending', 'running') OR (status='paused' AND pause_reason IN ('magi_question','question')))",
          )
          .get(input.branchId)
      )
        throw new ActiveRunError(input.branchId)
      const branch = this.#database.prepare("SELECT conversation_id FROM branches WHERE id = ?").get(input.branchId)
      if (!branch || requiredString(branch, "conversation_id") !== input.conversationId)
        throw new BranchNotFoundError(input.branchId)
      const state = this.#database.prepare("SELECT * FROM branch_revert_state WHERE branch_id = ?").get(input.branchId)
      const staged = optionalNumber(state, "staged_boundary_sequence")
      const committed = optionalNumber(state, "committed_boundary_sequence")
      let next: number | undefined
      if (operation === "redo") {
        const redo = this.#database
          .prepare("SELECT sequence FROM branch_revert_history WHERE branch_id = ? ORDER BY id DESC LIMIT 1")
          .get(input.branchId)
        next = redo ? requiredNumber(redo, "sequence") : undefined
        if (redo)
          this.#database
            .prepare(
              "DELETE FROM branch_revert_history WHERE branch_id = ? AND id = (SELECT MAX(id) FROM branch_revert_history WHERE branch_id = ?)",
            )
            .run(input.branchId, input.branchId)
      } else if (operation === "revert") {
        next = this.#targetSequence(input.branchId, input.messageId)
        this.#database.prepare("DELETE FROM branch_revert_history WHERE branch_id = ?").run(input.branchId)
      } else {
        const upper = staged ?? committed ?? Number.MAX_SAFE_INTEGER
        const row = this.#database
          .prepare(
            "SELECT sequence FROM messages WHERE branch_id = ? AND role = 'user' AND status = 'complete' AND sequence < ? ORDER BY sequence DESC LIMIT 1",
          )
          .get(input.branchId, upper)
        next = row ? requiredNumber(row, "sequence") : undefined
        if (staged !== undefined)
          this.#database
            .prepare("INSERT INTO branch_revert_history (branch_id, sequence) VALUES (?, ?)")
            .run(input.branchId, staged)
      }
      const now = this.#now().toISOString()
      this.#database
        .prepare(
          "INSERT INTO branch_revert_state (branch_id, staged_boundary_sequence, committed_boundary_sequence) VALUES (?, ?, ?) ON CONFLICT(branch_id) DO UPDATE SET staged_boundary_sequence = excluded.staged_boundary_sequence, committed_boundary_sequence = excluded.committed_boundary_sequence",
        )
        .run(input.branchId, next ?? null, committed ?? null)
      const snapshot = this.#getConversation(input.conversationId)
      if (!snapshot) throw new ConversationNotFoundError(input.conversationId)
      const boundary = snapshot.revertBoundaries?.find((item) => item.branchId === input.branchId)
      this.#insertEvent(
        input.conversationId,
        "revert-staged",
        {
          branchId: input.branchId,
          ...(boundary
            ? { messageId: boundary.messageId, sequence: boundary.sequence, mode: boundary.mode }
            : { cleared: true }),
        },
        now,
      )
      return { ...(boundary ? { boundary } : {}), snapshot }
    })
  }

  #targetSequence(branchId: string, messageId: string | undefined) {
    if (!messageId) throw new TypeError("Revert target is required")
    const row = this.#database
      .prepare("SELECT sequence FROM messages WHERE id = ? AND branch_id = ? AND role = 'user' AND status = 'complete'")
      .get(messageId, branchId)
    if (!row) throw new MessageNotFoundError(messageId)
    return requiredNumber(row, "sequence")
  }

  #commitStagedRevert(branchId: string) {
    const state = this.#database
      .prepare("SELECT staged_boundary_sequence FROM branch_revert_state WHERE branch_id = ?")
      .get(branchId)
    const staged = optionalNumber(state, "staged_boundary_sequence")
    if (staged === undefined) return
    this.#database.prepare("UPDATE messages SET hidden = 1 WHERE branch_id = ? AND sequence >= ?").run(branchId, staged)
    this.#database.prepare("DELETE FROM branch_revert_history WHERE branch_id = ?").run(branchId)
    this.#database
      .prepare(
        "UPDATE branch_revert_state SET staged_boundary_sequence = NULL, committed_boundary_sequence = NULL WHERE branch_id = ?",
      )
      .run(branchId)
  }

  claimRun(id: RunID): ClaimRunResponse {
    if (!isEntityId(id)) throw new TypeError("Invalid run ID")
    return this.#transaction(() => {
      const run = this.#requireRun(id)
      const conversationId = this.#conversationIdForBranch(run.branchId)
      if (
        !this.#database.prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL").get(conversationId)
      )
        throw new ConversationNotFoundError(conversationId)
      if (run.status === "running") return { outcome: "already-running", run }
      if (run.status !== "pending") return { outcome: "terminal", run }

      const startedAt = this.#now().toISOString()
      this.#database.prepare("UPDATE runs SET status = 'running', started_at = ? WHERE id = ?").run(startedAt, id)
      this.#database.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(startedAt, conversationId)
      const started = { ...run, status: "running", startedAt } as const
      this.#insertEvent(
        conversationId,
        "run-started",
        { runId: id, status: started.status, ...(started.variant ? { variant: started.variant } : {}) },
        startedAt,
      )
      return { outcome: "claimed", run: started }
    })
  }

  completeRun(id: RunID, input: CompleteRunRequest): CompleteRunResponse {
    if (!isEntityId(id)) throw new TypeError("Invalid run ID")
    assertCompleteRunRequest(input)
    const completionFingerprint = fingerprint(input)

    return this.#transaction(() => {
      const runRow = this.#database.prepare("SELECT * FROM runs WHERE id = ?").get(id)
      if (!runRow) throw new RunNotFoundError(id)
      const run = mapRun(runRow)
      if (run.status === "completed") {
        if (optionalString(runRow, "completion_fingerprint") !== completionFingerprint)
          throw new RunStateError(id, run.status)
        return this.#requireCompletion(runRow)
      }
      if (run.status !== "running") throw new RunStateError(id, run.status)
      if (run.model.provider !== input.provider || run.model.model !== input.model)
        throw new RunStateError(id, run.status)

      const completedAt = this.#now().toISOString()
      const conversationId = this.#conversationIdForBranch(run.branchId)
      const sequenceRow = this.#database
        .prepare("SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM messages WHERE branch_id = ?")
        .get(run.branchId)
      if (!sequenceRow) throw new Error("Failed to allocate message sequence")

      const message: MessageRecord = {
        id: input.assistantMessageId,
        branchId: run.branchId,
        runId: id,
        sequence: requiredNumber(sequenceRow, "sequence"),
        role: "assistant",
        status: "complete",
        provider: input.provider,
        model: input.model,
        finishReason: input.finishReason,
        ...(input.usage ? { usage: input.usage } : {}),
        ...(input.providerMetadata ? { providerMetadata: input.providerMetadata } : {}),
        createdAt: completedAt,
        completedAt,
      }
      const parts = input.parts.map(
        (part, sequence): PartRecord => ({
          id: part.id,
          messageId: message.id,
          sequence,
          content: part.content,
          createdAt: completedAt,
        }),
      )

      this.#reserveEntityId(message.id, "message")
      parts.forEach((part) => this.#reserveEntityId(part.id, "part"))
      this.#database
        .prepare(
          `INSERT INTO messages
             (id, branch_id, run_id, sequence, role, status, provider, model, finish_reason, usage_json,
              provider_metadata_json, created_at, completed_at)
           VALUES (?, ?, ?, ?, 'assistant', 'complete', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.branchId,
          message.runId ?? null,
          message.sequence,
          message.provider ?? null,
          message.model ?? null,
          message.finishReason ?? null,
          message.usage ? JSON.stringify(message.usage) : null,
          message.providerMetadata ? JSON.stringify(message.providerMetadata) : null,
          message.createdAt,
          message.completedAt ?? null,
        )
      const insertPart = this.#database.prepare(
        "INSERT INTO parts (id, message_id, sequence, type, content_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      parts.forEach((part) =>
        insertPart.run(
          part.id,
          part.messageId,
          part.sequence,
          part.content.type,
          JSON.stringify(part.content),
          part.createdAt,
        ),
      )
      this.#database
        .prepare(
          `UPDATE runs SET status = 'completed', assistant_message_id = ?, completion_fingerprint = ?, completed_at = ?
           WHERE id = ?`,
        )
        .run(message.id, completionFingerprint, completedAt, id)
      this.#database.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(completedAt, conversationId)
      const completedRun: RunRecord = { ...run, assistantMessageId: message.id, status: "completed", completedAt }
      const event = this.#insertEvent(
        conversationId,
        "run-finished",
        {
          runId: id,
          status: completedRun.status,
          assistantMessageId: message.id,
          partIds: parts.map((part) => part.id),
        },
        completedAt,
      )
      this.#database.prepare("UPDATE runs SET completion_event_id = ? WHERE id = ?").run(event.id, id)
      return { message, parts, run: completedRun, event }
    })
  }

  persistToolCalls(id: RunID, input: PersistToolCallsRequest) {
    if (!isEntityId(id) || !isPersistToolCallsRequest(input)) throw new TypeError("Invalid tool-call checkpoint")
    return this.#transaction(() => {
      const run = this.#requireRun(id)
      if (run.status !== "running") throw new RunStateError(id, run.status)
      if (input.calls.length === 0) throw new TypeError("Tool-call checkpoint must not be empty")
      const existing = input.calls.map((call) =>
        this.#database
          .prepare("SELECT * FROM tool_calls WHERE run_id = ? AND tool_call_id = ?")
          .get(id, call.toolCallId),
      )
      if (existing.every(Boolean)) {
        for (const [index, row] of existing.entries()) {
          const call = input.calls[index]!
          if (
            requiredString(row!, "name") !== call.name ||
            fingerprint(requiredJson(row!, "input_json")) !== fingerprint(call.input) ||
            requiredEntityId<MessageID>(row!, "assistant_message_id") !== input.assistantMessageId
          )
            throw new ToolCallStateError(call.toolCallId, "Tool call checkpoint conflicts with existing data")
        }
        const message = this.#requireMessage(input.assistantMessageId)
        const parts = this.#database
          .prepare("SELECT * FROM parts WHERE message_id = ? ORDER BY sequence")
          .all(message.id)
          .map(mapPart)
        if (fingerprint(parts.map(({ id, content }) => ({ id, content }))) !== fingerprint(toolCheckpointParts(input)))
          throw new ToolCallStateError(input.calls[0]!.toolCallId, "Tool call checkpoint conflicts with existing data")
        if (fingerprint(message.providerMetadata ?? null) !== fingerprint(input.providerMetadata ?? null))
          throw new ToolCallStateError(input.calls[0]!.toolCallId, "Tool call checkpoint conflicts with existing data")
        return { message, parts, toolCallIds: input.calls.map((call) => call.toolCallId) }
      }
      if (existing.some(Boolean))
        throw new ToolCallStateError(
          input.calls.find((_, index) => !existing[index])?.toolCallId ?? "",
          "Incomplete tool-call checkpoint",
        )
      const createdAt = this.#now().toISOString()
      const sequenceRow = this.#database
        .prepare("SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM messages WHERE branch_id = ?")
        .get(run.branchId)
      const message: MessageRecord = {
        id: input.assistantMessageId,
        branchId: run.branchId,
        runId: id,
        sequence: requiredNumber(sequenceRow!, "sequence"),
        role: "assistant",
        status: "complete",
        provider: run.model.provider,
        model: run.model.model,
        finishReason: "tool-calls",
        ...(input.providerMetadata === undefined ? {} : { providerMetadata: input.providerMetadata }),
        createdAt,
        completedAt: createdAt,
      }
      const parts = toolCheckpointParts(input).map(
        (part, sequence): PartRecord => ({
          id: part.id,
          messageId: message.id,
          sequence,
          content: part.content,
          createdAt,
        }),
      )
      this.#reserveEntityId(message.id, "message")
      parts.forEach((part) => this.#reserveEntityId(part.id, "part"))
      this.#database
        .prepare(
          `INSERT INTO messages (id, branch_id, run_id, sequence, role, status, provider, model, finish_reason, provider_metadata_json, created_at, completed_at)
           VALUES (?, ?, ?, ?, 'assistant', 'complete', ?, ?, 'tool-calls', ?, ?, ?)`,
        )
        .run(
          message.id,
          message.branchId,
          message.runId ?? null,
          message.sequence,
          message.provider ?? null,
          message.model ?? null,
          message.providerMetadata === undefined ? null : JSON.stringify(message.providerMetadata),
          message.createdAt,
          message.completedAt ?? null,
        )
      const insertPart = this.#database.prepare(
        "INSERT INTO parts (id, message_id, sequence, type, content_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      const insertCall = this.#database.prepare(
        "INSERT INTO tool_calls (run_id, tool_call_id, assistant_message_id, name, input_json, status, result_json, result_message_id) VALUES (?, ?, ?, ?, ?, 'running', NULL, NULL)",
      )
      parts.forEach((part) => {
        insertPart.run(
          part.id,
          part.messageId,
          part.sequence,
          part.content.type,
          JSON.stringify(part.content),
          part.createdAt,
        )
      })
      input.calls.forEach((call) => {
        insertCall.run(id, call.toolCallId, message.id, call.name, JSON.stringify(call.input))
      })
      this.#insertEvent(
        this.#conversationIdForBranch(run.branchId),
        "tool-calls-persisted",
        {
          runId: id,
          assistantMessageId: message.id,
          toolCallIds: input.calls.map((call) => call.toolCallId),
        },
        createdAt,
      )
      return { message, parts, toolCallIds: input.calls.map((call) => call.toolCallId) }
    })
  }

  settleToolCall(id: RunID, input: SettleToolCallRequest, write?: MemoryWrite) {
    if (!isEntityId(id) || !isSettleToolCallRequest(input)) throw new TypeError("Invalid tool-result settlement")
    return this.#transaction(() => {
      const row = this.#database
        .prepare("SELECT * FROM tool_calls WHERE run_id = ? AND tool_call_id = ?")
        .get(id, input.toolCallId)
      if (!row) throw new ToolCallStateError(input.toolCallId, "Tool call checkpoint was not found")
      const status = requiredString(row, "status")
      if (status === "settled") {
        if (JSON.stringify(requiredJson(row, "result_json")) !== JSON.stringify(input.result))
          throw new ToolCallStateError(input.toolCallId, "Tool result conflicts with existing settlement")
        const message = this.#requireMessage(requiredEntityId<MessageID>(row, "result_message_id"))
        const part = this.#database.prepare("SELECT * FROM parts WHERE message_id = ?").get(message.id)
        if (!part) throw new Error("Settled tool call references missing result part")
        return { message, part: mapPart(part), result: input.result }
      }
      if (status !== "running") throw new ToolCallStateError(input.toolCallId, `Unexpected tool call state: ${status}`)
      const run = this.#requireRun(id)
      if (run.status !== "running") throw new RunStateError(id, run.status)
      const createdAt = this.#now().toISOString()
      if (write) {
        if (requiredString(row, "name") !== "memory" || run.executionGeneration !== write.generation)
          throw new ToolCallStateError(input.toolCallId, "Invalid memory settlement")
        const current = this.getChatSettings().memory!
        if (current.enabled && current.revision + 1 === write.memory.revision)
          this.#writeMemory(write.memory, createdAt)
        else input = { ...input, result: { saved: false } }
      }
      const sequenceRow = this.#database
        .prepare("SELECT COALESCE(MAX(sequence), -1) + 1 AS sequence FROM messages WHERE branch_id = ?")
        .get(run.branchId)
      const message: MessageRecord = {
        id: this.#createId() as MessageID,
        branchId: run.branchId,
        runId: id,
        sequence: requiredNumber(sequenceRow!, "sequence"),
        role: "tool",
        status: "complete",
        createdAt,
        completedAt: createdAt,
      }
      const part: PartRecord = {
        id: this.#createId() as PartID,
        messageId: message.id,
        sequence: 0,
        content: {
          type: "tool-result",
          toolCallId: input.toolCallId,
          name: requiredString(row, "name"),
          result: input.result,
          ...(input.providerExecuted === undefined ? {} : { providerExecuted: input.providerExecuted }),
        },
        createdAt,
      }
      this.#reserveEntityId(message.id, "message")
      this.#reserveEntityId(part.id, "part")
      this.#database
        .prepare(
          "INSERT INTO messages (id, branch_id, run_id, sequence, role, status, created_at, completed_at) VALUES (?, ?, ?, ?, 'tool', 'complete', ?, ?)",
        )
        .run(
          message.id,
          message.branchId,
          message.runId ?? null,
          message.sequence,
          message.createdAt,
          message.completedAt ?? null,
        )
      this.#database
        .prepare(
          "INSERT INTO parts (id, message_id, sequence, type, content_json, created_at) VALUES (?, ?, 0, 'tool-result', ?, ?)",
        )
        .run(part.id, part.messageId, JSON.stringify(part.content), part.createdAt)
      this.#database
        .prepare(
          "UPDATE tool_calls SET status = 'settled', result_json = ?, result_message_id = ? WHERE run_id = ? AND tool_call_id = ?",
        )
        .run(JSON.stringify(input.result), message.id, id, input.toolCallId)
      this.#insertEvent(
        this.#conversationIdForBranch(run.branchId),
        "tool-result-settled",
        { runId: id, toolCallId: input.toolCallId, messageId: message.id },
        createdAt,
      )
      return { message, part, result: input.result }
    })
  }

  finishRun(id: RunID, input: FinishRunRequest): RunRecord {
    if (!isEntityId(id)) throw new TypeError("Invalid run ID")
    assertFinishRunRequest(input)
    return this.#transaction(() => this.#finishRun(id, input))
  }

  #finishRun(id: RunID, input: FinishRunRequest): RunRecord {
    const run = this.#requireRun(id)
    if (
      run.status !== "pending" &&
      run.status !== "running" &&
      !(
        run.status === "paused" &&
        (run.checkpoint?.magi || run.pauseReason === "question") &&
        input.status === "cancelled"
      )
    ) {
      if (run.status === input.status && run.errorCode === input.errorCode && run.errorMessage === input.errorMessage)
        return run
      throw new RunStateError(id, run.status)
    }

    const completedAt = this.#now().toISOString()
    const conversationId = this.#conversationIdForBranch(run.branchId)
    this.#database
      .prepare("UPDATE runs SET status = ?, error_code = ?, error_message = ?, completed_at = ? WHERE id = ?")
      .run(input.status, input.errorCode ?? null, input.errorMessage ?? null, completedAt, id)
    this.#database.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(completedAt, conversationId)
    const finished: RunRecord = {
      ...run,
      status: input.status,
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
      completedAt,
    }
    this.#insertEvent(
      conversationId,
      "run-finished",
      {
        runId: id,
        status: finished.status,
        ...(finished.errorCode ? { errorCode: finished.errorCode } : {}),
        ...(finished.errorMessage ? { errorMessage: finished.errorMessage } : {}),
      },
      completedAt,
    )
    return finished
  }

  listConversationEvents(conversationId: ConversationID, afterCursor = 0): ReadonlyArray<ConversationEventRecord> {
    return this.#database
      .prepare("SELECT * FROM conversation_events WHERE conversation_id = ? AND cursor > ? ORDER BY cursor")
      .all(conversationId, afterCursor)
      .map(mapEvent)
  }

  subscribeConversationEvents(listener: (event: ConversationEventRecord) => void) {
    this.#eventListeners.add(listener)
    return () => this.#eventListeners.delete(listener)
  }

  close() {
    if (this.#closed) return
    if (this.#uploads.size || this.#archives.size || this.#reads.size || this.#cleaning)
      throw new Error("Await store.shutdown() before closing active file operations")
    this.#closed = true
    this.#shutdown.abort()
    this.#eventListeners.clear()
    this.#database.close()
    this.#releaseOwnership()
  }

  async shutdown() {
    this.#shutdown.abort()
    await Promise.allSettled(this.#uploads)
    await Promise.allSettled(this.#archives)
    await Promise.allSettled(this.#reads)
    if (this.#cleaning) await this.#cleaning.catch(() => {})
    this.close()
  }

  #transcriptPage(id: ConversationID, page: TranscriptPage): ConversationSnapshot | undefined {
    const row = this.#database.prepare("SELECT * FROM conversations WHERE id=? AND deleted_at IS NULL").get(id)
    if (!row) return undefined
    const main = this.#database
      .prepare("SELECT * FROM branches WHERE conversation_id=? AND kind='conversation'")
      .get(id)
    if (!main) return undefined
    const branch = mapBranch(main)
    const revert = this.#database
      .prepare(
        `SELECT m.id,m.sequence,s.staged_boundary_sequence,
      (SELECT count(*) FROM messages WHERE branch_id=s.branch_id AND sequence>=m.sequence) AS reverted
      FROM branch_revert_state s JOIN messages m ON m.branch_id=s.branch_id
      AND m.sequence=coalesce(s.staged_boundary_sequence,s.committed_boundary_sequence) WHERE s.branch_id=?`,
      )
      .get(branch.id)
    const limit = page.latestOnly ? 1 : 3
    const end = Math.min(
      page.before ?? Number.MAX_SAFE_INTEGER,
      optionalNumber(revert, "staged_boundary_sequence") ?? Number.MAX_SAFE_INTEGER,
    )
    const prompts = this.#database
      .prepare(
        `SELECT * FROM messages WHERE branch_id=? AND role='user' AND hidden=0
      AND sequence<? ORDER BY sequence DESC LIMIT ?`,
      )
      .all(branch.id, end, limit + 1)
      .map(mapMessage)
    const selected = prompts.slice(0, limit)
    const before = prompts.length > limit ? selected.at(-1)?.sequence : undefined
    // An older prompt can own the current retry or an explicitly linked review/child.
    if (page.before === undefined && before !== undefined) {
      const extra = this.#database
        .prepare(
          `SELECT m.* FROM messages m
        WHERE m.branch_id=? AND m.hidden=0 AND m.sequence<? AND m.id IN (
          SELECT prompt_message_id FROM (SELECT prompt_message_id,attempt FROM runs WHERE branch_id=?
            ORDER BY status IN ('pending','running') DESC,created_at DESC,attempt DESC,id DESC LIMIT 1) WHERE attempt>1
          UNION SELECT prompt_message_id FROM runs WHERE id=? OR id=(SELECT parent_run_id FROM branches WHERE id=?)
        )`,
        )
        .all(branch.id, before, branch.id, page.target ?? null, page.target ?? null)
      selected.push(...extra.map(mapMessage))
    }
    const promptIds = JSON.stringify(selected.map(({ id }) => id))
    const runs = this.#database
      .prepare(
        "SELECT * FROM runs INDEXED BY prompt_runs WHERE prompt_message_id IN (SELECT value FROM json_each(?)) AND branch_id=?",
      )
      .all(promptIds, branch.id)
      .map(mapRun)
    const runIds = JSON.stringify(runs.map(({ id }) => id))
    const children = this.#database
      .prepare(
        `SELECT * FROM branches WHERE parent_run_id IN (SELECT value FROM json_each(?))
      AND conversation_id=? ORDER BY created_at,id`,
      )
      .all(runIds, id)
      .map(mapBranch)
    const messages = [
      ...selected,
      ...this.#database
        .prepare(
          `SELECT * FROM messages INDEXED BY run_messages WHERE run_id IN (SELECT value FROM json_each(?))
      AND branch_id=? AND hidden=0`,
        )
        .all(runIds, branch.id)
        .map(mapMessage),
      // Older archives can contain assistant/tool rows without a run ID.
      ...this.#database
        .prepare(
          `SELECT * FROM messages WHERE branch_id=? AND sequence>=? AND sequence<?
           AND role!='user' AND run_id IS NULL AND hidden=0`,
        )
        .all(branch.id, before ?? prompts.at(-1)?.sequence ?? end, end)
        .map(mapMessage),
    ].sort((a, b) => a.sequence - b.sequence)
    for (const child of children) {
      messages.push(
        ...this.#database
          .prepare("SELECT * FROM messages WHERE branch_id=? ORDER BY sequence")
          .all(child.id)
          .map(mapMessage),
      )
      runs.push(...this.#database.prepare("SELECT * FROM runs WHERE branch_id=?").all(child.id).map(mapRun))
    }
    const parts = this.#database.prepare("SELECT * FROM parts WHERE message_id=? ORDER BY sequence")
    const topicId = optionalEntityId<TopicID>(row, "topic_id")
    return {
      conversation: mapConversation(row),
      ...(topicId ? { topic: this.getTopic(topicId) } : {}),
      branches: [branch, ...children],
      messages: messages.map((message) => ({ message, parts: parts.all(message.id).map(mapPart) })),
      runs: runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
      history: { before, previous: prompts[limit]?.id, reverted: optionalNumber(revert, "reverted") ?? 0 },
      ...(revert
        ? {
            revertBoundaries: [
              {
                branchId: branch.id,
                messageId: requiredEntityId<MessageID>(revert, "id"),
                sequence: requiredNumber(revert, "sequence"),
                mode: revert.staged_boundary_sequence === null ? "committed" : "staged",
              },
            ],
          }
        : {}),
    }
  }

  #getConversation(id: ConversationID): ConversationSnapshot | undefined {
    const conversationRow = this.#database
      .prepare("SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL")
      .get(id)
    if (!conversationRow) return undefined
    const topicId = optionalEntityId<TopicID>(conversationRow, "topic_id")

    const branches = this.#database
      .prepare("SELECT * FROM branches WHERE conversation_id = ? ORDER BY created_at, id")
      .all(id)
      .map(mapBranch)
    const messages = this.#database
      .prepare(
        `SELECT messages.* FROM messages
         JOIN branches ON branches.id = messages.branch_id
         WHERE branches.conversation_id = ?
         ORDER BY branches.created_at, branches.id, messages.sequence`,
      )
      .all(id)
      .map(mapMessage)
    const parts = this.#database
      .prepare(
        `SELECT parts.* FROM parts
         JOIN messages ON messages.id = parts.message_id
         JOIN branches ON branches.id = messages.branch_id
         WHERE branches.conversation_id = ?
         ORDER BY messages.sequence, parts.sequence`,
      )
      .all(id)
      .map(mapPart)
    const partsByMessage = parts.reduce((grouped, part) => {
      grouped.set(part.messageId, [...(grouped.get(part.messageId) ?? []), part])
      return grouped
    }, new Map<MessageID, Array<PartRecord>>())
    const runs = this.#database
      .prepare(
        `SELECT runs.* FROM runs
         JOIN branches ON branches.id = runs.branch_id
         WHERE branches.conversation_id = ?
         ORDER BY runs.created_at, runs.id`,
      )
      .all(id)
      .map(mapRun)

    const revertBoundaries = branches.flatMap((branch): ReadonlyArray<RevertBoundary> => {
      const state = this.#database
        .prepare(
          "SELECT staged_boundary_sequence, committed_boundary_sequence FROM branch_revert_state WHERE branch_id = ?",
        )
        .get(branch.id)
      const staged = optionalNumber(state, "staged_boundary_sequence")
      const committed = optionalNumber(state, "committed_boundary_sequence")
      const sequence = staged ?? committed
      if (sequence === undefined) return []
      const message = this.#database
        .prepare("SELECT id FROM messages WHERE branch_id = ? AND sequence = ?")
        .get(branch.id, sequence)
      if (!message) return []
      return [
        {
          branchId: branch.id,
          messageId: requiredEntityId<MessageID>(message, "id"),
          sequence,
          mode: staged === undefined ? "committed" : "staged",
        },
      ]
    })

    return {
      conversation: mapConversation(conversationRow),
      ...(topicId ? { topic: this.getTopic(topicId) } : {}),
      branches,
      messages: messages.map((message): MessageWithParts => ({ message, parts: partsByMessage.get(message.id) ?? [] })),
      runs,
      ...(revertBoundaries.length > 0 ? { revertBoundaries } : {}),
    }
  }

  #effectiveSystemPrompt(conversationId: ConversationID): SystemPromptSnapshot {
    const conversation = this.#database.prepare("SELECT topic_id FROM conversations WHERE id=?").get(conversationId)
    const settings = this.#database.prepare("SELECT global_system_prompt FROM chat_settings WHERE id=1").get()
    const topicId = optionalEntityId<TopicID>(conversation ?? {}, "topic_id")
    const topic = topicId
      ? this.#database.prepare("SELECT system_prompt FROM topics WHERE id=?").get(topicId)
      : undefined
    const global = optionalString(settings ?? {}, "global_system_prompt")
    const topicPrompt = optionalString(topic ?? {}, "system_prompt")
    const session = this.getLocalSessionPrompt(conversationId)
    return {
      builtIn: builtInSystemPrompt,
      ...(global ? { global } : {}),
      ...(topicPrompt ? { topic: topicPrompt } : {}),
      ...(session ? { session } : {}),
    }
  }

  #storeRunSystemPrompt(runId: RunID, conversationId: ConversationID) {
    this.#database
      .prepare("INSERT INTO run_system_prompts(run_id,snapshot_json) VALUES (?,?)")
      .run(runId, JSON.stringify(this.#effectiveSystemPrompt(conversationId)))
  }

  #reserveEntityId(
    id: EntityID,
    type: "conversation" | "topic" | "branch" | "message" | "part" | "run" | "event" | "attachment",
  ) {
    if (!isEntityId(id)) throw new TypeError(`Invalid ${type} ID`)
    if (this.#database.prepare("SELECT id FROM entity_ids WHERE id = ?").get(id)) throw new EntityIdConflictError(id)
    this.#database.prepare("INSERT INTO entity_ids (id, entity_type) VALUES (?, ?)").run(id, type)
  }

  #insertEvent(
    conversationId: ConversationID,
    type: ConversationEventRecord["type"],
    data: JsonValue,
    createdAt: string,
  ): ConversationEventRecord {
    const id = this.#createId() as EventID
    this.#reserveEntityId(id, "event")
    const result = this.#database
      .prepare(
        "INSERT INTO conversation_events (id, conversation_id, type, data_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, conversationId, type, JSON.stringify(data), createdAt)
    const event = { cursor: Number(result.lastInsertRowid), id, conversationId, type, data, createdAt }
    this.#transactionEvents?.push(event)
    return event
  }

  #requireMessage(id: MessageID) {
    const row = this.#database.prepare("SELECT * FROM messages WHERE id = ?").get(id)
    if (!row) throw new Error(`Idempotency record references missing message: ${id}`)
    return mapMessage(row)
  }

  #requirePart(id: PartID) {
    const row = this.#database.prepare("SELECT * FROM parts WHERE id = ?").get(id)
    if (!row) throw new Error(`Idempotency record references missing part: ${id}`)
    return mapPart(row)
  }

  #requireRun(id: RunID) {
    const row = this.#database.prepare("SELECT * FROM runs WHERE id = ?").get(id)
    if (!row) throw new RunNotFoundError(id)
    return mapRun(row)
  }

  #requireEvent(id: EventID) {
    const row = this.#database.prepare("SELECT * FROM conversation_events WHERE id = ?").get(id)
    if (!row) throw new Error(`Idempotency record references missing event: ${id}`)
    return mapEvent(row)
  }

  #latestRunEvent(runId: RunID, type: ConversationEventRecord["type"]) {
    const row = this.#database
      .prepare(
        "SELECT * FROM conversation_events WHERE type = ? AND json_extract(data_json, '$.runId') = ? ORDER BY cursor DESC LIMIT 1",
      )
      .get(type, runId)
    if (!row) throw new Error(`Run event not found: ${runId}`)
    return mapEvent(row)
  }

  #requireCompletion(runRow: SqlRow): CompleteRunResponse {
    const message = this.#requireMessage(requiredEntityId<MessageID>(runRow, "assistant_message_id"))
    const parts = this.#database
      .prepare("SELECT * FROM parts WHERE message_id = ? ORDER BY sequence")
      .all(message.id)
      .map(mapPart)
    return {
      message,
      parts,
      run: mapRun(runRow),
      event: this.#requireEvent(requiredEntityId<EventID>(runRow, "completion_event_id")),
    }
  }

  #conversationIdForBranch(id: BranchID) {
    const row = this.#database.prepare("SELECT conversation_id FROM branches WHERE id = ?").get(id)
    if (!row) throw new Error(`Run references missing branch: ${id}`)
    return requiredEntityId<ConversationID>(row, "conversation_id")
  }

  #readTransaction<Result>(execute: () => Result): Result {
    if (this.#transactionEvents) return execute()
    this.#database.exec("BEGIN")
    try {
      const result = execute()
      this.#database.exec("COMMIT")
      return result
    } catch (error) {
      this.#database.exec("ROLLBACK")
      throw error
    }
  }

  #transaction<Result>(execute: () => Result): Result {
    if (this.#transactionEvents) {
      if (this.#transactionContext.getStore()) return execute()
      throw new Error("Another write transaction is active")
    }
    this.#transactionEvents = []
    let started = false
    let result: Result
    let events: ReadonlyArray<ConversationEventRecord>
    try {
      this.#database.exec("BEGIN IMMEDIATE")
      started = true
      const pinAt = this.#now().toISOString()
      result = execute()
      this.#syncMediaPins(pinAt)
      this.#database.exec("COMMIT")
      started = false
      events = this.#transactionEvents
    } catch (error) {
      if (started) this.#database.exec("ROLLBACK")
      throw error
    } finally {
      this.#transactionEvents = undefined
    }
    events.forEach((event) => this.#publishEvent(event))
    return result
  }

  async #transactionAsync<Result>(execute: () => Promise<Result>): Promise<Result> {
    if (this.#transactionEvents) {
      if (this.#transactionContext.getStore()) return execute()
      throw new Error("Another write transaction is active")
    }
    this.#transactionEvents = []
    let started = false
    try {
      this.#database.exec("BEGIN IMMEDIATE")
      started = true
      const pinAt = this.#now().toISOString()
      const result = await this.#transactionContext.run(true, execute)
      this.#syncMediaPins(pinAt)
      this.#database.exec("COMMIT")
      started = false
      const events = this.#transactionEvents
      events.forEach((event) => this.#publishEvent(event))
      return result
    } catch (error) {
      if (started) this.#database.exec("ROLLBACK")
      throw error
    } finally {
      this.#transactionEvents = undefined
    }
  }

  #publishEvent(event: ConversationEventRecord) {
    this.#eventListeners.forEach((listener) => {
      try {
        listener(event)
      } catch {
        // A subscriber cannot invalidate a storage transaction that already committed.
      }
    })
  }

  #syncMediaPins(pinAt: string) {
    if (
      !this.#hasTable("media_run_pins") ||
      !this.#hasTable("attachments") ||
      this.#database.prepare("PRAGMA user_version").get()?.user_version !== SQLITE_SCHEMA_VERSION
    )
      return
    this.#database
      .prepare(
        "DELETE FROM media_run_pins WHERE process_id<>? OR NOT EXISTS (SELECT 1 FROM runs WHERE runs.id=media_run_pins.run_id AND status IN ('pending','running'))",
      )
      .run(mediaProcessId)
    const active = this.#database
      .prepare(
        "SELECT r.* FROM runs r WHERE r.status IN ('pending','running') AND NOT EXISTS (SELECT 1 FROM media_run_pins p WHERE p.run_id=r.id AND p.process_id=?)",
      )
      .all(mediaProcessId)
    for (const row of active) {
      const run = mapRun(row)
      const snapshot = this.#getConversation(this.#conversationIdForBranch(run.branchId))
      if (!snapshot) continue
      for (const id of runAttachmentIds(snapshot, run))
        this.#database
          .prepare(
            "INSERT OR IGNORE INTO media_run_pins(run_id,attachment_id,process_id) SELECT ?,id,? FROM attachments WHERE id=? AND status='ready' AND expires_at>?",
          )
          .run(run.id, mediaProcessId, id, pinAt)
    }
  }

  #hasColumn(table: string, column: string) {
    return this.#database
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((row) => requiredString(row, "name") === column)
  }

  #hasTable(table: string) {
    return (
      this.#database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
      undefined
    )
  }

  #schemaV4Ready() {
    const eventTable = this.#database
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'conversation_events'")
      .get()
    return (
      this.#hasColumn("messages", "hidden") &&
      this.#hasColumn("runs", "variant") &&
      this.#hasColumn("runs", "attempt") &&
      this.#hasColumn("runs", "retry_of_run_id") &&
      this.#hasTable("retry_admissions") &&
      this.#hasTable("branch_revert_state") &&
      this.#hasTable("branch_revert_history") &&
      typeof eventTable?.sql === "string" &&
      eventTable.sql.includes("retry-admitted") &&
      eventTable.sql.includes("revert-staged")
    )
  }

  #migrate() {
    this.#database.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL")
    const versionRow = this.#database.prepare("PRAGMA user_version").get()
    if (!versionRow) throw new Error("Failed to read SQLite schema version")
    let version = requiredNumber(versionRow, "user_version")
    if (version === 7 && this.#hasTable("attachments")) version = 7
    if (version === 6) {
      this.#transaction(() => {
        this.#database.exec(`
          DROP INDEX attachment_hash;
          CREATE UNIQUE INDEX attachment_hash ON attachments(conversation_id, sha256) WHERE status = 'ready';
             PRAGMA user_version = 7;
           `)
      })
      version = 7
    }
    if (version === 7) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          this.#database.exec(`
          CREATE TABLE conversation_events_v8 (
            cursor INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE REFERENCES entity_ids(id),
            conversation_id TEXT NOT NULL REFERENCES conversations(id),
              type TEXT NOT NULL CHECK (type IN ('conversation-created', 'prompt-admitted', 'retry-admitted', 'run-started', 'run-pause-requested', 'run-paused', 'run-resumed', 'run-finished', 'revert-staged', 'tool-calls-persisted', 'tool-result-settled', 'research-child-admitted', 'conversation-renamed', 'conversation-deleted')),
            data_json TEXT NOT NULL CHECK (json_valid(data_json)),
            created_at TEXT NOT NULL
          ) STRICT;
           INSERT INTO conversation_events_v8 SELECT * FROM conversation_events;
          DROP TABLE conversation_events;
          ALTER TABLE conversation_events_v8 RENAME TO conversation_events;
           PRAGMA user_version = 8;
          `)
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      version = 8
    }
    if (version === SQLITE_SCHEMA_VERSION) return
    if (version === 24) {
      this.#transaction(() => {
        if (!this.#hasColumn("chat_settings", "memory_json"))
          this.#database.exec(
            "ALTER TABLE chat_settings ADD COLUMN memory_json TEXT CHECK (memory_json IS NULL OR json_valid(memory_json))",
          )
        this.#database.exec("PRAGMA user_version=25")
      })
      return
    }
    if (version === 23) {
      this.#transaction(() => {
        if (!this.#hasColumn("messages", "sent_at")) this.#database.exec("ALTER TABLE messages ADD COLUMN sent_at TEXT")
        if (!this.#hasColumn("messages", "time_zone"))
          this.#database.exec("ALTER TABLE messages ADD COLUMN time_zone TEXT")
        this.#database.exec("PRAGMA user_version=24")
      })
      return
    }
    if (version === 22) {
      this.#transaction(() => {
        if (!this.#hasColumn("chat_settings", "default_model_json"))
          this.#database.exec(
            "ALTER TABLE chat_settings ADD COLUMN default_model_json TEXT CHECK (default_model_json IS NULL OR json_valid(default_model_json))",
          )
        this.#database.exec("PRAGMA user_version=23")
      })
      return
    }
    if (version === 21) {
      this.#transaction(() => {
        if (!this.#hasColumn("chat_settings", "magi_json"))
          this.#database.exec(
            "ALTER TABLE chat_settings ADD COLUMN magi_json TEXT CHECK (magi_json IS NULL OR json_valid(magi_json))",
          )
        this.#database.exec("PRAGMA user_version=22")
      })
      return
    }
    if (version === 20) {
      this.#database.exec("PRAGMA foreign_keys=OFF")
      try {
        this.#transaction(() =>
          this.#database.exec(`
          CREATE TABLE attachments_v21 (id TEXT PRIMARY KEY REFERENCES entity_ids(id),conversation_id TEXT REFERENCES conversations(id),name TEXT NOT NULL,media_type TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('ready','unsupported','deleted')),width INTEGER,height INTEGER,page_count INTEGER,storage_key TEXT NOT NULL,created_at TEXT NOT NULL,expires_at TEXT,expired_at TEXT,purged_at TEXT) STRICT;
          INSERT INTO attachments_v21 SELECT id,conversation_id,name,media_type,size,sha256,status,width,height,page_count,storage_key,created_at,expires_at,expired_at,purged_at FROM attachments;
          DROP TABLE attachments; ALTER TABLE attachments_v21 RENAME TO attachments;
          CREATE INDEX attachment_hash ON attachments(conversation_id,sha256) WHERE status='ready'; CREATE INDEX media_expiry ON attachments(expires_at,purged_at);
          PRAGMA user_version=21;
        `),
        )
      } finally {
        this.#database.exec("PRAGMA foreign_keys=ON")
      }
      return
    }
    if (version === 19) {
      this.#transaction(() => {
        for (const column of ["expires_at", "expired_at", "purged_at"])
          if (!this.#hasColumn("attachments", column))
            this.#database.exec(`ALTER TABLE attachments ADD COLUMN ${column} TEXT`)
        this.#database.exec(
          "CREATE TABLE IF NOT EXISTS media_run_pins (run_id TEXT NOT NULL REFERENCES runs(id), attachment_id TEXT NOT NULL REFERENCES attachments(id), process_id TEXT NOT NULL, PRIMARY KEY(run_id,attachment_id)) STRICT; CREATE INDEX IF NOT EXISTS media_expiry ON attachments(expires_at,purged_at); PRAGMA user_version=20;",
        )
      })
      return
    }
    if (version === 18) {
      this.#transaction(() => {
        if (this.#hasTable("conversation_global_prompts"))
          this.#database.exec("ALTER TABLE conversation_global_prompts RENAME TO conversation_session_prompts")
        this.#database.exec(
          "CREATE TABLE IF NOT EXISTS conversation_session_prompts (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, system_prompt TEXT NOT NULL) STRICT; PRAGMA user_version = 19",
        )
      })
      return
    }
    if (version === 17) {
      this.#transaction(() =>
        this.#database.exec(
          "CREATE TABLE IF NOT EXISTS conversation_session_prompts (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, system_prompt TEXT NOT NULL) STRICT; PRAGMA user_version = 18",
        ),
      )
      return
    }
    if (version === 16) {
      this.#transaction(() => this.#database.exec("PRAGMA user_version = 17"))
      return
    }
    if (version === 15) {
      this.#transaction(() => {
        if (!this.#hasColumn("topic_archive_imports", "conversation_ids_json"))
          this.#database.exec(
            "ALTER TABLE topic_archive_imports ADD COLUMN conversation_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(conversation_ids_json))",
          )
        this.#database.exec("PRAGMA user_version = 16")
      })
      return
    }
    if (version === 14) {
      this.#transaction(() =>
        this.#database.exec(
          "CREATE TABLE IF NOT EXISTS topic_archive_imports(fingerprint TEXT PRIMARY KEY, topic_id TEXT NOT NULL) STRICT; PRAGMA user_version = 15",
        ),
      )
      return
    }
    if (version === 13) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          this.#database.exec(`
        CREATE TABLE IF NOT EXISTS topics (id TEXT PRIMARY KEY REFERENCES entity_ids(id), title TEXT NOT NULL, system_prompt TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS chat_settings (id INTEGER PRIMARY KEY CHECK (id = 1), global_system_prompt TEXT, updated_at TEXT NOT NULL) STRICT;
        INSERT OR IGNORE INTO chat_settings(id,updated_at) VALUES (1, datetime('now'));
        CREATE TABLE IF NOT EXISTS run_system_prompts (run_id TEXT PRIMARY KEY REFERENCES runs(id), snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json))) STRICT;
        CREATE TABLE entity_ids_v14 (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL CHECK (entity_type IN ('conversation','topic','branch','message','part','run','event','attachment'))) STRICT;
        INSERT INTO entity_ids_v14 SELECT * FROM entity_ids;
        DROP TABLE entity_ids;
        ALTER TABLE entity_ids_v14 RENAME TO entity_ids;
        PRAGMA user_version = 14;
        `)
          if (!this.#hasColumn("conversations", "topic_id"))
            this.#database.exec("ALTER TABLE conversations ADD COLUMN topic_id TEXT REFERENCES topics(id)")
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      return
    }
    if (version === 12) {
      this.#transaction(() => {
        if (!this.#hasColumn("conversations", "title_source"))
          this.#database.exec(
            "ALTER TABLE conversations ADD COLUMN title_source TEXT NOT NULL DEFAULT 'automatic' CHECK (title_source IN ('automatic','manual'))",
          )
        if (!this.#hasColumn("conversations", "title_generation_status"))
          this.#database.exec(
            "ALTER TABLE conversations ADD COLUMN title_generation_status TEXT NOT NULL DEFAULT 'none' CHECK (title_generation_status IN ('none','pending','running','completed','failed'))",
          )
        if (!this.#hasColumn("conversations", "title_prompt_message_id"))
          this.#database.exec(
            "ALTER TABLE conversations ADD COLUMN title_prompt_message_id TEXT REFERENCES messages(id)",
          )
        if (!this.#hasColumn("conversations", "title_run_id"))
          this.#database.exec("ALTER TABLE conversations ADD COLUMN title_run_id TEXT REFERENCES runs(id)")
        if (!this.#hasColumn("conversations", "claimed_at"))
          this.#database.exec("ALTER TABLE conversations ADD COLUMN claimed_at TEXT")
        this.#database.exec("PRAGMA user_version = 13")
      })
      return
    }
    if (version === 11) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          this.#database.exec(`
            DROP INDEX IF EXISTS one_active_run_per_branch;
            CREATE TABLE runs_v12 (
              id TEXT PRIMARY KEY REFERENCES entity_ids(id), branch_id TEXT NOT NULL REFERENCES branches(id), prompt_message_id TEXT NOT NULL REFERENCES messages(id), assistant_message_id TEXT REFERENCES messages(id),
              status TEXT NOT NULL CHECK (status IN ('pending','running','paused','completed','failed','cancelled','interrupted')), provider TEXT NOT NULL, model TEXT NOT NULL, variant TEXT, attempt INTEGER NOT NULL DEFAULT 1, retry_of_run_id TEXT REFERENCES runs_v12(id), protocol TEXT, error_code TEXT, error_message TEXT, completion_fingerprint TEXT, completion_event_id TEXT, created_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
              pause_requested INTEGER NOT NULL DEFAULT 0, pause_reason TEXT, resume_kind TEXT CHECK (resume_kind IS NULL OR resume_kind IN ('continue','retry-turn','action-required')), checkpoint_revision INTEGER NOT NULL DEFAULT 0, execution_generation INTEGER NOT NULL DEFAULT 0, checkpoint_json TEXT CHECK (checkpoint_json IS NULL OR json_valid(checkpoint_json))
            ) STRICT;
            INSERT INTO runs_v12 (id,branch_id,prompt_message_id,assistant_message_id,status,provider,model,variant,attempt,retry_of_run_id,protocol,error_code,error_message,completion_fingerprint,completion_event_id,created_at,started_at,completed_at) SELECT id,branch_id,prompt_message_id,assistant_message_id,status,provider,model,variant,attempt,retry_of_run_id,protocol,error_code,error_message,completion_fingerprint,completion_event_id,created_at,started_at,completed_at FROM runs;
            DROP TABLE runs;
            ALTER TABLE runs_v12 RENAME TO runs;
            CREATE TABLE IF NOT EXISTS run_resume_admissions (principal TEXT NOT NULL, idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES runs(id), event_id TEXT NOT NULL REFERENCES conversation_events(id), created_at TEXT NOT NULL, PRIMARY KEY (principal,idempotency_key)) STRICT;
            CREATE TABLE conversation_events_v12 (cursor INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE REFERENCES entity_ids(id), conversation_id TEXT NOT NULL REFERENCES conversations(id), type TEXT NOT NULL CHECK (type IN ('conversation-created','prompt-admitted','retry-admitted','run-started','run-pause-requested','run-paused','run-resumed','run-finished','revert-staged','tool-calls-persisted','tool-result-settled','research-child-admitted','conversation-renamed','conversation-deleted')), data_json TEXT NOT NULL CHECK (json_valid(data_json)), created_at TEXT NOT NULL) STRICT;
            INSERT INTO conversation_events_v12 SELECT * FROM conversation_events;
            DROP TABLE conversation_events;
            ALTER TABLE conversation_events_v12 RENAME TO conversation_events;
            CREATE UNIQUE INDEX one_active_run_per_branch ON runs(branch_id) WHERE status IN ('pending','running');
            PRAGMA user_version = 12;
          `)
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      return
    }
    if (version === 10) {
      this.#transaction(() => {
        if (!this.#hasColumn("messages", "run_id"))
          this.#database.exec("ALTER TABLE messages ADD COLUMN run_id TEXT REFERENCES runs(id)")
        this.#database.exec(`
          WITH ownership(message_id, run_id) AS (
            SELECT assistant_message_id, id FROM runs WHERE assistant_message_id IS NOT NULL
            UNION ALL SELECT assistant_message_id, run_id FROM tool_calls
            UNION ALL SELECT result_message_id, run_id FROM tool_calls WHERE result_message_id IS NOT NULL
          ), unambiguous(message_id, run_id) AS (
            SELECT ownership.message_id, MIN(ownership.run_id)
            FROM ownership
            JOIN messages ON messages.id = ownership.message_id
            JOIN runs ON runs.id = ownership.run_id
            GROUP BY ownership.message_id
            HAVING COUNT(DISTINCT ownership.run_id) = 1
              AND COUNT(*) = SUM(CASE WHEN runs.branch_id = messages.branch_id THEN 1 ELSE 0 END)
          )
          UPDATE messages SET run_id = (SELECT run_id FROM unambiguous WHERE message_id = messages.id)
            WHERE id IN (SELECT message_id FROM unambiguous);
        `)
        this.#database.exec("PRAGMA user_version = 11")
      })
      return
    }
    if (version === 9) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          const events = this.#database
            .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'conversation_events'")
            .get()
          if (typeof events?.sql === "string" && !events.sql.includes("research-child-admitted"))
            this.#database.exec(
              "CREATE TABLE conversation_events_v10 (cursor INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE REFERENCES entity_ids(id), conversation_id TEXT NOT NULL REFERENCES conversations(id), type TEXT NOT NULL CHECK (type IN ('conversation-created','prompt-admitted','retry-admitted','run-started','run-finished','revert-staged','tool-calls-persisted','tool-result-settled','research-child-admitted','conversation-renamed','conversation-deleted')), data_json TEXT NOT NULL CHECK (json_valid(data_json)), created_at TEXT NOT NULL) STRICT; INSERT INTO conversation_events_v10 SELECT * FROM conversation_events; DROP TABLE conversation_events; ALTER TABLE conversation_events_v10 RENAME TO conversation_events",
            )
          if (!this.#hasColumn("branches", "kind"))
            this.#database.exec(
              "ALTER TABLE branches ADD COLUMN kind TEXT NOT NULL DEFAULT 'conversation' CHECK (kind IN ('conversation','research'))",
            )
          if (!this.#hasColumn("branches", "parent_run_id"))
            this.#database.exec("ALTER TABLE branches ADD COLUMN parent_run_id TEXT REFERENCES runs(id)")
          if (!this.#hasColumn("branches", "parent_tool_call_id"))
            this.#database.exec("ALTER TABLE branches ADD COLUMN parent_tool_call_id TEXT")
          if (!this.#hasColumn("branches", "description"))
            this.#database.exec("ALTER TABLE branches ADD COLUMN description TEXT")
          this.#database.exec(
            "CREATE UNIQUE INDEX IF NOT EXISTS one_research_child_per_tool ON branches(parent_run_id,parent_tool_call_id)",
          )
          this.#database.exec("PRAGMA user_version = 10")
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      return
    }
    if (version === 8) {
      this.#transaction(() =>
        this.#database.exec(
          "CREATE TABLE archive_imports(fingerprint TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id)) STRICT; PRAGMA user_version = 9",
        ),
      )
      return
    }
    if (version === 4 && !this.#schemaV4Ready()) version = 3
    if (version === 1) {
      this.#transaction(() => {
        this.#database.exec(`
          ALTER TABLE runs ADD COLUMN completion_fingerprint TEXT;
          ALTER TABLE runs ADD COLUMN completion_event_id TEXT;
          PRAGMA user_version = 2;
        `)
      })
      version = 2
    }
    if (version === 2) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          this.#database.exec(`
            CREATE TABLE runs_new (
              id TEXT PRIMARY KEY REFERENCES entity_ids(id),
              branch_id TEXT NOT NULL REFERENCES branches(id),
              prompt_message_id TEXT NOT NULL REFERENCES messages(id),
              assistant_message_id TEXT REFERENCES messages(id),
               status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted')),
           provider TEXT NOT NULL CHECK (provider IN (${executableProviderSql})),
           model TEXT NOT NULL,
           protocol TEXT CHECK (protocol IS NULL OR protocol IN ('responses', 'chat')),
              error_code TEXT,
              error_message TEXT,
              completion_fingerprint TEXT,
              completion_event_id TEXT,
              created_at TEXT NOT NULL,
              started_at TEXT,
              completed_at TEXT
            ) STRICT;

            INSERT INTO runs_new
              (id, branch_id, prompt_message_id, assistant_message_id, status, provider, model, protocol,
               error_code, error_message, completion_fingerprint, completion_event_id, created_at, started_at, completed_at)
            SELECT id, branch_id, prompt_message_id, assistant_message_id, status, provider, model, protocol,
                   error_code, error_message, completion_fingerprint, completion_event_id, created_at, started_at, completed_at
              FROM runs;
            DROP TABLE runs;
            ALTER TABLE runs_new RENAME TO runs;
           CREATE UNIQUE INDEX one_active_run_per_branch
              ON runs(branch_id) WHERE status IN ('pending', 'running');
            PRAGMA user_version = 3;
          `)
          if (this.#database.prepare("PRAGMA foreign_key_check").all().length > 0)
            throw new Error("SQLite migration introduced a foreign-key violation")
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      version = 3
    }
    if (version === 3) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          if (!this.#hasTable("conversation_events")) {
            const stagedEventTable = this.#database
              .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'conversation_events_v4'")
              .get()
            if (
              typeof stagedEventTable?.sql !== "string" ||
              !stagedEventTable.sql.includes("retry-admitted") ||
              !stagedEventTable.sql.includes("revert-staged")
            )
              throw new Error("Cannot repair SQLite schema without a recoverable conversation event table")
            this.#database.exec("ALTER TABLE conversation_events_v4 RENAME TO conversation_events")
          }
          if (!this.#hasColumn("runs", "variant")) this.#database.exec("ALTER TABLE runs ADD COLUMN variant TEXT")
          if (!this.#hasColumn("runs", "attempt"))
            this.#database.exec("ALTER TABLE runs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1")
          if (!this.#hasColumn("runs", "retry_of_run_id"))
            this.#database.exec("ALTER TABLE runs ADD COLUMN retry_of_run_id TEXT REFERENCES runs(id)")
          if (!this.#hasColumn("messages", "hidden"))
            this.#database.exec("ALTER TABLE messages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0")

          this.#database.exec(`
            CREATE TABLE conversation_events_v4 (
              cursor INTEGER PRIMARY KEY AUTOINCREMENT,
              id TEXT NOT NULL UNIQUE REFERENCES entity_ids(id),
              conversation_id TEXT NOT NULL REFERENCES conversations(id),
              type TEXT NOT NULL CHECK (type IN ('conversation-created', 'prompt-admitted', 'retry-admitted', 'run-started', 'run-pause-requested', 'run-paused', 'run-resumed', 'run-finished', 'revert-staged', 'tool-calls-persisted', 'tool-result-settled', 'research-child-admitted', 'conversation-renamed', 'conversation-deleted')),
              data_json TEXT NOT NULL CHECK (json_valid(data_json)),
              created_at TEXT NOT NULL
            ) STRICT;
            INSERT INTO conversation_events_v4 (cursor, id, conversation_id, type, data_json, created_at)
              SELECT cursor, id, conversation_id, type, data_json, created_at FROM conversation_events;
            DROP TABLE conversation_events;
            ALTER TABLE conversation_events_v4 RENAME TO conversation_events;
          `)
          if (!this.#hasTable("retry_admissions"))
            this.#database.exec(
              "CREATE TABLE retry_admissions (principal TEXT NOT NULL, idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES runs(id), event_id TEXT NOT NULL REFERENCES conversation_events(id), created_at TEXT NOT NULL, PRIMARY KEY (principal, idempotency_key)) STRICT",
            )
          if (!this.#hasTable("branch_revert_state"))
            this.#database.exec(
              "CREATE TABLE branch_revert_state (branch_id TEXT PRIMARY KEY REFERENCES branches(id), staged_boundary_sequence INTEGER, committed_boundary_sequence INTEGER) STRICT",
            )
          if (!this.#hasTable("branch_revert_history"))
            this.#database.exec(
              "CREATE TABLE branch_revert_history (id INTEGER PRIMARY KEY AUTOINCREMENT, branch_id TEXT NOT NULL REFERENCES branches(id), sequence INTEGER NOT NULL) STRICT",
            )
          if (this.#database.prepare("PRAGMA foreign_key_check").all().length > 0)
            throw new Error("SQLite migration introduced a foreign-key violation")
          this.#database.exec("PRAGMA user_version = 4")
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      return
    }
    if (version === 4) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          this.#database.exec(`
            CREATE TABLE messages_v5 (
              id TEXT PRIMARY KEY REFERENCES entity_ids(id), branch_id TEXT NOT NULL REFERENCES branches(id),
              sequence INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
              status TEXT NOT NULL CHECK (status IN ('in-progress', 'complete', 'failed', 'interrupted')),
              provider TEXT, model TEXT, finish_reason TEXT,
              usage_json TEXT CHECK (usage_json IS NULL OR json_valid(usage_json)),
              provider_metadata_json TEXT CHECK (provider_metadata_json IS NULL OR json_valid(provider_metadata_json)),
              hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, completed_at TEXT,
              UNIQUE (branch_id, sequence)
            ) STRICT;
            INSERT INTO messages_v5
              (id, branch_id, sequence, role, status, provider, model, finish_reason,
               usage_json, provider_metadata_json, hidden, created_at, completed_at)
            SELECT id, branch_id, sequence, role, status, provider, model, finish_reason,
                   usage_json, provider_metadata_json, hidden, created_at, completed_at FROM messages;
            DROP TABLE messages;
            ALTER TABLE messages_v5 RENAME TO messages;
            CREATE TABLE conversation_events_v5 (
              cursor INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE REFERENCES entity_ids(id),
              conversation_id TEXT NOT NULL REFERENCES conversations(id),
              type TEXT NOT NULL CHECK (type IN ('conversation-created', 'prompt-admitted', 'retry-admitted', 'run-started', 'run-pause-requested', 'run-paused', 'run-resumed', 'run-finished', 'revert-staged', 'tool-calls-persisted', 'tool-result-settled', 'research-child-admitted', 'conversation-renamed', 'conversation-deleted')),
              data_json TEXT NOT NULL CHECK (json_valid(data_json)), created_at TEXT NOT NULL
            ) STRICT;
            INSERT INTO conversation_events_v5 SELECT * FROM conversation_events;
            DROP TABLE conversation_events;
            ALTER TABLE conversation_events_v5 RENAME TO conversation_events;
          `)
          this.#database.exec(
            "CREATE TABLE tool_calls (run_id TEXT NOT NULL REFERENCES runs(id), tool_call_id TEXT NOT NULL, assistant_message_id TEXT NOT NULL REFERENCES messages(id), name TEXT NOT NULL, input_json TEXT NOT NULL CHECK (json_valid(input_json)), status TEXT NOT NULL CHECK (status IN ('running', 'settled')), result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)), result_message_id TEXT REFERENCES messages(id), PRIMARY KEY (run_id, tool_call_id)) STRICT",
          )
          this.#database.exec("PRAGMA user_version = 5")
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      return
    }
    if (version === 5) {
      this.#database.exec("PRAGMA foreign_keys = OFF")
      try {
        this.#transaction(() => {
          // Keep child references pointing at entity_ids while expanding its CHECK.
          // Renaming the original first would retarget those references to a dropped table.
          this.#database.exec(`
          CREATE TABLE entity_ids_v6 (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL CHECK (entity_type IN ('conversation', 'branch', 'message', 'part', 'run', 'event', 'attachment'))) STRICT;
          INSERT INTO entity_ids_v6 SELECT id, entity_type FROM entity_ids;
          DROP TABLE entity_ids;
          ALTER TABLE entity_ids_v6 RENAME TO entity_ids;
          CREATE TABLE attachments (id TEXT PRIMARY KEY REFERENCES entity_ids(id), conversation_id TEXT NOT NULL REFERENCES conversations(id), name TEXT NOT NULL, media_type TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('ready', 'unsupported', 'deleted')), width INTEGER, height INTEGER, page_count INTEGER, storage_key TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
          CREATE UNIQUE INDEX attachment_hash ON attachments(conversation_id, sha256) WHERE status = 'ready';
          CREATE TABLE attachment_chunks (attachment_id TEXT NOT NULL REFERENCES attachments(id), sequence INTEGER NOT NULL, page INTEGER, text TEXT NOT NULL, PRIMARY KEY (attachment_id, sequence)) STRICT;
             PRAGMA user_version = 7;
          `)
          if (this.#database.prepare("PRAGMA foreign_key_check").all().length > 0)
            throw new Error("SQLite migration introduced a foreign-key violation")
        })
      } finally {
        this.#database.exec("PRAGMA foreign_keys = ON")
      }
      return
    }
    if (version !== 0) throw new Error(`Unsupported SQLite schema version: ${version}`)

    this.#transaction(() => {
      this.#database.exec(`
        CREATE TABLE entity_ids (
          id TEXT PRIMARY KEY,
           entity_type TEXT NOT NULL CHECK (entity_type IN ('conversation', 'topic', 'branch', 'message', 'part', 'run', 'event', 'attachment'))
        ) STRICT;

         CREATE TABLE conversations (
          id TEXT PRIMARY KEY REFERENCES entity_ids(id),
           title TEXT NOT NULL,
          sync_mode TEXT NOT NULL CHECK (sync_mode IN ('local', 'enabled')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
           deleted_at TEXT
         ) STRICT;

        CREATE TABLE branches (
          id TEXT PRIMARY KEY REFERENCES entity_ids(id),
          conversation_id TEXT NOT NULL REFERENCES conversations(id),
          parent_branch_id TEXT REFERENCES branches(id),
          forked_from_message_id TEXT,
          created_at TEXT NOT NULL
        ) STRICT;

        CREATE TABLE messages (
          id TEXT PRIMARY KEY REFERENCES entity_ids(id),
          branch_id TEXT NOT NULL REFERENCES branches(id),
          run_id TEXT REFERENCES runs(id),
          sequence INTEGER NOT NULL,
           role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
          status TEXT NOT NULL CHECK (status IN ('in-progress', 'complete', 'failed', 'interrupted')),
          provider TEXT,
          model TEXT,
          finish_reason TEXT,
          usage_json TEXT CHECK (usage_json IS NULL OR json_valid(usage_json)),
           provider_metadata_json TEXT CHECK (provider_metadata_json IS NULL OR json_valid(provider_metadata_json)),
           hidden INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          completed_at TEXT,
          UNIQUE (branch_id, sequence)
        ) STRICT;

        CREATE TABLE parts (
          id TEXT PRIMARY KEY REFERENCES entity_ids(id),
          message_id TEXT NOT NULL REFERENCES messages(id),
          sequence INTEGER NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('text', 'reasoning', 'attachment', 'citation', 'tool-call', 'tool-result', 'error')),
          content_json TEXT NOT NULL CHECK (json_valid(content_json)),
          created_at TEXT NOT NULL,
          UNIQUE (message_id, sequence)
        ) STRICT;

        CREATE TABLE runs (
          id TEXT PRIMARY KEY REFERENCES entity_ids(id),
          branch_id TEXT NOT NULL REFERENCES branches(id),
          prompt_message_id TEXT NOT NULL REFERENCES messages(id),
          assistant_message_id TEXT REFERENCES messages(id),
          status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted')),
          provider TEXT NOT NULL CHECK (provider IN (${executableProviderSql})),
          model TEXT NOT NULL,
          variant TEXT,
          attempt INTEGER NOT NULL DEFAULT 1,
          retry_of_run_id TEXT REFERENCES runs(id),
          protocol TEXT CHECK (protocol IS NULL OR protocol IN ('responses', 'chat')),
          error_code TEXT,
          error_message TEXT,
          completion_fingerprint TEXT,
          completion_event_id TEXT,
          created_at TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT,
          pause_requested INTEGER NOT NULL DEFAULT 0,
          pause_reason TEXT,
          resume_kind TEXT CHECK (resume_kind IS NULL OR resume_kind IN ('continue','retry-turn','action-required')),
          checkpoint_revision INTEGER NOT NULL DEFAULT 0,
          execution_generation INTEGER NOT NULL DEFAULT 0,
          checkpoint_json TEXT CHECK (checkpoint_json IS NULL OR json_valid(checkpoint_json))
        ) STRICT;

        CREATE UNIQUE INDEX one_active_run_per_branch
          ON runs(branch_id) WHERE status IN ('pending', 'running');

        CREATE TABLE conversation_events (
          cursor INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE REFERENCES entity_ids(id),
          conversation_id TEXT NOT NULL REFERENCES conversations(id),
             type TEXT NOT NULL CHECK (type IN ('conversation-created', 'prompt-admitted', 'retry-admitted', 'run-started', 'run-pause-requested', 'run-paused', 'run-resumed', 'run-finished', 'revert-staged', 'tool-calls-persisted', 'tool-result-settled', 'research-child-admitted', 'conversation-renamed', 'conversation-deleted')),
          data_json TEXT NOT NULL CHECK (json_valid(data_json)),
          created_at TEXT NOT NULL
        ) STRICT;

         CREATE TABLE prompt_admissions (
          principal TEXT NOT NULL,
          operation TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          message_id TEXT NOT NULL REFERENCES messages(id),
          part_id TEXT NOT NULL REFERENCES parts(id),
          run_id TEXT NOT NULL REFERENCES runs(id),
          event_id TEXT NOT NULL REFERENCES conversation_events(id),
          created_at TEXT NOT NULL,
          PRIMARY KEY (principal, operation, idempotency_key)
         ) STRICT;

         CREATE TABLE retry_admissions (
           principal TEXT NOT NULL,
           idempotency_key TEXT NOT NULL,
           fingerprint TEXT NOT NULL,
           run_id TEXT NOT NULL REFERENCES runs(id),
           event_id TEXT NOT NULL REFERENCES conversation_events(id),
           created_at TEXT NOT NULL,
           PRIMARY KEY (principal, idempotency_key)
         ) STRICT;

         CREATE TABLE branch_revert_state (
           branch_id TEXT PRIMARY KEY REFERENCES branches(id),
           staged_boundary_sequence INTEGER,
           committed_boundary_sequence INTEGER
         ) STRICT;

          CREATE TABLE branch_revert_history (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           branch_id TEXT NOT NULL REFERENCES branches(id),
            sequence INTEGER NOT NULL
          ) STRICT;

          CREATE TABLE tool_calls (
            run_id TEXT NOT NULL REFERENCES runs(id),
            tool_call_id TEXT NOT NULL,
            assistant_message_id TEXT NOT NULL REFERENCES messages(id),
            name TEXT NOT NULL,
            input_json TEXT NOT NULL CHECK (json_valid(input_json)),
            status TEXT NOT NULL CHECK (status IN ('running', 'settled')),
            result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
            result_message_id TEXT REFERENCES messages(id),
            PRIMARY KEY (run_id, tool_call_id)
          ) STRICT;

           CREATE TABLE attachments (id TEXT PRIMARY KEY REFERENCES entity_ids(id), conversation_id TEXT NOT NULL REFERENCES conversations(id), name TEXT NOT NULL, media_type TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('ready', 'unsupported', 'deleted')), width INTEGER, height INTEGER, page_count INTEGER, storage_key TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
            CREATE UNIQUE INDEX attachment_hash ON attachments(conversation_id, sha256) WHERE status = 'ready';
           CREATE TABLE attachment_chunks (attachment_id TEXT NOT NULL REFERENCES attachments(id), sequence INTEGER NOT NULL, page INTEGER, text TEXT NOT NULL, PRIMARY KEY (attachment_id, sequence)) STRICT;
            PRAGMA user_version = 7;
      `)
    })
  }
}

const mapConversation = (row: SqlRow): ConversationRecord => ({
  id: requiredEntityId<ConversationID>(row, "id"),
  title: requiredString(row, "title"),
  ...(optionalEntityId<TopicID>(row, "topic_id") ? { topicId: optionalEntityId<TopicID>(row, "topic_id") } : {}),
  syncMode: requiredEnum(row, "sync_mode", ["local", "enabled"]),
  createdAt: requiredString(row, "created_at"),
  updatedAt: requiredString(row, "updated_at"),
  ...(optionalString(row, "deleted_at") ? { deletedAt: optionalString(row, "deleted_at") } : {}),
})

const mapTopic = (row: SqlRow): TopicRecord => ({
  id: requiredEntityId<TopicID>(row, "id"),
  title: requiredString(row, "title"),
  ...(optionalString(row, "system_prompt") ? { systemPrompt: optionalString(row, "system_prompt") } : {}),
  createdAt: requiredString(row, "created_at"),
  updatedAt: requiredString(row, "updated_at"),
})

const mapTitleJob = (row: SqlRow): ConversationTitleJob => ({
  conversationId: requiredEntityId<ConversationID>(row, "id"),
  promptMessageId: requiredEntityId<MessageID>(row, "title_prompt_message_id"),
  runId: requiredEntityId<RunID>(row, "title_run_id"),
  model: {
    provider: requiredEnum(row, "provider", providerIds),
    model: requiredString(row, "model"),
    ...(optionalEnum(row, "protocol", ["responses", "chat"])
      ? { protocol: optionalEnum(row, "protocol", ["responses", "chat"]) }
      : {}),
  },
  status: requiredEnum(row, "title_generation_status", ["pending", "running", "completed", "failed"]),
  ...(optionalString(row, "claimed_at") ? { claimedAt: optionalString(row, "claimed_at") } : {}),
})

const runRank = (run: RunRecord): string =>
  `${run.status === "pending" || run.status === "running" ? "1" : "0"}|${run.createdAt}|${String(run.attempt).padStart(12, "0")}|${run.id}`

const executionStatus = (run: RunRecord): NonNullable<ConversationListItem["execution"]> => ({
  runId: run.id,
  status: run.status as "pending" | "running" | "paused",
  ...(run.pauseReason ? { pauseReason: run.pauseReason } : {}),
  ...(run.resumeKind ? { resumeKind: run.resumeKind } : {}),
  checkpointRevision: run.checkpointRevision,
  executionGeneration: run.executionGeneration,
})

const mapAttachment = (row: SqlRow): AttachmentRecord => ({
  id: requiredString(row, "id") as AttachmentID,
  ...(optionalEntityId<ConversationID>(row, "conversation_id")
    ? { conversationId: optionalEntityId<ConversationID>(row, "conversation_id") }
    : {}),
  name: requiredString(row, "name"),
  mediaType: requiredString(row, "media_type") as AttachmentRecord["mediaType"],
  size: requiredNumber(row, "size"),
  sha256: requiredString(row, "sha256"),
  status: requiredEnum(row, "status", ["ready", "unsupported", "deleted"]),
  ...(optionalNumber(row, "width") === undefined ? {} : { width: optionalNumber(row, "width") }),
  ...(optionalNumber(row, "height") === undefined ? {} : { height: optionalNumber(row, "height") }),
  ...(optionalNumber(row, "page_count") === undefined ? {} : { pageCount: optionalNumber(row, "page_count") }),
  createdAt: requiredString(row, "created_at"),
  ...(optionalString(row, "expires_at") ? { expiresAt: optionalString(row, "expires_at") } : {}),
  ...(optionalString(row, "expired_at") ? { expiredAt: optionalString(row, "expired_at") } : {}),
})

const mapBranch = (row: SqlRow): BranchRecord => ({
  id: requiredEntityId<BranchID>(row, "id"),
  conversationId: requiredEntityId<ConversationID>(row, "conversation_id"),
  ...(optionalString(row, "kind") === "research" ? { kind: "research" as const } : {}),
  ...(optionalEntityId<BranchID>(row, "parent_branch_id")
    ? { parentBranchId: optionalEntityId<BranchID>(row, "parent_branch_id") }
    : {}),
  ...(optionalEntityId<RunID>(row, "parent_run_id")
    ? { parentRunId: optionalEntityId<RunID>(row, "parent_run_id") }
    : {}),
  ...(optionalString(row, "parent_tool_call_id")
    ? { parentToolCallId: optionalString(row, "parent_tool_call_id") }
    : {}),
  ...(optionalString(row, "description") ? { description: optionalString(row, "description") } : {}),
  ...(optionalEntityId<MessageID>(row, "forked_from_message_id")
    ? { forkedFromMessageId: optionalEntityId<MessageID>(row, "forked_from_message_id") }
    : {}),
  createdAt: requiredString(row, "created_at"),
})

const mapMessage = (row: SqlRow): MessageRecord => {
  const usage = optionalJson(row, "usage_json")
  const providerMetadata = optionalJson(row, "provider_metadata_json")
  const runId = optionalEntityId<RunID>(row, "run_id")
  return {
    id: requiredEntityId<MessageID>(row, "id"),
    branchId: requiredEntityId<BranchID>(row, "branch_id"),
    ...(runId ? { runId } : {}),
    sequence: requiredNumber(row, "sequence"),
    role: requiredEnum(row, "role", ["user", "assistant", "tool"]),
    status: requiredEnum(row, "status", ["in-progress", "complete", "failed", "interrupted"]),
    ...(optionalEnum(row, "provider", providerIds) ? { provider: optionalEnum(row, "provider", providerIds) } : {}),
    ...(optionalString(row, "model") ? { model: optionalString(row, "model") } : {}),
    ...(optionalString(row, "finish_reason") ? { finishReason: optionalString(row, "finish_reason") } : {}),
    ...(usage ? { usage: decodeTokenUsage(usage) } : {}),
    ...(providerMetadata ? { providerMetadata } : {}),
    createdAt: requiredString(row, "created_at"),
    ...(optionalString(row, "sent_at") ? { sentAt: optionalString(row, "sent_at") } : {}),
    ...(optionalString(row, "time_zone") ? { timeZone: optionalString(row, "time_zone") } : {}),
    ...(optionalString(row, "completed_at") ? { completedAt: optionalString(row, "completed_at") } : {}),
    ...(requiredNumber(row, "hidden") === 1 ? { hidden: true } : {}),
  }
}

const mapPart = (row: SqlRow): PartRecord => ({
  id: requiredEntityId<PartID>(row, "id"),
  messageId: requiredEntityId<MessageID>(row, "message_id"),
  sequence: requiredNumber(row, "sequence"),
  content: decodePartContent(requiredJson(row, "content_json")),
  createdAt: requiredString(row, "created_at"),
})

const mapRun = (row: SqlRow): RunRecord => {
  const provider = requiredEnum(row, "provider", providerIds)
  const protocol = optionalEnum(row, "protocol", ["responses", "chat"])
  const model: ModelSelection = { provider, model: requiredString(row, "model"), ...(protocol ? { protocol } : {}) }
  return {
    id: requiredEntityId<RunID>(row, "id"),
    branchId: requiredEntityId<BranchID>(row, "branch_id"),
    promptMessageId: requiredEntityId<MessageID>(row, "prompt_message_id"),
    ...(optionalEntityId<MessageID>(row, "assistant_message_id")
      ? { assistantMessageId: optionalEntityId<MessageID>(row, "assistant_message_id") }
      : {}),
    model,
    ...(optionalString(row, "variant") ? { variant: optionalString(row, "variant") as RunRecord["variant"] } : {}),
    attempt: requiredNumber(row, "attempt"),
    ...(optionalEntityId<RunID>(row, "retry_of_run_id")
      ? { retryOfRunId: optionalEntityId<RunID>(row, "retry_of_run_id") }
      : {}),
    status: requiredEnum(row, "status", [
      "pending",
      "running",
      "paused",
      "completed",
      "failed",
      "cancelled",
      "interrupted",
    ]),
    pauseRequested: requiredNumber(row, "pause_requested") === 1,
    ...(optionalString(row, "pause_reason") ? { pauseReason: optionalString(row, "pause_reason") } : {}),
    ...(optionalString(row, "resume_kind")
      ? { resumeKind: optionalString(row, "resume_kind") as RunRecord["resumeKind"] }
      : {}),
    checkpointRevision: requiredNumber(row, "checkpoint_revision"),
    executionGeneration: requiredNumber(row, "execution_generation"),
    ...(optionalJson(row, "checkpoint_json")
      ? { checkpoint: optionalJson(row, "checkpoint_json") as RunRecord["checkpoint"] }
      : {}),
    ...(optionalString(row, "error_code") ? { errorCode: optionalString(row, "error_code") } : {}),
    ...(optionalString(row, "error_message") ? { errorMessage: optionalString(row, "error_message") } : {}),
    createdAt: requiredString(row, "created_at"),
    ...(optionalString(row, "started_at") ? { startedAt: optionalString(row, "started_at") } : {}),
    ...(optionalString(row, "completed_at") ? { completedAt: optionalString(row, "completed_at") } : {}),
  }
}

const mapEvent = (row: SqlRow): ConversationEventRecord => ({
  cursor: requiredNumber(row, "cursor"),
  id: requiredEntityId<EventID>(row, "id"),
  conversationId: requiredEntityId<ConversationID>(row, "conversation_id"),
  type: requiredEnum(row, "type", [
    "conversation-created",
    "prompt-admitted",
    "retry-admitted",
    "run-started",
    "run-pause-requested",
    "run-paused",
    "run-resumed",
    "run-finished",
    "revert-staged",
    "tool-calls-persisted",
    "tool-result-settled",
    "research-child-admitted",
    "conversation-renamed",
    "conversation-deleted",
  ]),
  data: requiredJson(row, "data_json"),
  createdAt: requiredString(row, "created_at"),
})

const modelProtocol = (model: ModelSelection) => model.protocol ?? null

const modelJson = (model: ModelSelection): JsonValue => ({
  provider: model.provider,
  model: model.model,
  ...(model.protocol ? { protocol: model.protocol } : {}),
})

const executableProviderSql = providerIds.map((provider: ExecutableProviderID) => `'${provider}'`).join(", ")

const requiredString = (row: SqlRow, key: string) => {
  const value = row[key]
  if (typeof value !== "string") throw new Error(`Expected string column: ${key}`)
  return value
}

const optionalString = (row: SqlRow, key: string) => {
  const value = row[key]
  if (value === null || value === undefined) return undefined
  if (typeof value !== "string") throw new Error(`Expected optional string column: ${key}`)
  return value
}

const optionalNumber = (row: SqlRow | undefined, key: string) => {
  if (!row) return undefined
  const value = row[key]
  if (value === null || value === undefined) return undefined
  if (typeof value !== "number") throw new Error(`Expected optional number column: ${key}`)
  return value
}

const requiredNumber = (row: SqlRow, key: string) => {
  const value = row[key]
  if (typeof value !== "number") throw new Error(`Expected number column: ${key}`)
  return value
}

const requiredEnum = <Value extends string>(row: SqlRow, key: string, values: ReadonlyArray<Value>): Value => {
  const value = requiredString(row, key)
  if (!values.includes(value as Value)) throw new Error(`Unexpected ${key}: ${value}`)
  return value as Value
}

const optionalEnum = <Value extends string>(
  row: SqlRow,
  key: string,
  values: ReadonlyArray<Value>,
): Value | undefined => {
  const value = optionalString(row, key)
  if (value === undefined) return undefined
  if (!values.includes(value as Value)) throw new Error(`Unexpected ${key}: ${value}`)
  return value as Value
}

const requiredEntityId = <ID extends EntityID>(row: SqlRow, key: string): ID => {
  const value = requiredString(row, key)
  if (!isEntityId(value)) throw new Error(`Invalid entity ID in ${key}: ${value}`)
  return value as ID
}

const optionalEntityId = <ID extends EntityID>(row: SqlRow, key: string): ID | undefined => {
  const value = optionalString(row, key)
  if (value === undefined) return undefined
  if (!isEntityId(value)) throw new Error(`Invalid entity ID in ${key}: ${value}`)
  return value as ID
}

const requiredJson = (row: SqlRow, key: string) => parseJson(requiredString(row, key))

const optionalJson = (row: SqlRow, key: string) => {
  const value = optionalString(row, key)
  return value === undefined ? undefined : parseJson(value)
}

const parseJson = (value: string): JsonValue => {
  const parsed: unknown = JSON.parse(value)
  if (!isJsonValue(parsed)) throw new Error("Stored value is not JSON")
  return parsed
}

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (typeof value !== "object") return false
  return Object.values(value).every(isJsonValue)
}

const decodePartContent = (value: JsonValue): PartContent => {
  if (!isRecord(value) || typeof value.type !== "string") throw new Error("Stored part has invalid content")
  switch (value.type) {
    case "text":
    case "reasoning":
      if (typeof value.text === "string") return value as PartContent
      break
    case "attachment":
      if (
        typeof value.attachmentId === "string" &&
        typeof value.name === "string" &&
        typeof value.mediaType === "string"
      )
        return value as PartContent
      break
    case "citation":
      if (typeof value.url === "string" && (value.title === undefined || typeof value.title === "string"))
        return value as PartContent
      break
    case "tool-call":
      if (
        typeof value.toolCallId === "string" &&
        typeof value.name === "string" &&
        isJsonValue(value.input) &&
        (value.providerExecuted === undefined || typeof value.providerExecuted === "boolean")
      )
        return value as PartContent
      break
    case "tool-result":
      if (
        typeof value.toolCallId === "string" &&
        typeof value.name === "string" &&
        isJsonValue(value.result) &&
        (value.providerExecuted === undefined || typeof value.providerExecuted === "boolean")
      )
        return value as PartContent
      break
    case "error":
      if (typeof value.code === "string" && typeof value.message === "string") return value as PartContent
  }
  throw new Error(`Stored part has invalid ${value.type} content`)
}

const decodeTokenUsage = (value: JsonValue): TokenUsage => {
  if (!isRecord(value)) throw new Error("Stored usage is not an object")
  const keys = ["inputTokens", "outputTokens", "totalTokens", "cachedInputTokens", "reasoningTokens"] as const
  if (!keys.every((key) => value[key] === undefined || typeof value[key] === "number"))
    throw new Error("Stored usage has invalid token counts")
  return value as TokenUsage
}

const isRecord = (value: JsonValue): value is { readonly [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)
