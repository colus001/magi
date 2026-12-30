import { defaultAttachmentPolicy, type AttachmentPolicy } from "@magi/chat/contracts"

export class AttachmentUploadError extends Error {
  constructor(
    readonly status: 400 | 413,
    message: string,
    readonly code = status === 413 ? "attachment_too_large" : "invalid_request",
  ) {
    super(message)
  }
}

export const readAttachmentUpload = async (
  request: Request,
  policy: AttachmentPolicy = defaultAttachmentPolicy,
): Promise<File> => {
  const maxFileBytes = Math.max(policy.maxDocumentBytes, policy.maxImageBytes, policy.maxVideoBytes)
  // Allow multipart headers and fields without allowing an unbounded multipart envelope.
  const maxBodyBytes = maxFileBytes + 1024 * 1024
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)])
  const reader = request.body?.getReader()
  const cancel = () => {
    // A source's cancellation promise must not delay rejection of a hostile upload.
    void reader?.cancel().catch(() => {})
  }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    const declared = request.headers.get("content-length")
    if (declared !== null) {
      if (!/^\d+$/.test(declared)) throw new AttachmentUploadError(400, "Invalid Content-Length")
      if (Number(declared) > maxBodyBytes)
        throw new AttachmentUploadError(413, `Multipart body exceeds the ${maxBodyBytes / (1024 * 1024)} MiB limit`)
    }
    if (!reader || signal.aborted) throw new AttachmentUploadError(400, "Upload was interrupted", "upload_interrupted")
    const contentType = request.headers.get("content-type") ?? ""
    if (!/^multipart\/form-data\s*(?:;|$)/i.test(contentType))
      throw new AttachmentUploadError(400, "Expected a multipart file")

    // Coalesce chunks so even one-byte chunks have bounded allocation overhead.
    // Only pass the fully bounded body to the native multipart parser.
    let bytes = new Uint8Array(64 * 1024)
    let size = 0
    while (true) {
      const chunk = await reader.read()
      if (signal.aborted) throw new AttachmentUploadError(400, "Upload was interrupted", "upload_interrupted")
      if (chunk.done) break
      const nextSize = size + chunk.value.byteLength
      if (nextSize > maxBodyBytes)
        throw new AttachmentUploadError(413, `Multipart body exceeds the ${maxBodyBytes / (1024 * 1024)} MiB limit`)
      if (nextSize > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(maxBodyBytes, Math.max(nextSize, bytes.byteLength * 2)))
        grown.set(bytes.subarray(0, size))
        bytes = grown
      }
      bytes.set(chunk.value, size)
      size = nextSize
    }
    if (declared !== null && Number(declared) !== size)
      throw new AttachmentUploadError(400, "Content-Length does not match the upload body")
    const form = await new Response(bytes.subarray(0, size), {
      headers: { "content-type": contentType },
    }).formData()
    if (signal.aborted) throw new AttachmentUploadError(400, "Upload was interrupted", "upload_interrupted")
    for (const value of form.values()) {
      if (value instanceof File && value.size > maxFileBytes)
        throw new AttachmentUploadError(413, `Attachment exceeds the ${maxFileBytes / (1024 * 1024)} MiB limit`)
    }
    const file = form.get("file")
    if (!(file instanceof File)) throw new AttachmentUploadError(400, "Expected a multipart file")
    return file
  } catch (error) {
    cancel()
    if (error instanceof AttachmentUploadError) throw error
    if (signal.aborted) throw new AttachmentUploadError(400, "Upload was interrupted", "upload_interrupted")
    throw new AttachmentUploadError(400, "Malformed multipart upload")
  } finally {
    signal.removeEventListener("abort", cancel)
    reader?.releaseLock()
  }
}
