import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { extractAttachment } from "../src/attachment-extraction"
import { SqliteConversationStore } from "../src/sqlite"

test("enforces UTF-8 bytes and terminates extraction on timeout or cancellation", async () => {
  await expect(extractAttachment(Buffer.from("한".repeat(3_000_000)), "large.txt")).rejects.toMatchObject({
    code: "text_too_large",
  })
  await expect(extractAttachment(Buffer.from("text"), "a.txt", undefined, 1)).rejects.toMatchObject({
    code: "extraction_timeout",
  })
  const abort = new AbortController()
  const task = extractAttachment(Buffer.from("hello"), "a.txt", abort.signal)
  abort.abort()
  await expect(task).rejects.toMatchObject({ code: "upload_interrupted" })
})

test("shutdown drains workers before releasing storage ownership", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-drain-"))
  const store = new SqliteConversationStore(join(directory, "magi.db"))
  try {
    const { conversation } = store.createConversation({})
    const upload = store.uploadAttachment({
      conversationId: conversation.id,
      name: "a.txt",
      bytes: Buffer.from("hello"),
    })
    const result = expect(upload).rejects.toBeDefined()
    await store.shutdown()
    await result
    const reopened = new SqliteConversationStore(join(directory, "magi.db"))
    reopened.close()
  } finally {
    await store.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})
