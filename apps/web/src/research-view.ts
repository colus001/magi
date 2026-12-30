import type { BranchRecord, ConversationSnapshot, PartContent, RunID, RunRecord } from "@magi/chat/contracts"
import { projectTranscript, type ProgressByRun } from "@magi/client/conversation-state"

const MAX_TITLE = 140
const MAX_SNIPPET = 280
const MAX_SUMMARY = 420

export type ResearchCard =
  | {
      readonly kind: "search"
      readonly status: "running" | "completed" | "failed"
      readonly query: string
      readonly results: ReadonlyArray<{ readonly title: string; readonly url: string; readonly snippet: string }>
      readonly durationMs?: number
      readonly error?: string
    }
  | {
      readonly kind: "page"
      readonly execution?: "desktop" | "cloud"
      readonly status: "running" | "completed" | "failed"
      readonly url?: string
      readonly finalUrl?: string
      readonly summary?: string
      readonly durationMs?: number
      readonly error?: string
    }

export const researchCardFromParts = (
  parts: ReadonlyArray<{ readonly content: PartContent; readonly createdAt?: string }>,
): ResearchCard | undefined => {
  const callPart = parts.find(({ content }) => content.type === "tool-call" && isResearchTool(content.name))
  const call = callPart?.content
  const resultPart = parts.find(
    ({ content }) =>
      content.type === "tool-result" &&
      isResearchTool(content.name) &&
      (call?.type !== "tool-call" || content.toolCallId === call.toolCallId),
  )
  const result = resultPart?.content
  if (!call && !result) return undefined
  const name = call?.type === "tool-call" ? call.name : result?.type === "tool-result" ? result.name : undefined
  if (!name) return undefined
  const input = call?.type === "tool-call" && isRecord(call.input) ? call.input : {}
  const error = result?.type === "tool-result" ? toolError(result.result) : undefined

  if (name === "search_web") {
    const results = result?.type === "tool-result" ? searchResults(result.result) : []
    return {
      kind: "search",
      status: error ? "failed" : result ? "completed" : "running",
      query: bounded(textValue(input.query) ?? "Web search", MAX_SNIPPET),
      results,
      ...operationDuration(callPart?.createdAt, resultPart?.createdAt),
      ...(error ? { error } : {}),
    }
  }

  const output = result?.type === "tool-result" && isRecord(result.result) ? result.result : undefined
  const finalUrl = output && textValue(output.finalUrl)
  const originalUrl = textValue(input.url)
  const content = output && textValue(output.content)
  return {
    kind: "page",
    ...(output?.execution === "desktop" || output?.execution === "cloud" ? { execution: output.execution } : {}),
    status: error ? "failed" : result ? "completed" : "running",
    ...(safeExternalUrl(originalUrl) ? { url: safeExternalUrl(originalUrl) } : {}),
    ...(safeExternalUrl(finalUrl) ? { finalUrl: safeExternalUrl(finalUrl) } : {}),
    ...(content ? { summary: bounded(content, MAX_SUMMARY) } : {}),
    ...operationDuration(callPart?.createdAt, resultPart?.createdAt),
    ...(error ? { error } : {}),
  }
}

export const safeExternalUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined
    const hostname = url.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.+$/, "")
    if (
      hostname === "localhost" ||
      hostname === "localhost.localdomain" ||
      hostname === "metadata.google.internal" ||
      hostname.endsWith(".localhost") ||
      (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) && unsafeIpv4(hostname.split(".").map(Number))) ||
      (hostname.includes(":") && unsafeIpv6(hostname))
    )
      return undefined
    return url.href
  } catch {
    return undefined
  }
}

const unsafeIpv4 = ([a, b, c]: ReadonlyArray<number>) =>
  a === 0 ||
  a === 10 ||
  a === 127 ||
  a >= 224 ||
  (a === 100 && b >= 64 && b <= 127) ||
  (a === 169 && b === 254) ||
  (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && b === 168) ||
  (a === 192 && b === 0 && (c === 0 || c === 2)) ||
  (a === 192 && b === 88 && c === 99) ||
  (a === 198 && b >= 18 && b <= 19) ||
  (a === 198 && b === 51 && c === 100) ||
  (a === 203 && b === 0 && c === 113)

const unsafeIpv6 = (hostname: string) => {
  // URL canonicalizes IPv4-mapped addresses to hex and validates the literal.
  const [left, right] = hostname.split("::")
  const start = left ? left.split(":").map((word) => parseInt(word, 16)) : []
  const end = right ? right.split(":").map((word) => parseInt(word, 16)) : []
  const words =
    right === undefined ? start : [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end]
  const first = words[0]
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || first >= 0xff00)
    return true
  if (
    (first === 0x2001 && words[1] < 0x200) ||
    (first === 0x2001 && words[1] === 0x0db8) ||
    first === 0x2002 ||
    (first === 0x3fff && words[1] < 0x1000)
  )
    return true
  if (words.slice(0, 5).every((word) => word === 0)) {
    if (words[5] === 0) return true // Unspecified, loopback and deprecated IPv4-compatible addresses.
    if (words[5] === 0xffff) return unsafeIpv4([words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255])
  }
  return false
}

export interface ResearchTaskCard {
  readonly toolCallId: string
  readonly description: string
  readonly branchId?: string
  readonly runId?: string
  readonly status: "running" | "completed" | "failed" | "cancelled" | "interrupted"
  readonly answer?: string
  readonly partial?: boolean
  readonly errorCode?: string
  readonly error?: string
  readonly sourceUrls: ReadonlyArray<string>
  readonly readSourceUrls?: ReadonlyArray<string>
  readonly discoveredSourceUrls?: ReadonlyArray<string>
  readonly evidence?: ReadonlyArray<{ readonly url: string; readonly excerpt: string }>
}

export interface ResearchTrail {
  readonly searches: number
  readonly reads: number
  readonly completedReads: number
  readonly readSources: number
  readonly evidence: number
  readonly failed: number
  readonly partial: boolean
  readonly active: boolean
  readonly durationMs?: number
  readonly entries: ReadonlyArray<{
    readonly card: ResearchCard
    readonly label: string
    readonly status: ResearchCard["status"]
  }>
}

export const researchTrailFromEntries = (
  entries: ReadonlyArray<{ readonly card: ResearchCard }>,
  childRun: RunRecord | undefined,
  evidenceCount: number,
): ResearchTrail => {
  const trailEntries = entries.map(({ card }) => ({
    card,
    label: card.kind === "search" ? card.query : bounded(card.finalUrl ?? card.url ?? "Source unavailable", 180),
    status: card.status,
  }))
  const completedPages = entries.filter(({ card }) => card.kind === "page" && card.status === "completed")
  const readSources = new Set(
    completedPages.flatMap(({ card }) => (card.kind === "page" ? [card.finalUrl ?? card.url].filter(Boolean) : [])),
  ).size
  const operationDuration = entries.reduce((total, { card }) => total + (card.durationMs ?? 0), 0)
  const childDuration = durationBetween(childRun?.startedAt, childRun?.completedAt)
  return {
    searches: entries.filter(({ card }) => card.kind === "search").length,
    reads: entries.filter(({ card }) => card.kind === "page").length,
    completedReads: completedPages.length,
    readSources,
    evidence: evidenceCount,
    failed: entries.filter(({ card }) => card.status === "failed").length,
    partial:
      entries.some(({ card }) => card.status === "failed") && entries.some(({ card }) => card.status === "completed"),
    active: entries.some(({ card }) => card.status === "running"),
    ...(childDuration !== undefined
      ? { durationMs: childDuration }
      : operationDuration > 0
        ? { durationMs: operationDuration }
        : {}),
    entries: trailEntries,
  }
}

export const researchTaskCardFromParts = (
  parts: ReadonlyArray<{ readonly content: PartContent }>,
): ResearchTaskCard | undefined => {
  const call = parts.find(({ content }) => content.type === "tool-call" && content.name === "task")?.content
  if (!call || call.type !== "tool-call") return undefined
  const input = isRecord(call.input) ? call.input : undefined
  const result = parts.find(
    ({ content }) => content.type === "tool-result" && content.toolCallId === call.toolCallId,
  )?.content
  const value = result?.type === "tool-result" && isRecord(result.result) ? result.result : undefined
  const errorMessage = textValue(value?.errorMessage)
  const error = (errorMessage ? bounded(errorMessage, MAX_SUMMARY) : undefined) ?? toolError(value)
  const errorCode = textValue(value?.errorCode)
  const answer = textValue(value?.answer)
  return {
    toolCallId: call.toolCallId,
    description: textValue(input?.description) ?? "Research task",
    ...(textValue(value?.branchId) ? { branchId: textValue(value?.branchId) } : {}),
    ...(textValue(value?.runId) ? { runId: textValue(value?.runId) } : {}),
    status: isTaskStatus(value?.status) ? value.status : error ? "failed" : "running",
    partial: value?.partial === true,
    ...(errorCode ? { errorCode: bounded(errorCode, 64) } : {}),
    ...(error ? { error } : {}),
    ...(answer ? { answer: bounded(answer, 100_000) } : {}),
    sourceUrls: Array.isArray(value?.sourceUrls)
      ? value.sourceUrls.filter((url): url is string => typeof url === "string").slice(0, 32)
      : [],
    readSourceUrls: stringArray(value?.readSourceUrls),
    discoveredSourceUrls: stringArray(value?.discoveredSourceUrls),
    evidence: researchEvidence(value?.evidence),
  }
}

export const researchTaskDetails = (
  card: ResearchTaskCard,
  snapshot: ConversationSnapshot | undefined,
  parentRunId: RunID | undefined,
  progress: ProgressByRun,
) => {
  const branch = researchBranchForTask(card, snapshot, parentRunId)
  const childRun =
    snapshot?.runs.find((run) => run.branchId === branch?.id && run.id === card.runId) ??
    snapshot?.runs
      .filter((run) => run.branchId === branch?.id)
      .sort((a, b) => b.attempt - a.attempt || b.createdAt.localeCompare(a.createdAt))[0]
  const parentRun = snapshot?.runs.find((run) => run.id === parentRunId)
  const status = childRun?.status ?? (card.status !== "running" ? card.status : (parentRun?.status ?? card.status))
  const transcript = branch && snapshot ? projectTranscript(snapshot, progress, undefined, branch.id) : []
  const hasDurableAnswer =
    childRun?.assistantMessageId &&
    transcript.some(
      (item) =>
        item.message.id === childRun.assistantMessageId && item.parts.some(({ content }) => content.type === "text"),
    )
  const partial =
    status !== "completed" &&
    (card.partial === true || Boolean(card.answer) || card.sourceUrls.length > 0 || Boolean(hasDurableAnswer))
  const terminalError = childRun?.errorMessage ?? parentRun?.errorMessage
  const hasDurableEvidence = transcript.some((item) => {
    const research = researchCardFromParts(item.parts)
    return research?.kind === "page" && research.status === "completed" && Boolean(research.summary)
  })
  return {
    branch,
    run: childRun,
    status,
    partial,
    transcript,
    answer: hasDurableAnswer ? undefined : card.answer,
    evidence: hasDurableEvidence ? [] : (card.evidence ?? []),
    error:
      card.error ??
      (status !== "running" && status !== "pending" && terminalError ? bounded(terminalError, MAX_SUMMARY) : undefined),
    durationMs: durationBetween(childRun?.startedAt, childRun?.completedAt),
  }
}

export const researchBranchForTask = (
  card: ResearchTaskCard,
  snapshot: ConversationSnapshot | undefined,
  parentRunId: RunID | undefined,
): BranchRecord | undefined =>
  snapshot?.branches.find((candidate) => candidate.kind === "research" && candidate.id === card.branchId) ??
  (parentRunId
    ? snapshot?.branches.find(
        (candidate) =>
          candidate.kind === "research" &&
          candidate.parentRunId === parentRunId &&
          candidate.parentToolCallId === card.toolCallId,
      )
    : undefined)

const isTaskStatus = (value: unknown): value is ResearchTaskCard["status"] =>
  ["running", "completed", "failed", "cancelled", "interrupted"].includes(value as string)

const isResearchTool = (name: string) => name === "search_web" || name === "read_page" || name === "webfetch"

const searchResults = (value: unknown) => {
  if (!isRecord(value) || !Array.isArray(value.results)) return []
  return value.results.flatMap((item) => {
    if (!isRecord(item)) return []
    const url = safeExternalUrl(textValue(item.url))
    if (!url) return []
    return [
      {
        title: bounded(textValue(item.title) ?? url, MAX_TITLE),
        url,
        snippet: bounded(textValue(item.snippet) ?? "", MAX_SNIPPET),
      },
    ]
  })
}

const toolError = (value: unknown) => {
  if (!isRecord(value) || value.type !== "error") return undefined
  return bounded(textValue(value.value) ?? "Research could not be completed.", MAX_SUMMARY)
}

const textValue = (value: unknown) => (typeof value === "string" ? value : undefined)

const stringArray = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 32) : []

const researchEvidence = (value: unknown) => {
  if (!Array.isArray(value)) return []
  return value.slice(0, 8).flatMap((item) => {
    if (!isRecord(item)) return []
    const url = textValue(item.url)
    const excerpt = textValue(item.excerpt)
    return url && excerpt ? [{ url, excerpt: bounded(excerpt, 1_200) }] : []
  })
}

const bounded = (value: string, limit: number) => {
  const compact = value.replace(/\s+/g, " ").trim()
  return compact.length > limit ? `${compact.slice(0, limit - 1).trimEnd()}…` : compact
}

const durationBetween = (startedAt: string | undefined, completedAt: string | undefined) => {
  if (!startedAt || !completedAt) return undefined
  const duration = Date.parse(completedAt) - Date.parse(startedAt)
  return Number.isFinite(duration) && duration >= 0 ? duration : undefined
}

const operationDuration = (startedAt: string | undefined, completedAt: string | undefined) => {
  const duration = durationBetween(startedAt, completedAt)
  return duration === undefined ? {} : { durationMs: duration }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
