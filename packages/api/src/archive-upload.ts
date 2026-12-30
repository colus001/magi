import { MAX_ARCHIVE_BYTES, ArchiveError } from "@magi/storage"

export const readArchiveUpload = async (request: Request) => {
  const reader = request.body?.getReader()
  if (!reader) throw new ArchiveError("Missing archive body")
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(120_000)])
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    const length = request.headers.get("content-length")
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_ARCHIVE_BYTES))
      throw new ArchiveError("Archive exceeds the 64 MiB limit")
    let bytes = new Uint8Array(64 * 1024)
    let size = 0
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) break
      const next = size + chunk.value.length
      if (next > MAX_ARCHIVE_BYTES) throw new ArchiveError("Archive exceeds the 64 MiB limit")
      if (next > bytes.length) {
        const grown = new Uint8Array(Math.min(MAX_ARCHIVE_BYTES, Math.max(bytes.length * 2, next)))
        grown.set(bytes.subarray(0, size))
        bytes = grown
      }
      bytes.set(chunk.value, size)
      size = next
    }
    if (length !== null && Number(length) !== size) throw new ArchiveError("Incomplete archive body")
    return bytes.subarray(0, size)
  } finally {
    signal.removeEventListener("abort", cancel)
    cancel()
    reader.releaseLock()
  }
}
