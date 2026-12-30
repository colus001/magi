import { describe, expect, test } from "vitest"
import { createEntityId, type AttachmentRecord } from "@magi/chat/contracts"
import { createAttachmentUploads, type PendingAttachment } from "./attachment-uploads"
import type { AttachmentUploadOptions } from "./api"

const file = (name: string) => new File([name], name, { type: "image/png" })
const record = (input: File): AttachmentRecord => ({
  id: createEntityId(),
  name: input.name,
  mediaType: "image/png",
  size: input.size,
  sha256: input.name,
  status: "ready",
  createdAt: new Date().toISOString(),
})
const setup = () => {
  let state: Record<string, ReadonlyArray<PendingAttachment>> = {}
  const requests: Array<{
    file: File
    options: AttachmentUploadOptions
    resolve: (record: AttachmentRecord) => void
    reject: (error: unknown) => void
  }> = []
  const removed: AttachmentRecord[] = []
  const uploads = createAttachmentUploads({
    upload: (file, options) => new Promise((resolve, reject) => requests.push({ file, options, resolve, reject })),
    remove: async (record) => {
      removed.push(record)
    },
    changed: (next) => {
      state = next
    },
  })
  return { uploads, requests, removed, state: () => state }
}

describe("background attachment queue", () => {
  test("restores existing attachments without upload and removes them from the draft without deleting saved files", async () => {
    const queue = setup()
    const saved = file("saved.png")
    const metadata = record(saved)
    const key = queue.uploads.restore("conversation", new File([], saved.name, { type: saved.type }), async () => ({
      file: saved,
      record: metadata,
    }))
    expect(await queue.uploads.wait([key], new AbortController().signal)).toEqual([metadata])
    expect(queue.state().conversation?.[0]?.file.size).toBe(saved.size)
    queue.uploads.remove(key)
    expect(queue.requests).toEqual([])
    expect(queue.removed).toEqual([])
    expect(queue.state()).toEqual({})
    queue.uploads.dispose()
  })
  test("retains failed restores for explicit retry and never uploads expired saved media", async () => {
    const queue = setup()
    const saved = file("saved.png")
    const metadata = record(saved)
    let failed = true
    const key = queue.uploads.restore("conversation", saved, async () => {
      if (failed) throw new TypeError("Network interrupted")
      return { file: saved, record: metadata }
    })
    await expect(queue.uploads.wait([key], new AbortController().signal)).rejects.toThrow("Network interrupted")
    failed = false
    queue.uploads.retry(key)
    expect(await queue.uploads.wait([key], new AbortController().signal)).toEqual([metadata])
    const expired = { ...metadata, expiresAt: "2000-01-01T00:00:00Z" }
    const expiredKey = queue.uploads.restore("conversation", saved, async () => ({ file: saved, record: expired }))
    await expect.poll(() => queue.state().conversation?.find(({ key }) => key === expiredKey)?.status).toBe("ready")
    await expect(queue.uploads.wait([expiredKey], new AbortController().signal)).rejects.toThrow("expired")
    expect(queue.requests).toEqual([])
    queue.uploads.clear("conversation")
    expect(queue.removed).toEqual([])
    queue.uploads.dispose()
  })
  test("starts on selection, limits active transfers to two, and sends only after all are ready", async () => {
    const queue = setup()
    const keys = queue.uploads.add("new", [file("a.png"), file("b.png"), file("c.png")])
    expect(queue.requests).toHaveLength(2)
    let sent = false
    const sending = queue.uploads.wait(keys, new AbortController().signal).then((records) => {
      sent = true
      return records
    })
    queue.requests[0]!.options.onProgress?.(20, 100)
    expect(queue.state().new?.[0]).toMatchObject({ status: "uploading", loaded: 20, total: 100 })
    queue.requests[0]!.options.onProcessing?.()
    expect(queue.state().new?.[0]?.status).toBe("processing")
    queue.requests[0]!.resolve(record(queue.requests[0]!.file))
    await expect.poll(() => queue.requests.length).toBe(3)
    expect(sent).toBe(false)
    queue.requests[1]!.resolve(record(queue.requests[1]!.file))
    queue.requests[2]!.resolve(record(queue.requests[2]!.file))
    expect(await sending).toHaveLength(3)
    queue.uploads.dispose()
  })
  test("cancels pending send while uploads continue, then reuses the completed upload", async () => {
    const queue = setup()
    const keys = queue.uploads.add("new", [file("a.png")])
    const controller = new AbortController()
    const sending = queue.uploads.wait(keys, controller.signal)
    const rejected = expect(sending).rejects.toMatchObject({ name: "AbortError" })
    controller.abort()
    await rejected
    expect(queue.requests[0]!.options.signal?.aborted).toBe(false)
    const ready = record(queue.requests[0]!.file)
    queue.requests[0]!.resolve(ready)
    expect(await queue.uploads.wait(keys, new AbortController().signal)).toEqual([ready])
    expect(queue.requests).toHaveLength(1)
    queue.uploads.move("new", "conversation")
    queue.uploads.consume(keys, new Set([ready.id]))
    expect(queue.removed).toEqual([])
    expect(queue.state()).toEqual({})
    queue.uploads.dispose()
  })
  test("does not automatically retry failed uploads and retains successful siblings", async () => {
    const queue = setup()
    const keys = queue.uploads.add("new", [file("a.png"), file("b.png")])
    const sending = queue.uploads.wait(keys, new AbortController().signal)
    const failed = expect(sending).rejects.toThrow("Attachment upload failed")
    queue.requests[0]!.resolve(record(queue.requests[0]!.file))
    queue.requests[1]!.reject(new TypeError("Connection lost"))
    await failed
    await expect.poll(() => queue.state().new?.[1]?.status).toBe("failed")
    expect(queue.requests).toHaveLength(2)
    queue.uploads.retry(keys[1]!)
    expect(queue.requests).toHaveLength(3)
    queue.requests[2]!.resolve(record(queue.requests[2]!.file))
    expect(await queue.uploads.wait(keys, new AbortController().signal)).toHaveLength(2)
    queue.uploads.dispose()
  })
  test("removal aborts its transfer and disposal never forwards completion into another server", async () => {
    const queue = setup()
    const keys = queue.uploads.add("new", [file("a.png")])
    queue.uploads.remove(keys[0]!)
    expect(queue.requests[0]!.options.signal?.aborted).toBe(true)
    queue.requests[0]!.resolve(record(queue.requests[0]!.file))
    await expect.poll(() => queue.removed.length).toBe(1)
    queue.uploads.add("new", [file("b.png")])
    const count = queue.requests.length
    queue.uploads.dispose()
    expect(queue.requests[count - 1]!.options.signal?.aborted).toBe(true)
    queue.requests[count - 1]!.resolve(record(queue.requests[count - 1]!.file))
    await Promise.resolve()
    expect(queue.removed).toHaveLength(1)
  })
})
