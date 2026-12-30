import type { DatabaseSync } from "node:sqlite"

// Downgrade only fixture databases: old versions must not retain tables from a
// freshly-created current schema, or migration tests silently skip missing DDL.
export const removePostV4Schema = (database: DatabaseSync) => {
  database.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN IMMEDIATE;
    DROP INDEX IF EXISTS visible_prompts;
    DROP INDEX IF EXISTS conversation_branches;
    DROP INDEX IF EXISTS prompt_runs;
    DROP INDEX IF EXISTS run_messages;
    DROP INDEX IF EXISTS branch_recent_runs;
    DROP INDEX IF EXISTS conversation_cursor;
    DROP TABLE topic_archive_imports;
    DROP TABLE run_system_prompts;
    DROP TABLE chat_settings;
    DROP TABLE topics;
    DROP TABLE archive_imports;
    DROP TABLE media_run_pins;
    DROP TABLE attachment_chunks;
    DROP TABLE attachments;
    DROP TABLE tool_calls;
    CREATE TABLE entity_ids_v4 (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('conversation','branch','message','part','run','event'))
    ) STRICT;
    INSERT INTO entity_ids_v4 SELECT id, entity_type FROM entity_ids;
    DROP TABLE entity_ids;
    ALTER TABLE entity_ids_v4 RENAME TO entity_ids;
    COMMIT;
    PRAGMA foreign_keys = ON;
  `)
}
