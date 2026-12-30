import { Message } from "@magi/llm"
import { expect, test } from "vitest"
import { selectDocumentPassages, prepareDocumentContext } from "../src/document-context"
import { createEntityId, type AttachmentID } from "../src/contracts"

test("retrieves late Korean and English evidence with stable page and offset provenance", () => {
  const chunks = Array.from({ length: 100 }, (_, page) => ({
    page: page + 1,
    text: `Unrelated background ${page}. `.repeat(100),
  }))
  chunks[99] = { page: 100, text: "계약 해지 위약금은 17만원입니다. Termination penalty is 170000 KRW." }
  for (const query of ["계약 해지 위약금", "termination penalty"]) {
    const result = selectDocumentPassages(chunks, query, "agreement.pdf", 2000)
    expect(result.text).toContain("170000")
    expect(result.selected).toContainEqual({ chunk: 99, start: 0, page: 100 })
    expect(new TextEncoder().encode(JSON.stringify(result.text)).length).toBeLessThanOrEqual(2000)
    expect(selectDocumentPassages(chunks, query, "agreement.pdf", 2000)).toEqual(result)
  }
})

test("overview samples the end as well as beginning and reports unmatched evidence", () => {
  const chunks = Array.from({ length: 80 }, (_, page) => ({ page: page + 1, text: `Section ${page}` }))
  const result = selectDocumentPassages(chunks, "summary", "report.txt", 8000)
  expect(result.selected.at(-1)?.page).toBe(80)
  expect(result.mode).toBe("overview")
  expect(result.matched).toBe(false)
})

test("incidental numbers in recent context do not turn overview sampling into a false match", () => {
  const chunks = Array.from({ length: 80 }, (_, page) => ({
    page: page + 1,
    text: page === 79 ? "ORCHID on the final page" : `Background section ${page + 1}`,
  }))
  const result = selectDocumentPassages(
    chunks,
    "Continue restored evidence",
    "report.pdf",
    2000,
    "Offline Claude answer 15",
  )
  expect(result.mode).toBe("overview")
  expect(result.text).toContain("ORCHID")
})

test("document context fits a small model and does not load document binaries", async () => {
  const id = createEntityId<AttachmentID>()
  const selections: unknown[] = []
  const context = await prepareDocumentContext(
    [Message.user("Where is ORCHID?")],
    [{ type: "attachment", attachmentId: id, name: "a.txt", mediaType: "text/plain" }],
    async (_id, options) => {
      selections.push(options)
      return {
        metadata: {
          id,
          conversationId: createEntityId(),
          name: "a.txt",
          mediaType: "text/plain",
          size: 1,
          sha256: "a".repeat(64),
          status: "ready",
          createdAt: "2026-01-01",
        },
        chunks: [{ text: "background ".repeat(5000) }, { text: "ORCHID is on the last page.", page: 90 }],
      }
    },
    { contextWindow: 100_000, maxInputTokens: 1792, maxOutputTokens: 256 },
    256,
    new AbortController().signal,
  )
  expect(selections).toEqual([{ includeBytes: false }])
  expect(context.inputTokens + context.maxOutputTokens! + 128).toBeLessThanOrEqual(2048)
  expect(JSON.stringify(context.messages)).toContain("last page")
  expect(context.documents?.[0]?.selected[0]?.page).toBe(90)
})

test("attaches document evidence to the real prompt after tool-round compaction", async () => {
  const id = createEntityId<AttachmentID>()
  const prompt = Message.user("Find ORCHID")
  const oldCall = Message.assistant({ type: "tool-call", id: "old", name: "webfetch", input: { url: "old" } })
  const oldResult = Message.tool({
    id: "old",
    name: "webfetch",
    result: "old evidence ".repeat(1_000),
    resultType: "text",
  })
  const recentCall = Message.assistant({
    type: "tool-call",
    id: "recent",
    name: "webfetch",
    input: { url: "recent" },
  })
  const recentResult = Message.tool({ id: "recent", name: "webfetch", result: "recent evidence", resultType: "text" })
  const context = await prepareDocumentContext(
    [prompt, oldCall, oldResult, recentCall, recentResult],
    [{ type: "attachment", attachmentId: id, name: "evidence.txt", mediaType: "text/plain" }],
    async () => ({
      metadata: {
        id,
        conversationId: createEntityId(),
        name: "evidence.txt",
        mediaType: "text/plain",
        size: 1,
        sha256: "a".repeat(64),
        status: "ready",
        createdAt: "2026-01-01",
      },
      chunks: [{ text: "ORCHID is the attachment evidence." }],
    }),
    { contextWindow: 4_000, maxOutputTokens: 20 },
    20,
    new AbortController().signal,
  )

  const actualPrompt = context.messages.find((message) =>
    message.content.some((part) => part.type === "text" && part.text === "Find ORCHID"),
  )
  expect(actualPrompt?.content.some((part) => part.type === "text" && part.text.includes("attachment evidence"))).toBe(
    true,
  )
  expect(context.messages.slice(-2)).toEqual([recentCall, recentResult])
  expect(context.omittedMessages).toBe(2)
})

test("reports only compaction retained after reserving image context", async () => {
  const id = createEntityId<AttachmentID>()
  const prompt = Message.user("Inspect this image")
  const oldCall = Message.assistant({ type: "tool-call", id: "old", name: "webfetch", input: { url: "old" } })
  const oldResult = Message.tool({
    id: "old",
    name: "webfetch",
    result: "old evidence ".repeat(1_000),
    resultType: "text",
  })
  const recentCall = Message.assistant({
    type: "tool-call",
    id: "recent",
    name: "webfetch",
    input: { url: "recent" },
  })
  const recentResult = Message.tool({ id: "recent", name: "webfetch", result: "recent evidence", resultType: "text" })
  const context = await prepareDocumentContext(
    [prompt, oldCall, oldResult, recentCall, recentResult],
    [{ type: "attachment", attachmentId: id, name: "image.png", mediaType: "image/png" }],
    async () => ({
      metadata: {
        id,
        conversationId: createEntityId(),
        name: "image.png",
        mediaType: "image/png",
        size: 450,
        sha256: "a".repeat(64),
        status: "ready",
        createdAt: "2026-01-01",
      },
      chunks: [],
      bytes: new Uint8Array(450),
    }),
    { contextWindow: 4_600, maxOutputTokens: 20 },
    20,
    new AbortController().signal,
  )

  expect(context.omittedMessages).toBe(2)
  expect(context.compactedMessages).toBe(0)
  expect(context.compactedSources).toBe(0)
  expect(context.messages.some((message) => message.content.some((part) => part.type === "media"))).toBe(true)
  expect(context.messages.slice(-2)).toEqual([recentCall, recentResult])
})
