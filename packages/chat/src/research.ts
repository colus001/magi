import { ToolDefinition, type ToolCallPart } from "@magi/llm"
import type {
  AdmitResearchChildRequest,
  AdmitResearchChildResponse,
  ConversationID,
  ConversationSnapshot,
  JsonValue,
  WebfetchInput,
  WebfetchOutput,
} from "./contracts"
import type { ConversationRunner, ToolDispatcher, ToolDispatcherContext } from "./runner"
import type { RunRecord } from "./contracts"
import { prompt } from "./prompt"

export const TASK = "task"
export class ResearchPausedError extends DOMException {
  constructor() {
    super("Research child is paused", "ResearchPausedError")
  }
}
export const DEFAULT_PAGE_READ_CHARACTERS = 12_000
export const MAX_PAGE_READ_CHARACTERS = 12_000
export const MAX_PAGE_EXTRACTED_CHARACTERS = 500_000
export const MAX_PAGE_START = MAX_PAGE_EXTRACTED_CHARACTERS - 1

const MAX_RESEARCH_ANSWER = 100_000
const MAX_RESEARCH_ERROR = 420
const MAX_RESEARCH_EVIDENCE = 8
const MAX_RESEARCH_EVIDENCE_TEXT = 1_200
const browserReadNames = ["browser_open", "browser_snapshot", "browser_click", "browser_fill", "browser_scroll"]
const researchRunErrorCodes = [
  "run_capacity_failed",
  "run_claim_failed",
  "model_steps_exceeded",
  "conversation_not_found",
  "run_projection_failed",
  "history_projection_failed",
  "model_unsupported",
  "attachment_unsupported",
  "model_resolution_failed",
  "request_preparation_failed",
  "context_window_exceeded",
  "run_timeout",
  "response_too_large",
  "response_projection_failed",
  "tool_runtime_unavailable",
  "tool_output_too_large",
  "tool_execution_failed",
  "run_execution_failed",
  "server_stopped",
  "run_cancelled",
] as const

const allowlistedRunErrorCode = (value: unknown) =>
  typeof value === "string" && (researchRunErrorCodes as readonly string[]).includes(value) ? value : undefined

const boundedResearchText = (value: unknown, limit: number) =>
  typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim().slice(0, limit) : undefined

export const taskToolDefinition = new ToolDefinition({
  name: TASK,
  description: prompt("task-research"),
  inputSchema: {
    type: "object",
    properties: {
      description: { type: "string", minLength: 1, maxLength: 200 },
      prompt: { type: "string", minLength: 1, maxLength: 4000 },
    },
    required: ["description", "prompt"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      branchId: { type: "string", minLength: 1, maxLength: 128 },
      runId: { type: "string", minLength: 1, maxLength: 128 },
      status: { type: "string", enum: ["pending", "running", "completed", "failed", "cancelled", "interrupted"] },
      answer: { type: "string", maxLength: 100_000 },
      sourceUrls: { type: "array", maxItems: 32, items: { type: "string", maxLength: 4096 } },
      readSourceUrls: { type: "array", maxItems: 32, items: { type: "string", maxLength: 4096 } },
      discoveredSourceUrls: { type: "array", maxItems: 32, items: { type: "string", maxLength: 4096 } },
      evidence: {
        type: "array",
        maxItems: MAX_RESEARCH_EVIDENCE,
        items: {
          type: "object",
          properties: {
            url: { type: "string", maxLength: 4096 },
            excerpt: { type: "string", maxLength: MAX_RESEARCH_EVIDENCE_TEXT },
          },
          required: ["url", "excerpt"],
          additionalProperties: false,
        },
      },
      partial: { type: "boolean" },
      errorCode: { type: "string", enum: [...researchRunErrorCodes], maxLength: 64 },
      errorMessage: { type: "string", maxLength: 420 },
    },
    required: [
      "branchId",
      "runId",
      "status",
      "answer",
      "sourceUrls",
      "readSourceUrls",
      "discoveredSourceUrls",
      "evidence",
      "partial",
    ],
    additionalProperties: false,
  },
})

export interface ResearchTaskInput {
  readonly description: string
  readonly prompt: string
}

export const parseResearchTaskInput = (value: unknown): ResearchTaskInput => {
  if (!isRecord(value) || typeof value.description !== "string" || typeof value.prompt !== "string")
    throw new TypeError("Invalid research task input")
  if (!value.description.trim() || value.description.length > 200 || !value.prompt.trim() || value.prompt.length > 4000)
    throw new TypeError("Research task description and prompt are bounded and required")
  return { description: value.description, prompt: value.prompt }
}

export const createResearchTaskDispatcher =
  (options: {
    readonly admit: (
      input: AdmitResearchChildRequest,
    ) => AdmitResearchChildResponse | Promise<AdmitResearchChildResponse>
    readonly snapshot: (
      id: ConversationID,
    ) => ConversationSnapshot | undefined | Promise<ConversationSnapshot | undefined>
    readonly runner: Pick<ConversationRunner, "execute">
    readonly resume?: (run: RunRecord) => RunRecord | Promise<RunRecord>
  }): ToolDispatcher =>
  async (call, signal, context) => {
    signal.throwIfAborted()
    if (!context) throw new TypeError("Research tasks require a parent execution context")
    const input = parseResearchTaskInput(call.input)
    const admitted = await options.admit({
      ...input,
      conversationId: context.conversationId,
      parentBranchId: context.parentBranchId,
      parentRunId: context.parentRunId,
      parentToolCallId: call.id,
      model: context.parentModel,
      ...(context.parentVariant ? { variant: context.parentVariant } : {}),
    })
    // execute links even an already-aborted signal before claiming or calling a provider.
    if (admitted.outcome === "exact-retry" && admitted.run.status === "paused") {
      if (!options.resume) throw new TypeError("Paused research children require a resume callback")
      await options.resume(admitted.run)
    }
    const result = await options.runner.execute(context.conversationId, admitted.run.id, signal)
    signal.throwIfAborted()
    if (result.status === "paused") throw new ResearchPausedError()
    const snapshot = await options.snapshot(context.conversationId)
    const childMessages =
      snapshot?.messages
        .filter(({ message }) => message.branchId === admitted.branch.id)
        .sort((a, b) => b.message.sequence - a.message.sequence) ?? []
    const designated = result.assistantMessageId
      ? childMessages.find(({ message }) => message.id === result.assistantMessageId)
      : undefined
    const fallback =
      result.status !== "completed"
        ? childMessages.find(({ message }) => message.role === "assistant" && message.status === "complete")
        : undefined
    const answer =
      (designated ?? fallback)?.parts
        .flatMap(({ content }) => (content.type === "text" ? [content.text] : []))
        .join("\n")
        .slice(0, MAX_RESEARCH_ANSWER) ?? ""
    const parts = childMessages.flatMap(({ parts }) => parts.map(({ content }) => content))
    const sourceUrls = researchSourceUrls(parts)
    const sources = researchSources(parts)
    const partial = result.status !== "completed" && (answer.length > 0 || sourceUrls.length > 0)
    const errorCode = allowlistedRunErrorCode(result.errorCode)
    const errorMessage = boundedResearchText(result.errorMessage, MAX_RESEARCH_ERROR)
    return {
      result: {
        branchId: admitted.branch.id,
        runId: result.id,
        status: result.status,
        answer,
        sourceUrls,
        readSourceUrls: sources.read,
        discoveredSourceUrls: sources.discovered,
        evidence: sources.evidence,
        partial,
        ...(errorCode ? { errorCode } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      },
    }
  }

export const researchSourceUrls = (parts: ReadonlyArray<import("./contracts").PartContent>): string[] => {
  const urls = new Set<string>()
  const add = (value: unknown) => {
    if (urls.size >= 32 || typeof value !== "string" || value.length > 4096) return
    try {
      const url = new URL(value)
      if (
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        !url.password &&
        url.href.length <= 4096
      )
        urls.add(url.href)
    } catch {
      /* Invalid source URLs are not exposed. */
    }
  }
  for (const part of parts) {
    if (urls.size >= 32) break
    if (part.type === "citation") add(part.url)
    if (part.type !== "tool-result" || !isRecord(part.result)) continue
    if (part.name === WEBFETCH || part.name === READ_PAGE || browserReadNames.includes(part.name)) {
      add(part.result.finalUrl)
      add(part.result.url)
    }
    if (part.name === SEARCH_WEB && Array.isArray(part.result.results)) {
      for (const result of part.result.results) {
        if (urls.size >= 32) break
        if (isRecord(result)) add(result.url)
      }
    }
  }
  return [...urls]
}

export interface ResearchEvidence {
  readonly [key: string]: JsonValue
  readonly url: string
  readonly excerpt: string
}

export const researchSources = (
  parts: ReadonlyArray<import("./contracts").PartContent>,
): { readonly read: string[]; readonly discovered: string[]; readonly evidence: ResearchEvidence[] } => {
  const read = new Set<string>()
  const discovered = new Set<string>()
  const evidence: ResearchEvidence[] = []
  const add = (urls: Set<string>, value: unknown) => {
    if (urls.size >= 32 || typeof value !== "string" || value.length > 4096) return undefined
    try {
      const url = new URL(value)
      if (
        (url.protocol !== "https:" && url.protocol !== "http:") ||
        url.username ||
        url.password ||
        url.href.length > 4096
      )
        return undefined
      urls.add(url.href)
      return url.href
    } catch {
      return undefined
    }
  }
  for (const part of parts) {
    if (part.type === "citation") add(discovered, part.url)
    if (part.type !== "tool-result" || !isRecord(part.result) || part.result.type === "error" || part.result.error)
      continue
    if (part.name === SEARCH_WEB && Array.isArray(part.result.results)) {
      for (const result of part.result.results) {
        if (isRecord(result)) add(discovered, result.url)
      }
      continue
    }
    const browserRead = browserReadNames.includes(part.name) && typeof part.result.text === "string"
    if (browserRead && Array.isArray(part.result.interactive)) {
      for (const element of part.result.interactive) if (isRecord(element)) add(discovered, element.href)
    }
    if (part.name !== WEBFETCH && part.name !== READ_PAGE && !browserRead) continue
    const url = add(read, part.result.finalUrl) ?? add(read, part.result.url)
    const excerpt = boundedResearchText(
      browserRead ? part.result.text : part.result.content,
      MAX_RESEARCH_EVIDENCE_TEXT,
    )
    if (!url || !excerpt || evidence.length >= MAX_RESEARCH_EVIDENCE) continue
    evidence.push({ url, excerpt })
  }
  return {
    read: [...read],
    discovered: [...discovered].filter((url) => !read.has(url)),
    evidence,
  }
}

export const SEARCH_WEB = "search_web"
export const READ_PAGE = "read_page"
export const WEBFETCH = "webfetch"

export interface SearchWebInput {
  readonly query: string
  readonly limit?: number
}

export type ReadPageInput = WebfetchInput

export interface SearchResult {
  readonly title: string
  readonly url: string
  readonly snippet: string
}

export interface SearchWebOutput {
  readonly provider: "exa" | "parallel"
  readonly text?: string
  readonly results: ReadonlyArray<SearchResult>
}

export type ReadPageOutput = WebfetchOutput

export interface ResearchBackend {
  searchWeb(input: SearchWebInput, signal?: AbortSignal, context?: ResearchContext): Promise<SearchWebOutput>
  readPage(input: ReadPageInput, signal?: AbortSignal): Promise<ReadPageOutput>
}

export type ResearchContext = ToolDispatcherContext

const researchErrorMessages = {
  http_status: "Page request failed",
  unsupported_content_type: "Unsupported page content type",
  redirect_limit: "Too many redirects",
  timeout: "Research request timed out",
  public_destination_required: "URL must use HTTP(S) and a public destination",
  redirect_destination_restricted: "Redirect destination is not allowed",
  private_address: "Destination resolves to a private address",
  url_credentials_rejected: "URL must not contain credentials",
} as const

export class ResearchError extends Error {
  readonly code: keyof typeof researchErrorMessages

  constructor(code: keyof typeof researchErrorMessages, status?: number) {
    const message = Object.hasOwn(researchErrorMessages, code) ? researchErrorMessages[code] : "Research request failed"
    super(
      code === "http_status" && typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
        ? `${message} (HTTP ${status})`
        : message,
    )
    this.name = "ResearchError"
    this.code = code
  }
}

export const researchToolDefinitions: ReadonlyArray<ToolDefinition.Input> = [
  new ToolDefinition({
    name: WEBFETCH,
    description: prompt("webfetch"),
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", minLength: 1, maxLength: 4096 },
        format: { type: "string", enum: ["text", "markdown"], default: "markdown" },
        start: { type: "integer", minimum: 0, maximum: MAX_PAGE_START, default: 0 },
        maxCharacters: {
          type: "integer",
          minimum: 1,
          maximum: MAX_PAGE_READ_CHARACTERS,
          default: DEFAULT_PAGE_READ_CHARACTERS,
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        finalUrl: { type: "string" },
        contentType: { type: "string" },
        format: { type: "string" },
        content: { type: "string" },
        start: { type: "integer" },
        end: { type: "integer" },
        totalCharacters: { type: "integer" },
        hasMore: { type: "boolean" },
        sourceTruncated: { type: "boolean" },
        execution: { type: "string", enum: ["desktop", "cloud"] },
      },
      required: [
        "url",
        "finalUrl",
        "contentType",
        "format",
        "content",
        "start",
        "end",
        "totalCharacters",
        "hasMore",
        "sourceTruncated",
      ],
    },
  }),
]

export const searchWebToolDefinition = new ToolDefinition({
  name: SEARCH_WEB,
  description: prompt("search-web"),
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, maxLength: 2000 },
      limit: { type: "integer", minimum: 1, maximum: 10, default: 5 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      provider: { type: "string", enum: ["exa", "parallel"] },
      text: { type: "string", maxLength: 10_000 },
      results: { type: "array" },
    },
    required: ["provider", "results"],
  },
})

export const researchToolDefinitionsForSearch = (configured: boolean): ReadonlyArray<ToolDefinition.Input> =>
  configured ? [searchWebToolDefinition, ...researchToolDefinitions] : researchToolDefinitions

export const createResearchDispatcher =
  (backend: ResearchBackend) =>
  async (
    call: Pick<ToolCallPart, "id" | "name" | "input">,
    signal: AbortSignal,
    context?: ResearchContext,
  ): Promise<{ readonly result: JsonValue }> => {
    let backendStarted = false
    try {
      if (call.name === SEARCH_WEB) {
        const input = parseSearchInput(call.input)
        backendStarted = true
        return { result: (await backend.searchWeb(input, signal, context)) as unknown as JsonValue }
      }
      if (call.name === READ_PAGE || call.name === WEBFETCH) {
        const input = parseReadPageInput(call.input)
        backendStarted = true
        return { result: (await backend.readPage(input, signal)) as unknown as JsonValue }
      }
      return { result: { type: "error", value: `Unknown research tool: ${call.name}` } }
    } catch (error) {
      if (signal.aborted) throw error
      return {
        result: {
          type: "error",
          ...(error instanceof ResearchError ? { code: error.code } : {}),
          value:
            error instanceof ResearchError || (!backendStarted && error instanceof TypeError)
              ? error.message
              : `Unable to execute ${call.name}`,
        },
      }
    }
  }

export const parseSearchInput = (value: unknown): SearchWebInput => {
  if (
    !isRecord(value) ||
    typeof value.query !== "string" ||
    value.query.trim().length === 0 ||
    value.query.length > 2000
  )
    throw new TypeError("Invalid search_web input")
  if (
    value.limit !== undefined &&
    (typeof value.limit !== "number" || !Number.isInteger(value.limit) || value.limit < 1 || value.limit > 10)
  )
    throw new TypeError("Invalid search_web limit")
  return { query: value.query, ...(typeof value.limit === "number" ? { limit: value.limit } : {}) }
}

export const parseReadPageInput = (value: unknown): ReadPageInput => {
  if (!isRecord(value) || typeof value.url !== "string" || value.url.length === 0 || value.url.length > 4096)
    throw new TypeError("Invalid read_page input")
  if (value.format !== undefined && value.format !== "text" && value.format !== "markdown")
    throw new TypeError("Invalid read_page format")
  if (
    value.start !== undefined &&
    (typeof value.start !== "number" ||
      !Number.isSafeInteger(value.start) ||
      value.start < 0 ||
      value.start > MAX_PAGE_START)
  )
    throw new TypeError("Invalid read_page start")
  if (
    value.maxCharacters !== undefined &&
    (typeof value.maxCharacters !== "number" ||
      !Number.isSafeInteger(value.maxCharacters) ||
      value.maxCharacters < 1 ||
      value.maxCharacters > MAX_PAGE_READ_CHARACTERS)
  )
    throw new TypeError("Invalid read_page maxCharacters")
  let url: URL
  try {
    url = new URL(value.url)
  } catch {
    throw new TypeError("Invalid read_page URL")
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password)
    throw new TypeError("read_page requires an HTTP(S) URL without credentials")
  return {
    url: value.url,
    ...(value.format ? { format: value.format } : {}),
    ...(typeof value.start === "number" ? { start: value.start } : {}),
    ...(typeof value.maxCharacters === "number" ? { maxCharacters: value.maxCharacters } : {}),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
