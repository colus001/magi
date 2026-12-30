import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SqliteConversationStore, MAX_ARCHIVE_BYTES } from "@magi/storage"
import { createApp, readArchiveUpload } from "@magi/api"
import { expect, test } from "vitest"
import { documentPdf } from "../e2e/file-fixtures"

test("portable export and restore cross the HTTP boundary with no cache or execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "magi-http-archive-"))
  const source = new SqliteConversationStore(join(root, "source", "magi.db"))
  const target = new SqliteConversationStore(join(root, "target", "magi.db"))
  try {
    const { conversation } = source.createConversation({ title: "HTTP portability" })
    const app = createApp(source)
    const exported = await app.request(`http://localhost/api/conversations/${conversation.id}/export`)
    expect(exported.status).toBe(200)
    expect(exported.headers.get("cache-control")).toBe("no-store")
    expect(exported.headers.get("content-disposition")).toContain(".magi")
    const bytes = new Uint8Array(await exported.arrayBuffer())
    const destination = createApp(target, {
      runner: {
        schedule: () => {
          throw new Error("Restore must not schedule")
        },
        cancel: () => false,
      },
    })
    for (let retry = 0; retry < 2; retry++) {
      const restored = await destination.request("http://localhost/api/conversations/restore", {
        method: "POST",
        body: bytes,
      })
      expect(restored.status).toBe(201)
      expect((await restored.json()).conversation.id).toBe(conversation.id)
    }
    expect(target.listConversations()).toHaveLength(1)
    expect(target.listConversationEvents(conversation.id)).toHaveLength(1)
    expect(
      (await destination.request("http://localhost/api/conversations/restore", { method: "POST", body: "invalid" }))
        .status,
    ).toBe(400)
    expect(
      (await app.request(`http://localhost/api/conversations/${conversation.id}/export?format=unknown`)).status,
    ).toBe(400)
  } finally {
    await source.shutdown()
    await target.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test("archive body rejects declared and chunked oversize before parsing, and cancels the source", async () => {
  await expect(
    readArchiveUpload(
      new Request("http://localhost/", {
        method: "POST",
        body: "small",
        headers: { "content-length": String(MAX_ARCHIVE_BYTES + 1) },
      }),
    ),
  ).rejects.toThrow("64 MiB")
  let cancelled = false
  const chunk = new Uint8Array(2 * 1024 * 1024)
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk)
    },
    cancel() {
      cancelled = true
    },
  })
  const request = new Request("http://localhost/", { method: "POST", body, duplex: "half" } as RequestInit)
  await expect(readArchiveUpload(request)).rejects.toThrow("64 MiB")
  expect(cancelled).toBe(true)
})

test("PDF page count is bounded before extracting an oversized document", async () => {
  const root = mkdtempSync(join(tmpdir(), "magi-pages-"))
  const store = new SqliteConversationStore(join(root, "magi.db"))
  try {
    const { conversation } = store.createConversation({})
    await expect(
      store.uploadAttachment({ conversationId: conversation.id, name: "too-many.pdf", bytes: documentPdf(1001) }),
    ).rejects.toMatchObject({ code: "pdf_too_many_pages" })
    expect(store.getConversation(conversation.id)?.messages).toEqual([])
  } finally {
    await store.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})
