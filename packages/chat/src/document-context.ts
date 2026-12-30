import { Message } from "@magi/llm"
import { prompt } from "./prompt"
import type { AttachmentID, AttachmentRecord, PartContent } from "./contracts"
import { contextInputBudget, estimateMessageTokens, selectContext, type ContextLimits } from "./context-selection"

export type AttachmentReference = Extract<PartContent, { type: "attachment" }>
export interface DocumentSelection {
  readonly attachmentId: AttachmentID
  readonly name: string
  readonly totalPassages: number
  readonly selected: ReadonlyArray<{ readonly chunk: number; readonly start: number; readonly page?: number }>
  readonly mode: "relevance" | "overview"
  readonly matched: boolean
}
type Materialize = (
  id: AttachmentID,
  options?: { includeBytes?: boolean },
) => Promise<{
  metadata: AttachmentRecord
  chunks: ReadonlyArray<{ text: string; page?: number }>
  bytes?: Uint8Array
}>
const words = (text: string) => {
  const stop = new Set([
    "the",
    "what",
    "where",
    "are",
    "is",
    "in",
    "of",
    "my",
    "please",
    "find",
    "does",
    "this",
    "with",
    "which",
    "and",
    "to",
    "an",
    "do",
    "it",
    "that",
    "me",
  ])
  const tokens = (text.toLocaleLowerCase("en").match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((word) => !stop.has(word))
  return [
    ...new Set(
      tokens.flatMap((word) =>
        /[가-힣]/u.test(word)
          ? [
              word,
              ...Array.from(word)
                .slice(0, -1)
                .map((_, index) => word.slice(index, index + 2)),
            ]
          : [word],
      ),
    ),
  ].slice(0, 64)
}

export const selectDocumentPassages = (
  chunks: ReadonlyArray<{ text: string; page?: number }>,
  query: string,
  name: string,
  budget: number,
  recent = "",
) => {
  const terms = words(query)
  const recentTerms = words(recent)
    .filter((word) => /\p{L}/u.test(word))
    .slice(0, 16)
  const overview = /summari[sz]e|overview|summary|요약|개요|전체/u.test(query.toLowerCase())
  const passages = chunks.flatMap((chunk, index) => {
    const values: Array<{ text: string; chunk: number; start: number; page?: number; score: number }> = []
    // Character offsets stay stable for already-persisted chunks; each passage's
    // serialized cost is measured separately, including multibyte text and escapes.
    for (let start = 0; start < chunk.text.length; start += 256) {
      let end = Math.min(start + 320, chunk.text.length)
      if (end < chunk.text.length && /[\uDC00-\uDFFF]/u.test(chunk.text[end]!)) end--
      const safeStart = /[\uDC00-\uDFFF]/u.test(chunk.text[start]!) ? start + 1 : start
      const text = chunk.text.slice(safeStart, end)
      const lower = text.toLowerCase()
      values.push({
        text,
        chunk: index,
        start: safeStart,
        ...(chunk.page ? { page: chunk.page } : {}),
        score:
          terms.reduce((sum, term) => sum + (lower.includes(term) ? 4 : 0), 0) +
          recentTerms.reduce((sum, term) => sum + (lower.includes(term) ? 1 : 0), 0),
      })
    }
    return values
  })
  const ranked = [...passages].sort((a, b) => b.score - a.score || a.chunk - b.chunk || a.start - b.start)
  const matched = (ranked[0]?.score ?? 0) > 0
  const sampled = Array.from({ length: Math.min(passages.length, 16) }, (_, i) => i)
  const indices = sampled.map((index) =>
    Math.floor((index * Math.max(0, passages.length - 1)) / Math.max(1, sampled.length - 1)),
  )
  const spread = [...new Set([0, passages.length - 1, Math.floor(passages.length / 2), ...indices])]
    .filter((index) => index >= 0 && index < passages.length)
    .map((index) => passages[index]!)
  const ordered = overview || !matched ? spread : ranked
  const selected: typeof passages = []
  const header = `${prompt("attachment-context-header").replace("{{name}}", () => name.slice(0, 255))}\n`
  const footer = `\n${prompt("attachment-context-footer")}`
  const lineFor = (passage: (typeof passages)[number]) =>
    `[chunk ${passage.chunk}, offset ${passage.start}${passage.page ? `, page ${passage.page}` : ""}] ${passage.text}\n`
  let text = ""
  for (const passage of ordered) {
    if (selected.length >= 24) break
    if (!overview && matched && passage.score === 0) break
    if (selected.some((item) => item.chunk === passage.chunk && Math.abs(item.start - passage.start) < 256)) continue
    const line = lineFor(passage)
    if (new TextEncoder().encode(JSON.stringify(header + text + line + footer)).length > budget) continue
    selected.push(passage)
    text += line
  }
  selected.sort((a, b) => a.chunk - b.chunk || a.start - b.start)
  return {
    text: selected.length ? header + selected.map(lineFor).join("") + footer : "",
    selected: selected.map(({ chunk, start, page }) => ({ chunk, start, ...(page ? { page } : {}) })),
    totalPassages: passages.length,
    matched,
    mode: overview || !matched ? ("overview" as const) : ("relevance" as const),
  }
}

export const prepareDocumentContext = async (
  messages: ReadonlyArray<Message>,
  references: ReadonlyArray<AttachmentReference>,
  materialize: Materialize | undefined,
  limits: Partial<ContextLimits> | undefined,
  maxOutput: number | undefined,
  signal: AbortSignal,
  reservedInputTokens = 0,
) => {
  const initial = selectContext(messages, limits, maxOutput, reservedInputTokens)
  if (!references.length) return initial
  if (!materialize) throw new Error("Attachment materializer is unavailable")
  const inputBudget = contextInputBudget(limits, 1, reservedInputTokens)
  const latestIndex = messages.findLastIndex((message) => message.role === "user")
  const latestCost = messages
    .slice(Math.max(0, latestIndex))
    .reduce((sum, message) => sum + estimateMessageTokens(message), 0)
  const reserve = Number.isFinite(inputBudget)
    ? Math.max(0, Math.min(Math.floor(inputBudget / 2), inputBudget - latestCost))
    : 0
  const base = selectContext(messages, limits, maxOutput, reserve + reservedInputTokens)
  const selected = [...base.messages]
  const userIndex = selected.indexOf(messages[latestIndex]!)
  if (userIndex < 0) return base
  const messageText = (message: Message) =>
    message.content
      .flatMap((part) =>
        part.type === "text" &&
        !part.text.startsWith("[Attachment reference:") &&
        !part.text.startsWith(`${prompt("message-time")}\n`)
          ? [part.text]
          : [],
      )
      .join(" ")
  const query = messageText(messages[latestIndex]!)
  const recent = messages
    .slice(0, latestIndex)
    .filter((message) => message.role === "user")
    .slice(-2)
    .map(messageText)
    .join(" ")
    .slice(-2000)
  const unique = [
    ...new Map(references.toReversed().map((reference) => [reference.attachmentId, reference])).values(),
  ].slice(0, 16)
  const documents: DocumentSelection[] = []
  let remaining = inputBudget - base.inputTokens
  for (const [index, reference] of unique.entries()) {
    signal.throwIfAborted()
    const media = reference.mediaType.startsWith("image/") || reference.mediaType.startsWith("video/")
    const material = await materialize(reference.attachmentId, { includeBytes: media })
    signal.throwIfAborted()
    const message = selected[userIndex]!
    if (material.metadata.expiredAt) {
      selected[userIndex] = Message.user([
        ...message.content,
        {
          type: "text",
          text: prompt("expired-attachment").replace(
            "{reference}",
            JSON.stringify({ name: material.metadata.name, id: reference.attachmentId }),
          ),
        },
      ])
      remaining -= estimateMessageTokens(selected[userIndex]!) - estimateMessageTokens(message)
      continue
    }
    if (media && material.bytes) {
      selected[userIndex] = Message.user([
        ...message.content,
        {
          type: "media",
          mediaType: material.metadata.mediaType,
          data: material.bytes,
          filename: material.metadata.name,
        },
      ])
    } else {
      const excerpts = selectDocumentPassages(
        material.chunks,
        query,
        material.metadata.name,
        Math.max(0, Math.floor(remaining / (unique.length - index)) - 128),
        recent,
      )
      documents.push({
        attachmentId: reference.attachmentId,
        name: material.metadata.name,
        selected: excerpts.selected,
        totalPassages: excerpts.totalPassages,
        matched: excerpts.matched,
        mode: excerpts.mode,
      })
      if (excerpts.text) selected[userIndex] = Message.user([...message.content, { type: "text", text: excerpts.text }])
    }
    remaining -= estimateMessageTokens(selected[userIndex]!) - estimateMessageTokens(message)
  }
  const materializedPrompt = selected[userIndex]!
  const final = selectContext(
    messages.map((message, index) => (index === latestIndex ? materializedPrompt : message)),
    limits,
    maxOutput,
    reservedInputTokens,
    materializedPrompt,
  )
  return {
    ...final,
    documents,
  }
}
