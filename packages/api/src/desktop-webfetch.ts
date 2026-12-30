import { randomUUID } from "node:crypto"
import { Hono } from "hono"
import {
  DEFAULT_PAGE_READ_CHARACTERS,
  MAX_PAGE_EXTRACTED_CHARACTERS,
  MAX_PAGE_READ_CHARACTERS,
  ResearchError,
  parseReadPageInput,
  parseBrowserCommand,
  boundedBrowserResult,
  type BrowserCommand,
} from "@magi/chat"
import type { DesktopWebfetchPoll, JsonValue, WebfetchInput } from "@magi/chat/contracts"
import { assertPublicPageUrl } from "./research"

interface Worker {
  readonly browser: boolean
  lastSeen: number
  wake?: () => void
}

interface Job {
  readonly wire: DesktopWebfetchPoll["jobs"][number]
  readonly workerId: string
  claimed: boolean
  started: boolean
  readonly onStart?: () => void
  timer: ReturnType<typeof setTimeout>
  readonly finish: (result?: JsonValue) => void
}

export interface DesktopWebfetchBrokerOptions {
  readonly pollMs?: number
  readonly liveMs?: number
  readonly claimMs?: number
  readonly executionMs?: number
}

/** Transient delivery only: durable calls and settlement belong to the Cloud runner. */
export class DesktopWebfetchBroker {
  readonly #workers = new Map<string, Worker>()
  readonly #jobs = new Map<string, Job>()
  readonly #pages = new Map<string, { workerId: string; scope: string; expires: number }>()
  readonly #pollMs: number
  readonly #liveMs: number
  readonly #claimMs: number
  readonly #executionMs: number
  #closed = false

  constructor(options: DesktopWebfetchBrokerOptions = {}) {
    this.#pollMs = options.pollMs ?? 20_000
    this.#liveMs = options.liveMs ?? 30_000
    this.#claimMs = options.claimMs ?? 2_000
    this.#executionMs = options.executionMs ?? 20_000
  }

  connected() {
    this.#expire()
    return this.#workers.size > 0
  }

  connect(browser = false) {
    this.#expire()
    if (this.#closed || this.#workers.size >= 4) throw new Error("Desktop connection capacity exceeded")
    const workerId = randomUUID()
    this.#workers.set(workerId, { lastSeen: Date.now(), browser })
    return { workerId }
  }

  disconnect(workerId: string) {
    const worker = this.#workers.get(workerId)
    this.#workers.delete(workerId)
    for (const [id, page] of this.#pages) if (page.workerId === workerId) this.#pages.delete(id)
    worker?.wake?.()
    for (const job of this.#jobs.values()) if (job.workerId === workerId) job.finish()
  }

  async poll(workerId: string, signal: AbortSignal): Promise<DesktopWebfetchPoll> {
    this.#expire()
    const worker = this.#workers.get(workerId)
    if (!worker || worker.wake || this.#closed) throw new TypeError("Desktop connection is unavailable")
    signal.throwIfAborted()
    worker.lastSeen = Date.now()
    const assigned = () => [...this.#jobs.values()].filter((job) => job.workerId === workerId)
    if (!assigned().some((job) => !job.claimed)) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          signal.removeEventListener("abort", wake)
          worker.wake = undefined
          resolve()
        }
        const timer = setTimeout(wake, assigned().length ? Math.min(1_000, this.#pollMs) : this.#pollMs)
        worker.wake = wake
        signal.addEventListener("abort", wake, { once: true })
      })
    }
    if (signal.aborted) {
      this.disconnect(workerId)
      signal.throwIfAborted()
    }
    if (this.#workers.get(workerId) !== worker) throw new TypeError("Desktop connection is unavailable")
    worker.lastSeen = Date.now()
    const jobs = assigned()
    const unclaimed = jobs.filter((job) => !job.claimed)
    for (const job of unclaimed) {
      job.claimed = true
      clearTimeout(job.timer)
      job.timer = setTimeout(() => job.finish(), this.#executionMs)
    }
    return { jobs: unclaimed.map((job) => job.wire), activeJobIds: jobs.map((job) => job.wire.id) }
  }

  read(
    input: WebfetchInput,
    signal: AbortSignal,
    onState?: (state: "desktop-requested" | "desktop-reading") => void,
  ): Promise<JsonValue | undefined> {
    signal.throwIfAborted()
    assertPublicPageUrl(input.url)
    this.#expire()
    const counts = (id: string) => [...this.#jobs.values()].filter((job) => job.workerId === id).length
    const workerId = [...this.#workers.keys()].sort((a, b) => counts(a) - counts(b)).find((id) => counts(id) < 2)
    if (!workerId || this.#closed) return Promise.resolve(undefined)
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const abort = () => {
        job.finish()
      }
      const job: Job = {
        wire: { id, input },
        workerId,
        claimed: false,
        started: false,
        onStart: onState ? () => onState("desktop-reading") : undefined,
        timer: setTimeout(() => job.finish(), this.#claimMs),
        finish: (result) => {
          if (!this.#jobs.delete(id)) return
          clearTimeout(job.timer)
          signal.removeEventListener("abort", abort)
          this.#workers.get(workerId)?.wake?.()
          if (signal.aborted) reject(signal.reason)
          else resolve(result)
        },
      }
      this.#jobs.set(id, job)
      signal.addEventListener("abort", abort, { once: true })
      onState?.("desktop-requested")
      this.#workers.get(workerId)?.wake?.()
    })
  }

  browserConnected() {
    this.#expire()
    return [...this.#workers.values()].some((worker) => worker.browser)
  }

  execute(command: BrowserCommand, signal: AbortSignal): Promise<JsonValue> {
    signal.throwIfAborted()
    this.#expire()
    if (command.name === "browser_open") assertPublicPageUrl(String(command.input.url))
    for (const [id, page] of this.#pages) if (page.expires < Date.now()) this.#pages.delete(id)
    const pageId = String(command.input.pageId ?? "")
    const page = this.#pages.get(pageId)
    const workerId =
      command.name === "browser_open"
        ? [...this.#workers].find(
            ([id, worker]) => worker.browser && ![...this.#jobs.values()].some((job) => job.workerId === id),
          )?.[0]
        : page?.scope === command.scope
          ? page.workerId
          : undefined
    if (!workerId || this.#closed) return Promise.resolve({ error: "browser_unavailable" })
    if (
      command.name === "browser_open" &&
      [...this.#pages.values()].filter((page) => page.workerId === workerId).length >= 8
    )
      return Promise.resolve({ error: "browser_capacity" })
    // Stateful actions are never redelivered or retried after a timeout.
    if (
      [...this.#jobs.values()].filter((job) => job.workerId === workerId).length >= 2 ||
      [...this.#jobs.values()].some((job) => job.workerId === workerId && "browser" in job.wire)
    )
      return Promise.resolve({ error: "browser_busy" })
    const id = randomUUID()
    const browser = command.name === "browser_open" ? { ...command, input: { ...command.input, pageId: id } } : command
    return new Promise((resolve, reject) => {
      const abort = () => job.finish()
      const job: Job = {
        wire: { id, browser },
        workerId,
        claimed: false,
        started: false,
        timer: setTimeout(() => job.finish(), this.#claimMs),
        finish: (result) => {
          if (!this.#jobs.delete(id)) return
          clearTimeout(job.timer)
          signal.removeEventListener("abort", abort)
          if (
            result &&
            typeof result === "object" &&
            !Array.isArray(result) &&
            !("error" in result) &&
            command.name === "browser_open"
          )
            this.#pages.set(id, { workerId, scope: command.scope, expires: Date.now() + 300000 })
          if (result && page) page.expires = Date.now() + 300000
          if (!result || command.name === "browser_close") this.#pages.delete(pageId)
          this.#workers.get(workerId)?.wake?.()
          if (signal.aborted) reject(signal.reason)
          else
            resolve(
              result ?? {
                error: "browser_interrupted",
                message: "Action outcome is unknown; do not automatically repeat it.",
              },
            )
        },
      }
      this.#jobs.set(id, job)
      signal.addEventListener("abort", abort, { once: true })
      this.#workers.get(workerId)?.wake?.()
    })
  }

  start(workerId: string, jobId: string) {
    this.#expire()
    const job = this.#jobs.get(jobId)
    if (!job || !job.claimed || job.workerId !== workerId || !this.#workers.has(workerId)) return false
    if (!job.started) {
      job.started = true
      job.onStart?.()
    }
    return true
  }

  settle(workerId: string, jobId: string, value: unknown) {
    this.#expire()
    const job = this.#jobs.get(jobId)
    if (!job || !job.claimed || job.workerId !== workerId || !this.#workers.has(workerId)) return false
    try {
      if (
        "browser" in job.wire &&
        (!isRecord(value) ||
          (job.wire.browser.name === "browser_open" && !value.error && value.pageId !== job.wire.browser.input.pageId))
      )
        throw new TypeError("Invalid browser result")
      const result =
        "browser" in job.wire ? boundedBrowserResult(value) : parseDesktopWebfetchResult(value, job.wire.input)
      job.finish(result)
      return true
    } catch (error) {
      job.finish()
      throw new TypeError("Invalid page result", { cause: error })
    }
  }

  close() {
    this.#closed = true
    for (const workerId of this.#workers.keys()) this.disconnect(workerId)
  }

  #expire() {
    for (const [id, worker] of this.#workers) {
      if (Date.now() - worker.lastSeen > this.#liveMs) this.disconnect(id)
    }
  }
}

export const createDesktopWebfetchRoutes = (broker: DesktopWebfetchBroker) => {
  const app = new Hono()
  app.use("*", async (context, next) => {
    context.header("cache-control", "no-store")
    await next()
  })
  app.onError((error, context) => {
    if (error instanceof TypeError)
      return context.json({ error: { code: "invalid_desktop_request", message: "Invalid Desktop request" } }, 400)
    return context.json({ error: { code: "desktop_unavailable", message: "Desktop delivery is unavailable" } }, 500)
  })
  app.post("/connect", async (context) => {
    const body = context.req.header("content-type") ? await readDesktopWebfetchJson(context.req.raw) : {}
    return context.json(broker.connect(body.browser === true), 201)
  })
  app.post("/poll", async (context) => {
    const body = await readDesktopWebfetchJson(context.req.raw)
    const workerId = readIdentifier(body.workerId)
    return context.json(await broker.poll(workerId, context.req.raw.signal))
  })
  app.post("/result", async (context) => {
    const body = await readDesktopWebfetchJson(context.req.raw)
    return context.json({
      accepted: broker.settle(readIdentifier(body.workerId), readIdentifier(body.jobId), body.result),
    })
  })
  app.post("/started", async (context) => {
    const body = await readDesktopWebfetchJson(context.req.raw)
    return context.json({ accepted: broker.start(readIdentifier(body.workerId), readIdentifier(body.jobId)) })
  })
  app.delete("/:workerId", (context) => {
    broker.disconnect(readIdentifier(context.req.param("workerId")))
    return context.body(null, 204)
  })
  return app
}

export const readDesktopWebfetchJson = async (
  request: Pick<Request, "headers" | "body">,
): Promise<Record<string, unknown>> => {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
    throw new TypeError("Expected JSON")
  if (Number(request.headers.get("content-length")) > 96 * 1024) throw new TypeError("Request too large")
  const reader = request.body?.getReader()
  if (!reader) throw new TypeError("Expected a body")
  let bytes = 0
  let text = ""
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TypeError("Request timed out")), 5_000)
  })
  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), deadline])
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > 96 * 1024) throw new TypeError("Request too large")
      text += decoder.decode(chunk.value, { stream: true })
    }
    const value: unknown = JSON.parse(text + decoder.decode())
    if (!isRecord(value)) throw new TypeError("Expected an object")
    return value
  } catch {
    void reader.cancel().catch(() => undefined)
    throw new TypeError("Invalid JSON request")
  } finally {
    clearTimeout(timer)
    reader.releaseLock()
  }
}

export const parseDesktopWebfetchPoll = (value: unknown): DesktopWebfetchPoll => {
  if (
    !isRecord(value) ||
    !Array.isArray(value.jobs) ||
    value.jobs.length > 2 ||
    !Array.isArray(value.activeJobIds) ||
    value.activeJobIds.length > 2
  )
    throw new TypeError("Invalid Desktop poll")
  const activeJobIds = value.activeJobIds.map(readIdentifier)
  const jobs = value.jobs.map((job): DesktopWebfetchPoll["jobs"][number] => {
    if (!isRecord(job)) throw new TypeError("Invalid Desktop job")
    const id = readIdentifier(job.id)
    if (!activeJobIds.includes(id)) throw new TypeError("Inactive Desktop job")
    if (isRecord(job.browser)) {
      const input = job.browser.input
      if (!isRecord(input)) throw new TypeError("Invalid browser job")
      const pageId = input.pageId
      const command = parseBrowserCommand(
        String(job.browser.name),
        job.browser.name === "browser_open" ? { url: input.url } : input,
        String(job.browser.scope ?? ""),
      )
      if (command.name === "browser_open") {
        assertPublicPageUrl(String(command.input.url))
        if (pageId !== id) throw new TypeError("Invalid browser page ID")
      }
      return {
        id,
        browser: { ...command, input: { ...command.input, ...(pageId ? { pageId: readIdentifier(pageId) } : {}) } },
      }
    }
    const input = parseReadPageInput(job.input)
    assertPublicPageUrl(input.url)
    return { id, input }
  })
  return { jobs, activeJobIds }
}

export const readIdentifier = (value: unknown): string => {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value))
    throw new TypeError("Invalid identifier")
  return value
}

const parseDesktopWebfetchResult = (value: unknown, input: WebfetchInput): JsonValue => {
  if (!isRecord(value)) throw new TypeError("Invalid page result")
  if (value.type === "error") {
    const code = value.code
    if (
      typeof code === "string" &&
      [
        "http_status",
        "unsupported_content_type",
        "redirect_limit",
        "timeout",
        "public_destination_required",
        "redirect_destination_restricted",
        "private_address",
        "url_credentials_rejected",
      ].includes(code)
    ) {
      // Never trust arbitrary device error prose, headers or transport details.
      const status =
        typeof value.value === "string"
          ? value.value.match(/^Page request failed \(HTTP ([1-5]\d\d)\)$/)?.[1]
          : undefined
      const error = new ResearchError(code as ResearchError["code"], status ? Number(status) : undefined)
      return { type: "error", code: error.code, value: error.message, execution: "desktop" }
    }
    return { type: "error", value: "Unable to execute webfetch", execution: "desktop" }
  }
  const expectedStart = Math.min(input.start ?? 0, Number(value.totalCharacters))
  if (
    value.url !== new URL(input.url).href ||
    typeof value.finalUrl !== "string" ||
    value.finalUrl.length > 4096 ||
    typeof value.contentType !== "string" ||
    value.contentType.length > 128 ||
    value.format !== (input.format ?? "markdown") ||
    typeof value.content !== "string" ||
    value.content.length > Math.min(input.maxCharacters ?? DEFAULT_PAGE_READ_CHARACTERS, MAX_PAGE_READ_CHARACTERS) ||
    !Number.isInteger(value.totalCharacters) ||
    Number(value.totalCharacters) < 0 ||
    Number(value.totalCharacters) > MAX_PAGE_EXTRACTED_CHARACTERS ||
    value.start !== expectedStart ||
    value.end !== expectedStart + value.content.length ||
    Number(value.end) > Number(value.totalCharacters) ||
    value.hasMore !== Number(value.end) < Number(value.totalCharacters) ||
    typeof value.sourceTruncated !== "boolean"
  )
    throw new TypeError("Invalid page result")
  assertPublicPageUrl(value.finalUrl)
  return {
    url: new URL(input.url).href,
    finalUrl: value.finalUrl,
    contentType: value.contentType,
    format: input.format ?? "markdown",
    content: value.content,
    start: expectedStart,
    end: Number(value.end),
    totalCharacters: Number(value.totalCharacters),
    hasMore: Number(value.end) < Number(value.totalCharacters),
    sourceTruncated: value.sourceTruncated,
    execution: "desktop",
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
