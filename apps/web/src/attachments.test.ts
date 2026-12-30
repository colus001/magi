import { describe, expect, test } from "vitest"
import { defaultAttachmentPolicy, type ProviderCatalogModel } from "@magi/chat/contracts"
import {
  acceptedAttachmentTypes,
  attachmentProgressLabel,
  clipboardImages,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  validateAttachmentFiles,
} from "./attachments"

const file = (type: string, size: number) => ({ type, size, name: "note.txt" }) as File

describe("attachment selection", () => {
  const vision: ProviderCatalogModel = {
    id: "vision",
    name: "Vision",
    inputModalities: ["text", "image", "video"],
    outputModalities: ["text"],
    reasoning: false,
    toolCalling: true,
    attachment: true,
  }

  test("accepts videos only when both the model and integration support them", () => {
    const video = new File(["video"], "clip.mp4", { type: "video/mp4" })
    const google = { selection: { provider: "google" as const, model: "vision" }, model: vision }
    expect(acceptedAttachmentTypes(google)).toContain("video/mp4")
    expect(validateAttachmentFiles([video], 0, google)).toEqual([{ file: video }])
    const other = { ...google, selection: { provider: "openai" as const, model: "vision" } }
    expect(acceptedAttachmentTypes(other)).not.toContain("video/mp4")
    expect(validateAttachmentFiles([video], 0, other)[0]?.error).toContain("video-capable Gemini")
    const text = { ...google, model: { ...vision, inputModalities: ["text" as const] } }
    expect(acceptedAttachmentTypes(text)).toEqual(["application/pdf", "text/plain", "text/markdown"])
    expect(validateAttachmentFiles([file("image/png", 10)], 0, text)[0]?.error).toContain("cannot read")
  })

  test("uses this server's video limit, including files without browser MIME metadata", () => {
    const options = { policy: { ...defaultAttachmentPolicy, maxVideoBytes: 100 } }
    const video = { name: "clip.MOV", type: "", size: 100 } as File
    expect(validateAttachmentFiles([video], 0, options)[0]?.error).toBeUndefined()
    expect(validateAttachmentFiles([{ ...video, size: 101 } as File], 0, options)[0]?.error).toContain("on this server")
    expect(validateAttachmentFiles([file("image/png", defaultAttachmentPolicy.maxImageBytes + 1)])[0]?.error).toContain(
      "20 MiB",
    )
  })

  test("collects multiple pasted images once and leaves text-only clipboard data alone", () => {
    const images = [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.jpg", { type: "image/jpeg" })]
    const items = images.map((image) => ({ kind: "file", type: image.type, getAsFile: () => image }))
    const clipboard = { items, files: images } as unknown as DataTransfer
    expect(clipboardImages(clipboard)).toEqual(images)
    expect(clipboardImages({ items: [], files: images } as unknown as DataTransfer)).toEqual(images)
    expect(
      clipboardImages({ items: [{ kind: "string", type: "text/plain" }], files: [] } as unknown as DataTransfer),
    ).toEqual([])
    const anonymous = new File(["a"], "", { type: "image/png" })
    expect(clipboardImages({ items: [], files: [anonymous] } as unknown as DataTransfer)[0]?.name).toBe(
      "pasted-image-1.png",
    )
  })
  test("accepts supported files and rejects unsupported or oversized files", () => {
    expect(
      validateAttachmentFiles([
        file("application/pdf", 10),
        file("application/x-sh", 10),
        file("text/plain", MAX_ATTACHMENT_BYTES + 1),
      ]),
    ).toEqual([
      { file: file("application/pdf", 10) },
      { file: file("application/x-sh", 10), error: "This file type is not supported." },
      { file: file("text/plain", MAX_ATTACHMENT_BYTES + 1), error: "Files must be 25 MiB or smaller." },
    ])
  })

  test("does not select more than the remaining attachment slots", () => {
    expect(
      validateAttachmentFiles(
        Array.from({ length: 3 }, () => file("text/plain", 10)),
        MAX_ATTACHMENTS - 2,
      ),
    ).toHaveLength(2)
  })

  test("allows browsers with missing MIME metadata to defer content validation to the server", () => {
    expect(validateAttachmentFiles([file("", 10)])).toEqual([{ file: file("", 10) }])
    expect(validateAttachmentFiles([{ ...file("", 10), name: "archive.zip" } as File])[0]?.error).toBe(
      "This file type is not supported.",
    )
  })

  test("formats queued, uploading, ready, and failed progress states", () => {
    const input = { file: file("text/plain", 2048) }
    expect(attachmentProgressLabel({ ...input, status: "queued" })).toBe("text/plain · 2 KB · Queued")
    expect(attachmentProgressLabel({ ...input, status: "uploading" })).toBe("Uploading...")
    expect(attachmentProgressLabel({ ...input, status: "ready", record: { mediaType: "text/plain" } })).toBe(
      "text/plain · 2 KB · Ready",
    )
    expect(attachmentProgressLabel({ ...input, status: "failed", error: "Network error" })).toBe(
      "Failed: Network error",
    )
  })
})
