import {
  attachmentExpired,
  attachmentByteLimit,
  attachmentMediaTypes,
  modelSupportsAttachment,
  type AttachmentPolicy,
  type AttachmentRecord,
} from "@magi/chat/contracts"
import type { ModelOption } from "@magi/client/model-options"
import { CloudSignInError } from "./cloud-auth"
import { MobileAttachmentUploadError, type AttachmentUploadFailure, type MobileApi } from "./mobile-api"

export interface SelectedAttachment {
  readonly uri: string
  readonly name: string
  readonly mediaType: string
  readonly file: Blob
  readonly release: () => void
}

export interface PendingAttachment {
  readonly key: string
  readonly asset: SelectedAttachment
  readonly status: "queued" | "uploading" | "ready" | "failed"
  readonly record?: AttachmentRecord
  readonly uploadFailure?: AttachmentUploadFailure
}

export const attachmentUploadMessages = {
  too_large: "The file exceeds this server's size limit.",
  unsupported: "This file type is not supported.",
  unreadable: "This file could not be read. Choose another file.",
  scanned_pdf: "Scanned PDFs are not supported.",
  quota: "Attachment storage is full. Free up space on this server.",
  busy: "The server is busy processing attachments. Try again shortly.",
  sign_in: "Sign in to the server again before retrying.",
  request_invalid: "The server could not accept this upload.",
  interrupted: "The upload was interrupted.",
  unavailable: "The server could not process this attachment. Try again.",
  unconfirmed: "Could not confirm the upload.",
} as const satisfies Record<AttachmentUploadFailure, string>

export const canRetryAttachmentUpload = (failure?: AttachmentUploadFailure) =>
  failure !== "too_large" && failure !== "unsupported" && failure !== "unreadable" && failure !== "scanned_pdf"

export class AttachmentError extends Error {}

export const selectedAttachmentMediaType = (name: string, type: string) => {
  const extensions: Readonly<Record<string, string>> = {
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    markdown: "text/markdown",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
  }
  const extension = name.split(".").at(-1)?.toLowerCase() ?? ""
  if (type === "text/plain" && (extension === "md" || extension === "markdown")) return "text/markdown"
  return type && type !== "application/octet-stream" ? type : (extensions[extension] ?? type)
}

export const attachmentsReadyToSend = (attachments: ReadonlyArray<PendingAttachment> = [], model?: ModelOption) =>
  !attachments.length ||
  Boolean(
    model &&
      attachments.every(
        ({ status, record }) =>
          status === "ready" &&
          record &&
          !attachmentExpired(record) &&
          modelSupportsAttachment(model.selection, model.metadata, record.mediaType),
      ),
  )

export const validateAttachments = (
  policy: AttachmentPolicy | undefined,
  count: number,
  attachments: ReadonlyArray<SelectedAttachment>,
) => {
  if (!policy) throw new AttachmentError("Attachments are unavailable. Reload and try again.")
  if (count + attachments.length > policy.maxFiles)
    throw new AttachmentError("Too many attachments. Remove a file and try again.")
  for (const { file, mediaType } of attachments) {
    if (!attachmentMediaTypes.some((type) => type === mediaType))
      throw new AttachmentError("This file type is not supported.")
    if (file.size > attachmentByteLimit(policy, mediaType))
      throw new AttachmentError("The file exceeds this server's size limit.")
  }
}

export const createAttachmentUploads = (
  api: Pick<MobileApi, "uploadAttachment" | "deleteAttachment">,
  changed: (drafts: Readonly<Record<string, ReadonlyArray<PendingAttachment>>>) => void,
) => {
  const jobs = new Map<string, { draft: string; value: PendingAttachment; controller?: AbortController }>()
  let next = 0
  let active = 0
  let closed = false
  const notify = () => {
    if (closed) return
    const drafts: Record<string, PendingAttachment[]> = {}
    for (const { draft, value } of jobs.values()) (drafts[draft] ??= []).push(value)
    changed(drafts)
  }
  const erase = (record: AttachmentRecord) => {
    void api.deleteAttachment(record.id).catch(() => undefined)
  }
  const pump = () => {
    if (closed) return
    for (const [key, job] of jobs) {
      if (active >= 2) break
      if (job.value.status !== "queued") continue
      const controller = new AbortController()
      job.controller = controller
      job.value = { ...job.value, status: "uploading" }
      active++
      void api
        .uploadAttachment(job.value.asset.file, job.value.asset.name, controller.signal)
        .then(
          (record) => {
            if (closed || jobs.get(key) !== job) {
              erase(record)
              return
            }
            job.value = { ...job.value, record, status: record.status === "ready" ? "ready" : "failed" }
          },
          (reason: unknown) => {
            if (!closed && jobs.get(key) === job)
              job.value = {
                ...job.value,
                status: "failed",
                uploadFailure:
                  reason instanceof MobileAttachmentUploadError
                    ? reason.failure
                    : reason instanceof CloudSignInError
                      ? "sign_in"
                      : "unconfirmed",
              }
          },
        )
        .finally(() => {
          active--
          job.controller = undefined
          if (closed || jobs.get(key) !== job) job.value.asset.release()
          notify()
          pump()
        })
    }
    notify()
  }
  const remove = (key: string, consumed = false) => {
    const job = jobs.get(key)
    if (!job) return
    jobs.delete(key)
    if (job.controller) job.controller.abort()
    else job.value.asset.release()
    if (!consumed && job.value.record) erase(job.value.record)
    notify()
    pump()
  }
  return {
    add: (draft: string, attachments: ReadonlyArray<SelectedAttachment>) => {
      if (closed) {
        attachments.forEach((asset) => asset.release())
        return
      }
      for (const asset of attachments) {
        const key = `attachment:${++next}`
        jobs.set(key, { draft, value: { key, asset, status: "queued" } })
      }
      pump()
    },
    remove,
    retry: (key: string) => {
      const job = jobs.get(key)
      if (!job || !(job.value.status === "failed" || (job.value.record && attachmentExpired(job.value.record)))) return
      if (!canRetryAttachmentUpload(job.value.uploadFailure)) return
      if (job.value.record) erase(job.value.record)
      job.value = { ...job.value, status: "queued", record: undefined, uploadFailure: undefined }
      pump()
    },
    move: (from: string, to: string) => {
      for (const job of jobs.values()) if (job.draft === from) job.draft = to
      notify()
    },
    clear: (draft: string) => {
      for (const [key, job] of jobs) if (job.draft === draft) remove(key)
    },
    dispose: () => {
      closed = true
      for (const job of jobs.values()) {
        if (job.controller) job.controller.abort()
        else job.value.asset.release()
      }
      jobs.clear()
    },
  }
}
