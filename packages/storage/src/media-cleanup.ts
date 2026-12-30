import { Pool } from "pg"
import type { AttachmentPolicy } from "@magi/chat/contracts"
import { createPostgresConversationStore } from "./postgres.js"
import type { MediaCleanupResult } from "./media-lifecycle.js"

export const startMediaCleanup = (cleanup: () => Promise<MediaCleanupResult>, onError: () => void) => {
  let closing = false
  let pending: Promise<void> | undefined
  const run = () => {
    if (closing) return Promise.resolve()
    if (pending) return pending
    pending = Promise.resolve()
      .then(cleanup)
      .then((result) => {
        if (result.failed) onError()
      }, onError)
      .finally(() => {
        pending = undefined
      })
    return pending
  }
  const timer = setInterval(() => void run(), 300_000)
  timer.unref()
  void run()
  return {
    run,
    close: async () => {
      closing = true
      clearInterval(timer)
      await pending
    },
  }
}

export const createPostgresMediaMaintenance = (options: {
  readonly connectionString: string
  readonly schema?: string
  readonly attachmentDirectory: string
  readonly policy: AttachmentPolicy
  readonly now?: () => Date
}) => {
  const schema = options.schema ?? "magi"
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema === "public" || schema.startsWith("pg_"))
    throw new TypeError("Invalid PostgreSQL schema name")
  const pool = new Pool({
    connectionString: options.connectionString,
    max: 1,
    connectionTimeoutMillis: 5000,
    options: "-c statement_timeout=10000",
  })
  pool.on("error", () => {})
  let closing = false
  let pending: Promise<MediaCleanupResult> | undefined
  const cleanup = async (): Promise<MediaCleanupResult> => {
    const total = { expired: 0, removed: 0, failed: 0 }
    const exists = await pool.query<{ present: boolean }>("SELECT to_regclass($1) IS NOT NULL present", [
      `${schema}.magi_attachments`,
    ])
    if (!exists.rows[0]?.present) return total
    const migrated = await pool.query<{ present: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND table_name='magi_attachments' AND column_name='expires_at') present",
      [schema],
    )
    let cursor = ""
    while (!closing) {
      const at = (options.now?.() ?? new Date()).toISOString()
      const owners = await pool.query<{ owner_id: string }>(
        migrated.rows[0]?.present
          ? `SELECT DISTINCT owner_id FROM "${schema}".magi_attachments WHERE owner_id>$1 AND (conversation_id IS NULL OR media_type LIKE 'image/%' OR media_type LIKE 'video/%') AND ((status='ready' AND COALESCE(expires_at,created_at+($3::double precision*interval '1 second'))<=$2) OR (status='deleted' AND purged_at IS NULL)) ORDER BY owner_id LIMIT 32`
          : `SELECT DISTINCT owner_id FROM "${schema}".magi_attachments WHERE owner_id>$1 AND (media_type LIKE 'image/%' OR media_type LIKE 'video/%') AND created_at+($3::double precision*interval '1 second')<=$2 ORDER BY owner_id LIMIT 32`,
        [cursor, at, options.policy.mediaRetentionSeconds],
      )
      if (!owners.rowCount) break
      for (const { owner_id: ownerId } of owners.rows) {
        if (closing) break
        try {
          const store = await createPostgresConversationStore({
            connectionString: options.connectionString,
            schema,
            ownerId,
            attachmentDirectory: options.attachmentDirectory,
            maxVideoBytes: options.policy.maxVideoBytes,
            mediaRetentionSeconds: options.policy.mediaRetentionSeconds,
            now: options.now,
            poolConfig: { max: 3, connectionTimeoutMillis: 5000, options: "-c statement_timeout=10000" },
          })
          try {
            const result = await store.cleanupMedia()
            total.expired += result.expired
            total.removed += result.removed
            total.failed += result.failed
          } finally {
            await store.shutdown()
          }
        } catch {
          total.failed++
        }
        cursor = ownerId
      }
    }
    return total
  }
  return {
    cleanup: () => {
      if (closing) return Promise.reject(new Error("Media maintenance is closed"))
      if (pending) return pending
      pending = cleanup().finally(() => {
        pending = undefined
      })
      return pending
    },
    close: async () => {
      closing = true
      await pending?.catch(() => {})
      await pool.end()
    },
  }
}
