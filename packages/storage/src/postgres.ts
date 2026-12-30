import { createHash } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from "pg"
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
import { mediaExpiry, mediaProcessId, type MediaCleanupResult } from "./media-lifecycle.js"
import {
  ArchiveError,
  archiveHash,
  conversationMarkdown,
  decodeArchive,
  decodeTopicArchive,
  encodeArchive,
  encodeTopicArchive,
} from "./archive.js"
import type { ConversationArchive } from "./archive.js"
import {
  assertAdmitPromptRequest,
  conversationSearchLimit,
  isConversationSearchInput,
  assertCompleteRunRequest,
  assertCreateConversationRequest,
  assertFinishRunRequest,
  assertPauseRunRequest,
  assertResumeRunRequest,
  assertRequestPauseRunRequest,
  assertSaveRunCheckpointRequest,
  assertRenameConversationRequest,
  assertRetryRunRequest,
  assertRevertRequest,
  createEntityId,
  attachmentByteLimit,
  expiredAttachment,
  attachmentExpired,
  runAttachmentIds,
  isEntityId,
  isPersistToolCallsRequest,
  toolCheckpointParts,
  isSettleToolCallRequest,
  type BranchRecord,
  type BranchID,
  type ConversationEventRecord,
  type ConversationID,
  type ConversationRecord,
  type ConversationListItem,
  type ConversationSnapshot,
  type ConversationStreamState,
  type CreateConversationRequest,
  type CreateConversationResponse,
  type JsonValue,
  type MessageID,
  type MessageRecord,
  type MessageWithParts,
  type PartID,
  type PartRecord,
  type RevertRequest,
  type RevertResponse,
  type RunID,
  type RunRecord,
  type RetryRunRequest,
  type AttachmentID,
  type AttachmentRecord,
  type AdmitPromptRequest,
  type AdmitPromptResponse,
  type ClaimRunResponse,
  type CompleteRunRequest,
  type CompleteRunResponse,
  type FinishRunRequest,
  type PauseRunRequest,
  type PauseRunResponse,
  type RequestPauseRunResponse,
  type ResumeRunRequest,
  type ResumeRunResponse,
  type RequestPauseRunRequest,
  type SaveRunCheckpointRequest,
  type PersistToolCallsRequest,
  type PersistToolCallsResponse,
  type SettleToolCallRequest,
  type SettleToolCallResponse,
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
  assertCreateTopicRequest,
  assertUpdateTopicRequest,
  assertUpdateChatSettingsRequest,
  assertUpdateConversationRequest,
} from "@magi/chat/contracts"
import { fingerprint } from "./fingerprint.js"
import {
  ActiveRunError,
  AttachmentError,
  BranchNotFoundError,
  ConversationNotFoundError,
  EntityIdConflictError,
  IdempotencyConflictError,
  MessageNotFoundError,
  RunNotFoundError,
  RunStateError,
  StorageQuotaError,
  ToolCallStateError,
  TopicNotFoundError,
  TopicNotEmptyError,
  type AttachmentInput,
  type AttachmentMaterial,
  type ConversationStore,
  type TranscriptPage,
} from "./store.js"

const migrations = [
  `
    CREATE TABLE IF NOT EXISTS magi_schema_migrations (
      version integer PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS magi_entities (
      owner_id text NOT NULL,
      id text NOT NULL,
      entity_type text NOT NULL,
      PRIMARY KEY (owner_id, id)
    );
    CREATE TABLE IF NOT EXISTS magi_conversations (
      owner_id text NOT NULL,
      id text NOT NULL,
      title text NOT NULL,
      sync_mode text NOT NULL CHECK (sync_mode IN ('local', 'enabled')),
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      deleted_at timestamptz,
      state jsonb NOT NULL DEFAULT '{}'::jsonb,
      PRIMARY KEY (owner_id, id),
      FOREIGN KEY (owner_id, id) REFERENCES magi_entities(owner_id, id)
    );
    CREATE TABLE IF NOT EXISTS magi_attachments (
      owner_id text NOT NULL,
      id text NOT NULL,
      conversation_id text NOT NULL,
      name text NOT NULL,
      media_type text NOT NULL,
      size bigint NOT NULL,
      sha256 text NOT NULL,
      status text NOT NULL CHECK (status IN ('ready', 'unsupported', 'deleted')),
      width integer,
      height integer,
      page_count integer,
      storage_key text NOT NULL,
      created_at timestamptz NOT NULL,
      PRIMARY KEY (owner_id, id),
      FOREIGN KEY (owner_id, id) REFERENCES magi_entities(owner_id, id),
      FOREIGN KEY (owner_id, conversation_id) REFERENCES magi_conversations(owner_id, id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS magi_attachment_hash
      ON magi_attachments(owner_id, conversation_id, sha256) WHERE status = 'ready';
    CREATE TABLE IF NOT EXISTS magi_attachment_chunks (
      owner_id text NOT NULL,
      attachment_id text NOT NULL,
      sequence integer NOT NULL,
      page integer,
      text text NOT NULL,
      PRIMARY KEY (owner_id, attachment_id, sequence),
      FOREIGN KEY (owner_id, attachment_id) REFERENCES magi_attachments(owner_id, id)
    );
    CREATE TABLE IF NOT EXISTS magi_conversation_events (
      cursor bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      owner_id text NOT NULL,
      id text NOT NULL,
      conversation_id text NOT NULL,
      type text NOT NULL,
      data jsonb NOT NULL,
      created_at timestamptz NOT NULL,
      UNIQUE (owner_id, id),
      FOREIGN KEY (owner_id, conversation_id) REFERENCES magi_conversations(owner_id, id)
    );
    CREATE INDEX IF NOT EXISTS magi_events_lookup
      ON magi_conversation_events(owner_id, conversation_id, cursor);
    CREATE TABLE IF NOT EXISTS magi_prompt_admissions (
      owner_id text NOT NULL, principal text NOT NULL, idempotency_key text NOT NULL,
      fingerprint text NOT NULL, message_id text NOT NULL, part_id text NOT NULL,
      run_id text NOT NULL, event_id text NOT NULL, created_at timestamptz NOT NULL,
      PRIMARY KEY (owner_id, principal, idempotency_key)
    );
    CREATE TABLE IF NOT EXISTS magi_retry_admissions (
      owner_id text NOT NULL, principal text NOT NULL, idempotency_key text NOT NULL,
      fingerprint text NOT NULL, run_id text NOT NULL, event_id text NOT NULL,
      created_at timestamptz NOT NULL, PRIMARY KEY (owner_id, principal, idempotency_key)
    );
  `,
  `
    DROP INDEX IF EXISTS magi_one_active_run;
    INSERT INTO magi_entities(owner_id,id,entity_type)
      SELECT owner_id, item->'message'->>'id', 'message' FROM magi_conversations,
        LATERAL jsonb_array_elements(state->'messages') item
      UNION ALL
      SELECT owner_id, part->>'id', 'part' FROM magi_conversations,
        LATERAL jsonb_array_elements(state->'messages') item,
        LATERAL jsonb_array_elements(item->'parts') part
      UNION ALL
      SELECT owner_id, run->>'id', 'run' FROM magi_conversations,
        LATERAL jsonb_array_elements(state->'runs') run
      UNION ALL
      SELECT owner_id, id, 'event' FROM magi_conversation_events
      ON CONFLICT (owner_id,id) DO NOTHING;
    CREATE UNIQUE INDEX magi_entity_global_id ON magi_entities(id);
    ALTER TABLE magi_conversation_events ADD FOREIGN KEY (owner_id,id)
      REFERENCES magi_entities(owner_id,id);
    ALTER TABLE magi_prompt_admissions
      ADD FOREIGN KEY (owner_id,message_id) REFERENCES magi_entities(owner_id,id),
      ADD FOREIGN KEY (owner_id,part_id) REFERENCES magi_entities(owner_id,id),
      ADD FOREIGN KEY (owner_id,run_id) REFERENCES magi_entities(owner_id,id),
      ADD FOREIGN KEY (owner_id,event_id) REFERENCES magi_conversation_events(owner_id,id);
    ALTER TABLE magi_retry_admissions
      ADD FOREIGN KEY (owner_id,run_id) REFERENCES magi_entities(owner_id,id),
      ADD FOREIGN KEY (owner_id,event_id) REFERENCES magi_conversation_events(owner_id,id);
    CREATE TABLE magi_archive_imports (
      owner_id text NOT NULL, fingerprint text NOT NULL, conversation_id text NOT NULL,
      PRIMARY KEY (owner_id,fingerprint),
      FOREIGN KEY (owner_id,conversation_id) REFERENCES magi_conversations(owner_id,id)
    );
  `,
  `
    CREATE INDEX IF NOT EXISTS magi_conversation_state_lookup ON magi_conversations USING GIN (state jsonb_path_ops);
    CREATE TABLE IF NOT EXISTS magi_research_children (
      owner_id text NOT NULL, parent_run_id text NOT NULL, parent_tool_call_id text NOT NULL,
      conversation_id text NOT NULL, branch_id text NOT NULL,
      PRIMARY KEY (owner_id, parent_run_id, parent_tool_call_id),
      UNIQUE (owner_id, branch_id)
    );
  `,
  `
    UPDATE magi_conversations AS conversation
    SET state = jsonb_set(
      conversation.state,
      '{messages}',
      (
        SELECT jsonb_agg(
          CASE WHEN owner.run_id IS NULL THEN entry
            ELSE jsonb_set(entry, '{message,runId}', to_jsonb(owner.run_id), true)
          END ORDER BY ordinal
        )
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(conversation.state->'messages') = 'array'
            THEN conversation.state->'messages' ELSE '[]'::jsonb END
        )
          WITH ORDINALITY AS message(entry, ordinal)
        LEFT JOIN LATERAL (
          SELECT min(candidate.run_id) AS run_id
          FROM (
            SELECT run->>'id' AS run_id
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(conversation.state->'runs') = 'array'
                THEN conversation.state->'runs' ELSE '[]'::jsonb END
            ) AS run
            WHERE run->>'assistantMessageId' = entry#>>'{message,id}'
            UNION ALL
            SELECT checkpoint->>'runId'
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(conversation.state->'checkpoints') = 'array'
                THEN conversation.state->'checkpoints' ELSE '[]'::jsonb END
            ) AS checkpoint
            WHERE checkpoint#>>'{input,assistantMessageId}' = entry#>>'{message,id}'
            UNION ALL
            SELECT settlement->>'runId'
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(conversation.state->'settlements') = 'array'
                THEN conversation.state->'settlements' ELSE '[]'::jsonb END
            ) AS settlement
            WHERE settlement->>'messageId' = entry#>>'{message,id}'
          ) AS candidate
          WHERE candidate.run_id IS NOT NULL
          HAVING count(DISTINCT candidate.run_id) = 1
        ) AS owner ON true
      ),
      true
    )
    WHERE jsonb_typeof(conversation.state->'messages') = 'array'
      AND jsonb_array_length(conversation.state->'messages') > 0;
  `,
  `
    ALTER TABLE magi_conversations ADD COLUMN IF NOT EXISTS title_source text NOT NULL DEFAULT 'automatic' CHECK (title_source IN ('automatic','manual'));
    ALTER TABLE magi_conversations ADD COLUMN IF NOT EXISTS title_generation_status text NOT NULL DEFAULT 'none' CHECK (title_generation_status IN ('none','pending','running','completed','failed'));
    ALTER TABLE magi_conversations ADD COLUMN IF NOT EXISTS title_prompt_message_id text;
    ALTER TABLE magi_conversations ADD COLUMN IF NOT EXISTS title_run_id text;
    ALTER TABLE magi_conversations ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
  `,
  `
     ALTER TABLE magi_conversations ADD COLUMN IF NOT EXISTS topic_id text;
     CREATE TABLE IF NOT EXISTS magi_topics (owner_id text NOT NULL, id text NOT NULL, title text NOT NULL, system_prompt text, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, PRIMARY KEY(owner_id,id), FOREIGN KEY(owner_id,id) REFERENCES magi_entities(owner_id,id));
     CREATE TABLE IF NOT EXISTS magi_chat_settings (owner_id text PRIMARY KEY, global_system_prompt text, updated_at timestamptz NOT NULL);
     CREATE TABLE IF NOT EXISTS magi_run_system_prompts (owner_id text NOT NULL, run_id text NOT NULL, snapshot jsonb NOT NULL, PRIMARY KEY(owner_id,run_id), FOREIGN KEY(owner_id,run_id) REFERENCES magi_entities(owner_id,id));
     CREATE TABLE IF NOT EXISTS magi_topic_archive_imports (owner_id text NOT NULL, fingerprint text NOT NULL, topic_id text NOT NULL, conversation_ids text[] NOT NULL DEFAULT '{}', PRIMARY KEY(owner_id,fingerprint));
   `,
  `
    UPDATE magi_conversations AS conversation SET topic_id = NULL
      WHERE topic_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM magi_topics topic WHERE topic.owner_id=conversation.owner_id AND topic.id=conversation.topic_id);
    ALTER TABLE magi_conversations ADD CONSTRAINT magi_conversations_topic_fk
      FOREIGN KEY (owner_id,topic_id) REFERENCES magi_topics(owner_id,id) NOT VALID;
    ALTER TABLE magi_conversations VALIDATE CONSTRAINT magi_conversations_topic_fk;
    ALTER TABLE magi_topic_archive_imports ADD COLUMN IF NOT EXISTS conversation_ids text[] NOT NULL DEFAULT '{}';
  `,
  `ALTER TABLE magi_attachments ADD COLUMN IF NOT EXISTS expires_at timestamptz;
   ALTER TABLE magi_attachments ADD COLUMN IF NOT EXISTS expired_at timestamptz;
   ALTER TABLE magi_attachments ADD COLUMN IF NOT EXISTS purged_at timestamptz;
   CREATE INDEX IF NOT EXISTS magi_media_expiry ON magi_attachments(expires_at,purged_at,owner_id);
   CREATE TABLE IF NOT EXISTS magi_media_run_pins (owner_id text NOT NULL, run_id text NOT NULL, attachment_id text NOT NULL, process_id text NOT NULL,
     PRIMARY KEY(owner_id,run_id,attachment_id), FOREIGN KEY(owner_id,run_id) REFERENCES magi_entities(owner_id,id), FOREIGN KEY(owner_id,attachment_id) REFERENCES magi_attachments(owner_id,id));`,
  `ALTER TABLE magi_attachments ALTER COLUMN conversation_id DROP NOT NULL;
   DROP INDEX IF EXISTS magi_attachment_hash;
   CREATE INDEX magi_attachment_hash ON magi_attachments(owner_id,conversation_id,sha256) WHERE status='ready';`,
  `ALTER TABLE magi_chat_settings ADD COLUMN IF NOT EXISTS magi jsonb;`,
  `ALTER TABLE magi_chat_settings ADD COLUMN IF NOT EXISTS default_model jsonb;`,
  `ALTER TABLE magi_chat_settings ADD COLUMN IF NOT EXISTS memory jsonb;`,
]

export const POSTGRES_SCHEMA_VERSION = migrations.length

type StoredState = {
  branches: BranchRecord[]
  messages: MessageWithParts[]
  runs: RunRecord[]
  revertBoundaries?: ConversationSnapshot["revertBoundaries"]
  revertHistory: Array<{ branchId: string; sequence: number }>
  completions?: Array<{ runId: RunID; fingerprint: string; eventId: string }>
  checkpoints?: Array<{ runId: RunID; fingerprint: string; input: PersistToolCallsRequest }>
  settlements?: Array<{ runId: RunID; fingerprint: string; input: SettleToolCallRequest; messageId: MessageID }>
  resumes?: Array<{ principal: string; key: string; fingerprint: string; runId: RunID; eventId: string }>
}
type ConversationRow = QueryResultRow & {
  id: string
  title: string
  sync_mode: "local" | "enabled"
  created_at: Date | string
  updated_at: Date | string
  deleted_at: Date | string | null
  state: StoredState
  topic_id?: string | null
  title_source?: "automatic" | "manual"
  title_generation_status?: ConversationTitleGenerationStatus
  title_prompt_message_id?: string | null
  title_run_id?: string | null
  claimed_at?: Date | string | null
}
type EventRow = QueryResultRow & {
  cursor: string
  id: string
  conversation_id: string
  type: ConversationEventRecord["type"]
  data: JsonValue
  created_at: Date | string
}
type AttachmentRow = QueryResultRow & {
  id: string
  conversation_id: string | null
  name: string
  media_type: AttachmentRecord["mediaType"]
  size: string | number
  sha256: string
  status: AttachmentRecord["status"]
  width: number | null
  height: number | null
  page_count: number | null
  created_at: Date | string
  expires_at?: Date | string | null
  expired_at?: Date | string | null
}

export interface PostgresConversationStoreOptions {
  readonly ownerId: string
  readonly schema?: string
  readonly connectionString?: string
  /** Rejected explicitly: stores own their connection pools and search_path. */
  readonly pool?: Pool
  readonly poolConfig?: PoolConfig
  readonly attachmentDirectory?: string
  readonly now?: () => Date
  readonly createId?: () => string
  readonly maxAttachmentBytesPerOwner?: number
  readonly maxAttachmentsPerOwner?: number
  readonly maxVideoBytes?: number
  readonly mediaRetentionSeconds?: number
  // Enable only when this store has exclusive use of its owner's blob directory for its entire lifetime.
  readonly garbageCollectAttachments?: boolean
}

export async function createPostgresConversationStore(
  options: PostgresConversationStoreOptions,
): Promise<PostgresConversationStore> {
  return PostgresConversationStore.create(options)
}

export class PostgresConversationStore implements ConversationStore {
  readonly attachmentPolicy
  static async create(options: PostgresConversationStoreOptions): Promise<PostgresConversationStore> {
    attachmentPolicy(options.maxVideoBytes, options.mediaRetentionSeconds)
    const schema = options.schema ?? "magi"
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema === "public" || schema.startsWith("pg_"))
      throw new TypeError("Invalid PostgreSQL schema name")
    // A store owns its pool and search_path. Never reconfigure or close a caller's shared pool.
    if (options.pool) throw new TypeError("Shared pools are not supported; supply connectionString/poolConfig")
    if (!options.ownerId.trim()) throw new TypeError("ownerId must not be empty")
    if ((options.poolConfig?.max ?? 10) < 3)
      throw new TypeError("PostgreSQL storage requires a pool of at least 3 connections")
    for (const [name, value] of [
      ["maxAttachmentBytesPerOwner", options.maxAttachmentBytesPerOwner],
      ["maxAttachmentsPerOwner", options.maxAttachmentsPerOwner],
    ] as const)
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1))
        throw new TypeError(`${name} must be a positive integer`)
    {
      const bootstrap = new Pool({ connectionString: options.connectionString, ...options.poolConfig })
      try {
        const client = await bootstrap.connect()
        try {
          await client.query("BEGIN")
          await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`magi:migrate:${schema}`])
          await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
          await client.query("COMMIT")
        } finally {
          client.release()
        }
      } finally {
        await bootstrap.end()
      }
    }
    const store = new PostgresConversationStore({
      ...options,
      poolConfig: {
        ...options.poolConfig,
        options: `${options.poolConfig?.options ?? ""} -c search_path=${schema}`.trim(),
      },
    })
    try {
      await store.migrate()
      await store.#pool.query(
        "UPDATE magi_attachments SET expires_at=created_at+($2::double precision * interval '1 second') WHERE owner_id=$1 AND expires_at IS NULL AND (media_type LIKE 'image/%' OR media_type LIKE 'video/%')",
        [store.#ownerId, store.attachmentPolicy.mediaRetentionSeconds],
      )
      if (options.garbageCollectAttachments) await store.#garbageCollectAttachments()
      const cursor = await store.#pool.query<{ cursor: string }>(
        "SELECT COALESCE(MAX(cursor),0) cursor FROM magi_conversation_events WHERE owner_id=$1",
        [store.#ownerId],
      )
      store.#eventCursor = Number(cursor.rows[0]!.cursor)
      return store
    } catch (error) {
      await store.shutdown()
      throw error
    }
  }
  readonly #pool: Pool
  readonly #ownerId: string
  readonly #attachmentRoot: string
  readonly #now: () => Date
  readonly #createId: () => string
  readonly #schema: string
  readonly #maxAttachmentBytesPerOwner: number
  readonly #maxAttachmentsPerOwner: number
  readonly #collectAttachments: boolean
  readonly #listeners = new Set<(event: ConversationEventRecord) => void>()
  readonly #tasks = new Set<Promise<unknown>>()
  readonly #operations = new AsyncLocalStorage<boolean>()
  readonly #shutdown = new AbortController()
  #closed = false
  #closing?: Promise<void>
  #eventCursor = 0
  #polling?: Promise<void>
  #pollTimer?: ReturnType<typeof setInterval>

  private constructor(options: PostgresConversationStoreOptions) {
    this.attachmentPolicy = attachmentPolicy(options.maxVideoBytes, options.mediaRetentionSeconds)
    if (!options.ownerId.trim()) throw new TypeError("ownerId must not be empty")
    this.#ownerId = options.ownerId
    this.#schema = options.schema ?? "magi"
    this.#pool = new Pool({
      connectionTimeoutMillis: 10_000,
      connectionString: options.connectionString,
      ...options.poolConfig,
    })
    this.#pool.on("error", () => {
      /* Failed idle clients are removed by pg; never log connection secrets. */
    })
    this.#attachmentRoot = options.attachmentDirectory ?? join(tmpdir(), "magi-postgres-attachments")
    this.#now = options.now ?? (() => new Date())
    this.#createId = options.createId ?? (() => createEntityId())
    this.#maxAttachmentBytesPerOwner = options.maxAttachmentBytesPerOwner ?? Number.MAX_SAFE_INTEGER
    this.#maxAttachmentsPerOwner = options.maxAttachmentsPerOwner ?? Number.MAX_SAFE_INTEGER
    this.#collectAttachments = options.garbageCollectAttachments ?? false
  }

  private async migrate(): Promise<void> {
    const client = await this.#pool.connect()
    try {
      await client.query("BEGIN")
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`magi:migrate:${this.#schema}`])
      await client.query(
        "CREATE TABLE IF NOT EXISTS magi_schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
      )
      const current = (
        await client.query<{ version: number }>(
          "SELECT COALESCE(MAX(version), 0) AS version FROM magi_schema_migrations",
        )
      ).rows[0]!.version
      if (current > POSTGRES_SCHEMA_VERSION) throw new Error(`Unsupported PostgreSQL schema version: ${current}`)
      for (let version = current; version < POSTGRES_SCHEMA_VERSION; version++) {
        if (version === 1) {
          const rows = await client.query<ConversationRow & { owner_id: string }>(
            "SELECT * FROM magi_conversations ORDER BY owner_id,id FOR UPDATE",
          )
          const seen = new Set<string>()
          for (const row of rows.rows) {
            for (const entity of [{ id: row.id, type: "conversation" }, ...stateEntities(row.state)]) {
              if (!isEntityId(entity.id) || seen.has(entity.id))
                throw new Error("PostgreSQL draft contains conflicting entity IDs; repair is required before migration")
              seen.add(entity.id)
              const reserved = await client.query<{ owner_id: string; entity_type: string }>(
                "SELECT owner_id,entity_type FROM magi_entities WHERE id=$1",
                [entity.id],
              )
              if (
                reserved.rows.some(
                  (existing) => existing.owner_id !== row.owner_id || existing.entity_type !== entity.type,
                )
              )
                throw new Error(
                  "PostgreSQL draft contains conflicting entity reservations; repair is required before migration",
                )
            }
          }
        }
        await client.query(migrations[version]!)
        await client.query("INSERT INTO magi_schema_migrations(version) VALUES ($1)", [version + 1])
      }
      await client.query("COMMIT")
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  #tx<T>(work: (client: PoolClient, events: ConversationEventRecord[]) => Promise<T>): Promise<T> {
    return this.#track(() => this.#transaction(work))
  }

  async #transaction<T>(work: (client: PoolClient, events: ConversationEventRecord[]) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect()
    const events: ConversationEventRecord[] = []
    let discard = false
    try {
      await client.query("BEGIN")
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `magi:owner:${this.#schema}:${this.#ownerId}`,
      ])
      const result = await work(client, events)
      await client.query("COMMIT")
      return result
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {
        discard = true
      })
      throw error
    } finally {
      client.release(discard)
      if (events.length && this.#listeners.size) this.#pollEvents()
    }
  }

  async #query<T extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []) {
    if (this.#closed) throw new Error("Magi storage is closed")
    return this.#track(() => this.#pool.query<T>(text, values))
  }

  async createConversation(input: CreateConversationRequest): Promise<CreateConversationResponse> {
    assertCreateConversationRequest(input)
    const now = this.#iso()
    const conversation: ConversationRecord = {
      id: this.#createId() as ConversationID,
      title: input.title?.trim() || "New conversation",
      ...(input.topicId ? { topicId: input.topicId } : {}),
      syncMode: "enabled",
      createdAt: now,
      updatedAt: now,
    }
    const branch: BranchRecord = {
      id: this.#createId() as BranchRecord["id"],
      conversationId: conversation.id,
      createdAt: now,
    }
    return this.#tx(async (client, events) => {
      await this.#entity(client, conversation.id, "conversation")
      await this.#entity(client, branch.id, "branch")
      if (input.topicId) await this.#requireTopic(client, input.topicId)
      const state = emptyState([branch])
      await client.query(
        "INSERT INTO magi_conversations(owner_id,id,title,topic_id,sync_mode,created_at,updated_at,state,title_source,title_generation_status) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,'none')",
        [
          this.#ownerId,
          conversation.id,
          conversation.title,
          input.topicId ?? null,
          conversation.syncMode,
          now,
          state,
          input.title?.trim() ? "manual" : "automatic",
        ],
      )
      events.push(
        await this.#event(
          client,
          conversation.id,
          "conversation-created",
          { conversationId: conversation.id, branchId: branch.id },
          now,
        ),
      )
      return { conversation, branch }
    })
  }

  async searchConversations(query: string, exclude: ConversationID) {
    if (!isConversationSearchInput({ query })) throw new TypeError("Invalid conversation search")
    const term = query.trim()
    const result = await this.#query<{
      id: ConversationID
      title: string
      updated_at: Date | string
      body: string | null
    }>(
      `SELECT c.id,c.title,c.updated_at,hit.body
       FROM magi_conversations c
       LEFT JOIN LATERAL (
         SELECT p#>>'{content,text}' AS body
         FROM jsonb_array_elements(c.state->'messages') entry
         CROSS JOIN LATERAL jsonb_array_elements(entry->'parts') p
         WHERE entry#>>'{message,branchId}' IN (
           SELECT b->>'id' FROM jsonb_array_elements(c.state->'branches') b WHERE b->>'kind' IS DISTINCT FROM 'research')
           AND entry#>>'{message,hidden}' IS DISTINCT FROM 'true'
           AND entry#>>'{message,status}'='complete' AND entry#>>'{message,role}' IN ('user','assistant')
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.state->'revertBoundaries') boundary
             WHERE boundary->>'branchId'=entry#>>'{message,branchId}' AND boundary->>'mode'='staged'
               AND (entry#>>'{message,sequence}')::int >= (boundary->>'sequence')::int)
           AND p#>>'{content,type}'='text'
           AND (p->>'sequence'='0' OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.state->'runs') r
             WHERE r->>'id'=entry#>>'{message,runId}' AND r#>'{checkpoint,magi}' IS NOT NULL))
           AND strpos(lower(p#>>'{content,text}'),lower($3))>0
         ORDER BY (entry#>>'{message,sequence}')::int DESC,(p->>'sequence')::int LIMIT 1
       ) hit ON true
       WHERE c.owner_id=$1 AND c.deleted_at IS NULL AND c.id<>$2
         AND (strpos(lower(c.title),lower($3))>0 OR hit.body IS NOT NULL)
       ORDER BY c.updated_at DESC,c.id DESC LIMIT $4`,
      [this.#ownerId, exclude, term, conversationSearchLimit],
    )
    return result.rows.map((row) =>
      conversationMatch(row.id, row.title, new Date(row.updated_at).toISOString(), row.body ?? undefined, term),
    )
  }

  async listConversations(): Promise<ReadonlyArray<ConversationListItem>> {
    const rows = await this.#query<ConversationRow & { latest: RunRecord | null }>(
      `SELECT id,title,topic_id,sync_mode,created_at,updated_at,deleted_at,(
        SELECT r FROM (
          SELECT DISTINCT ON (r->>'promptMessageId') r
          FROM jsonb_array_elements(c.state->'runs') r
          JOIN jsonb_array_elements(c.state->'messages') entry ON entry#>>'{message,id}'=r->>'promptMessageId'
          WHERE r->>'branchId' IN (SELECT b->>'id' FROM jsonb_array_elements(c.state->'branches') b WHERE b->>'kind' IS DISTINCT FROM 'research')
            AND entry#>>'{message,hidden}' IS DISTINCT FROM 'true'
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.state->'revertBoundaries') boundary
              WHERE boundary->>'branchId'=r->>'branchId' AND boundary->>'mode'='staged'
                AND (entry#>>'{message,sequence}')::int >= (boundary->>'sequence')::int)
          ORDER BY r->>'promptMessageId',(r->>'attempt')::int DESC,r->>'createdAt' DESC,r->>'id' DESC
        ) attempts ORDER BY (r->>'status' IN ('pending','running')) DESC,r->>'createdAt' DESC,(r->>'attempt')::int DESC,r->>'id' DESC LIMIT 1
      ) AS latest FROM magi_conversations c WHERE owner_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC,id DESC`,
      [this.#ownerId],
    )
    return rows.rows.map((row) => {
      const run = row.latest
      return run && (run.status === "pending" || run.status === "running" || run.status === "paused")
        ? { ...mapConversation(row), execution: executionStatus(run) }
        : mapConversation(row)
    })
  }

  async createTopic(input: CreateTopicRequest): Promise<TopicRecord> {
    assertCreateTopicRequest(input)
    const now = this.#iso()
    const systemPrompt = input.systemPrompt?.trim()
    const topic: TopicRecord = {
      id: this.#createId() as TopicID,
      title: input.title.trim(),
      ...(systemPrompt ? { systemPrompt } : {}),
      createdAt: now,
      updatedAt: now,
    }
    return this.#tx(async (client) => {
      await this.#entity(client, topic.id, "topic")
      await client.query(
        "INSERT INTO magi_topics(owner_id,id,title,system_prompt,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$5)",
        [this.#ownerId, topic.id, topic.title, topic.systemPrompt ?? null, now],
      )
      return topic
    })
  }
  async listTopics(): Promise<ReadonlyArray<TopicRecord>> {
    const result = await this.#query<{
      id: string
      title: string
      system_prompt: string | null
      created_at: Date | string
      updated_at: Date | string
    }>(
      "SELECT id,title,system_prompt,created_at,updated_at FROM magi_topics WHERE owner_id=$1 ORDER BY updated_at DESC,id DESC",
      [this.#ownerId],
    )
    return result.rows.map(mapTopic)
  }
  async getTopic(id: TopicID): Promise<TopicRecord | undefined> {
    const result = await this.#query<{
      id: string
      title: string
      system_prompt: string | null
      created_at: Date | string
      updated_at: Date | string
    }>("SELECT id,title,system_prompt,created_at,updated_at FROM magi_topics WHERE owner_id=$1 AND id=$2", [
      this.#ownerId,
      id,
    ])
    return result.rows[0] ? mapTopic(result.rows[0]) : undefined
  }
  async updateTopic(id: TopicID, input: UpdateTopicRequest): Promise<TopicRecord> {
    assertUpdateTopicRequest(input)
    return this.#tx(async (client) => {
      await this.#requireTopic(client, id)
      const at = this.#iso()
      const current = await client.query<{ system_prompt: string | null }>(
        "SELECT system_prompt FROM magi_topics WHERE owner_id=$1 AND id=$2",
        [this.#ownerId, id],
      )
      await client.query(
        "UPDATE magi_topics SET title=COALESCE($1,title),system_prompt=$2,updated_at=$3 WHERE owner_id=$4 AND id=$5",
        [
          input.title?.trim() ?? null,
          input.systemPrompt === undefined
            ? (current.rows[0]?.system_prompt ?? null)
            : input.systemPrompt?.trim() || null,
          at,
          this.#ownerId,
          id,
        ],
      )
      const updated = await client.query<{
        id: string
        title: string
        system_prompt: string | null
        created_at: Date | string
        updated_at: Date | string
      }>("SELECT id,title,system_prompt,created_at,updated_at FROM magi_topics WHERE owner_id=$1 AND id=$2", [
        this.#ownerId,
        id,
      ])
      return mapTopic(updated.rows[0]!)
    })
  }
  async deleteTopic(id: TopicID): Promise<void> {
    return this.#tx(async (client) => {
      await this.#requireTopic(client, id)
      const used = await client.query(
        "SELECT id FROM magi_conversations WHERE owner_id=$1 AND topic_id=$2 AND deleted_at IS NULL LIMIT 1",
        [this.#ownerId, id],
      )
      if (used.rowCount) throw new TopicNotEmptyError(id)
      await client.query(
        "UPDATE magi_conversations SET topic_id=NULL WHERE owner_id=$1 AND topic_id=$2 AND deleted_at IS NOT NULL",
        [this.#ownerId, id],
      )
      await client.query("DELETE FROM magi_topics WHERE owner_id=$1 AND id=$2", [this.#ownerId, id])
      await client.query("DELETE FROM magi_entities WHERE owner_id=$1 AND id=$2", [this.#ownerId, id])
    })
  }
  async getChatSettings(): Promise<ChatSettings> {
    const result = await this.#query<{
      memory: PreferenceMemory | null
      global_system_prompt: string | null
      magi: ChatSettings["magi"] | null
      default_model: ChatSettings["defaultModel"] | null
      updated_at: Date | string
    }>("SELECT global_system_prompt,magi,default_model,memory,updated_at FROM magi_chat_settings WHERE owner_id=$1", [
      this.#ownerId,
    ])
    if (!result.rows[0]) return { updatedAt: this.#iso(), memory: emptyMemory }
    return {
      memory: result.rows[0].memory ?? emptyMemory,
      ...(result.rows[0].global_system_prompt ? { globalSystemPrompt: result.rows[0].global_system_prompt } : {}),
      ...(result.rows[0].magi ? { magi: result.rows[0].magi } : {}),
      ...(result.rows[0].default_model ? { defaultModel: result.rows[0].default_model } : {}),
      updatedAt: new Date(result.rows[0].updated_at).toISOString(),
    }
  }
  async updateChatSettings(input: UpdateChatSettingsRequest): Promise<ChatSettings> {
    assertUpdateChatSettingsRequest(input)
    const at = this.#iso()
    await this.#tx(async (client) => {
      await client.query(
        `INSERT INTO magi_chat_settings(owner_id,global_system_prompt,updated_at,magi,default_model) VALUES($1,$2,$3,$4,$7)
       ON CONFLICT(owner_id) DO UPDATE SET
       global_system_prompt=CASE WHEN $5 THEN EXCLUDED.global_system_prompt ELSE magi_chat_settings.global_system_prompt END,
       magi=CASE WHEN $6 THEN EXCLUDED.magi ELSE magi_chat_settings.magi END,
       default_model=CASE WHEN $8 THEN EXCLUDED.default_model ELSE magi_chat_settings.default_model END,updated_at=EXCLUDED.updated_at`,
        [
          this.#ownerId,
          input.globalSystemPrompt?.trim() || null,
          at,
          input.magi ?? null,
          input.globalSystemPrompt !== undefined,
          input.magi !== undefined,
          input.defaultModel ?? null,
          input.defaultModel !== undefined,
        ],
      )
      if (input.memoryEnabled !== undefined || input.forgetMemory !== undefined)
        await this.#writeMemory(client, editMemory(await this.#memory(client), input), at)
    })
    return this.getChatSettings()
  }
  async #memory(client: PoolClient) {
    const result = await client.query<{ memory: PreferenceMemory | null }>(
      "SELECT memory FROM magi_chat_settings WHERE owner_id=$1",
      [this.#ownerId],
    )
    return result.rows[0]?.memory ?? emptyMemory
  }
  async #writeMemory(client: PoolClient, memory: PreferenceMemory, at: string) {
    await client.query(
      `INSERT INTO magi_chat_settings(owner_id,memory,updated_at) VALUES($1,$2,$3)
      ON CONFLICT(owner_id) DO UPDATE SET memory=EXCLUDED.memory,updated_at=EXCLUDED.updated_at`,
      [this.#ownerId, memory, at],
    )
  }
  async updateConversationMetadata(id: ConversationID, input: UpdateConversationRequest): Promise<ConversationRecord> {
    assertUpdateConversationRequest(input)
    return this.#tx(async (client) => {
      const row = await this.#requireConversation(client, id)
      if (input.topicId) await this.#requireTopic(client, input.topicId)
      if (input.topicId !== undefined) await this.#assertIdle(client, row.state, id, true)
      const at = this.#iso()
      await client.query(
        "UPDATE magi_conversations SET title=COALESCE($1,title),topic_id=$2,updated_at=$3,title_source=CASE WHEN $4::text IS NULL THEN title_source ELSE 'manual' END WHERE owner_id=$5 AND id=$6",
        [
          input.title?.trim() ?? null,
          input.topicId === undefined ? (row.topic_id ?? null) : input.topicId,
          at,
          input.title ?? null,
          this.#ownerId,
          id,
        ],
      )
      return {
        ...mapConversation(row),
        ...(input.title ? { title: input.title.trim() } : {}),
        ...(input.topicId === undefined
          ? row.topic_id
            ? { topicId: row.topic_id as TopicID }
            : {}
          : input.topicId
            ? { topicId: input.topicId }
            : {}),
        updatedAt: at,
      }
    })
  }

  async getConversation(id: ConversationID): Promise<ConversationSnapshot | undefined> {
    const row = await this.#conversation(id)
    return row
      ? { ...snapshot(row), ...(row.topic_id ? { topic: await this.getTopic(row.topic_id as TopicID) } : {}) }
      : undefined
  }

  async getConversationForRun(id: RunID): Promise<ConversationSnapshot | undefined> {
    if (!isEntityId(id)) throw new TypeError("Invalid run ID")
    const result = await this.#query<ConversationRow>(
      `SELECT c.* FROM magi_conversations c
       WHERE c.owner_id=$1 AND c.deleted_at IS NULL
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.state->'runs') run WHERE run->>'id'=$2)
       LIMIT 1`,
      [this.#ownerId, id],
    )
    return result.rows[0]
      ? {
          ...snapshot(result.rows[0]),
          ...(result.rows[0].topic_id ? { topic: await this.getTopic(result.rows[0].topic_id as TopicID) } : {}),
        }
      : undefined
  }

  async getRunSystemPrompt(id: RunID): Promise<SystemPromptSnapshot | undefined> {
    const result = await this.#query<{ snapshot: SystemPromptSnapshot }>(
      "SELECT snapshot FROM magi_run_system_prompts WHERE owner_id=$1 AND run_id=$2",
      [this.#ownerId, id],
    )
    return result.rows[0]?.snapshot
  }

  async hasConversation(id: ConversationID) {
    return (
      (
        await this.#query("SELECT 1 FROM magi_conversations WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL", [
          this.#ownerId,
          id,
        ])
      ).rows.length > 0
    )
  }

  async getConversationStreamState(
    id: ConversationID,
    page?: TranscriptPage,
  ): Promise<ConversationStreamState | undefined> {
    if (page) {
      // Project inside PostgreSQL: the JSONB state also contains private settlement and retry records.
      const result = await this.#query<
        ConversationRow & { cursor: string; before: number | null; previous: MessageID | null; reverted: string }
      >(
        `
        WITH c AS MATERIALIZED (
          SELECT id,title,topic_id,sync_mode,created_at,updated_at,deleted_at,state
          FROM magi_conversations WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL
        ), branches AS (
          SELECT b FROM c,jsonb_array_elements(state->'branches') b
        ), main AS (
          SELECT b->>'id' AS id FROM branches WHERE b->>'kind' IS DISTINCT FROM 'research'
        ), boundary AS (
          SELECT r->>'mode' AS mode,(r->>'sequence')::int AS seq FROM c,jsonb_array_elements(state->'revertBoundaries') r
          WHERE r->>'branchId' IN (SELECT id FROM main)
        ), messages AS (
          SELECT entry,entry->'message' AS m FROM c,jsonb_array_elements(state->'messages') entry
        ), prompts AS (
          SELECT m->>'id' AS id,(m->>'sequence')::int AS seq FROM messages
          WHERE m->>'branchId' IN (SELECT id FROM main) AND m->>'role'='user' AND m->>'hidden' IS DISTINCT FROM 'true'
            AND (m->>'sequence')::int < least($3::bigint,(SELECT seq FROM boundary WHERE mode='staged'))
          ORDER BY seq DESC LIMIT $4+1
        ), window_prompts AS (SELECT id FROM prompts ORDER BY seq DESC LIMIT $4),
        runs AS (SELECT r FROM c,jsonb_array_elements(state->'runs') r),
        latest AS (SELECT r FROM runs WHERE r->>'branchId' IN (SELECT id FROM main)
          ORDER BY (r->>'status' IN ('pending','running')) DESC,r->>'createdAt' DESC,(r->>'attempt')::int DESC,r->>'id' DESC LIMIT 1),
        selected AS (
          SELECT id FROM window_prompts UNION ALL
          SELECT m->>'id' FROM messages WHERE $5 AND m->>'branchId' IN (SELECT id FROM main)
            AND m->>'hidden' IS DISTINCT FROM 'true' AND (m->>'sequence')::int < (SELECT min(seq) FROM prompts WHERE id IN (SELECT id FROM window_prompts))
            AND m->>'id' IN (
              SELECT r->>'promptMessageId' FROM latest WHERE (r->>'attempt')::int>1
              UNION SELECT r->>'promptMessageId' FROM runs WHERE r->>'id'=$6 OR r->>'id' IN
                (SELECT b->>'parentRunId' FROM branches WHERE b->>'id'=$6)
            )
        ),
        parents AS (SELECT r FROM runs WHERE r->>'promptMessageId' IN (SELECT id FROM selected)),
        children AS (SELECT b->>'id' AS id FROM branches WHERE b->>'parentRunId' IN (SELECT r->>'id' FROM parents))
        SELECT id,title,topic_id,sync_mode,created_at,updated_at,deleted_at,
          (SELECT coalesce(max(cursor),0) FROM magi_conversation_events WHERE owner_id=$1 AND conversation_id=$2) AS cursor,
          (SELECT min(seq) FROM prompts WHERE id IN (SELECT id FROM window_prompts) HAVING (SELECT count(*) FROM prompts)>$4) AS before,
          (SELECT id FROM prompts ORDER BY seq DESC OFFSET $4 LIMIT 1) AS previous,
          (SELECT count(*) FROM messages WHERE m->>'branchId' IN (SELECT id FROM main)
            AND (m->>'sequence')::int >= (SELECT seq FROM boundary)) AS reverted,
          jsonb_build_object(
            'branches',(SELECT jsonb_agg(b) FROM branches WHERE b->>'id' IN (SELECT id FROM main UNION ALL SELECT id FROM children)),
            'messages',coalesce((SELECT jsonb_agg(entry) FROM messages WHERE m->>'hidden' IS DISTINCT FROM 'true' AND
              (m->>'id' IN (SELECT id FROM selected) OR m->>'runId' IN (SELECT r->>'id' FROM parents)
                OR (m->>'runId' IS NULL AND m->>'role'<>'user' AND m->>'branchId' IN (SELECT id FROM main)
                  AND (m->>'sequence')::int >= (SELECT min(seq) FROM prompts WHERE id IN (SELECT id FROM window_prompts))
                  AND (m->>'sequence')::int < least($3::bigint,(SELECT seq FROM boundary WHERE mode='staged')))
                OR m->>'branchId' IN (SELECT id FROM children))),'[]'),
            'runs',coalesce((SELECT jsonb_agg(r) FROM runs WHERE r->>'promptMessageId' IN (SELECT id FROM selected)
              OR r->>'branchId' IN (SELECT id FROM children)),'[]'),
            'revertBoundaries',state->'revertBoundaries'
          ) AS state FROM c`,
        [
          this.#ownerId,
          id,
          page.before ?? Number.MAX_SAFE_INTEGER,
          page.latestOnly ? 1 : 3,
          page.before === undefined,
          page.target ?? null,
        ],
      )
      const row = result.rows[0]
      if (!row) return undefined
      const before = row.before ?? undefined
      return {
        cursor: Number(row.cursor),
        snapshot: {
          ...snapshot(row),
          ...(row.topic_id ? { topic: await this.getTopic(row.topic_id as TopicID) } : {}),
          history: { before, previous: row.previous ?? undefined, reverted: Number(row.reverted) },
        },
      }
    }
    const result = await this.#query<ConversationRow & { cursor: string }>(
      `SELECT c.*, (SELECT COALESCE(MAX(cursor),0) FROM magi_conversation_events e
        WHERE e.owner_id=c.owner_id AND e.conversation_id=c.id) cursor
       FROM magi_conversations c WHERE c.owner_id=$1 AND c.id=$2 AND c.deleted_at IS NULL`,
      [this.#ownerId, id],
    )
    const row = result.rows[0]
    return row ? { cursor: Number(row.cursor), snapshot: snapshot(row) } : undefined
  }

  async renameConversation(id: ConversationID, input: { title: string }): Promise<ConversationRecord> {
    assertRenameConversationRequest(input)
    return this.#tx(async (client, events) => {
      const row = await this.#requireConversation(client, id)
      await this.#assertIdle(client, row.state, id)
      const updatedAt = this.#iso()
      await client.query(
        "UPDATE magi_conversations SET title=$1,updated_at=$2,title_source='manual',title_generation_status=CASE WHEN title_generation_status IN ('pending','running') THEN 'completed' ELSE title_generation_status END WHERE owner_id=$3 AND id=$4",
        [input.title.trim(), updatedAt, this.#ownerId, id],
      )
      events.push(
        await this.#event(
          client,
          id,
          "conversation-renamed",
          { conversationId: id, title: input.title.trim() },
          updatedAt,
        ),
      )
      return { ...mapConversation(row), title: input.title.trim(), updatedAt }
    })
  }

  async deleteConversation(id: ConversationID): Promise<void> {
    await this.#tx(async (client, events) => {
      const row = await this.#requireConversation(client, id)
      await this.#assertIdle(client, row.state, id)
      await this.#assertOwnerAttachmentsIdle(client, id)
      const at = this.#iso()
      await client.query("UPDATE magi_conversations SET deleted_at=$1,updated_at=$1 WHERE owner_id=$2 AND id=$3", [
        at,
        this.#ownerId,
        id,
      ])
      await client.query("UPDATE magi_attachments SET status='deleted' WHERE owner_id=$1 AND conversation_id=$2", [
        this.#ownerId,
        id,
      ])
      events.push(await this.#event(client, id, "conversation-deleted", { conversationId: id }, at))
    })
  }

  async admitPrompt(principal: string, input: AdmitPromptRequest): Promise<AdmitPromptResponse> {
    assertAdmitPromptRequest(input)
    if (!principal) throw new TypeError("Principal must not be empty")
    const fp = fingerprint({ ...input, attachmentIds: input.attachmentIds ?? [] })
    return this.#tx(async (client, events) => {
      const prior = await client.query<{
        fingerprint: string
        message_id: string
        part_id: string
        run_id: string
        event_id: string
      }>(
        "SELECT fingerprint,message_id,part_id,run_id,event_id FROM magi_prompt_admissions WHERE owner_id=$1 AND principal=$2 AND idempotency_key=$3",
        [this.#ownerId, principal, input.idempotencyKey],
      )
      if (prior.rowCount) {
        if (prior.rows[0]!.fingerprint !== fp) throw new IdempotencyConflictError(input.idempotencyKey)
        const state = await this.#requireConversation(client, input.conversationId)
        const message = findMessage(state.state, prior.rows[0]!.message_id as MessageID)!
        const part = message.parts.find((item) => item.id === prior.rows[0]!.part_id)!
        return {
          outcome: "exact-retry",
          message: message.message,
          parts: message.parts,
          part,
          run: state.state.runs.find((run) => run.id === prior.rows[0]!.run_id)!,
          event: await this.#requireEvent(client, prior.rows[0]!.event_id),
        }
      }
      const row = await this.#requireConversation(client, input.conversationId)
      const branch = row.state.branches.find((item) => item.id === input.branchId)
      if (!branch || branch.kind === "research") throw new BranchNotFoundError(input.branchId)
      await this.#assertIdle(client, row.state, input.branchId)
      const attachments = input.attachmentIds ?? []
      if (attachments.length) {
        const check = await client.query(
          "SELECT id FROM magi_attachments WHERE owner_id=$1 AND (conversation_id=$2 OR conversation_id IS NULL) AND status='ready' AND id = ANY($3::text[]) AND (expires_at IS NULL OR expires_at>$4)",
          [this.#ownerId, input.conversationId, attachments, this.#iso()],
        )
        if (check.rowCount !== attachments.length)
          throw new AttachmentError("attachment_not_ready", "Attachment is missing, deleted, or not ready")
        await client.query(
          "UPDATE magi_attachments SET conversation_id=$2,expires_at=CASE WHEN media_type LIKE 'image/%' OR media_type LIKE 'video/%' THEN expires_at ELSE NULL END WHERE owner_id=$1 AND conversation_id IS NULL AND id=ANY($3::text[])",
          [this.#ownerId, input.conversationId, attachments],
        )
      }
      const at = this.#iso()
      const state = cloneState(row.state)
      commitStaged(state, input.branchId)
      const message: MessageRecord = {
        id: input.messageId,
        branchId: input.branchId,
        sequence: nextSequence(state, input.branchId),
        role: "user",
        status: "complete",
        createdAt: at,
        completedAt: at,
        ...(input.sentAt ? { sentAt: input.sentAt } : {}),
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      }
      const parts: PartRecord[] = []
      if (input.text)
        parts.push({
          id: input.partId,
          messageId: message.id,
          sequence: 0,
          content: { type: "text", text: input.text },
          createdAt: at,
        })
      for (const [index, attachmentId] of attachments.entries()) {
        const metadata = await this.#attachment(client, attachmentId)
        parts.push({
          id: index === 0 && !input.text ? input.partId : (this.#createId() as PartID),
          messageId: message.id,
          sequence: parts.length,
          content: { type: "attachment", attachmentId, name: metadata.name, mediaType: metadata.mediaType },
          createdAt: at,
        })
      }
      if (!parts.length) throw new AttachmentError("empty_prompt", "Prompt must contain text or an attachment")
      const run: RunRecord = {
        id: input.runId,
        branchId: input.branchId,
        promptMessageId: message.id,
        model: input.model,
        ...(input.variant ? { variant: input.variant } : {}),
        attempt: 1,
        status: "pending",
        pauseRequested: false,
        checkpointRevision: 0,
        executionGeneration: 0,
        createdAt: at,
      }
      state.messages.push({ message, parts })
      state.runs.push(run)
      const event = await this.#event(
        client,
        input.conversationId,
        "prompt-admitted",
        {
          messageId: message.id,
          partId: parts[0]!.id,
          partIds: parts.map((part) => part.id),
          runId: run.id,
          model: input.model,
          ...(input.variant ? { variant: input.variant } : {}),
          text: input.text,
          attachmentIds: attachments,
        },
        at,
      )
      events.push(event)
      await this.#save(client, input.conversationId, row, state, at)
      await this.#saveRunSystemPrompt(client, run.id, input.conversationId)
      await client.query(
        "UPDATE magi_conversations SET title_generation_status='pending',title_prompt_message_id=$1,title_run_id=$2 WHERE owner_id=$3 AND id=$4 AND title_source='automatic' AND title_generation_status='none'",
        [message.id, run.id, this.#ownerId, input.conversationId],
      )
      await client.query(
        "INSERT INTO magi_prompt_admissions(owner_id,principal,idempotency_key,fingerprint,message_id,part_id,run_id,event_id,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [this.#ownerId, principal, input.idempotencyKey, fp, message.id, parts[0]!.id, run.id, event.id, at],
      )
      return { outcome: "applied", message, parts, part: parts[0], run, event }
    })
  }

  async listTitleJobs(): Promise<ReadonlyArray<ConversationTitleJob>> {
    const result = await this.#query<
      ConversationRow & { provider: string; model: string; protocol: "responses" | "chat" | null }
    >(
      "SELECT c.*,r.provider,r.model,r.protocol FROM magi_conversations c JOIN LATERAL (SELECT value->'model'->>'provider' provider,value->'model'->>'model' model,value->'model'->>'protocol' protocol FROM jsonb_array_elements(c.state->'runs') value WHERE value->>'id'=c.title_run_id LIMIT 1) r ON true WHERE c.owner_id=$1 AND c.deleted_at IS NULL AND c.title_generation_status IN ('pending','running') ORDER BY c.updated_at,c.id",
      [this.#ownerId],
    )
    return result.rows.map(mapTitleJob)
  }

  async recoverTitleJobs(staleBefore: string): Promise<void> {
    await this.#query(
      "UPDATE magi_conversations SET title_generation_status='pending',claimed_at=NULL WHERE owner_id=$1 AND deleted_at IS NULL AND title_generation_status='running' AND claimed_at < $2",
      [this.#ownerId, staleBefore],
    )
  }

  async claimTitleJob(conversationId: ConversationID): Promise<ConversationTitleJob | undefined> {
    return this.#tx(async (client) => {
      const result = await client.query<
        ConversationRow & { provider: string; model: string; protocol: "responses" | "chat" | null }
      >(
        "SELECT c.*,r.value->'model'->>'provider' provider,r.value->'model'->>'model' model,r.value->'model'->>'protocol' protocol FROM magi_conversations c JOIN LATERAL jsonb_array_elements(c.state->'runs') r(value) ON r.value->>'id'=c.title_run_id WHERE c.owner_id=$1 AND c.id=$2 AND c.deleted_at IS NULL AND c.title_source='automatic' AND c.title_generation_status IN ('pending','failed') FOR UPDATE",
        [this.#ownerId, conversationId],
      )
      const row = result.rows[0]
      if (!row) return undefined
      const at = this.#iso()
      await client.query(
        "UPDATE magi_conversations SET title_generation_status='running',claimed_at=$1 WHERE owner_id=$2 AND id=$3 AND title_generation_status IN ('pending','failed')",
        [at, this.#ownerId, conversationId],
      )
      return mapTitleJob({ ...row, title_generation_status: "running", claimed_at: at })
    })
  }

  async completeTitleJob(input: {
    conversationId: ConversationID
    promptMessageId: MessageID
    runId: RunID
    title: string
    status: Exclude<ConversationTitleGenerationStatus, "none" | "pending" | "running">
  }): Promise<ConversationRecord | undefined> {
    return this.#tx(async (client, events) => {
      const row = await this.#requireConversation(client, input.conversationId)
      if (
        row.title_source !== "automatic" ||
        row.title_generation_status !== "running" ||
        row.title_prompt_message_id !== input.promptMessageId ||
        row.title_run_id !== input.runId
      )
        return undefined
      const at = this.#iso()
      await client.query(
        "UPDATE magi_conversations SET title=$1,title_generation_status=$2,claimed_at=NULL,updated_at=$3 WHERE owner_id=$4 AND id=$5",
        [input.title, input.status, at, this.#ownerId, input.conversationId],
      )
      if (input.status === "completed")
        events.push(
          await this.#event(
            client,
            input.conversationId,
            "conversation-renamed",
            { conversationId: input.conversationId, title: input.title },
            at,
          ),
        )
      return { ...mapConversation(row), title: input.title, updatedAt: at }
    })
  }

  async retryRun(principal: string, input: RetryRunRequest): Promise<import("@magi/chat/contracts").RetryRunResponse> {
    assertRetryRunRequest(input)
    if (!principal) throw new TypeError("Principal must not be empty")
    const fp = fingerprint(input)
    return this.#tx(async (client, events) => {
      const prior = await client.query<{ fingerprint: string; run_id: string; event_id: string }>(
        "SELECT fingerprint,run_id,event_id FROM magi_retry_admissions WHERE owner_id=$1 AND principal=$2 AND idempotency_key=$3",
        [this.#ownerId, principal, input.idempotencyKey],
      )
      if (prior.rowCount) {
        if (prior.rows[0]!.fingerprint !== fp) throw new IdempotencyConflictError(input.idempotencyKey)
        const row = await this.#requireConversation(client, input.conversationId)
        return {
          outcome: "exact-retry",
          run: row.state.runs.find((run) => run.id === prior.rows[0]!.run_id)!,
          event: await this.#requireEvent(client, prior.rows[0]!.event_id),
        }
      }
      const row = await this.#requireConversation(client, input.conversationId)
      const source = row.state.runs.find((run) => run.id === input.sourceRunId)
      if (!source) throw new RunNotFoundError(input.sourceRunId)
      if (!row.state.branches.some((branch) => branch.id === input.branchId && branch.kind !== "research"))
        throw new BranchNotFoundError(input.branchId)
      if (
        !source ||
        source.branchId !== input.branchId ||
        source.promptMessageId !== input.promptMessageId ||
        !magiRetryModelMatches(input, source) ||
        !(input.magi ? ["completed"] : ["failed", "cancelled", "interrupted", "paused"]).includes(source.status)
      )
        throw new RunStateError(input.sourceRunId, source?.status ?? "failed")
      await this.#assertIdle(client, row.state, input.branchId)
      const prompt = findMessage(row.state, input.promptMessageId)?.message
      const staged = row.state.revertBoundaries?.find(
        (boundary) => boundary.branchId === input.branchId && boundary.mode === "staged",
      )
      if (
        !prompt ||
        prompt.role !== "user" ||
        prompt.status !== "complete" ||
        prompt.hidden ||
        (staged && prompt.sequence >= staged.sequence)
      )
        throw new RunStateError(source.id, source.status)
      const magiSettings = input.magi
        ? (
            await client.query<{ magi: ChatSettings["magi"] }>(
              "SELECT magi FROM magi_chat_settings WHERE owner_id=$1",
              [this.#ownerId],
            )
          ).rows[0]?.magi
        : undefined
      const variant = input.magi ? source.variant : input.variant
      const run: RunRecord = {
        id: input.runId,
        branchId: input.branchId,
        promptMessageId: input.promptMessageId,
        model: input.model,
        ...(variant ? { variant } : {}),
        attempt:
          Math.max(
            ...row.state.runs
              .filter((item) => item.promptMessageId === input.promptMessageId)
              .map((item) => item.attempt),
            0,
          ) + 1,
        retryOfRunId: source.id,
        status: "pending",
        pauseRequested: false,
        checkpointRevision: 0,
        executionGeneration: 0,
        createdAt: this.#iso(),
        ...(input.magi ? { checkpoint: createMagiCheckpoint(magiSettings, source, row.state) } : {}),
      }
      const state = cloneState(row.state)
      state.runs.push(run)
      const event = await this.#event(
        client,
        input.conversationId,
        "retry-admitted",
        {
          runId: run.id,
          sourceRunId: source.id,
          promptMessageId: run.promptMessageId,
          model: input.model,
          ...(run.variant ? { variant: run.variant } : {}),
        },
        run.createdAt,
      )
      events.push(event)
      await this.#save(client, input.conversationId, row, state, run.createdAt)
      await client.query("INSERT INTO magi_run_system_prompts(owner_id,run_id,snapshot) VALUES($1,$2,$3)", [
        this.#ownerId,
        run.id,
        await this.#effectiveSystemPrompt(client, input.conversationId),
      ])
      await client.query(
        "INSERT INTO magi_retry_admissions(owner_id,principal,idempotency_key,fingerprint,run_id,event_id,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [this.#ownerId, principal, input.idempotencyKey, fp, run.id, event.id, run.createdAt],
      )
      return { outcome: "applied", run, event }
    })
  }

  async admitResearchChild(input: AdmitResearchChildRequest): Promise<AdmitResearchChildResponse> {
    if (
      !isEntityId(input.conversationId) ||
      !isEntityId(input.parentBranchId) ||
      !isEntityId(input.parentRunId) ||
      !input.parentToolCallId
    )
      throw new TypeError("Invalid research parent relationship")
    if (
      !input.description.trim() ||
      input.description.length > 200 ||
      !input.prompt.trim() ||
      input.prompt.length > 4_000
    )
      throw new TypeError("Invalid research child bounds")
    return this.#tx(async (client, events) => {
      const row = await this.#requireConversation(client, input.conversationId)
      const parent = row.state.branches.find((branch) => branch.id === input.parentBranchId)
      const parentRun = row.state.runs.find((run) => run.id === input.parentRunId)
      const checkpoint = row.state.checkpoints?.find(
        (item) =>
          item.runId === input.parentRunId &&
          item.input.calls.some((call) => call.toolCallId === input.parentToolCallId),
      )
      if (!parent || parent.conversationId !== input.conversationId || !parentRun || parentRun.branchId !== parent.id)
        throw new ToolCallStateError(input.parentToolCallId, "Research child requires a running parent tool checkpoint")
      const existing = row.state.branches.find(
        (branch) =>
          branch.kind === "research" &&
          branch.parentRunId === input.parentRunId &&
          branch.parentToolCallId === input.parentToolCallId,
      )
      if (existing) {
        const childRun = row.state.runs.find((run) => run.branchId === existing.id)!
        const message = findMessage(row.state, childRun.promptMessageId)!
        const prior = await client.query<EventRow>(
          "SELECT cursor,id,conversation_id,type,data,created_at FROM magi_conversation_events WHERE owner_id=$1 AND conversation_id=$2 AND type='research-child-admitted' AND data->>'branchId'=$3 ORDER BY cursor LIMIT 1",
          [this.#ownerId, input.conversationId, existing.id],
        )
        if (!prior.rows[0]) throw new ToolCallStateError(input.parentToolCallId, "Research child event is missing")
        const event = mapEvent(prior.rows[0])
        const data = event.data as { fingerprint?: string }
        if (data.fingerprint !== fingerprint(input)) throw new IdempotencyConflictError(input.parentToolCallId)
        return {
          outcome: "exact-retry",
          branch: existing,
          message: message.message,
          parts: message.parts,
          run: childRun,
          event,
        }
      }
      if (
        parentRun.status !== "running" ||
        !checkpoint?.input.calls.some((call) => call.toolCallId === input.parentToolCallId && call.name === "task") ||
        row.state.settlements?.some(
          (item) => item.runId === input.parentRunId && item.input.toolCallId === input.parentToolCallId,
        )
      )
        throw new ToolCallStateError(input.parentToolCallId, "Research child requires a running parent task checkpoint")
      const at = this.#iso()
      const branch: BranchRecord = {
        id: this.#createId() as BranchID,
        conversationId: input.conversationId,
        kind: "research",
        parentBranchId: input.parentBranchId,
        parentRunId: input.parentRunId,
        parentToolCallId: input.parentToolCallId,
        description: input.description,
        createdAt: at,
      }
      const message: MessageRecord = {
        id: this.#createId() as MessageID,
        branchId: branch.id,
        sequence: 0,
        role: "user",
        status: "complete",
        createdAt: at,
        completedAt: at,
      }
      const part: PartRecord = {
        id: this.#createId() as PartID,
        messageId: message.id,
        sequence: 0,
        content: { type: "text", text: input.prompt },
        createdAt: at,
      }
      const run: RunRecord = {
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
        createdAt: at,
      }
      const state = cloneState(row.state)
      state.branches.push(branch)
      state.messages.push({ message, parts: [part] })
      state.runs.push(run)
      const event = await this.#event(
        client,
        input.conversationId,
        "research-child-admitted",
        {
          branchId: branch.id,
          runId: run.id,
          parentRunId: input.parentRunId,
          parentToolCallId: input.parentToolCallId,
          description: input.description,
          fingerprint: fingerprint(input),
        },
        at,
      )
      events.push(event)
      await this.#save(client, input.conversationId, row, state, at)
      const parentSnapshot = await client.query<{ snapshot: SystemPromptSnapshot }>(
        "SELECT snapshot FROM magi_run_system_prompts WHERE owner_id=$1 AND run_id=$2",
        [this.#ownerId, input.parentRunId],
      )
      await client.query("INSERT INTO magi_run_system_prompts(owner_id,run_id,snapshot) VALUES($1,$2,$3)", [
        this.#ownerId,
        run.id,
        parentSnapshot.rows[0]?.snapshot ?? (await this.#effectiveSystemPrompt(client, input.conversationId)),
      ])
      await client.query(
        "INSERT INTO magi_research_children(owner_id,parent_run_id,parent_tool_call_id,conversation_id,branch_id) VALUES($1,$2,$3,$4,$5)",
        [this.#ownerId, input.parentRunId, input.parentToolCallId, input.conversationId, branch.id],
      )
      return { outcome: "applied", branch, message, parts: [part], run, event }
    })
  }

  async claimRun(id: RunID): Promise<ClaimRunResponse> {
    return this.#tx(async (client, events) => {
      const found = await this.#findRun(client, id)
      if (!found) throw new RunNotFoundError(id)
      const { row, run } = found
      if (run.status === "running") return { outcome: "already-running", run }
      if (run.status !== "pending") return { outcome: "terminal", run }
      const at = this.#iso()
      const state = cloneState(row.state)
      const next = { ...run, status: "running", startedAt: run.startedAt ?? at } as RunRecord
      replaceRun(state, next)
      events.push(
        await this.#event(
          client,
          row.id as ConversationID,
          "run-started",
          { runId: id, status: "running", ...(run.variant ? { variant: run.variant } : {}) },
          at,
        ),
      )
      await this.#save(client, row.id as ConversationID, row, state, at)
      return { outcome: "claimed", run: next }
    })
  }

  async requestPauseRun(input: RequestPauseRunRequest): Promise<RequestPauseRunResponse> {
    assertRequestPauseRunRequest(input)
    const runId = input.runId
    return this.#tx(async (client, events) => {
      const found = await this.#findRun(client, runId)
      if (!found) throw new RunNotFoundError(runId)
      const { row, run } = found
      if (run.executionGeneration !== input.expectedExecutionGeneration) throw new RunStateError(runId, run.status)
      if (run.status !== "pending" && run.status !== "running") return { run }
      if (run.pauseRequested) return { run }
      const at = this.#iso(),
        state = cloneState(row.state)
      const next = { ...run, pauseRequested: true }
      replaceRun(state, next)
      const event = await this.#event(
        client,
        row.id as ConversationID,
        "run-pause-requested",
        { runId, expectedExecutionGeneration: input.expectedExecutionGeneration },
        at,
      )
      events.push(event)
      await this.#save(client, row.id as ConversationID, row, state, at)
      return { run: next, event }
    })
  }

  async pauseRun(runId: RunID, input: PauseRunRequest): Promise<PauseRunResponse> {
    assertPauseRunRequest(input)
    return this.#tx(async (client, events) => {
      const found = await this.#findRun(client, runId)
      if (!found) throw new RunNotFoundError(runId)
      const { row, run } = found
      if (run.status === "paused") {
        const requestedCheckpoint = input.partialResponse
          ? {
              ...input.checkpoint,
              partialMessageIds: [...input.checkpoint.partialMessageIds, input.partialResponse.assistantMessageId],
            }
          : input.checkpoint
        const partial = input.partialResponse && findMessage(row.state, input.partialResponse.assistantMessageId)
        if (
          run.pauseReason === input.pauseReason &&
          run.resumeKind === input.resumeKind &&
          run.checkpoint &&
          fingerprint(run.checkpoint) === fingerprint(requestedCheckpoint) &&
          (!input.partialResponse ||
            (!!partial &&
              partial.message.provider === input.partialResponse.provider &&
              partial.message.model === input.partialResponse.model &&
              partial.message.finishReason === "error" &&
              fingerprint(partial.parts.map(({ id, content }) => ({ id, content }))) ===
                fingerprint(input.partialResponse.parts.map(({ id, content }) => ({ id, content })))))
        )
          return { run, event: await this.#latestRunEvent(client, row.id as ConversationID, runId) }
        throw new RunStateError(runId, run.status)
      }
      if (run.status !== "pending" && run.status !== "running") throw new RunStateError(runId, run.status)
      if (
        run.executionGeneration !== input.expectedExecutionGeneration ||
        run.checkpointRevision !== input.expectedCheckpointRevision
      )
        throw new RunStateError(runId, run.status)
      const at = this.#iso(),
        state = cloneState(row.state)
      let partialMessageId: MessageID | undefined
      if (input.partialResponse) {
        if (
          run.status !== "running" ||
          input.partialResponse.provider !== run.model.provider ||
          input.partialResponse.model !== run.model.model
        )
          throw new RunStateError(runId, run.status)
        partialMessageId = input.partialResponse.assistantMessageId
        const message: MessageRecord = {
          id: partialMessageId,
          branchId: run.branchId,
          runId,
          sequence: nextSequence(state, run.branchId),
          role: "assistant",
          status: "interrupted",
          provider: input.partialResponse.provider,
          model: input.partialResponse.model,
          finishReason: "error",
          createdAt: at,
          completedAt: at,
        }
        const parts = input.partialResponse.parts.map((part, sequence) => ({
          id: part.id,
          messageId: partialMessageId!,
          sequence,
          content: part.content,
          createdAt: at,
        })) as PartRecord[]
        state.messages.push({ message, parts })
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
      replaceRun(state, next)
      const event = await this.#event(
        client,
        row.id as ConversationID,
        "run-paused",
        { runId, checkpointRevision: next.checkpointRevision, reason: input.pauseReason },
        at,
      )
      events.push(event)
      await this.#save(client, row.id as ConversationID, row, state, at)
      return { run: next, event }
    })
  }

  async saveRunCheckpoint(runId: RunID, input: SaveRunCheckpointRequest): Promise<RunRecord> {
    assertSaveRunCheckpointRequest(input)
    return this.#tx(async (client) => {
      const found = await this.#findRun(client, runId)
      if (!found) throw new RunNotFoundError(runId)
      const { row, run } = found
      if (
        run.status !== "running" ||
        run.executionGeneration !== input.expectedExecutionGeneration ||
        run.checkpointRevision !== input.expectedCheckpointRevision
      )
        throw new RunStateError(runId, run.status)
      const next = { ...run, checkpoint: input.checkpoint, checkpointRevision: run.checkpointRevision + 1 }
      const state = cloneState(row.state)
      replaceRun(state, next)
      await this.#save(client, row.id as ConversationID, row, state, this.#iso())
      return next
    })
  }

  async resumeRun(principal: string, input: ResumeRunRequest): Promise<ResumeRunResponse> {
    if (!principal.length) throw new TypeError("Principal must not be empty")
    assertResumeRunRequest(input)
    return this.#tx(async (client, events) => {
      const found = await this.#findRun(client, input.runId)
      if (!found) throw new RunNotFoundError(input.runId)
      const { row, run } = found,
        state = cloneState(found.row.state),
        fp = fingerprint(input)
      const prior = state.resumes?.find((item) => item.principal === principal && item.key === input.idempotencyKey)
      if (prior) {
        if (prior.fingerprint !== fp || prior.runId !== input.runId)
          throw new IdempotencyConflictError(input.idempotencyKey)
        return { outcome: "exact-retry", run, event: await this.#requireEvent(client, prior.eventId) }
      }
      if (run.status !== "paused" || run.checkpointRevision !== input.expectedCheckpointRevision)
        throw new RunStateError(input.runId, run.status)
      const prompt = findMessage(state, run.promptMessageId)?.message
      const boundary = state.revertBoundaries?.find((item) => item.branchId === run.branchId && item.mode === "staged")
      if (!prompt || prompt.hidden || (boundary && prompt.sequence >= boundary.sequence))
        throw new MessageNotFoundError(run.promptMessageId)
      if (
        state.runs.some(
          (item) =>
            item.id !== run.id &&
            item.branchId === run.branchId &&
            (item.status === "pending" ||
              item.status === "running" ||
              (item.status === "paused" && (item.pauseReason === "magi_question" || item.pauseReason === "question"))),
        )
      )
        throw new ActiveRunError(run.branchId)
      const at = this.#iso()
      const next = {
        ...run,
        status: "pending" as const,
        checkpoint: resumedCheckpoint(run, input),
        pauseRequested: false,
        executionGeneration: run.executionGeneration + 1,
        checkpointRevision: run.checkpointRevision + 1,
      }
      replaceRun(state, next)
      const event = await this.#event(
        client,
        row.id as ConversationID,
        "run-resumed",
        {
          runId: input.runId,
          checkpointRevision: next.checkpointRevision,
          executionGeneration: next.executionGeneration,
        },
        at,
      )
      events.push(event)
      state.resumes = [
        ...(state.resumes ?? []),
        { principal, key: input.idempotencyKey, fingerprint: fp, runId: input.runId, eventId: event.id },
      ]
      await this.#save(client, row.id as ConversationID, row, state, at)
      return { outcome: "applied", run: next, event }
    })
  }

  async completeRun(id: RunID, input: CompleteRunRequest): Promise<CompleteRunResponse> {
    assertCompleteRunRequest(input)
    const completionFingerprint = fingerprint(input)
    return this.#tx(async (client, events) => {
      const found = await this.#findRun(client, id)
      if (!found) throw new RunNotFoundError(id)
      const { row, run } = found
      if (run.status === "completed") {
        const prior = row.state.completions?.find((item) => item.runId === id)
        if (!prior || prior.fingerprint !== completionFingerprint) throw new RunStateError(id, run.status)
        const message = findMessage(row.state, run.assistantMessageId!)!
        return { ...message, run, event: await this.#requireEvent(client, prior.eventId) }
      }
      if (run.status !== "running" || run.model.provider !== input.provider || run.model.model !== input.model)
        throw new RunStateError(id, run.status)
      const at = this.#iso()
      const message: MessageRecord = {
        id: input.assistantMessageId,
        branchId: run.branchId,
        runId: id,
        sequence: nextSequence(row.state, run.branchId),
        role: "assistant",
        status: "complete",
        provider: input.provider,
        model: input.model,
        finishReason: input.finishReason,
        ...(input.usage ? { usage: input.usage } : {}),
        ...(input.providerMetadata === undefined ? {} : { providerMetadata: input.providerMetadata }),
        createdAt: at,
        completedAt: at,
      }
      const parts = input.parts.map((part, sequence) => ({
        id: part.id,
        messageId: message.id,
        sequence,
        content: part.content,
        createdAt: at,
      }))
      const state = cloneState(row.state)
      state.messages.push({ message, parts })
      const completed = { ...run, assistantMessageId: message.id, status: "completed", completedAt: at } as RunRecord
      replaceRun(state, completed)
      const event = await this.#event(
        client,
        row.id as ConversationID,
        "run-finished",
        { runId: id, status: "completed", assistantMessageId: message.id, partIds: parts.map((part) => part.id) },
        at,
      )
      events.push(event)
      state.completions = [
        ...(state.completions ?? []),
        { runId: id, fingerprint: completionFingerprint, eventId: event.id },
      ]
      await this.#save(client, row.id as ConversationID, row, state, at)
      return { message, parts, run: completed, event }
    })
  }

  async persistToolCalls(id: RunID, input: PersistToolCallsRequest): Promise<PersistToolCallsResponse> {
    if (!isPersistToolCallsRequest(input) || !input.calls.length) throw new TypeError("Invalid tool-call checkpoint")
    return this.#tx(async (client, events) => {
      const found = await this.#findRun(client, id)
      if (!found) throw new RunNotFoundError(id)
      const { row, run } = found
      if (run.status !== "running") throw new RunStateError(id, run.status)
      const checkpointFingerprint = fingerprint(input)
      const prior = row.state.checkpoints?.find((item) => item.input.assistantMessageId === input.assistantMessageId)
      if (prior) {
        if (prior.runId !== id || prior.fingerprint !== checkpointFingerprint)
          throw new ToolCallStateError(input.calls[0]!.toolCallId, "Tool call checkpoint conflicts with existing data")
        const existing = findMessage(row.state, input.assistantMessageId)!
        return {
          message: existing.message,
          parts: existing.parts,
          toolCallIds: input.calls.map((call) => call.toolCallId),
        }
      }
      const callIds = input.calls.map((call) => call.toolCallId)
      if (
        new Set(callIds).size !== callIds.length ||
        row.state.checkpoints?.some(
          (item) => item.runId === id && item.input.calls.some((call) => callIds.includes(call.toolCallId)),
        )
      )
        throw new ToolCallStateError(callIds[0]!, "Tool call checkpoint conflicts with existing data")
      const at = this.#iso()
      const message: MessageRecord = {
        id: input.assistantMessageId,
        branchId: run.branchId,
        runId: id,
        sequence: nextSequence(row.state, run.branchId),
        role: "assistant",
        status: "complete",
        provider: run.model.provider,
        model: run.model.model,
        finishReason: "tool-calls",
        ...(input.providerMetadata === undefined ? {} : { providerMetadata: input.providerMetadata }),
        createdAt: at,
        completedAt: at,
      }
      const parts = toolCheckpointParts(input).map((part, sequence) => ({
        id: part.id,
        messageId: message.id,
        sequence,
        content: part.content,
        createdAt: at,
      })) as PartRecord[]
      const state = cloneState(row.state)
      state.messages.push({ message, parts })
      state.checkpoints = [...(state.checkpoints ?? []), { runId: id, fingerprint: checkpointFingerprint, input }]
      const _event = await this.#event(
        client,
        row.id as ConversationID,
        "tool-calls-persisted",
        { runId: id, assistantMessageId: message.id, toolCallIds: input.calls.map((call) => call.toolCallId) },
        at,
      )
      events.push(_event)
      await this.#save(client, row.id as ConversationID, row, state, at)
      return { message, parts, toolCallIds: input.calls.map((call) => call.toolCallId) }
    })
  }

  async settleToolCall(id: RunID, input: SettleToolCallRequest, write?: MemoryWrite): Promise<SettleToolCallResponse> {
    if (!isSettleToolCallRequest(input)) throw new TypeError("Invalid tool-result settlement")
    return this.#tx(async (client, _events) => {
      const found = await this.#findRun(client, id)
      if (!found) throw new RunNotFoundError(id)
      const { row, run } = found
      const call = row.state.checkpoints
        ?.filter((item) => item.runId === id)
        .flatMap((item) => item.input.calls)
        .find((call) => call.toolCallId === input.toolCallId)
      if (!call) throw new ToolCallStateError(input.toolCallId, "Tool call checkpoint was not found")
      const prior = row.state.settlements?.find(
        (item) => item.runId === id && item.input.toolCallId === input.toolCallId,
      )
      if (prior) {
        if (prior.fingerprint !== fingerprint(input))
          throw new ToolCallStateError(input.toolCallId, "Tool result conflicts with existing settlement")
        const message = findMessage(row.state, prior.messageId)!
        return { message: message.message, part: message.parts[0]!, result: prior.input.result }
      }
      if (run.status !== "running") throw new RunStateError(id, run.status)
      const at = this.#iso()
      if (write) {
        if (call.name !== "memory" || run.executionGeneration !== write.generation)
          throw new ToolCallStateError(input.toolCallId, "Invalid memory settlement")
        const current = await this.#memory(client)
        if (current.enabled && current.revision + 1 === write.memory.revision)
          await this.#writeMemory(client, write.memory, at)
        else input = { ...input, result: { saved: false } }
      }
      const message: MessageRecord = {
        id: this.#createId() as MessageID,
        branchId: run.branchId,
        runId: id,
        sequence: nextSequence(row.state, run.branchId),
        role: "tool",
        status: "complete",
        createdAt: at,
        completedAt: at,
      }
      const part: PartRecord = {
        id: this.#createId() as PartID,
        messageId: message.id,
        sequence: 0,
        content: {
          type: "tool-result",
          toolCallId: input.toolCallId,
          name: call.name,
          result: input.result,
          ...(input.providerExecuted === undefined ? {} : { providerExecuted: input.providerExecuted }),
        },
        createdAt: at,
      }
      const state = cloneState(row.state)
      state.messages.push({ message, parts: [part] })
      state.settlements = [
        ...(state.settlements ?? []),
        { runId: id, fingerprint: fingerprint(input), input, messageId: message.id },
      ]
      const event = await this.#event(
        client,
        row.id as ConversationID,
        "tool-result-settled",
        { runId: id, toolCallId: input.toolCallId, messageId: message.id },
        at,
      )
      _events.push(event)
      await this.#save(client, row.id as ConversationID, row, state, at)
      return { message, part, result: input.result }
    })
  }

  async finishRun(id: RunID, input: FinishRunRequest): Promise<RunRecord> {
    assertFinishRunRequest(input)
    return this.#tx(async (client, events) => {
      const found = await this.#findRun(client, id)
      if (!found) throw new RunNotFoundError(id)
      const { row, run } = found
      if (
        !["pending", "running"].includes(run.status) &&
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
      const at = this.#iso()
      const finished: RunRecord = {
        ...run,
        status: input.status,
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
        completedAt: at,
      }
      const state = cloneState(row.state)
      replaceRun(state, finished)
      events.push(
        await this.#event(
          client,
          row.id as ConversationID,
          "run-finished",
          {
            runId: id,
            status: finished.status,
            ...(finished.errorCode ? { errorCode: finished.errorCode } : {}),
            ...(finished.errorMessage ? { errorMessage: finished.errorMessage } : {}),
          },
          at,
        ),
      )
      await this.#save(client, row.id as ConversationID, row, state, at)
      return finished
    })
  }

  async interruptRunningRuns(): Promise<ReadonlyArray<RunRecord>> {
    return this.#tx(async (client, events) => {
      const rows = await client.query<ConversationRow>(
        "SELECT id,title,sync_mode,created_at,updated_at,deleted_at,state FROM magi_conversations WHERE owner_id=$1 AND deleted_at IS NULL ORDER BY id FOR UPDATE",
        [this.#ownerId],
      )
      const output: RunRecord[] = []
      for (const row of rows.rows) {
        const state = cloneState(row.state)
        const before = output.length
        for (const run of row.state.runs.filter(
          (item) =>
            item.status === "running" ||
            (item.status === "pending" &&
              row.state.branches.find((branch) => branch.id === item.branchId)?.kind === "research"),
        )) {
          const at = this.#iso()
          const finished: RunRecord = {
            ...run,
            status: "paused",
            pauseRequested: false,
            pauseReason: "server_stopped",
            resumeKind: "retry-turn",
            checkpointRevision: run.checkpointRevision + 1,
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
          }
          replaceRun(state, finished)
          output.push(finished)
          events.push(
            await this.#event(
              client,
              row.id as ConversationID,
              "run-paused",
              {
                runId: run.id,
                status: finished.status,
                checkpointRevision: finished.checkpointRevision,
                reason: finished.pauseReason!,
              },
              at,
            ),
          )
        }
        if (output.length > before) await this.#save(client, row.id as ConversationID, row, state, this.#iso())
      }
      return output.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    })
  }

  async getRun(id: RunID): Promise<RunRecord | undefined> {
    const found = await this.#findRun(undefined, id)
    return found?.run
  }
  async listPendingRuns() {
    const rows = await this.#query<ConversationRow>(
      "SELECT id,title,sync_mode,created_at,updated_at,deleted_at,state FROM magi_conversations WHERE owner_id=$1 AND deleted_at IS NULL",
      [this.#ownerId],
    )
    return rows.rows
      .flatMap((row) =>
        row.state.runs
          .filter(
            (run) =>
              run.status === "pending" &&
              (() => {
                const branch = row.state.branches.find((candidate) => candidate.id === run.branchId)
                return (
                  branch?.kind !== "research" ||
                  (row.state.runs.some((parent) => parent.id === branch.parentRunId && parent.status === "running") &&
                    row.state.checkpoints?.some(
                      (item) =>
                        item.runId === branch.parentRunId &&
                        item.input.calls.some(
                          (call) => call.toolCallId === branch.parentToolCallId && call.name === "task",
                        ),
                    ) &&
                    !row.state.settlements?.some(
                      (item) => item.runId === branch.parentRunId && item.input.toolCallId === branch.parentToolCallId,
                    ))
                )
              })(),
          )
          .map((run) => ({ conversationId: row.id as ConversationID, run })),
      )
      .sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt) || a.run.id.localeCompare(b.run.id))
  }

  async undo(input: RevertRequest): Promise<RevertResponse> {
    return this.#revert(input, "undo")
  }
  async redo(input: RevertRequest): Promise<RevertResponse> {
    return this.#revert(input, "redo")
  }
  async revert(input: RevertRequest): Promise<RevertResponse> {
    return this.#revert(input, "revert")
  }
  async #revert(input: RevertRequest, operation: "undo" | "redo" | "revert"): Promise<RevertResponse> {
    assertRevertRequest(input)
    return this.#tx(async (client, events) => {
      const row = await this.#requireConversation(client, input.conversationId)
      if (!row.state.branches.some((branch) => branch.id === input.branchId))
        throw new BranchNotFoundError(input.branchId)
      await this.#assertIdle(client, row.state, input.branchId)
      const state = cloneState(row.state)
      const messages = state.messages
        .filter(
          (item) =>
            item.message.branchId === input.branchId &&
            item.message.role === "user" &&
            item.message.status === "complete",
        )
        .sort((a, b) => b.message.sequence - a.message.sequence)
      let sequence: number | undefined
      const previous = state.revertBoundaries?.find((boundary) => boundary.branchId === input.branchId)
      if (operation === "revert") {
        if (!input.messageId) throw new TypeError("Revert target is required")
        sequence = messages.find((item) => item.message.id === input.messageId)?.message.sequence
        if (sequence === undefined) throw new MessageNotFoundError(input.messageId)
        state.revertHistory = state.revertHistory.filter((item) => item.branchId !== input.branchId)
      } else if (operation === "redo") {
        const index = state.revertHistory.findLastIndex((item) => item.branchId === input.branchId)
        if (index >= 0) sequence = state.revertHistory.splice(index, 1)[0]!.sequence
      } else {
        sequence = messages.find(
          (item) =>
            item.message.sequence <
            (state.revertBoundaries?.find((boundary) => boundary.branchId === input.branchId)?.sequence ?? Infinity),
        )?.message.sequence
        if (previous?.mode === "staged")
          state.revertHistory.push({ branchId: input.branchId, sequence: previous.sequence })
      }
      if (sequence === undefined) {
        state.revertBoundaries = state.revertBoundaries?.filter(
          (boundary) => boundary.branchId !== input.branchId || boundary.mode === "committed",
        )
      } else {
        const message = state.messages.find(
          (item) => item.message.branchId === input.branchId && item.message.sequence === sequence,
        )!.message
        state.revertBoundaries = [
          ...(state.revertBoundaries?.filter((boundary) => boundary.branchId !== input.branchId) ?? []),
          { branchId: input.branchId, messageId: message.id, sequence, mode: "staged" },
        ]
      }
      const at = this.#iso()
      const boundary = state.revertBoundaries?.find((boundary) => boundary.branchId === input.branchId)
      const event = await this.#event(
        client,
        input.conversationId,
        "revert-staged",
        {
          branchId: input.branchId,
          ...(boundary
            ? { messageId: boundary.messageId, sequence: boundary.sequence, mode: boundary.mode }
            : { cleared: true }),
        },
        at,
      )
      events.push(event)
      await this.#save(client, input.conversationId, row, state, new Date(row.updated_at).toISOString())
      return {
        ...(state.revertBoundaries?.find((boundary) => boundary.branchId === input.branchId)
          ? { boundary: state.revertBoundaries.find((boundary) => boundary.branchId === input.branchId) }
          : {}),
        snapshot: snapshot({ ...row, state }),
      }
    })
  }

  async listConversationEvents(
    conversationId: ConversationID,
    afterCursor = 0,
  ): Promise<ReadonlyArray<ConversationEventRecord>> {
    const result = await this.#query<EventRow>(
      "SELECT cursor,id,conversation_id,type,data,created_at FROM magi_conversation_events WHERE owner_id=$1 AND conversation_id=$2 AND cursor>$3 ORDER BY cursor",
      [this.#ownerId, conversationId, afterCursor],
    )
    return result.rows.map(mapEvent)
  }
  subscribeConversationEvents(listener: (event: ConversationEventRecord) => void): () => void {
    if (this.#shutdown.signal.aborted) throw new Error("Magi storage is closed")
    this.#listeners.add(listener)
    if (!this.#pollTimer) {
      this.#pollTimer = setInterval(() => this.#pollEvents(), 100)
      this.#pollTimer.unref()
    }
    this.#pollEvents()
    return () => {
      this.#listeners.delete(listener)
      if (!this.#listeners.size) {
        clearInterval(this.#pollTimer)
        this.#pollTimer = undefined
      }
    }
  }

  #pollEvents() {
    if (this.#polling || this.#shutdown.signal.aborted) return
    this.#polling = this.#track(async () => {
      const rows = await this.#pool.query<EventRow>(
        "SELECT cursor,id,conversation_id,type,data,created_at FROM magi_conversation_events WHERE owner_id=$1 AND cursor>$2 ORDER BY cursor LIMIT 256",
        [this.#ownerId, this.#eventCursor],
      )
      for (const row of rows.rows) {
        const event = mapEvent(row)
        this.#eventCursor = event.cursor
        this.#publish(event)
      }
    })
    // Durable replay is authoritative. A transient poll failure retries at the same cursor.
    void this.#polling
      .finally(() => {
        this.#polling = undefined
      })
      .catch(() => {})
  }

  uploadAttachment(input: AttachmentInput): Promise<AttachmentRecord> {
    return this.#track(() =>
      this.#uploadSlot((client) =>
        this.#uploadAttachment(
          {
            ...input,
            bytes: new Uint8Array(input.bytes),
            signal: AbortSignal.any([
              this.#shutdown.signal,
              AbortSignal.timeout(120_000),
              ...(input.signal ? [input.signal] : []),
            ]),
          },
          client,
        ),
      ),
    )
  }

  async #uploadSlot<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect()
    let failed = false
    try {
      await client.query("BEGIN")
      for (let slot = 0; slot < 2; slot++) {
        const result = await client.query<{ acquired: boolean }>(
          "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) acquired",
          [`magi:upload:${this.#schema}:${this.#ownerId}:${slot}`],
        )
        if (result.rows[0]!.acquired) return await work(client)
      }
      throw new AttachmentError("upload_busy", "Two attachments are already processing; retry shortly")
    } finally {
      try {
        await client.query("ROLLBACK")
      } catch {
        failed = true
      }
      client.release(failed)
    }
  }

  async #uploadAttachment(input: AttachmentInput, slot: PoolClient): Promise<AttachmentRecord> {
    if (this.#shutdown.signal.aborted) throw new AttachmentError("store_closing", "Magi is shutting down")
    const maxBytes = Math.max(this.attachmentPolicy.maxDocumentBytes, this.attachmentPolicy.maxVideoBytes)
    if (input.bytes.byteLength > maxBytes)
      throw new AttachmentError("attachment_too_large", `Attachment exceeds the ${maxBytes / (1024 * 1024)} MiB limit`)
    const row = input.conversationId ? await this.#conversation(input.conversationId) : undefined
    if (input.conversationId && !row) throw new ConversationNotFoundError(input.conversationId)
    input.signal?.throwIfAborted()
    const bytes = new Uint8Array(input.bytes)
    const hash = createHash("sha256").update(bytes).digest("hex")
    await slot.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [this.#blobKey(hash)])
    const existing = await this.#query<AttachmentRow>(
      "SELECT * FROM magi_attachments WHERE owner_id=$1 AND conversation_id=$2 AND sha256=$3 AND status='ready' AND (expires_at IS NULL OR expires_at>$4)",
      [this.#ownerId, input.conversationId, hash, this.#iso()],
    )
    if (existing.rowCount) {
      const record = mapAttachment(existing.rows[0]!)
      if (record.size > attachmentByteLimit(this.attachmentPolicy, record.mediaType))
        throw new AttachmentError("attachment_too_large", "Attachment exceeds this server's file size limit")
      return record
    }
    await this.#assertAttachmentQuota(undefined, hash, bytes.byteLength)
    const extracted = await extractAttachment(
      bytes,
      input.name,
      input.signal,
      30_000,
      this.attachmentPolicy.maxVideoBytes,
    )
    input.signal?.throwIfAborted()
    const id = this.#createId() as AttachmentID
    const at = this.#iso()
    const expiresAt =
      input.conversationId === undefined
        ? new Date(Date.parse(at) + this.attachmentPolicy.mediaRetentionSeconds * 1000).toISOString()
        : mediaExpiry(this.attachmentPolicy, extracted.mediaType, at)
    const name = input.name.replace(/[\\/]/g, "_").replaceAll("\0", "").slice(0, 255) || "attachment"
    if (!isEntityId(id)) throw new TypeError("Invalid attachment ID")
    await this.#writeBlob(hash, bytes)
    return await this.#tx(async (client) => {
      input.signal?.throwIfAborted()
      if (input.conversationId) await this.#requireConversation(client, input.conversationId)
      const duplicate = await client.query<AttachmentRow>(
        "SELECT * FROM magi_attachments WHERE owner_id=$1 AND conversation_id=$2 AND sha256=$3 AND status='ready' AND (expires_at IS NULL OR expires_at>$4)",
        [this.#ownerId, input.conversationId, hash, this.#iso()],
      )
      if (duplicate.rowCount) return mapAttachment(duplicate.rows[0]!)
      const pinned = await client.query(
        "SELECT 1 FROM magi_attachments a JOIN magi_media_run_pins p ON p.owner_id=a.owner_id AND p.attachment_id=a.id WHERE a.owner_id=$1 AND a.conversation_id=$2 AND a.sha256=$3 AND a.status='ready' AND p.process_id=$4",
        [this.#ownerId, input.conversationId, hash, mediaProcessId],
      )
      if (pinned.rowCount)
        throw new AttachmentError(
          "attachment_in_use",
          "This media is in use by an active response; retry after it finishes",
        )
      await client.query(
        "UPDATE magi_attachments SET status='deleted',expired_at=expires_at WHERE owner_id=$1 AND conversation_id=$2 AND sha256=$3 AND status='ready' AND expires_at<=$4",
        [this.#ownerId, input.conversationId, hash, this.#iso()],
      )
      await this.#assertAttachmentQuota(client, hash, bytes.byteLength)
      await this.#entity(client, id, "attachment")
      await client.query(
        "INSERT INTO magi_attachments(owner_id,id,conversation_id,name,media_type,size,sha256,status,width,height,page_count,storage_key,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,'ready',$8,$9,$10,$7,$11,$12)",
        [
          this.#ownerId,
          id,
          input.conversationId,
          name,
          extracted.mediaType,
          bytes.byteLength,
          hash,
          extracted.width ?? null,
          extracted.height ?? null,
          extracted.pageCount ?? null,
          at,
          expiresAt ?? null,
        ],
      )
      for (const [sequence, chunk] of extracted.chunks.entries())
        await client.query(
          "INSERT INTO magi_attachment_chunks(owner_id,attachment_id,sequence,page,text) VALUES($1,$2,$3,$4,$5)",
          [this.#ownerId, id, sequence, chunk.page ?? null, chunk.text],
        )
      return {
        id,
        conversationId: input.conversationId,
        name,
        mediaType: extracted.mediaType,
        size: bytes.byteLength,
        sha256: hash,
        status: "ready",
        ...(extracted.width ? { width: extracted.width, height: extracted.height } : {}),
        ...(extracted.pageCount ? { pageCount: extracted.pageCount } : {}),
        createdAt: at,
        ...(expiresAt ? { expiresAt } : {}),
      }
    })
  }

  async getAttachment(id: AttachmentID): Promise<AttachmentRecord | undefined> {
    const result = await this.#query<AttachmentRow>("SELECT * FROM magi_attachments WHERE owner_id=$1 AND id=$2", [
      this.#ownerId,
      id,
    ])
    return result.rowCount ? expiredAttachment(mapAttachment(result.rows[0]!), this.#now().getTime()) : undefined
  }
  getAttachmentMaterial(
    id: AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): Promise<AttachmentMaterial> {
    return this.#track(() => this.#getAttachmentMaterial(id, options))
  }
  async #getAttachmentMaterial(
    id: AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): Promise<AttachmentMaterial> {
    const initial = await this.#query<AttachmentRow>("SELECT * FROM magi_attachments WHERE owner_id=$1 AND id=$2", [
      this.#ownerId,
      id,
    ])
    if (!initial.rowCount) throw new AttachmentError("attachment_not_ready", "Attachment is missing or deleted")
    const client = await this.#pool.connect()
    let discard = false
    try {
      await client.query("BEGIN")
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))", [
        this.#blobKey(initial.rows[0]!.sha256),
      ])
      return await this.#readAttachment(client, id, options)
    } finally {
      await client.query("ROLLBACK").catch(() => {
        discard = true
      })
      client.release(discard)
    }
  }
  async #readAttachment(
    client: PoolClient,
    id: AttachmentID,
    options?: { includeBytes?: boolean; runId?: RunID },
  ): Promise<AttachmentMaterial> {
    const found = await client.query<AttachmentRow>("SELECT * FROM magi_attachments WHERE owner_id=$1 AND id=$2", [
      this.#ownerId,
      id,
    ])
    const metadata = found.rowCount ? mapAttachment(found.rows[0]!) : undefined
    const pinned = options?.runId
      ? await client.query(
          "SELECT 1 FROM magi_media_run_pins p JOIN magi_conversations c ON c.owner_id=p.owner_id AND c.id=$4 WHERE p.owner_id=$1 AND p.run_id=$2 AND p.attachment_id=$3 AND p.process_id=$5 AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.state->'runs') r WHERE r->>'id'=p.run_id AND r->>'status' IN ('pending','running'))",
          [this.#ownerId, options.runId, id, metadata?.conversationId, mediaProcessId],
        )
      : undefined
    if (
      metadata &&
      attachmentExpired(metadata, this.#now().getTime()) &&
      !(metadata.status === "ready" && pinned?.rowCount)
    )
      return { metadata: expiredAttachment(metadata, this.#now().getTime()), chunks: [] }
    if (!metadata || metadata.status !== "ready")
      throw new AttachmentError("attachment_not_ready", "Attachment is missing or deleted")
    const rows = await client.query<{ page: number | null; text: string }>(
      "SELECT page,text FROM magi_attachment_chunks WHERE owner_id=$1 AND attachment_id=$2 ORDER BY sequence",
      [this.#ownerId, id],
    )
    const chunks = rows.rows.map((row) => ({ text: row.text, ...(row.page === null ? {} : { page: row.page }) }))
    if (options?.includeBytes === false) return { metadata, chunks }
    return {
      metadata,
      chunks,
      bytes: await this.#readBlob(metadata),
    }
  }
  async deleteAttachment(id: AttachmentID): Promise<void> {
    await this.#tx(async (client) => {
      const result = await client.query<AttachmentRow>("SELECT * FROM magi_attachments WHERE owner_id=$1 AND id=$2", [
        this.#ownerId,
        id,
      ])
      if (!result.rowCount || result.rows[0]!.status === "deleted") return
      if (result.rows[0]!.conversation_id) {
        const row = await this.#requireConversation(client, result.rows[0]!.conversation_id as ConversationID)
        await this.#assertOwnerAttachmentsIdle(client, row.id)
      }
      await client.query("UPDATE magi_attachments SET status='deleted' WHERE owner_id=$1 AND id=$2", [
        this.#ownerId,
        id,
      ])
    })
  }

  async #assertOwnerAttachmentsIdle(client: PoolClient, id: string) {
    const active = await client.query(
      `SELECT id FROM magi_conversations WHERE owner_id=$1 AND deleted_at IS NULL
      AND (state->'runs' @> '[{"status":"pending"}]' OR state->'runs' @> '[{"status":"running"}]') LIMIT 1`,
      [this.#ownerId],
    )
    if (active.rowCount) throw new ActiveRunError(id)
  }

  async #assertAttachmentQuota(client: PoolClient | undefined, hash: string, size: number) {
    const query = client ? client.query.bind(client) : this.#query.bind(this)
    const usage = await query<{ attachment_count: string; stored_bytes: string; hash_exists: boolean }>(
      `SELECT
        (SELECT COUNT(*) FROM magi_attachments WHERE owner_id=$1 AND status='ready') attachment_count,
        (SELECT COALESCE(SUM(size),0) FROM (
           SELECT MAX(size) size FROM magi_attachments WHERE owner_id=$1 AND (status='ready' OR (expires_at IS NOT NULL AND purged_at IS NULL)) GROUP BY sha256
        ) stored) stored_bytes,
        EXISTS(SELECT 1 FROM magi_attachments WHERE owner_id=$1 AND status='ready' AND sha256=$2) hash_exists`,
      [this.#ownerId, hash],
    )
    const current = usage.rows[0]!
    if (Number(current.attachment_count) + 1 > this.#maxAttachmentsPerOwner)
      throw new StorageQuotaError("Cloud attachment count limit exceeded")
    const additionalBytes = current.hash_exists ? 0 : size
    if (Number(current.stored_bytes) + additionalBytes > this.#maxAttachmentBytesPerOwner)
      throw new StorageQuotaError("Cloud attachment storage limit exceeded")
  }

  async #writeBlob(hash: string, bytes: Uint8Array) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new AttachmentError("attachment_write_failed", "Invalid attachment hash")
    const directory = join(this.#attachmentRoot, ownerDirectory(this.#ownerId))
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await lstat(directory)).isDirectory())
      throw new AttachmentError("attachment_write_failed", "Invalid attachment directory")
    await chmod(directory, 0o700)
    const temporary = join(directory, `${hash}.tmp-${createEntityId()}`)
    try {
      await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" })
      await rename(temporary, join(directory, hash))
    } finally {
      await rm(temporary, { force: true })
    }
  }

  #blobKey(hash: string): string {
    return `magi:blob:${this.#schema}:${this.#ownerId}:${hash}`
  }

  cleanupMedia(): Promise<MediaCleanupResult> {
    return this.#track(() => this.#cleanupMedia())
  }

  async #cleanupMedia(): Promise<MediaCleanupResult> {
    const result = { expired: 0, removed: 0, failed: 0 }
    const directory = join(this.#attachmentRoot, ownerDirectory(this.#ownerId))
    const directoryStat = await lstat(directory).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    })
    if (directoryStat && !directoryStat.isDirectory())
      throw new AttachmentError("attachment_storage_invalid", "Invalid attachment directory")
    const client = await this.#pool.connect()
    const ownerKey = `magi:owner:${this.#schema}:${this.#ownerId}`
    let acquired = false
    let discard = false
    try {
      acquired = (
        await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) acquired", [
          ownerKey,
        ])
      ).rows[0]!.acquired
      if (!acquired) return result
      await client.query(
        "DELETE FROM magi_media_run_pins p WHERE p.owner_id=$1 AND (p.process_id<>$2 OR NOT EXISTS(SELECT 1 FROM magi_conversations c,jsonb_array_elements(c.state->'runs') r WHERE c.owner_id=p.owner_id AND r->>'id'=p.run_id AND r->>'status' IN ('pending','running')))",
        [this.#ownerId, mediaProcessId],
      )
      const candidates = await client.query<{ sha256: string }>(
        "SELECT DISTINCT sha256 FROM magi_attachments a WHERE owner_id=$1 AND expires_at IS NOT NULL AND ((status='ready' AND expires_at<=$2 AND NOT EXISTS(SELECT 1 FROM magi_media_run_pins p WHERE p.owner_id=a.owner_id AND p.attachment_id=a.id AND p.process_id=$3)) OR (status='deleted' AND purged_at IS NULL)) LIMIT 128",
        [this.#ownerId, this.#iso(), mediaProcessId],
      )
      for (const { sha256: hash } of candidates.rows) {
        if (!/^[a-f0-9]{64}$/.test(hash)) {
          result.failed++
          continue
        }
        const key = this.#blobKey(hash)
        const locked = (
          await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) acquired", [
            key,
          ])
        ).rows[0]!.acquired
        if (!locked) continue
        try {
          await client.query("BEGIN")
          const expired = await client.query(
            "UPDATE magi_attachments a SET status='deleted',expired_at=expires_at WHERE owner_id=$1 AND sha256=$2 AND status='ready' AND expires_at<=$3 AND NOT EXISTS(SELECT 1 FROM magi_media_run_pins p WHERE p.owner_id=a.owner_id AND p.attachment_id=a.id AND p.process_id=$4)",
            [this.#ownerId, hash, this.#iso(), mediaProcessId],
          )
          await client.query("COMMIT")
          result.expired += expired.rowCount ?? 0
          const ready = await client.query(
            "SELECT 1 FROM magi_attachments WHERE owner_id=$1 AND sha256=$2 AND status='ready' LIMIT 1",
            [this.#ownerId, hash],
          )
          if (!ready.rowCount) {
            try {
              await rm(join(directory, hash), { force: true })
              result.removed++
            } catch {
              result.failed++
              continue
            }
          }
          await client.query(
            "UPDATE magi_attachments SET purged_at=$3 WHERE owner_id=$1 AND sha256=$2 AND status='deleted' AND expires_at IS NOT NULL",
            [this.#ownerId, hash, this.#iso()],
          )
        } finally {
          await client.query("ROLLBACK").catch(() => {})
          await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [key])
        }
      }
      return result
    } finally {
      if (acquired)
        await client.query("SELECT pg_advisory_unlock_all()").catch(() => {
          discard = true
        })
      client.release(discard)
    }
  }

  async #readBlob(metadata: AttachmentRecord): Promise<Buffer> {
    if (!/^[a-f0-9]{64}$/.test(metadata.sha256)) throw new ArchiveError("Invalid attachment hash")
    const bytes = await readFile(join(this.#attachmentRoot, ownerDirectory(this.#ownerId), metadata.sha256))
    if (bytes.length !== metadata.size || archiveHash(bytes) !== metadata.sha256)
      throw new ArchiveError("Attachment file is missing or damaged")
    return bytes
  }

  async #garbageCollectAttachments() {
    const client = await this.#pool.connect()
    const ownerKey = `magi:owner:${this.#schema}:${this.#ownerId}`
    const held: string[] = []
    let discard = false
    try {
      for (const key of [ownerKey, ...[0, 1].map((slot) => `magi:upload:${this.#schema}:${this.#ownerId}:${slot}`)]) {
        if (
          !(
            await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) acquired", [
              key,
            ])
          ).rows[0]!.acquired
        )
          return
        held.push(key)
      }
      await this.#collectAttachmentFiles(client)
    } finally {
      if (held.length)
        await client.query("SELECT pg_advisory_unlock_all()").catch(() => {
          discard = true
        })
      client.release(discard)
    }
  }

  async #collectAttachmentFiles(client: PoolClient) {
    const directory = join(this.#attachmentRoot, ownerDirectory(this.#ownerId))
    const directoryStat = await lstat(directory).catch(() => undefined)
    if (!directoryStat) return
    if (!directoryStat.isDirectory())
      throw new AttachmentError("attachment_storage_invalid", "Invalid attachment directory")
    const ready = await client.query<{ sha256: string }>(
      "SELECT DISTINCT sha256 FROM magi_attachments WHERE owner_id=$1 AND status='ready'",
      [this.#ownerId],
    )
    const retained = new Set(ready.rows.map(({ sha256 }) => sha256))
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries.filter((entry) => !retained.has(entry.name))) {
      const key = this.#blobKey(entry.name)
      if (
        !(
          await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) acquired", [
            key,
          ])
        ).rows[0]!.acquired
      )
        continue
      try {
        await rm(join(directory, entry.name), { force: true, recursive: entry.isDirectory() })
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [key])
      }
    }
  }

  exportConversation(id: ConversationID, format: "archive" | "json" | "markdown"): Promise<Uint8Array> {
    return this.#track(() =>
      this.#transaction(async (client) => {
        const row = await this.#requireConversation(client, id)
        const value = snapshot(row)
        const { topic: _topic, ...detachedSnapshot } = value
        const clean = {
          ...detachedSnapshot,
          conversation: {
            ...value.conversation,
            topicId: undefined,
          },
          runs: value.runs.map((run) =>
            run.status === "paused"
              ? {
                  ...run,
                  status: "interrupted" as const,
                  pauseRequested: false,
                  pauseReason: undefined,
                  resumeKind: undefined,
                  errorCode: "archive_paused",
                  errorMessage: "Paused execution is not portable",
                  completedAt: this.#iso(),
                  checkpoint: run.checkpoint?.magi ? run.checkpoint : undefined,
                }
              : { ...run, checkpoint: run.checkpoint?.magi ? run.checkpoint : undefined },
          ),
          messages: value.messages.map(({ message, parts }) => ({
            message: Object.fromEntries(
              Object.entries(message).filter(([key]) => key !== "providerMetadata"),
            ) as MessageRecord,
            parts,
          })),
        }
        if (format === "markdown") return Buffer.from(conversationMarkdown(clean))
        if (format === "json") return Buffer.from(JSON.stringify(clean, null, 2))
        const rows = await client.query<AttachmentRow>(
          "SELECT * FROM magi_attachments WHERE owner_id=$1 AND conversation_id=$2 ORDER BY created_at,id",
          [this.#ownerId, id],
        )
        if (
          rows.rows.length > 64 ||
          rows.rows
            .filter((row) => expiredAttachment(mapAttachment(row), this.#now().getTime()).status === "ready")
            .reduce((sum, row) => sum + Number(row.size), 0) >
            48 * 1024 * 1024
        )
          throw new ArchiveError("Portable archives support at most 64 attachments and 48 MiB of original files")
        const attachments = []
        for (const row of rows.rows) {
          const metadata = expiredAttachment(mapAttachment(row), this.#now().getTime())
          attachments.push({
            metadata,
            ...(metadata.status === "ready"
              ? {
                  base64: (await this.#readBlob(metadata)).toString("base64"),
                }
              : {}),
          })
        }
        return encodeArchive({
          format: "magi-conversation",
          version: 1,
          snapshot: clean,
          attachments,
          revertHistory: row.state.revertHistory,
        })
      }),
    )
  }
  restoreConversation(bytes: Uint8Array): Promise<ConversationSnapshot> {
    return this.#track(() => this.#restoreConversation(new Uint8Array(bytes)))
  }

  exportTopic(id: TopicID): Promise<Uint8Array> {
    return this.#track(async () => {
      const topic = await this.getTopic(id)
      if (!topic) throw new TopicNotFoundError(id)
      const rows = await this.#query<{ id: string }>(
        "SELECT id FROM magi_conversations WHERE owner_id=$1 AND topic_id=$2 AND deleted_at IS NULL ORDER BY created_at,id",
        [this.#ownerId, id],
      )
      const conversations: ConversationArchive[] = []
      for (const row of rows.rows) {
        const archive = await decodeArchive(await this.exportConversation(row.id as ConversationID, "archive"))
        conversations.push({
          ...archive,
          snapshot: { ...archive.snapshot, conversation: { ...archive.snapshot.conversation, topicId: id } },
        })
      }
      return encodeTopicArchive({ format: "magi-topic", version: 1, topic, conversations })
    })
  }

  restoreTopic(
    bytes: Uint8Array,
  ): Promise<{ readonly topic: TopicRecord; readonly conversations: ReadonlyArray<ConversationSnapshot> }> {
    return this.#track(async () => {
      const value = await decodeTopicArchive(bytes)
      const hash = archiveHash(bytes)
      const imported = await this.#query<{ topic_id: string; conversation_ids: string[] }>(
        "SELECT topic_id,conversation_ids FROM magi_topic_archive_imports WHERE owner_id=$1 AND fingerprint=$2",
        [this.#ownerId, hash],
      )
      if (imported.rowCount) {
        const topic = await this.getTopic(imported.rows[0]!.topic_id as TopicID)
        if (!topic)
          throw new ArchiveError("This archive was previously restored and deleted; it cannot resurrect deleted data")
        const conversations: ConversationSnapshot[] = []
        for (const id of imported.rows[0]!.conversation_ids) {
          const conversation = await this.getConversation(id as ConversationID)
          if (!conversation)
            throw new ArchiveError("This archive was previously restored and deleted; it cannot resurrect deleted data")
          conversations.push(conversation)
        }
        return { topic, conversations }
      }
      const deadline = AbortSignal.any([this.#shutdown.signal, AbortSignal.timeout(120_000)])
      return this.#tx(async (client, events) => {
        await this.#entity(client, value.topic.id, "topic")
        await client.query(
          "INSERT INTO magi_topics(owner_id,id,title,system_prompt,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6)",
          [
            this.#ownerId,
            value.topic.id,
            value.topic.title,
            value.topic.systemPrompt ?? null,
            value.topic.createdAt,
            value.topic.updatedAt,
          ],
        )
        const conversations: ConversationSnapshot[] = []
        const topicRecord: TopicRecord = { ...value.topic, id: value.topic.id as TopicID }
        for (const entry of value.conversations) {
          deadline.throwIfAborted()
          const detached = {
            ...entry,
            snapshot: { ...entry.snapshot, conversation: { ...entry.snapshot.conversation, topicId: undefined } },
          }
          const restored = await this.#restoreConversationInTransaction(
            client,
            events,
            detached,
            archiveHash(await encodeArchive(detached)),
            deadline,
          )
          await client.query("UPDATE magi_conversations SET topic_id=$1 WHERE owner_id=$2 AND id=$3", [
            value.topic.id,
            this.#ownerId,
            restored.conversation.id,
          ])
          conversations.push({
            ...restored,
            conversation: { ...restored.conversation, topicId: value.topic.id as TopicID },
            topic: topicRecord,
          })
        }
        await client.query(
          "INSERT INTO magi_topic_archive_imports(owner_id,fingerprint,topic_id,conversation_ids) VALUES($1,$2,$3,$4)",
          [this.#ownerId, hash, value.topic.id, conversations.map(({ conversation }) => conversation.id)],
        )
        return {
          topic: topicRecord,
          conversations,
        }
      })
    })
  }
  async #restoreConversation(bytes: Uint8Array): Promise<ConversationSnapshot> {
    const value = await decodeArchive(bytes)
    const hash = archiveHash(bytes)
    const deadline = AbortSignal.any([this.#shutdown.signal, AbortSignal.timeout(120_000)])
    return this.#transaction((client, events) =>
      this.#restoreConversationInTransaction(client, events, value, hash, deadline),
    )
  }
  async #restoreConversationInTransaction(
    client: PoolClient,
    events: ConversationEventRecord[],
    value: ConversationArchive,
    hash: string,
    deadline: AbortSignal,
  ): Promise<ConversationSnapshot> {
    const imported = await client.query<{ conversation_id: ConversationID }>(
      "SELECT conversation_id FROM magi_archive_imports WHERE owner_id=$1 AND fingerprint=$2",
      [this.#ownerId, hash],
    )
    if (imported.rowCount) {
      const prior = await client.query<ConversationRow>(
        "SELECT * FROM magi_conversations WHERE owner_id=$1 AND id=$2 FOR UPDATE",
        [this.#ownerId, imported.rows[0]!.conversation_id],
      )
      if (!prior.rowCount || prior.rows[0]!.deleted_at)
        throw new ArchiveError("This archive was previously restored and deleted; it cannot resurrect deleted data")
      return snapshot(prior.rows[0]!)
    }
    const conversation = { ...value.snapshot.conversation, syncMode: "enabled" as const }
    const state: StoredState = {
      branches: [...value.snapshot.branches],
      messages: value.snapshot.messages.map(({ message, parts }) => ({
        message: message.status === "in-progress" ? { ...message, status: "interrupted" } : message,
        parts,
      })),
      runs: value.snapshot.runs.map((run) =>
        run.status === "pending" || run.status === "running" || run.status === "paused"
          ? {
              ...run,
              status: "interrupted",
              pauseRequested: false,
              pauseReason: undefined,
              resumeKind: undefined,
              checkpoint: run.checkpoint?.magi ? run.checkpoint : undefined,
              errorCode: "archive_restored",
              errorMessage: "Restored execution is never resumed automatically",
              completedAt: this.#iso(),
            }
          : run,
      ),
      revertBoundaries: value.snapshot.revertBoundaries,
      revertHistory: [...value.revertHistory],
    }
    const entities = [
      { id: conversation.id, type: "conversation" },
      ...stateEntities(state),
      ...value.attachments.map(({ metadata }) => ({ id: metadata.id, type: "attachment" })),
    ].sort((a, b) => a.id.localeCompare(b.id))
    const collision = await client.query<{ id: string }>(
      "SELECT id FROM magi_entities WHERE id=ANY($1::text[]) LIMIT 1",
      [entities.map((entry) => entry.id)],
    )
    if (collision.rowCount) throw new EntityIdConflictError(collision.rows[0]!.id)
    // Reserve in global ID order before file publication; concurrent imports cannot pass the preflight race.
    for (const entry of entities) await this.#entity(client, entry.id, entry.type)
    const materials = new Map<string, Awaited<ReturnType<typeof extractAttachment>>>()
    let extractedBytes = 0
    for (const attachment of value.attachments) {
      deadline.throwIfAborted()
      if (attachment.metadata.status !== "ready" || !attachment.base64) continue
      const original = Buffer.from(attachment.base64, "base64")
      const material = await extractAttachment(
        original,
        attachment.metadata.name,
        deadline,
        30_000,
        this.attachmentPolicy.maxVideoBytes,
      )
      extractedBytes += material.chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text), 0)
      if (extractedBytes > 32 * 1024 * 1024)
        throw new ArchiveError("Restored extracted text exceeds the 32 MiB aggregate limit")
      if (material.mediaType !== attachment.metadata.mediaType)
        throw new ArchiveError("Attachment content does not match its declared type")
      materials.set(attachment.metadata.id, material)
    }
    deadline.throwIfAborted()
    await client.query(
      "INSERT INTO magi_conversations(owner_id,id,title,topic_id,sync_mode,created_at,updated_at,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        this.#ownerId,
        conversation.id,
        conversation.title,
        conversation.topicId ?? null,
        conversation.syncMode,
        conversation.createdAt,
        conversation.updatedAt,
        state,
      ],
    )
    for (const attachment of value.attachments) {
      deadline.throwIfAborted()
      if (attachment.metadata.status === "ready") {
        await this.#assertAttachmentQuota(client, attachment.metadata.sha256, attachment.metadata.size)
        await this.#writeBlob(attachment.metadata.sha256, Buffer.from(attachment.base64!, "base64"))
      }
      const material = materials.get(attachment.metadata.id)
      await client.query(
        "INSERT INTO magi_attachments(owner_id,id,conversation_id,name,media_type,size,sha256,status,width,height,page_count,storage_key,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$7,$12)",
        [
          this.#ownerId,
          attachment.metadata.id,
          conversation.id,
          attachment.metadata.name,
          attachment.metadata.mediaType,
          attachment.metadata.size,
          attachment.metadata.sha256,
          attachment.metadata.status,
          material?.width ?? null,
          material?.height ?? null,
          material?.pageCount ?? null,
          attachment.metadata.createdAt,
        ],
      )
      for (const [sequence, chunk] of (material?.chunks ?? []).entries())
        await client.query(
          "INSERT INTO magi_attachment_chunks(owner_id,attachment_id,sequence,page,text) VALUES($1,$2,$3,$4,$5)",
          [this.#ownerId, attachment.metadata.id, sequence, chunk.page ?? null, chunk.text],
        )
      await client.query(
        "UPDATE magi_attachments SET expires_at=$3,expired_at=$4,purged_at=$5 WHERE owner_id=$1 AND id=$2",
        [
          this.#ownerId,
          attachment.metadata.id,
          attachment.metadata.status === "ready"
            ? (mediaExpiry(this.attachmentPolicy, attachment.metadata.mediaType, this.#iso()) ?? null)
            : (attachment.metadata.expiresAt ?? null),
          attachment.metadata.expiredAt ?? null,
          attachment.metadata.status === "ready" ? null : this.#iso(),
        ],
      )
    }
    deadline.throwIfAborted()
    for (const branch of state.branches.filter((branch) => branch.kind === "research"))
      await client.query(
        "INSERT INTO magi_research_children(owner_id,parent_run_id,parent_tool_call_id,conversation_id,branch_id) VALUES($1,$2,$3,$4,$5)",
        [this.#ownerId, branch.parentRunId, branch.parentToolCallId, conversation.id, branch.id],
      )
    await client.query("INSERT INTO magi_archive_imports(owner_id,fingerprint,conversation_id) VALUES($1,$2,$3)", [
      this.#ownerId,
      hash,
      conversation.id,
    ])
    events.push(await this.#event(client, conversation.id, "conversation-created", { restored: true }, this.#iso()))
    return snapshot({ ...conversationRow(conversation), state })
  }

  #track<T>(work: () => Promise<T>): Promise<T> {
    if (this.#closed || (this.#shutdown.signal.aborted && !this.#operations.getStore()))
      return Promise.reject(new Error("Magi storage is closed"))
    const task = this.#operations.run(true, work)
    this.#tasks.add(task)
    void task.finally(() => this.#tasks.delete(task)).catch(() => {})
    return task
  }

  shutdown(): Promise<void> {
    if (!this.#closing) {
      this.#shutdown.abort()
      clearInterval(this.#pollTimer)
      this.#closing = (async () => {
        while (this.#tasks.size) await Promise.allSettled(this.#tasks)
        try {
          if (this.#collectAttachments) await this.#garbageCollectAttachments()
        } finally {
          await this.#pool.end()
          this.#closed = true
          this.#listeners.clear()
        }
      })()
    }
    return this.#closing
  }
  close(): void {
    if (this.#closed) return
    void this.shutdown().catch(() => {})
  }

  async #conversation(id: ConversationID): Promise<ConversationRow | undefined> {
    const result = await this.#query<ConversationRow>(
      "SELECT * FROM magi_conversations WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL",
      [this.#ownerId, id],
    )
    return result.rows[0]
  }
  async #requireConversation(client: PoolClient, id: ConversationID): Promise<ConversationRow> {
    const result = await client.query<ConversationRow>(
      "SELECT * FROM magi_conversations WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE",
      [this.#ownerId, id],
    )
    if (!result.rowCount) throw new ConversationNotFoundError(id)
    return result.rows[0]!
  }
  async #findRun(
    client: PoolClient | undefined,
    id: RunID,
  ): Promise<{ row: ConversationRow; run: RunRecord } | undefined> {
    const rows = client
      ? (
          await client.query<ConversationRow>(
            "SELECT id,title,sync_mode,created_at,updated_at,deleted_at,state FROM magi_conversations WHERE owner_id=$1 AND deleted_at IS NULL AND state->'runs' @> $2::jsonb FOR UPDATE",
            [this.#ownerId, JSON.stringify([{ id }])],
          )
        ).rows
      : (
          await this.#query<ConversationRow>(
            "SELECT id,title,sync_mode,created_at,updated_at,deleted_at,state FROM magi_conversations WHERE owner_id=$1 AND deleted_at IS NULL",
            [this.#ownerId],
          )
        ).rows
    for (const row of rows) {
      const run = row.state.runs.find((item) => item.id === id)
      if (run) return { row, run }
    }
    return undefined
  }
  async #entity(client: PoolClient, id: string, type: string) {
    if (!isEntityId(id)) throw new TypeError(`Invalid ${type} ID`)
    try {
      await client.query("INSERT INTO magi_entities(owner_id,id,entity_type) VALUES($1,$2,$3)", [
        this.#ownerId,
        id,
        type,
      ])
    } catch (error) {
      if (isUniqueViolation(error)) throw new EntityIdConflictError(id)
      throw error
    }
  }
  async #save(client: PoolClient, id: ConversationID, row: ConversationRow, state: StoredState, updatedAt: string) {
    // Reserve newly appended records, including all parts, before publishing the projection.
    const previous = new Set(stateEntities(row.state).map((entry) => entry.id))
    const all = stateEntities(state)
    const seen = new Set<string>()
    for (const entry of all) {
      if (seen.has(entry.id)) throw new EntityIdConflictError(entry.id)
      seen.add(entry.id)
      if (!previous.has(entry.id)) await this.#entity(client, entry.id, entry.type)
    }
    const activeBranches = new Set<string>()
    for (const run of state.runs.filter((run) => run.status === "pending" || run.status === "running")) {
      if (activeBranches.has(run.branchId)) throw new ActiveRunError(run.branchId)
      activeBranches.add(run.branchId)
    }
    await client.query("UPDATE magi_conversations SET state=$1,updated_at=$2 WHERE owner_id=$3 AND id=$4", [
      state,
      updatedAt,
      this.#ownerId,
      id,
    ])
    await client.query(
      "DELETE FROM magi_media_run_pins p WHERE p.owner_id=$1 AND (p.process_id<>$2 OR NOT EXISTS(SELECT 1 FROM magi_conversations c,jsonb_array_elements(c.state->'runs') r WHERE c.owner_id=p.owner_id AND r->>'id'=p.run_id AND r->>'status' IN ('pending','running')))",
      [this.#ownerId, mediaProcessId],
    )
    for (const run of state.runs.filter((run) => run.status === "pending" || run.status === "running")) {
      const existing = await client.query(
        "SELECT 1 FROM magi_media_run_pins WHERE owner_id=$1 AND run_id=$2 AND process_id=$3 LIMIT 1",
        [this.#ownerId, run.id, mediaProcessId],
      )
      if (existing.rowCount) continue
      for (const attachmentId of runAttachmentIds(snapshot({ ...row, state }), run))
        await client.query(
          "INSERT INTO magi_media_run_pins(owner_id,run_id,attachment_id,process_id) SELECT owner_id,$2,id,$4 FROM magi_attachments WHERE owner_id=$1 AND id=$3 AND status='ready' AND expires_at>$5 ON CONFLICT DO NOTHING",
          [this.#ownerId, run.id, attachmentId, mediaProcessId, this.#iso()],
        )
    }
  }
  async #event(
    client: PoolClient,
    conversationId: ConversationID,
    type: ConversationEventRecord["type"],
    data: JsonValue,
    createdAt: string,
  ): Promise<ConversationEventRecord> {
    const id = this.#createId()
    await this.#entity(client, id, "event")
    const inserted = await client.query<EventRow>(
      "INSERT INTO magi_conversation_events(owner_id,id,conversation_id,type,data,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING cursor,id,conversation_id,type,data,created_at",
      [this.#ownerId, id, conversationId, type, data, createdAt],
    )
    return mapEvent(inserted.rows[0]!)
  }
  async #assertIdle(client: PoolClient, state: StoredState, branchId: string, includePaused = false) {
    const conversationWide = !state.branches.some((branch) => branch.id === branchId)
    if (
      state.runs.some(
        (run) =>
          (conversationWide || run.branchId === branchId) &&
          (run.status === "pending" ||
            run.status === "running" ||
            (run.status === "paused" &&
              (includePaused || run.pauseReason === "magi_question" || run.pauseReason === "question"))),
      )
    )
      throw new ActiveRunError(branchId)
    void client
  }
  async #requireTopic(client: PoolClient, id: TopicID): Promise<TopicRecord> {
    const result = await client.query<{
      id: string
      title: string
      system_prompt: string | null
      created_at: Date | string
      updated_at: Date | string
    }>("SELECT id,title,system_prompt,created_at,updated_at FROM magi_topics WHERE owner_id=$1 AND id=$2 FOR UPDATE", [
      this.#ownerId,
      id,
    ])
    if (!result.rows[0]) throw new TopicNotFoundError(id)
    return mapTopic(result.rows[0])
  }
  async #effectiveSystemPrompt(client: PoolClient, conversationId: ConversationID): Promise<SystemPromptSnapshot> {
    const conversation = await client.query<{ topic_id: string | null }>(
      "SELECT topic_id FROM magi_conversations WHERE owner_id=$1 AND id=$2",
      [this.#ownerId, conversationId],
    )
    const row = conversation.rows[0]
    const global = await client.query<{ global_system_prompt: string | null }>(
      "SELECT global_system_prompt FROM magi_chat_settings WHERE owner_id=$1",
      [this.#ownerId],
    )
    const topic = row?.topic_id
      ? await client.query<{ system_prompt: string | null }>(
          "SELECT system_prompt FROM magi_topics WHERE owner_id=$1 AND id=$2",
          [this.#ownerId, row.topic_id],
        )
      : undefined
    return {
      builtIn: builtInSystemPrompt,
      ...(global?.rows[0]?.global_system_prompt ? { global: global.rows[0].global_system_prompt } : {}),
      ...(topic?.rows[0]?.system_prompt ? { topic: topic.rows[0].system_prompt } : {}),
    }
  }
  async #saveRunSystemPrompt(client: PoolClient, runId: RunID, conversationId: ConversationID) {
    await client.query("INSERT INTO magi_run_system_prompts(owner_id,run_id,snapshot) VALUES($1,$2,$3)", [
      this.#ownerId,
      runId,
      await this.#effectiveSystemPrompt(client, conversationId),
    ])
  }
  async #attachment(client: PoolClient, id: AttachmentID): Promise<AttachmentRecord> {
    const result = await client.query<AttachmentRow>(
      "SELECT * FROM magi_attachments WHERE owner_id=$1 AND id=$2 AND status='ready'",
      [this.#ownerId, id],
    )
    if (!result.rowCount)
      throw new AttachmentError("attachment_not_ready", "Attachment is missing, deleted, or not ready")
    return expiredAttachment(mapAttachment(result.rows[0]!), this.#now().getTime())
  }
  async #requireEvent(client: PoolClient, id: string): Promise<ConversationEventRecord> {
    const result = await client.query<EventRow>(
      "SELECT cursor,id,conversation_id,type,data,created_at FROM magi_conversation_events WHERE owner_id=$1 AND id=$2",
      [this.#ownerId, id],
    )
    if (!result.rowCount) throw new Error(`Event not found: ${id}`)
    return mapEvent(result.rows[0]!)
  }
  async #latestRunEvent(client: PoolClient, conversationId: ConversationID, runId: RunID) {
    const result = await client.query<EventRow>(
      "SELECT cursor,id,conversation_id,type,data,created_at FROM magi_conversation_events WHERE owner_id=$1 AND conversation_id=$2 AND type='run-paused' AND data->>'runId'=$3 ORDER BY cursor DESC LIMIT 1",
      [this.#ownerId, conversationId, runId],
    )
    if (!result.rowCount) throw new Error(`Run event not found: ${runId}`)
    return mapEvent(result.rows[0]!)
  }
  #iso() {
    return this.#now().toISOString()
  }
  #publish(event: ConversationEventRecord) {
    for (const listener of this.#listeners)
      try {
        listener(event)
      } catch {}
  }
}

function emptyState(branches: BranchRecord[]): StoredState {
  return { branches, messages: [], runs: [], revertHistory: [] }
}
function cloneState(state: StoredState): StoredState {
  return structuredClone(state)
}
function snapshot(
  row: Pick<ConversationRow, "id" | "title" | "sync_mode" | "created_at" | "updated_at" | "deleted_at" | "state">,
): ConversationSnapshot {
  const branches = [...row.state.branches].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  )
  const branchOrder = new Map(branches.map((branch, index) => [branch.id, index]))
  return {
    conversation: mapConversation(row as ConversationRow),
    branches,
    messages: [...row.state.messages]
      .sort(
        (a, b) =>
          branchOrder.get(a.message.branchId)! - branchOrder.get(b.message.branchId)! ||
          a.message.sequence - b.message.sequence,
      )
      .map(({ message, parts }) => ({ message, parts: [...parts].sort((a, b) => a.sequence - b.sequence) })),
    runs: [...row.state.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    ...(row.state.revertBoundaries?.length ? { revertBoundaries: row.state.revertBoundaries } : {}),
  }
}
function conversationRow(conversation: ConversationRecord): ConversationRow {
  return {
    id: conversation.id,
    title: conversation.title,
    sync_mode: conversation.syncMode,
    created_at: conversation.createdAt,
    updated_at: conversation.updatedAt,
    deleted_at: conversation.deletedAt ?? null,
    state: emptyState([]),
  }
}
function mapConversation(
  row: Pick<ConversationRow, "id" | "title" | "sync_mode" | "created_at" | "updated_at" | "deleted_at" | "topic_id">,
): ConversationRecord {
  return {
    id: row.id as ConversationID,
    title: row.title,
    ...(row.topic_id ? { topicId: row.topic_id as TopicID } : {}),
    syncMode: row.sync_mode,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.deleted_at ? { deletedAt: new Date(row.deleted_at).toISOString() } : {}),
  }
}

function mapTopic(row: {
  id: string
  title: string
  system_prompt: string | null
  created_at: Date | string
  updated_at: Date | string
}): TopicRecord {
  return {
    id: row.id as TopicID,
    title: row.title,
    ...(row.system_prompt ? { systemPrompt: row.system_prompt } : {}),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }
}

function mapTitleJob(
  row: ConversationRow & { provider: string; model: string; protocol: "responses" | "chat" | null },
): ConversationTitleJob {
  return {
    conversationId: row.id as ConversationID,
    promptMessageId: row.title_prompt_message_id as MessageID,
    runId: row.title_run_id as RunID,
    model: {
      provider: row.provider as ConversationTitleJob["model"]["provider"],
      model: row.model,
      ...(row.protocol ? { protocol: row.protocol } : {}),
    },
    status: row.title_generation_status as ConversationTitleJob["status"],
    ...(row.claimed_at ? { claimedAt: new Date(row.claimed_at).toISOString() } : {}),
  }
}

const executionStatus = (run: RunRecord): NonNullable<ConversationListItem["execution"]> => ({
  runId: run.id,
  status: run.status as "pending" | "running" | "paused",
  ...(run.pauseReason ? { pauseReason: run.pauseReason } : {}),
  ...(run.resumeKind ? { resumeKind: run.resumeKind } : {}),
  checkpointRevision: run.checkpointRevision,
  executionGeneration: run.executionGeneration,
})
function mapEvent(row: EventRow): ConversationEventRecord {
  return {
    cursor: Number(row.cursor),
    id: row.id as ConversationEventRecord["id"],
    conversationId: row.conversation_id as ConversationID,
    type: row.type,
    data: row.data,
    createdAt: new Date(row.created_at).toISOString(),
  }
}
function mapAttachment(row: AttachmentRow): AttachmentRecord {
  return {
    id: row.id as AttachmentID,
    ...(row.conversation_id ? { conversationId: row.conversation_id as ConversationID } : {}),
    name: row.name,
    mediaType: row.media_type,
    size: Number(row.size),
    sha256: row.sha256,
    status: row.status,
    ...(row.width === null ? {} : { width: row.width, height: row.height! }),
    ...(row.page_count === null ? {} : { pageCount: row.page_count }),
    createdAt: new Date(row.created_at).toISOString(),
    ...(row.expires_at ? { expiresAt: new Date(row.expires_at).toISOString() } : {}),
    ...(row.expired_at ? { expiredAt: new Date(row.expired_at).toISOString() } : {}),
  }
}
function findMessage(state: StoredState, id: MessageID): MessageWithParts | undefined {
  return state.messages.find((item) => item.message.id === id)
}
function nextSequence(state: StoredState, branchId: string) {
  return (
    Math.max(
      -1,
      ...state.messages.filter((item) => item.message.branchId === branchId).map((item) => item.message.sequence),
    ) + 1
  )
}
function replaceRun(state: StoredState, run: RunRecord) {
  state.runs = state.runs.map((item) => (item.id === run.id ? run : item))
}
function stateEntities(state: StoredState) {
  return [
    ...state.branches.map((branch) => ({ id: branch.id, type: "branch" })),
    ...state.messages.flatMap(({ message, parts }) => [
      { id: message.id, type: "message" },
      ...parts.map((part) => ({ id: part.id, type: "part" })),
    ]),
    ...state.runs.map((run) => ({ id: run.id, type: "run" })),
  ]
}
function commitStaged(state: StoredState, branchId: string) {
  const boundary = state.revertBoundaries?.find((item) => item.branchId === branchId)
  if (!boundary || boundary.mode !== "staged") return
  state.messages = state.messages.map((item) =>
    item.message.branchId === branchId && item.message.sequence >= boundary.sequence
      ? { ...item, message: { ...item.message, hidden: true } }
      : item,
  )
  state.revertBoundaries = state.revertBoundaries?.filter((item) => item.branchId !== branchId)
  state.revertHistory = state.revertHistory.filter((item) => item.branchId !== branchId)
}
function ownerDirectory(ownerId: string) {
  return createHash("sha256").update(ownerId).digest("hex")
}
function isUniqueViolation(error: unknown, constraint?: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505" &&
    (!constraint || (error as { constraint?: string }).constraint === constraint)
  )
}
