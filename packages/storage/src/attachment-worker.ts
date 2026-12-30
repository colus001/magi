import { parentPort, workerData } from "node:worker_threads"
import { fileTypeFromBuffer } from "file-type"
import sharp from "sharp"
import { getDocumentProxy } from "unpdf"
import { attachmentByteLimit, defaultAttachmentPolicy } from "@magi/chat/contracts"

const maxTextBytes = 8 * 1024 * 1024
const extract = async () => {
  const { bytes, name, maxVideoBytes } = workerData as { bytes: Uint8Array; name: string; maxVideoBytes: number }
  const detected = await fileTypeFromBuffer(bytes)
  if (
    bytes.byteLength >
    attachmentByteLimit({ ...defaultAttachmentPolicy, maxVideoBytes }, detected?.mime ?? "text/plain")
  )
    throw new Error("attachment_too_large")
  const chunks: Array<{ text: string; page?: number }> = []
  let totalBytes = 0
  const append = (text: string, page?: number) => {
    const buffer = Buffer.from(text)
    totalBytes += buffer.length
    if (totalBytes > maxTextBytes) throw new Error("text_too_large")
    let start = 0
    while (start < buffer.length) {
      let end = Math.min(start + 16 * 1024, buffer.length)
      while (end < buffer.length && (buffer[end]! & 0xc0) === 0x80) end--
      const value = buffer.subarray(start, end).toString("utf8")
      if (value.trim()) chunks.push({ text: value, ...(page ? { page } : {}) })
      start = end
    }
  }
  if (detected?.mime === "application/pdf") {
    const pdf = await getDocumentProxy(bytes, { maxImageSize: 40_000_000 })
    try {
      if (pdf.numPages > 1000) throw new Error("pdf_too_many_pages")
      for (let index = 1; index <= pdf.numPages; index++) {
        const page = await pdf.getPage(index)
        try {
          const content = await page.getTextContent()
          append(content.items.map((item) => ("str" in item ? item.str : "")).join(" "), index)
        } finally {
          page.cleanup()
        }
      }
      if (!chunks.length) throw new Error("pdf_scanned")
      return { mediaType: "application/pdf", pageCount: pdf.numPages, chunks }
    } finally {
      await pdf.cleanup()
    }
  }
  if (detected && ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(detected.mime)) {
    const { width, height } = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata()
    if (!width || !height || width * height > 40_000_000) throw new Error("image_invalid")
    return { mediaType: detected.mime, width, height, chunks }
  }
  if (detected && ["video/mp4", "video/webm", "video/quicktime"].includes(detected.mime))
    return { mediaType: detected.mime, chunks }
  if (detected || !/\.(txt|md|markdown|mdown)$/i.test(name)) throw new Error("attachment_unsupported")
  append(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  return { mediaType: /\.txt$/i.test(name) ? "text/plain" : "text/markdown", chunks }
}
void extract().then(
  (result) => parentPort?.postMessage({ result }),
  (error: unknown) => parentPort?.postMessage({ error: error instanceof Error ? error.message : "attachment_invalid" }),
)
