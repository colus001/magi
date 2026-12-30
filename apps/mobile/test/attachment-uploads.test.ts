import { expect, test, vi } from "vitest"
import { createEntityId, defaultAttachmentPolicy, type AttachmentRecord } from "@magi/chat/contracts"
import {
  createAttachmentUploads,
  attachmentsReadyToSend,
  validateAttachments,
  selectedAttachmentMediaType,
  type PendingAttachment,
  type SelectedAttachment,
} from "../src/attachment-uploads"
import { createMobileApi, MobileAttachmentUploadError } from "../src/mobile-api"

const photo = (name: string, release = () => {}): SelectedAttachment => ({
  uri: `file:///cache/${name}`,
  name,
  mediaType: "image/png",
  file: new Blob(["fixture image"], { type: "image/png" }),
  release,
})

test("document and video policies use their own limits and model modalities in a mixed queue", () => {
  const asset = { ...photo("notes.pdf"), mediaType: "application/pdf" }
  const policy = { ...defaultAttachmentPolicy, maxImageBytes: 2, maxDocumentBytes: 100, maxVideoBytes: 8 }
  expect(() => validateAttachments(policy, 0, [asset])).not.toThrow()
  expect(() => validateAttachments(policy, 0, [{ ...asset, mediaType: "video/mp4" }])).toThrow("size limit")
  const document: PendingAttachment = {
    key: "pdf",
    asset,
    status: "ready",
    record: { ...record("notes.pdf"), mediaType: "application/pdf" },
  }
  const image: PendingAttachment = {
    key: "image",
    asset: photo("photo.png"),
    status: "ready",
    record: record("photo.png"),
  }
  const textModel = {
    selection: { provider: "anthropic", model: "text" },
    label: "Text",
    providerLabel: "Anthropic",
    metadata: {
      id: "text",
      name: "Text",
      inputModalities: ["text"] as const,
      outputModalities: ["text"] as const,
      reasoning: false,
      toolCalling: true,
      attachment: false,
    },
  }
  expect(attachmentsReadyToSend([document], textModel)).toBe(true)
  expect(attachmentsReadyToSend([document, image], textModel)).toBe(false)
  const video = { ...document, record: { ...document.record!, mediaType: "video/mp4" as const } }
  expect(attachmentsReadyToSend([video], textModel)).toBe(false)
  expect(
    attachmentsReadyToSend([video], {
      ...textModel,
      selection: { provider: "google", model: "gemini-fixture" },
      metadata: { ...textModel.metadata, inputModalities: ["text", "video"] },
    }),
  ).toBe(true)
})

test("file pickers' missing or generic MIME hints retain supported filename extensions", () => {
  expect(selectedAttachmentMediaType("report.PDF", "application/octet-stream")).toBe("application/pdf")
  expect(selectedAttachmentMediaType("notes.md", "text/plain")).toBe("text/markdown")
  expect(selectedAttachmentMediaType("notes.txt", "")).toBe("text/plain")
  expect(selectedAttachmentMediaType("fake.pdf", "application/zip")).toBe("application/zip")
})
const record = (name: string): AttachmentRecord => ({
  id: createEntityId(),
  name,
  mediaType: "image/png",
  size: 13,
  sha256: "fixture",
  status: "ready",
  createdAt: new Date().toISOString(),
})

test("photo uploads are bounded, failures require explicit retry, and successful siblings are retained", async () => {
  let state: Readonly<Record<string, ReadonlyArray<PendingAttachment>>> = {}
  const calls: Array<{ resolve: (record: AttachmentRecord) => void; reject: (error: Error) => void }> = []
  const queue = createAttachmentUploads(
    {
      uploadAttachment: () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
      deleteAttachment: async () => {},
    },
    (next) => {
      state = next
    },
  )
  queue.add("draft", [photo("one.png"), photo("two.png"), photo("three.png")])
  expect(calls).toHaveLength(2)
  expect(state.draft?.map(({ status }) => status)).toEqual(["uploading", "uploading", "queued"])
  const first = record("one.png")
  calls[0]!.resolve(first)
  calls[1]!.reject(new MobileAttachmentUploadError("busy"))
  await expect.poll(() => calls.length).toBe(3)
  calls[2]!.resolve(record("three.png"))
  await expect.poll(() => state.draft?.map(({ status }) => status)).toEqual(["ready", "failed", "ready"])
  expect(state.draft?.[1]?.uploadFailure).toBe("busy")
  expect(calls).toHaveLength(3)
  queue.retry(state.draft![1]!.key)
  expect(calls).toHaveLength(4)
  expect(state.draft?.[1]?.uploadFailure).toBeUndefined()
  calls[3]!.resolve(record("two.png"))
  await expect.poll(() => state.draft?.every(({ status }) => status === "ready")).toBe(true)
  expect(state.draft?.[0]?.record).toBe(first)
  queue.dispose()
})

test.each(["transport", "response"] as const)("upload stops waiting when %s ignores abort", async (stage) => {
  vi.useFakeTimers()
  let pending: PendingAttachment | undefined
  let requestSignal: AbortSignal | undefined
  const api = createMobileApi({ mode: "local", origin: "http://localhost:4121" }, async (_url, { signal }) => {
    requestSignal = signal
    if (stage === "transport") return new Promise(() => {})
    return { ok: true, status: 201, body: null, json: () => new Promise(() => {}) }
  })
  const queue = createAttachmentUploads(api, (drafts) => {
    pending = drafts.draft?.[0]
  })
  try {
    queue.add("draft", [photo("stalled.png")])
    await vi.advanceTimersByTimeAsync(69_999)
    expect(pending?.status).toBe("uploading")
    await vi.advanceTimersByTimeAsync(1)
    expect(requestSignal?.aborted).toBe(true)
    expect(pending).toMatchObject({ status: "failed", uploadFailure: "unconfirmed" })
  } finally {
    queue.dispose()
    vi.useRealTimers()
  }
})

test.each([
  { status: 413, code: "storage_quota_exceeded", failure: "quota", retry: true },
  { status: 413, code: "attachment_too_large", failure: "too_large", retry: false },
  { status: 415, code: "attachment_unsupported", failure: "unsupported", retry: false },
  { status: 422, code: "attachment_invalid", failure: "unreadable", retry: false },
  { status: 429, code: "upload_busy", failure: "busy", retry: true },
  { status: 401, code: undefined, failure: "sign_in", retry: true },
  { status: 503, code: undefined, failure: "unavailable", retry: true },
])("attachment HTTP $status $code maps to a safe $failure state", async ({ status, code, failure, retry }) => {
  let calls = 0
  let pending: PendingAttachment | undefined
  const api = createMobileApi({ mode: "local", origin: "http://localhost:4121" }, async () => {
    calls++
    return code
      ? Response.json({ error: { code, message: "untrusted server details" } }, { status })
      : new Response("<html>Proxy</html>", { status })
  })
  const queue = createAttachmentUploads(api, (drafts) => {
    pending = drafts.draft?.[0]
  })
  try {
    queue.add("draft", [photo("test.png")])
    await expect.poll(() => pending?.uploadFailure).toBe(failure)
    expect(JSON.stringify(pending)).not.toContain("untrusted server details")
    queue.retry(pending!.key)
    expect(calls).toBe(retry ? 2 : 1)
  } finally {
    queue.dispose()
  }
})

test("removal and server disposal abort transfers, release local files, and ignore late upload completion", async () => {
  let state: Readonly<Record<string, ReadonlyArray<PendingAttachment>>> = {}
  let releaseCount = 0
  const requests: Array<{ signal: AbortSignal; resolve: (record: AttachmentRecord) => void }> = []
  const deleted: string[] = []
  const queue = createAttachmentUploads(
    {
      uploadAttachment: (_file, _name, signal) => new Promise((resolve) => requests.push({ signal, resolve })),
      deleteAttachment: async (id) => {
        deleted.push(id)
      },
    },
    (next) => {
      state = next
    },
  )
  queue.add("draft", [photo("one.png", () => releaseCount++), photo("two.png", () => releaseCount++)])
  queue.remove(state.draft![0]!.key)
  expect(requests[0]?.signal.aborted).toBe(true)
  const first = record("one.png")
  requests[0]!.resolve(first)
  await expect.poll(() => releaseCount).toBe(1)
  expect(deleted).toEqual([first.id])
  expect(state.draft).toHaveLength(1)
  queue.dispose()
  expect(requests[1]?.signal.aborted).toBe(true)
  const previous = state
  const second = record("two.png")
  requests[1]!.resolve(second)
  await expect.poll(() => releaseCount).toBe(2)
  expect(state).toBe(previous)
  expect(deleted).toEqual([first.id, second.id])
})

test("consuming a claimed image releases its local file without deleting durable history", async () => {
  let state: Readonly<Record<string, ReadonlyArray<PendingAttachment>>> = {}
  let released = false
  let deletes = 0
  const queue = createAttachmentUploads(
    {
      uploadAttachment: async () => record("photo.png"),
      deleteAttachment: async () => {
        deletes++
      },
    },
    (next) => {
      state = next
    },
  )
  queue.add("draft", [
    photo("photo.png", () => {
      released = true
    }),
  ])
  await expect.poll(() => state.draft?.[0]?.status).toBe("ready")
  queue.move("draft", "conversation")
  expect(state.draft).toBeUndefined()
  queue.remove(state.conversation![0]!.key, true)
  expect(released).toBe(true)
  expect(deletes).toBe(0)
  queue.dispose()
})

test("server policy, image modalities, failed transfers, and expired media block image admission", () => {
  const image = photo("photo.png")
  expect(() => validateAttachments(undefined, 0, [image])).toThrow("unavailable")
  expect(() => validateAttachments(defaultAttachmentPolicy, 16, [image])).toThrow("Too many")
  expect(() => validateAttachments({ ...defaultAttachmentPolicy, maxImageBytes: 2 }, 0, [image])).toThrow("size limit")
  expect(() => validateAttachments(defaultAttachmentPolicy, 0, [{ ...image, mediaType: "image/heic" }])).toThrow("type")
  expect(attachmentsReadyToSend([], undefined)).toBe(true)
  const model = {
    selection: { provider: "anthropic", model: "fixture" },
    label: "Fixture",
    providerLabel: "Anthropic",
    metadata: {
      id: "fixture",
      name: "Fixture",
      inputModalities: ["text", "image"] as const,
      outputModalities: ["text"] as const,
      reasoning: false,
      toolCalling: true,
      attachment: true,
    },
  }
  const pending: PendingAttachment = { key: "photo", asset: image, status: "ready", record: record("photo.png") }
  expect(attachmentsReadyToSend([pending], model)).toBe(true)
  expect(attachmentsReadyToSend([pending], { ...model, metadata: undefined })).toBe(false)
  expect(attachmentsReadyToSend([{ ...pending, status: "failed" }], model)).toBe(false)
  expect(
    attachmentsReadyToSend([{ ...pending, record: { ...pending.record!, expiresAt: "2000-01-01T00:00:00Z" } }], model),
  ).toBe(false)
})
