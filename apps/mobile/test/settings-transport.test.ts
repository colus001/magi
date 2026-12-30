import { expect, test } from "vitest"
import { createEntityId, type AttachmentID, type ConversationID } from "@magi/chat/contracts"
import { createMobileApi } from "../src/mobile-api"

test("cloud settings and binary archives keep bearer auth on the selected origin and omit cookies", async () => {
  const id = createEntityId<ConversationID>()
  const requests: string[] = []
  const bytes = new Uint8Array([0x1f, 0x8b, 1, 2])
  const api = createMobileApi(
    { mode: "cloud", origin: "https://selected.example", session: { getAccessToken: async () => "fixture-access" } },
    async (url, init) => {
      const parsed = new URL(url)
      expect(parsed.origin).toBe("https://selected.example")
      expect(parsed.href).not.toContain("fixture-access")
      expect(init.headers.authorization).toBe("Bearer fixture-access")
      expect(init.credentials).toBe("omit")
      expect(init.redirect).toBe("error")
      requests.push(parsed.pathname)
      if (parsed.pathname.endsWith("/export")) return new Response(bytes)
      if (parsed.pathname.endsWith("/restore")) {
        expect(init.headers["content-type"]).toBe("application/octet-stream")
        expect(init.body).toEqual(bytes)
        return Response.json({ restored: true }, { status: 201 })
      }
      expect(init.headers["content-type"]).toBe("application/json")
      return new Response(null, { status: 204 })
    },
  )
  await api.setProviderKey("anthropic", { type: "api", key: "fixture-key" })
  expect(await api.exportArchive({ conversationId: id, format: "archive" })).toEqual(bytes)
  await api.restoreArchive(bytes, false)
  expect(requests).toEqual(["/api/auth/anthropic", `/api/conversations/${id}/export`, "/api/conversations/restore"])
})

test("oversized export cancels its reader before allocating an archive and oversized restore is never sent", async () => {
  let cancelled = false
  let requests = 0
  const chunk = new Uint8Array(1024 * 1024)
  const api = createMobileApi({ mode: "local", origin: "http://127.0.0.1:4121" }, async () => {
    requests++
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(chunk)
        },
        cancel() {
          cancelled = true
        },
      }),
    )
  })
  await expect(
    api.exportArchive({ conversationId: createEntityId<ConversationID>(), format: "archive" }),
  ).rejects.toThrow("64 MiB")
  expect(cancelled).toBe(true)
  await expect(api.restoreArchive(new Uint8Array(64 * 1024 * 1024 + 1), false)).rejects.toThrow("64 MiB")
  expect(requests).toBe(1)
})

test("image previews bound bytes and cancel their reader on overflow or view disposal", async () => {
  let cancelled = 0
  let reading: (() => void) | undefined
  const controller = new AbortController()
  const api = createMobileApi({ mode: "local", origin: "http://127.0.0.1:4121" }, async (_url, init) => {
    expect(init.headers.accept).toBe("image/*")
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(stream) {
          if (reading) reading()
          else stream.enqueue(new Uint8Array(1024 * 1024))
        },
        cancel() {
          cancelled++
        },
      }),
    )
  })
  await expect(api.getAttachmentImage(createEntityId<AttachmentID>(), controller.signal)).rejects.toThrow("20 MiB")
  expect(cancelled).toBe(1)
  reading = () => controller.abort()
  await expect(api.getAttachmentImage(createEntityId<AttachmentID>(), controller.signal)).rejects.toThrow()
  expect(cancelled).toBe(2)
})

test("document preview downloads honor the owning server's byte limit and cancel oversized bodies", async () => {
  let cancelled = false
  const api = createMobileApi({ mode: "local", origin: "http://127.0.0.1:4121" }, async (_url, init) => {
    expect(init.headers.accept).toBe("application/octet-stream")
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(stream) {
          stream.enqueue(new Uint8Array(100))
        },
        cancel() {
          cancelled = true
        },
      }),
    )
  })
  await expect(api.getAttachment(createEntityId<AttachmentID>(), 150, new AbortController().signal)).rejects.toThrow(
    "size limit",
  )
  expect(cancelled).toBe(true)
})
