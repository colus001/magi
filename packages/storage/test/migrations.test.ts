import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import { expect, test } from "vitest"
import { SqliteConversationStore, SQLITE_SCHEMA_VERSION } from "../src/sqlite"
import { removePostV4Schema } from "./migration-fixture"
import { researchParent } from "./research-behavior"

test("v23 adds optional message timing without inventing legacy send times or zones", () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-timing-v23-"))
  const path = join(directory, "magi.db")
  let store = new SqliteConversationStore(path)
  try {
    const { conversation, branch } = store.createConversation({})
    const admitted = store.admitPrompt("local", {
      conversationId: conversation.id,
      branchId: branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "openai", model: "fixture" },
      text: "Legacy",
    })
    store.close()
    const legacy = new DatabaseSync(path)
    legacy.exec(
      "ALTER TABLE messages DROP COLUMN sent_at; ALTER TABLE messages DROP COLUMN time_zone; ALTER TABLE chat_settings DROP COLUMN memory_json; PRAGMA user_version=23",
    )
    legacy.close()
    store = new SqliteConversationStore(path)
    expect(store.getConversation(conversation.id)?.messages[0]?.message).toEqual(admitted.message)
    expect(store.getChatSettings().memory).toEqual({ enabled: true, entries: [], revision: 0 })
    const inspected = new DatabaseSync(path)
    expect(inspected.prepare("PRAGMA user_version").get()?.user_version).toBe(SQLITE_SCHEMA_VERSION)
    expect(
      inspected
        .prepare("PRAGMA table_info(messages)")
        .all()
        .map((row) => row.name),
    ).toEqual(expect.arrayContaining(["sent_at", "time_zone"]))
    inspected.close()
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test.each([3, 4, 5].flatMap((version) => [false, true].map((appendedHidden) => ({ version, appendedHidden }))))(
  "upgrades populated v$version in one startup (appended hidden=$appendedHidden)",
  async ({ version, appendedHidden }) => {
    const directory = mkdtempSync(join(tmpdir(), "magi-legacy-v4-"))
    const path = join(directory, "magi.db")
    let store: SqliteConversationStore | undefined = new SqliteConversationStore(path)
    try {
      const { conversation, branch } = store.createConversation({ title: "Legacy conversation" })
      const input: AdmitPromptRequest = {
        conversationId: conversation.id,
        branchId: branch.id,
        messageId: createEntityId(),
        partId: createEntityId(),
        runId: createEntityId(),
        idempotencyKey: "legacy-prompt",
        text: "Existing prompt",
        model: { provider: "openai", model: "gpt-fixture" },
      }
      const admitted = store.admitPrompt("local", input)
      store.claimRun(admitted.run.id)
      store.completeRun(admitted.run.id, {
        assistantMessageId: createEntityId(),
        provider: "openai",
        model: "gpt-fixture",
        finishReason: "stop",
        usage: { inputTokens: 3, outputTokens: 4 },
        providerMetadata: { fixture: "continuation" },
        parts: [{ id: createEntityId(), content: { type: "text", text: "Existing answer" } }],
      })
      const expected = store.getConversation(conversation.id)
      const events = store.listConversationEvents(conversation.id)
      store.close()
      store = undefined
      const legacy = new DatabaseSync(path)
      try {
        removePostV4Schema(legacy)
        if (appendedHidden)
          legacy.exec(`
        PRAGMA foreign_keys = OFF;
        CREATE TABLE messages_legacy (
          id TEXT PRIMARY KEY REFERENCES entity_ids(id), branch_id TEXT NOT NULL REFERENCES branches(id),
          sequence INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('user','assistant')),
          status TEXT NOT NULL CHECK (status IN ('in-progress','complete','failed','interrupted')),
          provider TEXT, model TEXT, finish_reason TEXT, usage_json TEXT, provider_metadata_json TEXT,
          created_at TEXT NOT NULL, completed_at TEXT, hidden INTEGER NOT NULL DEFAULT 0,
          UNIQUE (branch_id, sequence)
        ) STRICT;
        INSERT INTO messages_legacy
          SELECT id, branch_id, sequence, role, status, provider, model, finish_reason, usage_json,
                 provider_metadata_json, created_at, completed_at, hidden FROM messages;
        DROP TABLE messages;
        ALTER TABLE messages_legacy RENAME TO messages;
        PRAGMA foreign_keys = ON;
      `)
        if (version === 5)
          legacy.exec(`
        CREATE TABLE tool_calls (
          run_id TEXT NOT NULL REFERENCES runs(id), tool_call_id TEXT NOT NULL,
          assistant_message_id TEXT NOT NULL REFERENCES messages(id), name TEXT NOT NULL,
          input_json TEXT NOT NULL CHECK (json_valid(input_json)),
          status TEXT NOT NULL CHECK (status IN ('running','settled')),
          result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
          result_message_id TEXT REFERENCES messages(id), PRIMARY KEY (run_id, tool_call_id)
        ) STRICT;
      `)
        legacy.exec(`PRAGMA user_version = ${version}`)
        expect(legacy.prepare("SELECT name FROM sqlite_master WHERE name = 'attachments'").get()).toBeUndefined()
      } finally {
        legacy.close()
      }

      store = new SqliteConversationStore(path)
      expect(store.getConversation(conversation.id)).toEqual(expected)
      expect(store.getRunSystemPrompt(admitted.run.id)).toBeUndefined()
      expect(store.listConversationEvents(conversation.id)).toEqual(events)
      expect(store.admitPrompt("local", input).outcome).toBe("exact-retry")
      const attachment = await store.uploadAttachment({
        conversationId: conversation.id,
        name: "new.txt",
        bytes: Buffer.from("Post-migration document"),
      })
      expect((await store.getAttachmentMaterial(attachment.id)).chunks[0]?.text).toBe("Post-migration document")
      store.close()
      store = undefined
      const inspected = new DatabaseSync(path)
      try {
        expect(inspected.prepare("PRAGMA user_version").get()?.user_version).toBe(SQLITE_SCHEMA_VERSION)
        expect(inspected.prepare("PRAGMA foreign_key_check").all()).toEqual([])
        const sql = inspected.prepare("SELECT sql FROM sqlite_master WHERE type = 'table'").all()
        expect(JSON.stringify(sql)).not.toContain("entity_ids_old")
      } finally {
        inspected.close()
      }
      store = new SqliteConversationStore(path)
      expect(store.getConversation(conversation.id)).toEqual(expected)
      expect((await store.getAttachmentMaterial(attachment.id)).bytes).toEqual(Buffer.from("Post-migration document"))
    } finally {
      await store?.shutdown()
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

test("v11 backfills run ownership for final, checkpoint, and tool-result messages", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-legacy-v10-"))
  const path = join(directory, "magi.db")
  let store: SqliteConversationStore | undefined = new SqliteConversationStore(path)
  try {
    const { input, parent, checkpoint } = await researchParent(store)
    const child = await store.admitResearchChild(input)
    await store.claimRun(child.run.id)
    const completion = await store.completeRun(child.run.id, {
      assistantMessageId: createEntityId(),
      provider: "openai",
      model: "gpt-5",
      finishReason: "stop",
      parts: [{ id: createEntityId(), content: { type: "text", text: "Sources" } }],
    })
    const settlement = await store.settleToolCall(parent.run.id, { toolCallId: "task-1", result: null })
    store.close()
    store = undefined

    const legacy = new DatabaseSync(path)
    try {
      legacy.exec("UPDATE messages SET run_id = NULL; PRAGMA user_version = 10")
    } finally {
      legacy.close()
    }

    store = new SqliteConversationStore(path)
    const messages = new Map(
      store.getConversation(input.conversationId)!.messages.map(({ message }) => [message.id, message]),
    )
    expect(messages.get(checkpoint.message.id)?.runId).toBe(parent.run.id)
    expect(messages.get(completion.message.id)?.runId).toBe(child.run.id)
    expect(messages.get(settlement.message.id)?.runId).toBe(parent.run.id)
  } finally {
    await store?.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})

test("migrates a local v17 built-in override without applying it to new conversations", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-legacy-v17-"))
  const path = join(directory, "magi.db")
  let store: SqliteConversationStore | undefined = new SqliteConversationStore(path)
  try {
    const created = store.createConversation({})
    store.close()
    store = undefined
    const legacy = new DatabaseSync(path)
    try {
      legacy.exec(`
        ALTER TABLE chat_settings ADD COLUMN built_in_system_prompt TEXT;
        UPDATE chat_settings SET built_in_system_prompt = 'Previous local instruction';
        DROP TABLE conversation_session_prompts;
        PRAGMA user_version = 17;
      `)
    } finally {
      legacy.close()
    }
    store = new SqliteConversationStore(path)
    expect(store.getLocalSessionPrompt(created.conversation.id)).toBeNull()
    expect(store.updateLocalSessionPrompt(created.conversation.id, "Session rules")).toBe("Session rules")
    expect(store.getLocalSessionPrompt(created.conversation.id)).toBe("Session rules")
  } finally {
    await store?.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})

test("preserves v18 conversation overrides as additive session instructions", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-legacy-v18-"))
  const path = join(directory, "magi.db")
  let store: SqliteConversationStore | undefined = new SqliteConversationStore(path)
  try {
    const created = store.createConversation({})
    store.updateChatSettings({ globalSystemPrompt: "Original global" })
    store.updateLocalSessionPrompt(created.conversation.id, "Existing conversation instructions")
    store.close()
    store = undefined
    const legacy = new DatabaseSync(path)
    try {
      legacy.exec(`
        ALTER TABLE conversation_session_prompts RENAME TO conversation_global_prompts;
        PRAGMA user_version = 18;
      `)
    } finally {
      legacy.close()
    }
    store = new SqliteConversationStore(path)
    expect(store.getLocalSessionPrompt(created.conversation.id)).toBe("Existing conversation instructions")
    const admitted = store.admitPrompt("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: "migrated-session",
      model: { provider: "openai", model: "gpt-fixture" },
      text: "Continue",
    })
    expect(store.getRunSystemPrompt(admitted.run.id)).toMatchObject({
      global: "Original global",
      session: "Existing conversation instructions",
    })
  } finally {
    await store?.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})
