import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConversationRunner } from "@magi/chat"
import { createApp } from "../src"
import { createEntityId, type AdmitPromptRequest, type AttachmentRecord } from "@magi/chat/contracts"
import { LLMResponse, Message } from "@magi/llm"
import { AttachmentError, SqliteConversationStore, StorageQuotaError } from "@magi/storage"
import { afterEach, beforeEach, expect, test } from "vitest"
import { videoMp4 } from "../../storage/test/video-fixture"

let directory: string
let store: SqliteConversationStore
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "magi-attachment-http-"))
  store = new SqliteConversationStore(join(directory, "magi.db"))
})
afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

const multipart = (name: string, bytes = new TextEncoder().encode("attachment text")) => {
  const form = new FormData()
  form.set("file", new File([bytes], name, { type: "application/octet-stream" }))
  return { method: "POST", body: form }
}

test.each([
  { name: "notes.txt", mediaType: "text/plain", bytes: new TextEncoder().encode("attachment text\r\n") },
  { name: "notes.md", mediaType: "text/markdown", bytes: new TextEncoder().encode("# Markdown") },
  { name: "clip.mp4", mediaType: "video/mp4", bytes: new Uint8Array(videoMp4) },
  {
    name: "pixel.png",
    mediaType: "image/png",
    bytes: new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=",
        "base64",
      ),
    ),
  },
])(
  "multipart $mediaType upload, original-byte download, and idempotent deletion over HTTP",
  async ({ name, mediaType, bytes }) => {
    const app = createApp(store, { attachments: store })
    const created = store.createConversation({})
    const route = `/api/conversations/${created.conversation.id}/attachments`
    const upload = await app.request(route, multipart(name, bytes))
    expect(upload.status).toBe(201)
    const attachment = (await upload.json()) as AttachmentRecord
    expect(attachment).toMatchObject({ name, mediaType, status: "ready" })
    expect(JSON.stringify(attachment)).not.toContain(directory)
    expect(JSON.stringify(attachment)).not.toContain("storageKey")
    expect(await (await app.request(route, multipart(name, bytes))).json()).toEqual(attachment)
    const download = await app.request(`/api/attachments/${attachment.id}`)
    expect(download.status).toBe(200)
    expect(download.headers.get("content-type")).toBe(mediaType)
    expect(download.headers.get("content-disposition")).toBe(`inline; filename="${name}"`)
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes)
    expect((await app.request(route)).status).toBe(404) // No attachment list route.
    for (let attempt = 0; attempt < 2; attempt++)
      expect((await app.request(`/api/attachments/${attachment.id}`, { method: "DELETE" })).status).toBe(204)
    expect((await app.request(`/api/attachments/${attachment.id}`)).status).toBe(404)
  },
)

test("the selected server exposes and enforces its own video policy", async () => {
  store.close()
  store = new SqliteConversationStore(join(directory, "magi.db"), { maxVideoBytes: videoMp4.length - 1 })
  const app = createApp(store, { attachments: store, attachmentPolicy: store.attachmentPolicy })
  expect(await (await app.request("/api/attachments/policy")).json()).toMatchObject({
    maxVideoBytes: videoMp4.length - 1,
  })
  const created = store.createConversation({})
  const uploaded = await app.request(
    `/api/conversations/${created.conversation.id}/attachments`,
    multipart("clip.mp4", new Uint8Array(videoMp4)),
  )
  expect(uploaded.status).toBe(413)
  expect(await uploaded.json()).toMatchObject({ error: { code: "attachment_too_large" } })
})

test("metadata reports temporary media and downloads return Gone after the exact deadline", async () => {
  store.close()
  let clock = Date.parse("2030-01-01T00:00:00Z")
  store = new SqliteConversationStore(join(directory, "magi.db"), { now: () => new Date(clock) })
  const created = store.createConversation({})
  const record = await store.uploadAttachment({
    conversationId: created.conversation.id,
    name: "clip.mp4",
    bytes: videoMp4,
  })
  const app = createApp(store, { attachments: store })
  const metadata = await app.request(`/api/attachments/${record.id}/metadata`)
  expect(await metadata.json()).toMatchObject({ expiresAt: new Date(clock + 86_400_000).toISOString() })
  expect(metadata.headers.get("cache-control")).toBe("private, no-store")
  clock += 86_400_000
  const gone = await app.request(`/api/attachments/${record.id}`)
  expect(gone.status).toBe(410)
  expect(await gone.json()).toMatchObject({ error: { code: "attachment_expired" } })
  expect(await (await app.request(`/api/attachments/${record.id}/metadata`)).json()).toMatchObject({
    status: "deleted",
    expiredAt: record.expiresAt,
  })
  expect((await app.request(`/api/attachments/${createEntityId()}/metadata`)).status).toBe(404)
})

test("standalone draft upload creates no conversation and is bound only by prompt admission", async () => {
  const app = createApp(store, { attachments: store, scheduleRun: () => {} })
  const upload = await app.request("/api/attachments", multipart("draft.txt", new TextEncoder().encode("draft bytes")))
  expect(upload.status).toBe(201)
  const attachment = (await upload.json()) as AttachmentRecord
  expect(attachment.conversationId).toBeUndefined()
  expect(attachment.expiresAt).toBeTruthy()
  expect(store.listConversations()).toEqual([])
  const created = store.createConversation({})
  const input: AdmitPromptRequest = {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: { provider: "openai", model: "gpt" },
    text: "Read",
    attachmentIds: [attachment.id],
  }
  const send = () =>
    app.request(`/api/conversations/${input.conversationId}/branches/${input.branchId}/prompts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  expect((await send()).status).toBe(202)
  expect(store.getAttachment(attachment.id)).toMatchObject({ conversationId: created.conversation.id })
  expect(store.getAttachment(attachment.id)?.expiresAt).toBeUndefined()
  expect((await (await send()).json()).outcome).toBe("exact-retry")
})

test("video admission rejects an image-only protocol before persisting a prompt", async () => {
  const created = store.createConversation({})
  const video = await store.uploadAttachment({
    conversationId: created.conversation.id,
    name: "clip.mp4",
    bytes: videoMp4,
  })
  const app = createApp(store, {
    attachments: store,
    scheduleRun: () => {},
    providerCatalog: {
      get: async () => ({ source: "built-in", fetchedAt: "2026-10-06", stale: false, providers: [] }),
    },
  })
  const input: AdmitPromptRequest = {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: { provider: "openai", model: "gpt" },
    text: "Read this",
    attachmentIds: [video.id],
  }
  const result = await app.request(`/api/conversations/${input.conversationId}/branches/${input.branchId}/prompts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  })
  expect(result.status).toBe(400)
  expect(await result.json()).toMatchObject({ error: { code: "attachment_unsupported" } })
  expect(store.getConversation(created.conversation.id)?.messages).toEqual([])
})

test("malformed, missing, and unsupported attachment requests have safe HTTP errors", async () => {
  const app = createApp(store, { attachments: store })
  const created = store.createConversation({})
  const route = `/api/conversations/${created.conversation.id}/attachments`
  for (const request of [
    { method: "POST", body: "not multipart" },
    { method: "POST", body: new FormData() },
    { method: "POST", headers: { "content-type": "multipart/form-data; boundary=missing" }, body: "broken" },
  ])
    expect((await app.request(route, request)).status).toBe(400)
  const unsupported = await app.request(route, multipart("fake.png"))
  expect(unsupported.status).toBe(415)
  expect(await unsupported.json()).toMatchObject({ error: { code: "attachment_unsupported" } })
  expect((await app.request(route, multipart("binary.bin", new Uint8Array([255, 254, 253])))).status).toBe(415)
  expect((await app.request("/api/conversations/invalid/attachments", multipart("x.txt"))).status).toBe(400)
  expect((await app.request(`/api/conversations/${createEntityId()}/attachments`, multipart("x.txt"))).status).toBe(404)
  for (const method of ["GET", "DELETE"])
    expect((await app.request("/api/attachments/invalid", { method })).status).toBe(400)
  expect((await app.request(`/api/attachments/${createEntityId()}`)).status).toBe(404)
  expect((await createApp(store).request(route, multipart("x.txt"))).status).toBe(503)
})

test.each([
  { error: new AttachmentError("upload_busy", "Too many uploads"), status: 429, code: "upload_busy" },
  { error: new AttachmentError("attachment_invalid", "Unreadable"), status: 422, code: "attachment_invalid" },
  { error: new StorageQuotaError("Storage quota reached"), status: 413, code: "storage_quota_exceeded" },
])("upload errors retain $code with HTTP $status", async ({ error, status, code }) => {
  const app = createApp(store, {
    attachments: {
      uploadAttachment: async () => {
        throw error
      },
      getAttachment: store.getAttachment.bind(store),
      getAttachmentMaterial: store.getAttachmentMaterial.bind(store),
      deleteAttachment: store.deleteAttachment.bind(store),
    },
  })
  const response = await app.request("/api/attachments", multipart("draft.txt"))
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({ error: { code } })
})

test("text plus multiple attachments retries exactly, while foreign and deleted attachments cannot be admitted", async () => {
  const created = store.createConversation({})
  const foreign = store.createConversation({})
  const runner = new ConversationRunner({
    persistence: store,
    providerTurn: async () => new LLMResponse({ message: Message.assistant("done"), events: [], finishReason: "stop" }),
  })
  const scheduled: string[] = []
  const app = createApp(store, {
    attachments: store,
    runner: {
      cancel: (id) => runner.cancel(id),
      schedule: (_conversationId, id) => {
        scheduled.push(id)
      },
    },
  })
  const attachments: AttachmentRecord[] = []
  for (const name of ["one.txt", "two.md"])
    attachments.push(
      (await (
        await app.request(
          `/api/conversations/${created.conversation.id}/attachments`,
          multipart(name, new TextEncoder().encode(name)),
        )
      ).json()) as AttachmentRecord,
    )
  const input: AdmitPromptRequest = {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: { provider: "openai", model: "gpt-5" },
    text: "Read both",
    attachmentIds: attachments.map(({ id }) => id),
  }
  const post = (body: AdmitPromptRequest) =>
    app.request(`/api/conversations/${body.conversationId}/branches/${body.branchId}/prompts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  const rejected = await post({ ...input, conversationId: foreign.conversation.id, branchId: foreign.branch.id })
  expect(rejected.status).toBe(409)
  expect(await rejected.json()).toMatchObject({ error: { code: "attachment_not_ready" } })
  expect(store.getConversation(foreign.conversation.id)?.messages).toEqual([])
  expect(scheduled).toEqual([])
  const admitted = await post(input)
  expect(admitted.status).toBe(202)
  const first = await admitted.json()
  expect(first.parts.map((part: { content: { type: string } }) => part.content.type)).toEqual([
    "text",
    "attachment",
    "attachment",
  ])
  expect(new Set(first.parts.map((part: { id: string }) => part.id)).size).toBe(3)
  const retried = await post(input)
  expect(retried.status).toBe(202)
  expect(await retried.json()).toEqual({ ...first, outcome: "exact-retry" })
  expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
  expect((await post({ ...input, attachmentIds: [...input.attachmentIds!].reverse() })).status).toBe(409)
  const blockedDeletion = await app.request(`/api/attachments/${attachments[0]!.id}`, { method: "DELETE" })
  expect(blockedDeletion.status).toBe(409)
  const finished = store.finishRun(input.runId, { status: "cancelled" })
  store.deleteAttachment(attachments[0]!.id)
  const retryAfterDeletion = await post(input)
  expect(retryAfterDeletion.status).toBe(202)
  expect(await retryAfterDeletion.json()).toEqual({ ...first, run: finished, outcome: "exact-retry" })
  expect((await post({ ...input, conversationId: foreign.conversation.id, branchId: foreign.branch.id })).status).toBe(
    409,
  )
})
