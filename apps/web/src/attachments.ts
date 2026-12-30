import {
  attachmentByteLimit,
  attachmentMediaTypes,
  defaultAttachmentPolicy,
  modelSupportsAttachment,
  type AttachmentID,
  type AttachmentPolicy,
  type AttachmentRecord,
  type ModelSelection,
  type ProviderCatalogModel,
} from "@magi/chat/contracts"

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
export const MAX_ATTACHMENTS = 16
export const ACCEPTED_ATTACHMENT_TYPES = attachmentMediaTypes

export interface AttachmentSelectionOptions {
  readonly policy?: AttachmentPolicy
  readonly selection?: ModelSelection
  readonly model?: ProviderCatalogModel
}

const extensionTypes: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
}

export const selectedFileMediaType = (file: Pick<File, "type" | "name">): string =>
  file.type && file.type !== "application/octet-stream"
    ? file.type
    : (extensionTypes[file.name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "")

export const acceptedAttachmentTypes = (options: AttachmentSelectionOptions): ReadonlyArray<string> =>
  attachmentMediaTypes.filter(
    (type) => options.selection && modelSupportsAttachment(options.selection, options.model, type),
  )

export const attachmentSelectionError = (
  file: Pick<File, "type" | "size" | "name">,
  options: AttachmentSelectionOptions = {},
): string | undefined => {
  const mediaType = selectedFileMediaType(file)
  if (!attachmentMediaTypes.includes(mediaType as (typeof attachmentMediaTypes)[number]))
    return "This file type is not supported."
  if (options.selection && !modelSupportsAttachment(options.selection, options.model, mediaType))
    return mediaType.startsWith("video/")
      ? "Select a video-capable Gemini model to attach this video."
      : "The selected model cannot read this attachment."
  const limit = attachmentByteLimit(options.policy ?? defaultAttachmentPolicy, mediaType)
  if (file.size > limit)
    return mediaType.startsWith("video/")
      ? `Videos must be ${(limit / 1_000_000).toLocaleString()} MB or smaller on this server.`
      : `Files must be ${limit / (1024 * 1024)} MiB or smaller.`
}

export const clipboardImages = (clipboard: Pick<DataTransfer, "items" | "files">): ReadonlyArray<File> => {
  const items = Array.from(clipboard.items ?? []).flatMap((item) => {
    if (item.kind !== "file" || !item.type.startsWith("image/")) return []
    const file = item.getAsFile()
    return file ? [file] : []
  })
  return (
    items.length ? items : Array.from(clipboard.files ?? []).filter((file) => file.type.startsWith("image/"))
  ).map((file, index) =>
    file.name
      ? file
      : new File([file], `pasted-image-${index + 1}.${file.type.split("/")[1] ?? "png"}`, { type: file.type }),
  )
}

export type AttachmentValidation = { readonly file: File; readonly error?: string }

export const validateAttachmentFiles = (
  files: ReadonlyArray<File>,
  existingCount = 0,
  options: AttachmentSelectionOptions = {},
): ReadonlyArray<AttachmentValidation> => {
  const available = Math.max(0, (options.policy ?? defaultAttachmentPolicy).maxFiles - existingCount)
  return files.slice(0, available).map((file) => {
    const error = attachmentSelectionError(file, options)
    return error ? { file, error } : { file }
  })
}

export const attachmentUrl = (id: AttachmentID): string => `/api/attachments/${encodeURIComponent(id)}`

export const formatAttachmentSize = (size: number): string => {
  if (size < 1_000_000) return `${Math.max(1, Math.round(size / 1_000))} KB`
  return `${(size / 1_000_000).toFixed(size >= 10_000_000 ? 0 : 1)} MB`
}

export const formatMediaRetention = (seconds: number): string =>
  seconds >= 3600
    ? `${Number((seconds / 3600).toFixed(1))} h`
    : seconds >= 60
      ? `${Math.ceil(seconds / 60)} min`
      : `${seconds} s`

export const attachmentProgressLabel = (input: {
  readonly status: "queued" | "uploading" | "processing" | "ready" | "failed"
  readonly loaded?: number
  readonly total?: number
  readonly file: Pick<File, "type" | "size">
  readonly record?: Pick<AttachmentRecord, "mediaType" | "expiresAt">
  readonly error?: string
  readonly restored?: boolean
}): string => {
  if (input.restored && ["queued", "uploading", "processing"].includes(input.status))
    return "Restoring saved attachment..."
  if (input.status === "uploading")
    return input.total
      ? `Uploading · ${Math.min(100, Math.round(((input.loaded ?? 0) / input.total) * 100))}%`
      : "Uploading..."
  if (input.status === "processing") return "Uploaded · Processing attachment…"
  if (input.status === "failed") return `Failed: ${input.error ?? "Upload failed"}`
  if (input.status === "ready")
    return `${input.record?.mediaType ?? input.file.type} · ${formatAttachmentSize(input.file.size)} · ${input.record?.expiresAt ? "Temporary" : "Ready"}`
  return `${input.file.type || "File"} · ${formatAttachmentSize(input.file.size)} · Queued${input.file.type.startsWith("image/") || input.file.type.startsWith("video/") ? " · Temporary" : ""}`
}
