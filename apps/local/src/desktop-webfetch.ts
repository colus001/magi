import { setTimeout as delay } from "node:timers/promises"
import { ResearchService, parseDesktopWebfetchPoll, readDesktopWebfetchJson, readIdentifier } from "@magi/api"
import { createResearchDispatcher } from "@magi/chat"
import type { DesktopWebfetchPoll } from "@magi/chat/contracts"
import type { BrowserBackend } from "@magi/chat"
import type { CloudOAuthService } from "./cloud-auth"

export interface DesktopWebfetchClientOptions {
  readonly auth: Pick<CloudOAuthService, "accessToken" | "status">
  readonly fetch?: typeof fetch
  readonly reader?: ResearchService
  readonly retryMs?: number
  readonly browser?: BrowserBackend
}

interface Connection {
  readonly origin: string
  readonly controller: AbortController
  promise: Promise<void>
}

export class DesktopWebfetchClient {
  readonly #options: DesktopWebfetchClientOptions
  readonly #fetch: typeof fetch
  readonly #connections = new Set<Connection>()
  #current?: Connection
  #closed = false

  constructor(options: DesktopWebfetchClientOptions) {
    this.#options = options
    this.#fetch = options.fetch ?? fetch
  }

  selectCloud(origin: string | null) {
    if (this.#closed || this.#current?.origin === origin) return
    if (origin) {
      const url = new URL(origin)
      if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin || url.username || url.password)
        throw new TypeError("Invalid Cloud origin")
      if (this.#options.auth.status(origin).status !== "connected") throw new TypeError("Cloud is not connected")
    }
    this.#current?.controller.abort()
    this.#current = undefined
    if (!origin) return
    const connection: Connection = { origin, controller: new AbortController(), promise: Promise.resolve() }
    this.#current = connection
    this.#connections.add(connection)
    connection.promise = this.#run(connection).finally(() => this.#connections.delete(connection))
  }

  disconnect(origin: string) {
    if (this.#current?.origin === origin) this.selectCloud(null)
  }

  async close() {
    this.#closed = true
    for (const connection of this.#connections) connection.controller.abort()
    await Promise.all([...this.#connections].map((connection) => connection.promise))
  }

  async #run(connection: Connection) {
    const { origin, controller } = connection
    const signal = controller.signal
    // Remote Cloud requests must never inherit the permissive local/private-network reader.
    const reader = this.#options.reader ?? new ResearchService({ key: () => undefined }, undefined, { mode: "cloud" })
    const dispatch = createResearchDispatcher(reader)
    while (!signal.aborted) {
      let workerId: string | undefined
      let lastToken: string | undefined
      const jobs = new Map<string, { readonly controller: AbortController; readonly promise: Promise<void> }>()
      const session = new AbortController()
      const sessionSignal = AbortSignal.any([signal, session.signal])
      const request = async (path: string, body: unknown, timeoutMs: number) => {
        const token = await this.#options.auth.accessToken(origin)
        sessionSignal.throwIfAborted()
        lastToken = token
        const response = await this.#fetch(new URL(`/api/desktop/webfetch${path}`, origin), {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.any([sessionSignal, AbortSignal.timeout(timeoutMs)]),
        })
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined)
          throw new Error("Desktop connection request failed")
        }
        return readDesktopWebfetchJson(response)
      }
      const execute = async (job: DesktopWebfetchPoll["jobs"][number], jobController: AbortController) => {
        const jobSignal = AbortSignal.any([sessionSignal, jobController.signal, AbortSignal.timeout(18_000)])
        try {
          const started = await request("/started", { workerId, jobId: job.id }, 5_000)
          if (started.accepted !== true || sessionSignal.aborted || jobController.signal.aborted) return
          let result: unknown
          try {
            result =
              "browser" in job
                ? ((await this.#options.browser?.execute(
                    { ...job.browser, scope: `${origin}:${job.browser.scope}` },
                    jobSignal,
                  )) ?? { error: "browser_unavailable" })
                : (await dispatch({ id: job.id, name: "webfetch", input: job.input }, jobSignal)).result
          } catch {
            if (sessionSignal.aborted || jobController.signal.aborted) return
            result =
              "browser" in job
                ? {
                    error: "browser_interrupted",
                    message: "Browser action outcome is unknown; do not automatically repeat it.",
                  }
                : { type: "error", code: "timeout", value: "Research request timed out" }
          }
          if (sessionSignal.aborted || jobController.signal.aborted) return
          await request("/result", { workerId, jobId: job.id, result }, 5_000)
        } catch {
          session.abort()
        } finally {
          jobs.delete(job.id)
        }
      }
      try {
        workerId = readIdentifier((await request("/connect", { browser: !!this.#options.browser }, 5_000)).workerId)
        while (!sessionSignal.aborted) {
          const poll = parseDesktopWebfetchPoll(await request("/poll", { workerId }, 25_000))
          const cancelled = [...jobs].filter(([id]) => !poll.activeJobIds.includes(id)).map(([, job]) => job)
          cancelled.forEach((job) => job.controller.abort())
          await Promise.all(cancelled.map((job) => job.promise))
          for (const job of poll.jobs) {
            if (jobs.has(job.id) || jobs.size >= 2) continue
            const jobController = new AbortController()
            jobs.set(job.id, { controller: jobController, promise: execute(job, jobController) })
          }
        }
      } catch {
        // A broken authenticated delivery connection reconnects; Cloud owns fallback and settlement.
      } finally {
        session.abort()
        this.#options.browser?.release(`${origin}:`)
        await Promise.all([...jobs.values()].map((job) => job.promise))
        if (workerId && lastToken) {
          await this.#fetch(new URL(`/api/desktop/webfetch/${workerId}`, origin), {
            method: "DELETE",
            headers: { authorization: `Bearer ${lastToken}` },
            redirect: "error",
            credentials: "omit",
            signal: AbortSignal.timeout(2_000),
          })
            .then((response) => response.body?.cancel())
            .catch(() => undefined)
        }
      }
      if (!signal.aborted) await delay(this.#options.retryMs ?? 2_000, undefined, { signal }).catch(() => undefined)
    }
  }
}
