import { createConversationApi, type JsonRequest } from "@magi/client/conversation-api"
import { readEventStream, type ConversationStreamEvent, type EventByteStream } from "@magi/client/stream"
import type {
  AttachmentID,
  AttachmentPolicy,
  AttachmentRecord,
  ConversationID,
  ConversationSnapshot,
  TopicID,
  TopicRecord,
} from "@magi/chat/contracts"
import { CloudSignInError, type CloudSession } from "./cloud-auth"

// Expo installs TextDecoder at runtime, but React Native's ambient types omit it.
declare const TextDecoder: new () => { decode(input: Uint8Array): string }

export interface MobileChatFetch {
  (
    url: string,
    init: {
      readonly method?: string
      readonly headers: Record<string, string>
      readonly body?: string | Uint8Array<ArrayBuffer> | FormData
      readonly credentials: "omit"
      readonly redirect: "error"
      readonly signal: AbortSignal
    },
  ): Promise<{
    readonly ok: boolean
    readonly status: number
    readonly body: EventByteStream | null
    readonly json: () => Promise<unknown>
  }>
}

export class MobileApiError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401
        ? "Authentication is required. Reconnect to the server."
        : status === 404
          ? "This conversation is no longer available on this server."
          : status === 409
            ? "The conversation changed. Reload it before trying again."
            : `The server request failed (${status}). Try again.`,
    )
    this.name = "MobileApiError"
  }
}

export type AttachmentUploadFailure =
  | "too_large"
  | "unsupported"
  | "unreadable"
  | "scanned_pdf"
  | "quota"
  | "busy"
  | "sign_in"
  | "request_invalid"
  | "interrupted"
  | "unavailable"
  | "unconfirmed"

export class MobileAttachmentUploadError extends Error {
  constructor(readonly failure: AttachmentUploadFailure) {
    super("Attachment upload did not complete.")
  }
}

export type MobileApiTarget =
  | { readonly mode: "local"; readonly origin: string }
  | { readonly mode: "cloud"; readonly origin: string; readonly session: Pick<CloudSession, "getAccessToken"> }

const readBoundedBytes = async (body: EventByteStream | null, signal: AbortSignal, limit: number, error: string) => {
  if (!body) throw new Error("Server response has no body")
  const reader = body.getReader()
  const abort = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener("abort", abort, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    signal.throwIfAborted()
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (!value) continue
      size += value.byteLength
      if (size > limit) throw new Error(error)
      chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  } finally {
    signal.removeEventListener("abort", abort)
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

const attachmentUploadFailure = async (
  response: Awaited<ReturnType<MobileChatFetch>>,
  signal: AbortSignal,
): Promise<AttachmentUploadFailure> => {
  let code: unknown
  try {
    const bytes = await readBoundedBytes(response.body, signal, 8192, "Attachment error response is too large")
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
    if (value && typeof value === "object" && "error" in value) {
      const error = value.error
      if (error && typeof error === "object" && "code" in error) code = error.code
    }
  } catch {
    signal.throwIfAborted()
    // An intermediary may return HTML or no body at all.
  }
  if (response.status === 401) return "sign_in"
  switch (code) {
    case "attachment_too_large":
    case "text_too_large":
    case "pdf_too_many_pages":
      return "too_large"
    case "storage_quota_exceeded":
      return "quota"
    case "attachment_unsupported":
      return "unsupported"
    case "attachment_invalid":
    case "pdf_invalid":
      return "unreadable"
    case "pdf_scanned":
      return "scanned_pdf"
    case "upload_busy":
    case "attachment_in_use":
      return "busy"
    case "invalid_request":
      return "request_invalid"
    case "upload_interrupted":
      return "interrupted"
    case "extraction_timeout":
    case "attachments_unavailable":
    case "attachment_write_failed":
    case "store_closing":
      return "unavailable"
  }
  if (response.status === 413) return "too_large"
  if (response.status === 415) return "unsupported"
  if (response.status === 422) return "unreadable"
  if (response.status === 429) return "busy"
  if (response.status >= 500) return "unavailable"
  return "request_invalid"
}

export const createMobileApi = (server: MobileApiTarget, fetch: MobileChatFetch) => {
  const requestRaw = async (
    path: string,
    signal: AbortSignal,
    init: { method?: string; body?: string | Uint8Array<ArrayBuffer> | FormData; accept?: string } = {},
  ) => {
    const token = server.mode === "cloud" ? await server.session.getAccessToken() : undefined
    signal.throwIfAborted()
    if (server.mode === "cloud" && !token) throw new CloudSignInError("reconnect_required")
    return await fetch(new URL(path, server.origin).href, {
      method: init.method,
      body: init.body,
      signal,
      credentials: "omit",
      redirect: "error",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        accept: init.accept ?? "application/json",
        ...(init.body && !(init.body instanceof FormData)
          ? { "content-type": typeof init.body === "string" ? "application/json" : "application/octet-stream" }
          : {}),
      },
    })
  }
  const request = async (...args: Parameters<typeof requestRaw>) => {
    const response = await requestRaw(...args)
    if (!response.ok) throw new MobileApiError(response.status)
    return response
  }
  const requestJson: JsonRequest = async <Result>(
    path: string,
    init: { method?: string; body?: string; signal?: AbortSignal } = {},
  ) => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    init.signal?.addEventListener("abort", abort, { once: true })
    if (init.signal?.aborted) controller.abort()
    const timer = setTimeout(abort, 15_000)
    try {
      const response = await request(path, controller.signal, init)
      if (response.status === 204) return undefined as Result
      return (await response.json()) as Result
    } finally {
      clearTimeout(timer)
      init.signal?.removeEventListener("abort", abort)
    }
  }
  return {
    ...createConversationApi(requestJson),
    getAttachmentPolicy: () => requestJson<AttachmentPolicy>("/api/attachments/policy"),
    uploadAttachment: async (file: Blob, name: string, signal: AbortSignal) => {
      signal.throwIfAborted()
      const body = new FormData()
      // Expo patches the standard filename overload; React Native's ambient type omits it.
      const append = body.append as (name: string, value: Blob, filename?: string) => void
      append.call(body, "file", file, name)

      const controller = new AbortController()
      const abort = () => controller.abort(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
      const timer = setTimeout(() => controller.abort(new MobileAttachmentUploadError("unconfirmed")), 70_000)
      // Expo prepares multipart bytes before listening for abort. Do not wait for that work to settle.
      const interrupted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })
      })
      const upload = async () => {
        const response = await requestRaw("/api/attachments", controller.signal, { method: "POST", body })
        if (!response.ok)
          throw new MobileAttachmentUploadError(await attachmentUploadFailure(response, controller.signal))
        return (await response.json()) as AttachmentRecord
      }
      try {
        return await Promise.race([upload(), interrupted])
      } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", abort)
      }
    },
    deleteAttachment: (id: AttachmentID) =>
      requestJson<void>(`/api/attachments/${encodeURIComponent(id)}`, { method: "DELETE" }),
    getAttachmentImage: async (id: AttachmentID, signal: AbortSignal) => {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(70_000)])
      const response = await request(`/api/attachments/${encodeURIComponent(id)}`, bounded, { accept: "image/*" })
      return await readBoundedBytes(response.body, bounded, 20 * 1024 * 1024, "Image exceeds the 20 MiB limit")
    },
    getAttachment: async (id: AttachmentID, limit: number, signal: AbortSignal) => {
      if (!Number.isSafeInteger(limit) || limit <= 0) throw new TypeError("Invalid attachment byte limit")
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(70_000)])
      const response = await request(`/api/attachments/${encodeURIComponent(id)}`, bounded, {
        accept: "application/octet-stream",
      })
      return await readBoundedBytes(
        response.body,
        bounded,
        Math.min(limit, 64 * 1024 * 1024),
        "Attachment exceeds the preview size limit",
      )
    },
    createProviderManagement: () => requestJson<unknown>("/api/provider-management", { method: "POST" }),
    restoreArchive: async (bytes: Uint8Array<ArrayBuffer>, topic: boolean) => {
      if (bytes.byteLength > 64 * 1024 * 1024) throw new Error("Archive exceeds the 64 MiB limit")
      const response = await request(
        topic ? "/api/topics/restore" : "/api/conversations/restore",
        AbortSignal.timeout(120_000),
        { method: "POST", body: bytes },
      )
      return (await response.json()) as
        | ConversationSnapshot
        | { readonly topic: TopicRecord; readonly conversations: ReadonlyArray<ConversationSnapshot> }
    },
    exportArchive: async (
      target:
        | { readonly conversationId: ConversationID; readonly format: "archive" | "json" | "markdown" }
        | { readonly topicId: TopicID },
    ) => {
      const path =
        "topicId" in target
          ? `/api/topics/${encodeURIComponent(target.topicId)}/export`
          : `/api/conversations/${encodeURIComponent(target.conversationId)}/export?format=${target.format}`
      const signal = AbortSignal.timeout(120_000)
      const response = await request(path, signal, { accept: "application/octet-stream" })
      return await readBoundedBytes(response.body, signal, 64 * 1024 * 1024, "Archive exceeds the 64 MiB limit")
    },
    streamConversation: async (
      id: ConversationID,
      cursor: number | undefined,
      signal: AbortSignal,
      onOpen: () => void,
      onEvent: (event: ConversationStreamEvent) => void,
    ) => {
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal.addEventListener("abort", abort, { once: true })
      if (signal.aborted) controller.abort()
      let watchdog = setTimeout(abort, 45_000)
      try {
        const response = await request(
          `/api/conversations/${id}/events?history=recent${cursor === undefined ? "" : `&cursor=${cursor}`}`,
          controller.signal,
          { accept: "text/event-stream" },
        )
        if (!response.body) throw new TypeError("Conversation stream response has no body")
        onOpen()
        await readEventStream(
          response.body,
          (event) => {
            clearTimeout(watchdog)
            watchdog = setTimeout(abort, 45_000)
            onEvent(event)
          },
          controller.signal,
        )
      } finally {
        clearTimeout(watchdog)
        signal.removeEventListener("abort", abort)
      }
    },
  }
}

export type MobileApi = ReturnType<typeof createMobileApi>
