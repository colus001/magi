import { Worker } from "node:worker_threads"
import { attachmentByteLimit, defaultAttachmentPolicy, type AttachmentRecord } from "@magi/chat/contracts"
import { AttachmentError } from "./store.js"

export interface ExtractedAttachment {
  readonly mediaType: AttachmentRecord["mediaType"]
  readonly width?: number
  readonly height?: number
  readonly pageCount?: number
  readonly chunks: ReadonlyArray<{ readonly text: string; readonly page?: number }>
}
const messages: Record<string, string> = {
  text_too_large: "Extracted attachment text exceeds the 8 MiB UTF-8 limit",
  pdf_scanned: "Scanned PDFs are not supported",
  pdf_too_many_pages: "PDF exceeds the 1,000 page limit",
  attachment_unsupported: "Only PDF, PNG, JPEG, GIF, WebP, MP4, WebM, MOV, UTF-8 text, and Markdown are supported",
  attachment_too_large: "Attachment exceeds this server's file size limit",
}

export const extractAttachment = (
  bytes: Uint8Array,
  name: string,
  signal?: AbortSignal,
  timeoutMs = 30_000,
  maxVideoBytes = defaultAttachmentPolicy.maxVideoBytes,
): Promise<ExtractedAttachment> => {
  if (signal?.aborted) return Promise.reject(new AttachmentError("upload_interrupted", "Upload was interrupted"))
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js"
  const worker = new Worker(new URL(`./attachment-worker.${extension}`, import.meta.url), {
    workerData: { bytes, name, maxVideoBytes },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  })
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (result?: ExtractedAttachment, error?: AttachmentError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      void worker.terminate().then(() => (error ? reject(error) : resolve(result!)))
    }
    const abort = () => finish(undefined, new AttachmentError("upload_interrupted", "Upload was interrupted"))
    const timer = setTimeout(
      () => finish(undefined, new AttachmentError("extraction_timeout", "Attachment extraction timed out")),
      timeoutMs,
    )
    signal?.addEventListener("abort", abort, { once: true })
    worker.on("message", (value: { result?: ExtractedAttachment; error?: string }) => {
      if (value.result) {
        const limit = attachmentByteLimit({ ...defaultAttachmentPolicy, maxVideoBytes }, value.result.mediaType)
        if (bytes.byteLength > limit) {
          finish(undefined, new AttachmentError("attachment_too_large", `Attachment exceeds the ${limit} byte limit`))
          return
        }
      }
      const code =
        value.error && messages[value.error]
          ? value.error
          : name.toLowerCase().endsWith(".pdf")
            ? "pdf_invalid"
            : "attachment_invalid"
      finish(
        value.result,
        value.error ? new AttachmentError(code, messages[code] ?? "Attachment could not be parsed safely") : undefined,
      )
    })
    worker.on("error", () =>
      finish(undefined, new AttachmentError("attachment_invalid", "Attachment could not be parsed safely")),
    )
    worker.on("exit", () => {
      if (!settled) finish(undefined, new AttachmentError("attachment_invalid", "Attachment extraction stopped"))
    })
  })
}
