import { InvalidProviderOutputReason, LLM, LLMError, Message } from "@magi/llm"
import { resolveModel, type ProviderConfigurations } from "./model-resolver"
import type {
  ConversationID,
  ConversationSnapshot,
  ConversationTitleJob,
  PartContent,
  ConversationRecord,
  MessageID,
  RunID,
} from "./contracts"
import type { ProviderTurn } from "./runner"
import { prompt } from "./prompt"
import { classifyProviderFailure } from "./provider-failure"

export interface ConversationTitleGeneratorOptions {
  readonly store: ConversationTitlePersistence
  readonly providerConfigurations: ProviderConfigurations | (() => ProviderConfigurations)
  readonly providerTurn: ProviderTurn
  readonly now?: () => Date
}

export interface ConversationTitlePersistence {
  getConversation(id: ConversationID): ConversationSnapshot | undefined | Promise<ConversationSnapshot | undefined>
  listTitleJobs(): ReadonlyArray<ConversationTitleJob> | Promise<ReadonlyArray<ConversationTitleJob>>
  recoverTitleJobs(staleBefore: string): void | Promise<void>
  claimTitleJob(
    conversationId: ConversationID,
  ): ConversationTitleJob | undefined | Promise<ConversationTitleJob | undefined>
  completeTitleJob(input: {
    conversationId: ConversationID
    promptMessageId: MessageID
    runId: RunID
    title: string
    status: "completed" | "failed"
  }): ConversationRecord | undefined | Promise<ConversationRecord | undefined>
}

export class ConversationTitleGenerator {
  readonly #store: ConversationTitlePersistence
  readonly #configurations: ConversationTitleGeneratorOptions["providerConfigurations"]
  readonly #providerTurn: ProviderTurn
  readonly #now: () => Date
  readonly #queued = new Set<ConversationID>()
  readonly #tasks = new Set<Promise<void>>()
  #tail: Promise<void> = Promise.resolve()
  #closed = false

  constructor(options: ConversationTitleGeneratorOptions) {
    this.#store = options.store
    this.#configurations = options.providerConfigurations
    this.#providerTurn = options.providerTurn
    this.#now = options.now ?? (() => new Date())
  }

  schedule(conversationId: ConversationID): void {
    if (this.#closed || this.#queued.has(conversationId)) return
    this.#queued.add(conversationId)
    const task = this.#tail
      .then(async () => {
        this.#queued.delete(conversationId)
        await this.#run(conversationId)
      })
      .finally(() => this.#tasks.delete(task))
    this.#tail = task.catch(() => {})
    this.#tasks.add(task)
  }

  async recover(): Promise<void> {
    await this.#store.recoverTitleJobs(this.#now().toISOString())
    for (const job of await this.#store.listTitleJobs()) this.schedule(job.conversationId)
  }

  async shutdown(): Promise<void> {
    this.#closed = true
    await Promise.allSettled(this.#tasks)
  }

  isActive(): boolean {
    return this.#queued.size > 0 || this.#tasks.size > 0
  }

  async #run(conversationId: ConversationID): Promise<void> {
    const job = await this.#store.claimTitleJob(conversationId)
    if (!job) return
    const snapshot = await this.#store.getConversation(conversationId)
    const promptMessage = snapshot?.messages.find((entry) => entry.message.id === job.promptMessageId)
    const source =
      promptMessage?.parts
        .map((entry) => contentToSource(entry.content))
        .filter(Boolean)
        .join("\n") ?? ""
    const userCount = snapshot?.messages.filter(
      (entry) => entry.message.role === "user" && entry.message.branchId === promptMessage?.message.branchId,
    ).length
    let title = ""
    try {
      if (source && userCount === 1) {
        const configurations =
          typeof this.#configurations === "function" ? this.#configurations() : this.#configurations
        const model = resolveModel(job.model, configurations, conversationId)
        const outputLimit = new AbortController()
        let outputCharacters = 0
        const response = await this.#providerTurn(
          LLM.request({
            id: job.runId,
            model,
            system: prompt("title"),
            messages: [Message.user(`${prompt("title-request")}\n`), Message.user(source.slice(0, 8_000))],
            tools: [],
            ...(job.model.provider === "openai" ? { http: { headers: { "session-id": conversationId } } } : {}),
          }),
          AbortSignal.any([AbortSignal.timeout(30_000), outputLimit.signal]),
          (event) => {
            if (event.type !== "text-delta" && event.type !== "reasoning-delta") return
            outputCharacters += event.text.length
            if (outputCharacters > 32_000)
              outputLimit.abort(
                new LLMError({
                  module: "ProviderTurn",
                  method: "generate",
                  reason: new InvalidProviderOutputReason({ message: "Title response exceeded the character limit" }),
                }),
              )
          },
        )
        title = normalizeTitle(response.message.content.map((part) => (part.type === "text" ? part.text : "")).join(""))
        if (!title)
          throw new LLMError({
            module: "ProviderTurn",
            method: "generate",
            reason: new InvalidProviderOutputReason({ message: "Title response contained no usable text" }),
          })
      }
    } catch (error) {
      try {
        console.error(
          JSON.stringify({
            level: "error",
            time: new Date().toISOString(),
            event: "title-generation-failure",
            conversationId,
            runId: job.runId,
            provider: job.model.provider,
            model: job.model.model,
            ...classifyProviderFailure(error),
          }),
        )
      } catch {
        // A failed diagnostic sink must not prevent title job settlement.
      }
    }
    await this.#store.completeTitleJob({
      conversationId,
      promptMessageId: job.promptMessageId,
      runId: job.runId,
      title: title || snapshot?.conversation.title || "New conversation",
      status: title ? "completed" : "failed",
    })
  }
}

const contentToSource = (content: PartContent): string => {
  if (content.type === "text") return content.text
  if (content.type === "attachment") return `[Attachment: ${content.name}]`
  return ""
}

export const normalizeTitle = (value: string): string => {
  // Scan once and keep an unfinished reasoning block out of the visible title.
  const visible: string[] = []
  let start = 0
  let closing = ""
  for (const tag of value.matchAll(/<\/?(?:think|reasoning)>/gi)) {
    const name = tag[0].toLowerCase()
    if (!closing && !name.startsWith("</")) {
      visible.push(value.slice(start, tag.index))
      closing = `</${name.slice(1)}`
    } else if (name === closing) {
      start = tag.index + name.length
      closing = ""
    }
  }
  if (!closing) visible.push(value.slice(start))
  const line = visible
    .join("")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  const title = (line ?? "").replace(/^#+\s*/, "").replace(/^["'“”‘’]+/, "")
  let end = title.length
  while (end && `"'\u201c\u201d\u2018\u2019`.includes(title.charAt(end - 1))) end--
  const cleaned = title.slice(0, end).replace(/\s+/g, " ").trim()
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return ""
  const characters = Array.from(cleaned)
  return characters.length > 100 ? `${characters.slice(0, 97).join("")}...` : cleaned
}
