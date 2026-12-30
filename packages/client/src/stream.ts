import {
  isEntityId,
  type ConversationEventRecord,
  type ConversationSnapshot,
  type ConversationStreamSnapshot,
  type PageReadActivitySnapshot,
  type RunProgressEvent,
  type RunProgressSnapshot,
} from "@magi/chat/contracts"

export interface ConversationStreamEvent {
  readonly event: string
  readonly data: string
  readonly id?: number
}

export interface EventByteStream {
  readonly getReader: () => {
    readonly read: () => Promise<{ readonly done?: boolean; readonly value?: Uint8Array }>
    readonly cancel: (reason?: unknown) => Promise<void>
    readonly releaseLock: () => void
  }
}

export const readEventStream = async (
  stream: EventByteStream,
  onEvent: (event: ConversationStreamEvent) => void,
  signal?: AbortSignal,
) => {
  const reader = stream.getReader()
  const abort = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal?.addEventListener("abort", abort, { once: true })
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    signal?.throwIfAborted()
    while (true) {
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      buffer += decoder.decode(value, { stream: !done })
      let boundary = buffer.search(/\r?\n\r?\n/)
      while (boundary >= 0) {
        signal?.throwIfAborted()
        const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0].length ?? 2
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + separator)
        const parsed = parseEventFrame(frame)
        if (parsed) onEvent(parsed)
        boundary = buffer.search(/\r?\n\r?\n/)
      }
      if (done) break
    }
  } finally {
    signal?.removeEventListener("abort", abort)
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

const parseEventFrame = (frame: string): ConversationStreamEvent | undefined => {
  let event = "message"
  let id: number | undefined
  const data: string[] = []
  for (const line of frame.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue
    const separator = line.indexOf(":")
    const field = separator < 0 ? line : line.slice(0, separator)
    const value = separator < 0 ? "" : line.slice(separator + 1).replace(/^ /, "")
    if (field === "event") event = value
    if (field === "data") data.push(value)
    if (field === "id" && /^\d+$/.test(value)) id = Number(value)
  }
  return data.length ? { event, data: data.join("\n"), ...(id === undefined ? {} : { id }) } : undefined
}

export const parseConversationStreamSnapshot = (value: string): ConversationStreamSnapshot => {
  const parsed: unknown = JSON.parse(value)
  if (
    !isRecord(parsed) ||
    !Number.isSafeInteger(parsed.cursor) ||
    !isConversationSnapshot(parsed.conversation) ||
    !Array.isArray(parsed.progress) ||
    !parsed.progress.every(isRunProgressSnapshot) ||
    (parsed.pageReads !== undefined &&
      (!isPageReadActivitySnapshot(parsed.pageReads) ||
        parsed.pageReads.conversationId !== parsed.conversation.conversation.id))
  )
    throw new TypeError("Invalid conversation stream snapshot")
  return parsed as unknown as ConversationStreamSnapshot
}

export const parseConversationEvent = (value: string): ConversationEventRecord => {
  const parsed: unknown = JSON.parse(value)
  if (
    !isRecord(parsed) ||
    !Number.isSafeInteger(parsed.cursor) ||
    !isEntityId(parsed.id) ||
    !isEntityId(parsed.conversationId) ||
    ![
      "conversation-created",
      "prompt-admitted",
      "retry-admitted",
      "run-started",
      "run-pause-requested",
      "run-paused",
      "run-resumed",
      "run-finished",
      "revert-staged",
      "tool-calls-persisted",
      "tool-result-settled",
      "research-child-admitted",
      "conversation-renamed",
      "conversation-deleted",
    ].includes(typeof parsed.type === "string" ? parsed.type : "") ||
    !("data" in parsed) ||
    typeof parsed.createdAt !== "string"
  )
    throw new TypeError("Invalid conversation event")
  return parsed as unknown as ConversationEventRecord
}

export const parseRunProgressEvent = (value: string): RunProgressEvent => {
  const parsed: unknown = JSON.parse(value)
  if (
    !isRecord(parsed) ||
    !isEntityId(parsed.conversationId) ||
    !isEntityId(parsed.runId) ||
    !Number.isSafeInteger(parsed.sequence) ||
    (parsed.turnMessageId !== undefined && !isEntityId(parsed.turnMessageId)) ||
    (parsed.afterSequence !== undefined && !Number.isSafeInteger(parsed.afterSequence)) ||
    (parsed.type !== "text-delta" && parsed.type !== "reasoning-delta" && parsed.type !== "attachment-preparation") ||
    (parsed.type === "attachment-preparation" && !["uploading", "processing", "ready"].includes(String(parsed.text))) ||
    typeof parsed.partId !== "string" ||
    typeof parsed.text !== "string"
  )
    throw new TypeError("Invalid run progress event")
  return parsed as unknown as RunProgressEvent
}

export const parseRunProgressSnapshot = (value: string): RunProgressSnapshot => {
  const parsed: unknown = JSON.parse(value)
  if (!isRunProgressSnapshot(parsed)) throw new TypeError("Invalid run progress snapshot")
  return parsed
}

export const parsePageReadActivitySnapshot = (value: string): PageReadActivitySnapshot => {
  const parsed: unknown = JSON.parse(value)
  if (!isPageReadActivitySnapshot(parsed)) throw new TypeError("Invalid page reading activity")
  return parsed
}

const isPageReadActivitySnapshot = (value: unknown): value is PageReadActivitySnapshot =>
  isRecord(value) &&
  isEntityId(value.conversationId) &&
  Number.isSafeInteger(value.revision) &&
  Number(value.revision) >= 0 &&
  Array.isArray(value.activities) &&
  value.activities.length <= 128 &&
  value.activities.every(
    (activity: unknown) =>
      isRecord(activity) &&
      isEntityId(activity.runId) &&
      typeof activity.toolCallId === "string" &&
      activity.toolCallId.length > 0 &&
      activity.toolCallId.length <= 512 &&
      typeof activity.url === "string" &&
      activity.url.length > 0 &&
      activity.url.length <= 4096 &&
      (activity.state === "desktop-requested" ||
        activity.state === "desktop-reading" ||
        activity.state === "cloud-reading") &&
      typeof activity.fallback === "boolean",
  )

const isConversationSnapshot = (value: unknown): value is ConversationSnapshot =>
  isRecord(value) &&
  isRecord(value.conversation) &&
  isEntityId(value.conversation.id) &&
  Array.isArray(value.branches) &&
  Array.isArray(value.messages) &&
  Array.isArray(value.runs)

const isRunProgressSnapshot = (value: unknown): value is RunProgressSnapshot =>
  isRecord(value) &&
  isEntityId(value.conversationId) &&
  isEntityId(value.runId) &&
  Number.isSafeInteger(value.sequence) &&
  (value.turnMessageId === undefined || isEntityId(value.turnMessageId)) &&
  (value.afterSequence === undefined || Number.isSafeInteger(value.afterSequence)) &&
  (value.preparation === undefined || ["uploading", "processing", "ready"].includes(String(value.preparation))) &&
  Array.isArray(value.parts) &&
  value.parts.every(
    (part) =>
      isRecord(part) &&
      typeof part.id === "string" &&
      (part.type === "text" || part.type === "reasoning") &&
      typeof part.text === "string",
  )

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
