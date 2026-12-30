import { Message } from "@magi/llm"
import { prompt } from "./prompt"

export interface ContextLimits {
  readonly contextWindow: number
  readonly maxInputTokens?: number
  readonly maxOutputTokens?: number
}

export interface ContextSelection {
  readonly documents?: ReadonlyArray<import("./document-context").DocumentSelection>
  readonly messages: ReadonlyArray<Message>
  readonly inputTokens: number
  readonly maxOutputTokens?: number
  readonly omittedMessages: number
  readonly compactedMessages: number
  readonly compactedSources: number
  readonly usedFallback: boolean
}

export class ContextWindowExceededError extends Error {
  readonly code = "context_window_exceeded"

  constructor(
    readonly inputTokens: number,
    readonly contextWindow: number,
  ) {
    super("The latest prompt is too large for the selected model. Select a larger-context model or shorten the prompt.")
    this.name = "ContextWindowExceededError"
  }
}

// Text uses a conservative UTF-8 estimate, not a tokenizer. Media reserves
// fixed input budgets rather than counting binary JSON as text tokens.
const MESSAGE_OVERHEAD_TOKENS = 16
export const CONTEXT_OVERHEAD_TOKENS = 128
const MAX_COMPACTION_MESSAGES = 256
const MAX_COMPACTION_SOURCES = 96
const MAX_COMPACTION_TEXT_BYTES = 240
const COMPACTION_HEADER = prompt("compacted-history-header")
const COMPACTION_FOOTER = prompt("compacted-history-footer")

export const estimateMessageTokens = (message: Message): number =>
  message.content.reduce(
    (sum, part) =>
      sum +
      (part.type === "media"
        ? part.mediaType.startsWith("video/")
          ? 32_768
          : 4_096
        : new TextEncoder().encode(JSON.stringify(part)).byteLength),
    2 + Math.max(0, message.content.length - 1) + MESSAGE_OVERHEAD_TOKENS,
  )

export const estimateSystemPromptTokens = (prompts: ReadonlyArray<string>): number =>
  prompts.reduce((sum, value) => sum + new TextEncoder().encode(value).byteLength + MESSAGE_OVERHEAD_TOKENS, 0)

export const contextInputBudget = (
  limits: Partial<ContextLimits> | undefined,
  outputTokens: number,
  reservedInputTokens = 0,
): number =>
  Math.min(
    (positiveInteger(limits?.contextWindow) ?? Infinity) - outputTokens,
    positiveInteger(limits?.maxInputTokens) ?? Infinity,
  ) -
  CONTEXT_OVERHEAD_TOKENS -
  reservedInputTokens

export const selectContext = (
  messages: ReadonlyArray<Message>,
  limits: Partial<ContextLimits> | undefined,
  serverMaxOutputTokens?: number,
  reservedInputTokens = 0,
  requiredPrompt?: Message,
): ContextSelection => {
  if (serverMaxOutputTokens !== undefined && !positiveInteger(serverMaxOutputTokens))
    throw new TypeError("Invalid server output token limit")
  const contextWindow = positiveInteger(limits?.contextWindow) ?? Infinity
  const outputCap = Math.min(
    positiveInteger(serverMaxOutputTokens) ?? Infinity,
    positiveInteger(limits?.maxOutputTokens) ?? Infinity,
  )
  // Keep input history first. Output may use the remaining real context window,
  // without inventing a fixed token quota or reserving a fraction of the window.
  const inputBudget = contextInputBudget(limits, Number.isFinite(contextWindow) ? 1 : 0, reservedInputTokens)
  const groups = conversationGroups(messages)
  const latestGroupIndex = groups.length - 1
  const latestPromptGroupIndex = requiredPrompt
    ? groups.findIndex((group) => group.includes(requiredPrompt))
    : groups.findLastIndex((group) => group.some((message) => message.role === "user"))
  const requiredGroupIndexes = new Set([latestPromptGroupIndex, latestGroupIndex].filter((index) => index >= 0))
  const selectedGroupIndexes = new Set(requiredGroupIndexes)
  let inputTokens = [...requiredGroupIndexes].reduce(
    (sum, index) => sum + groups[index]!.reduce((groupSum, message) => groupSum + estimateMessageTokens(message), 0),
    0,
  )
  if (inputTokens > inputBudget || inputBudget <= 0) throw new ContextWindowExceededError(inputTokens, contextWindow)

  let omittedThrough = -1
  for (let index = latestGroupIndex - 1; index >= 0; index--) {
    if (requiredGroupIndexes.has(index)) continue
    const group = groups[index]!
    const groupTokens = group.reduce((sum, message) => sum + estimateMessageTokens(message), 0)
    if (inputTokens + groupTokens > inputBudget) {
      omittedThrough = index
      break
    }
    selectedGroupIndexes.add(index)
    inputTokens += groupTokens
  }
  const omittedGroupIndexes = groups
    .map((_group, index) => index)
    .filter((index) => index <= omittedThrough && !selectedGroupIndexes.has(index))
  const orderedSelectedGroupIndexes = [...selectedGroupIndexes].sort((a, b) => a - b)
  const selected = orderedSelectedGroupIndexes.flatMap((index) => groups[index]!)
  const omittedMessages = messages.length - selected.length
  const compacted = compactOmittedHistory(groups, omittedGroupIndexes, inputBudget - inputTokens)
  if (compacted) {
    const lastOmittedGroup = omittedGroupIndexes.at(-1)!
    const insertionGroup = orderedSelectedGroupIndexes.findIndex((index) => index > lastOmittedGroup)
    const insertionIndex =
      insertionGroup < 0
        ? selected.length
        : orderedSelectedGroupIndexes.slice(0, insertionGroup).reduce((sum, index) => sum + groups[index]!.length, 0)
    selected.splice(insertionIndex, 0, compacted.message)
    inputTokens += compacted.inputTokens
  }
  return {
    messages: selected,
    inputTokens,
    ...(Number.isFinite(outputCap)
      ? {
          maxOutputTokens: Math.min(
            outputCap,
            contextWindow - inputTokens - reservedInputTokens - CONTEXT_OVERHEAD_TOKENS,
          ),
        }
      : {}),
    omittedMessages,
    compactedMessages: compacted?.messageCount ?? 0,
    compactedSources: compacted?.sourceCount ?? 0,
    usedFallback: !positiveInteger(limits?.contextWindow) || !positiveInteger(limits?.maxOutputTokens),
  }
}

interface CompactedHistory {
  readonly message: Message
  readonly inputTokens: number
  readonly messageCount: number
  readonly sourceCount: number
}

const compactOmittedHistory = (
  groups: ReadonlyArray<ReadonlyArray<Message>>,
  groupIndexes: ReadonlyArray<number>,
  remainingTokens: number,
): CompactedHistory | undefined => {
  if (groupIndexes.length === 0 || remainingTokens <= 0) return undefined
  const omittedGroups = new Set(groupIndexes)
  const excerpts: Array<{ readonly messageIndex: number; readonly text: string }> = []
  let messageIndex = 0
  let omittedMessageCount = 0
  for (let groupIndex = 0; groupIndex < groups.length && omittedMessageCount < MAX_COMPACTION_MESSAGES; groupIndex++) {
    for (const message of groups[groupIndex]!) {
      if (!omittedGroups.has(groupIndex)) {
        messageIndex += 1
        continue
      }
      if (omittedMessageCount >= MAX_COMPACTION_MESSAGES || excerpts.length >= MAX_COMPACTION_SOURCES) break
      const partLimit = Math.min(message.content.length, MAX_COMPACTION_SOURCES - excerpts.length)
      for (let partIndex = 0; partIndex < partLimit; partIndex++) {
        const text = compactPart(message.content[partIndex]!)
        if (text) excerpts.push({ messageIndex, text })
      }
      messageIndex += 1
      omittedMessageCount += 1
    }
  }
  if (excerpts.length === 0) return undefined

  const lines: string[] = []
  const includedMessages = new Set<number>()
  let includedSources = 0
  for (const excerpt of excerpts) {
    const line = `- source ${excerpt.messageIndex + 1}: ${excerpt.text}`
    const candidate = [COMPACTION_HEADER, ...lines, line, COMPACTION_FOOTER].join("\n")
    const candidateMessage = Message.user(candidate)
    if (estimateMessageTokens(candidateMessage) > remainingTokens) continue
    lines.push(line)
    includedMessages.add(excerpt.messageIndex)
    includedSources += 1
  }
  if (lines.length === 0) return undefined
  const message = Message.user([COMPACTION_HEADER, ...lines, COMPACTION_FOOTER].join("\n"))
  return {
    message,
    inputTokens: estimateMessageTokens(message),
    messageCount: includedMessages.size,
    sourceCount: includedSources,
  }
}

const compactPart = (part: Message["content"][number]): string | undefined => {
  const runtimePart = part as unknown as {
    readonly type: string
    readonly url?: string
    readonly title?: string
  }
  if (runtimePart.type === "citation")
    return `citation: ${boundedExcerpt(runtimePart.title ?? runtimePart.url ?? "untitled")} (${boundedExcerpt(runtimePart.url ?? "")})`
  switch (part.type) {
    case "text":
      return `text: ${boundedExcerpt(part.text)}`
    case "reasoning":
      return `reasoning: ${boundedExcerpt(part.text)}`
    case "tool-call":
      return `tool call: ${boundedExcerpt(part.name)} (${boundedExcerpt(part.id)})`
    case "tool-result": {
      const result = part.result
      const value = result.type === "text" || result.type === "error" ? result.value : undefined
      return `tool result: ${boundedExcerpt(part.name)} (${boundedExcerpt(part.id)})${typeof value === "string" ? `: ${boundedExcerpt(value)}` : ""}`
    }
    case "media":
      return `attachment: ${boundedExcerpt(part.filename ?? "unnamed")} (${boundedExcerpt(part.mediaType)})`
  }
}

const boundedExcerpt = (value: string): string => {
  const normalized = value
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  const characters = Array.from(normalized)
  let result = characters.slice(0, MAX_COMPACTION_TEXT_BYTES).join("")
  while (new TextEncoder().encode(result).byteLength > MAX_COMPACTION_TEXT_BYTES) {
    result = Array.from(result).slice(0, -1).join("")
  }
  return result || "(empty)"
}

const positiveInteger = (value: number | undefined) =>
  value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined

const conversationGroups = (messages: ReadonlyArray<Message>): ReadonlyArray<ReadonlyArray<Message>> => {
  const groups: Array<Array<Message>> = []
  for (const message of messages) {
    const toolCallCheckpoint = message.role === "assistant" && message.content.some((part) => part.type === "tool-call")
    if (message.role === "user" || toolCallCheckpoint || groups.length === 0) groups.push([])
    const current = groups.at(-1)!
    const completedAssistant =
      message.role === "assistant" &&
      !toolCallCheckpoint &&
      current.some(
        (candidate) => candidate.role === "assistant" && !candidate.content.some((part) => part.type === "tool-call"),
      )
    if (completedAssistant) groups.push([message])
    else current.push(message)
  }
  return groups
}
