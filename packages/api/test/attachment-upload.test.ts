import { mkdtempSync, rmSync } from "node:fs"
import { once } from "node:events"
import { createServer, request as httpRequest } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getRequestListener } from "@hono/node-server"
import { createApp, readAttachmentUpload } from "../src"
import { SqliteConversationStore } from "@magi/storage"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const mib = 1024 * 1024
let directory: string
let store: SqliteConversationStore
let url: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "magi-upload-limit-"))
  store = new SqliteConversationStore(join(directory, "magi.db"))
  url = `http://localhost/api/conversations/${store.createConversation({}).conversation.id}/attachments`
})

afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

const streamedRequest = (
  body: ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) =>
  new Request(url, {
    method: "POST",
    body,
    duplex: "half",
    headers: { "content-type": "multipart/form-data; boundary=test", ...headers },
    signal,
  } as RequestInit & { duplex: "half" })

test.each([String(26 * mib + 1), "999999999999999999999999999999999999999"])(
  "rejects declared oversized Content-Length %s before pulling any bytes",
  async (length) => {
    const pull = vi.fn()
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const request = streamedRequest(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
      "content-length": length,
    })
    const upload = vi.spyOn(store, "uploadAttachment")
    const response = await createApp(store, { attachments: store }).fetch(request)
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: { code: "attachment_too_large" } })
    expect(pull).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
    expect(request.body?.locked).toBe(false)
    expect(upload).not.toHaveBeenCalled()
  },
)

test.each([undefined, "1"])("bounds streamed bytes even with Content-Length %s", async (length) => {
  let pulls = 0
  const cancel = vi.fn()
  // An endless multipart body: no allocation or transmission of the claimed total is needed.
  const chunk = new Uint8Array(mib)
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls++
        controller.enqueue(chunk)
      },
      cancel,
    },
    { highWaterMark: 0 },
  )
  const request = streamedRequest(body, length ? { "content-length": length } : {})
  const upload = vi.spyOn(store, "uploadAttachment")
  const response = await createApp(store, { attachments: store }).fetch(request)
  expect(response.status).toBe(413)
  expect(pulls).toBe(27)
  expect(cancel).toHaveBeenCalledOnce()
  expect(request.body?.locked).toBe(false)
  expect(upload).not.toHaveBeenCalled()
})

test.each(["-1", "1.5", "invalid", "1, 2"])("rejects malformed Content-Length %s early", async (length) => {
  const pull = vi.fn()
  const cancel = vi.fn()
  const request = streamedRequest(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), {
    "content-length": length,
  })
  expect((await createApp(store, { attachments: store }).fetch(request)).status).toBe(400)
  expect(pull).not.toHaveBeenCalled()
  expect(cancel).toHaveBeenCalledOnce()
})

test("rejects a file one byte over 25 MiB before arrayBuffer or storage, despite fitting the body allowance", async () => {
  const form = new FormData()
  form.set("file", new File([new Uint8Array(25 * mib + 1)], "large.txt"))
  const arrayBuffer = vi.spyOn(File.prototype, "arrayBuffer")
  const upload = vi.spyOn(store, "uploadAttachment")
  try {
    const response = await createApp(store, { attachments: store }).request(url, { method: "POST", body: form })
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: { message: "Attachment exceeds the 25 MiB limit" } })
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  } finally {
    arrayBuffer.mockRestore()
  }
})

test("accepts a file exactly at 25 MiB with multipart overhead using the native parser", async () => {
  const form = new FormData()
  form.set("description", "Extra multipart field")
  form.set("file", new File([new Uint8Array(25 * mib)], "limit.bin"))
  const file = await readAttachmentUpload(new Request(url, { method: "POST", body: form }))
  expect(file.name).toBe("limit.bin")
  expect(file.size).toBe(25 * mib)
})

test.each([false, true])("preserves a normal multipart upload (declared length: %s)", async (declared) => {
  const bytes = new Uint8Array(mib).fill(97)
  const form = new FormData()
  form.set("description", "User supplied field")
  form.set("file", new File([bytes], "notes.txt", { type: "text/plain" }))
  const source = new Request(url, { method: "POST", body: form })
  const encoded = new Uint8Array(await source.arrayBuffer())
  let offset = 0
  const request = streamedRequest(
    new ReadableStream({
      pull(controller) {
        if (offset === encoded.byteLength) return controller.close()
        const end = Math.min(offset + 8192, encoded.byteLength)
        controller.enqueue(encoded.subarray(offset, end))
        offset = end
      },
    }),
    {
      "content-type": source.headers.get("content-type")!,
      ...(declared ? { "content-length": String(encoded.byteLength) } : {}),
    },
  )
  const app = createApp(store, { attachments: store })
  const response = await app.fetch(request)
  expect(response.status).toBe(201)
  const record = (await response.json()) as { id: string; name: string }
  expect(record.name).toBe("notes.txt")
  const download = await app.request(`/api/attachments/${record.id}`)
  expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true)
})

test("rejects a bounded body whose length differs from Content-Length", async () => {
  const form = new FormData()
  form.set("file", new File(["text"], "notes.txt"))
  const upload = vi.spyOn(store, "uploadAttachment")
  const response = await createApp(store, { attachments: store }).request(url, {
    method: "POST",
    headers: { "content-length": "1" },
    body: form,
  })
  expect(response.status).toBe(400)
  expect(upload).not.toHaveBeenCalled()
})

test("does not persist if the request is aborted while materializing the bounded file", async () => {
  const abort = new AbortController()
  const arrayBuffer = File.prototype.arrayBuffer
  const spy = vi.spyOn(File.prototype, "arrayBuffer").mockImplementation(function (this: File) {
    abort.abort()
    return arrayBuffer.call(this)
  })
  const upload = vi.spyOn(store, "uploadAttachment")
  try {
    const form = new FormData()
    form.set("file", new File(["text"], "notes.txt"))
    const response = await createApp(store, { attachments: store }).request(url, {
      method: "POST",
      body: form,
      signal: abort.signal,
    })
    expect(response.status).toBe(400)
    expect(upload).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
  }
})

test.each(["multipart/form-data", "multipart/form-data; boundary=test"])(
  "returns 400 for malformed multipart (%s), without persistence",
  async (contentType) => {
    const upload = vi.spyOn(store, "uploadAttachment")
    const response = await createApp(store, { attachments: store }).request(url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: '--test\r\nContent-Disposition: form-data; name="file"; filename="x.txt"\r\n\r\ntruncated',
    })
    expect(response.status).toBe(400)
    expect(upload).not.toHaveBeenCalled()
  },
)

test.each([true, false])("aborted upload (already aborted: %s) cancels and releases its reader", async (early) => {
  const abort = new AbortController()
  let started!: () => void
  const reading = new Promise<void>((resolve) => {
    started = resolve
  })
  const cancel = vi.fn(() => new Promise<void>(() => {}))
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        started()
        // Leave read() pending until the request is aborted.
      },
      cancel,
    },
    { highWaterMark: 0 },
  )
  if (early) abort.abort()
  const request = streamedRequest(body, {}, abort.signal)
  const upload = vi.spyOn(store, "uploadAttachment")
  const pending = createApp(store, { attachments: store }).fetch(request)
  if (!early) {
    await reading
    abort.abort()
  }
  expect((await pending).status).toBe(400)
  expect(cancel).toHaveBeenCalledOnce()
  expect(body.locked).toBe(false)
  expect(upload).not.toHaveBeenCalled()
})

test("stream failure is a safe 400 and releases its reader", async () => {
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error("private transport details"))
    },
  })
  const upload = vi.spyOn(store, "uploadAttachment")
  const response = await createApp(store, { attachments: store }).fetch(streamedRequest(body))
  expect(response.status).toBe(400)
  expect(await response.text()).not.toContain("private transport details")
  expect(body.locked).toBe(false)
  expect(upload).not.toHaveBeenCalled()
})

test.each(["declared", "chunked"])("Node HTTP adapter returns 413 for a %s oversized upload", async (mode) => {
  const app = createApp(store, { attachments: store })
  const server = createServer(getRequestListener(app.fetch))
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Expected TCP test listener")
  const upload = vi.spyOn(store, "uploadAttachment")
  try {
    const response = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const request = httpRequest(
        {
          hostname: "127.0.0.1",
          port: address.port,
          path: new URL(url).pathname,
          method: "POST",
          headers: {
            "content-type": "multipart/form-data; boundary=test",
            ...(mode === "declared" ? { "content-length": String(1024 * mib) } : { "transfer-encoding": "chunked" }),
          },
        },
        (incoming) => {
          let body = ""
          incoming.setEncoding("utf8")
          incoming.on("data", (chunk: string) => {
            body += chunk
          })
          incoming.on("error", reject)
          incoming.on("end", () => {
            resolve({ status: incoming.statusCode, body })
            request.destroy()
          })
        },
      )
      request.on("error", reject)
      if (mode === "declared")
        request.flushHeaders() // No body bytes are sent.
      else request.end(Buffer.alloc(27 * mib))
    })
    expect(response.status).toBe(413)
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: "attachment_too_large" } })
    expect(upload).not.toHaveBeenCalled()
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})
