import type {
  ConversationEventRecord,
  ConversationID,
  ConversationStreamSnapshot,
  RunID,
  RunProgressEvent,
  RunProgressPart,
  RunProgressSnapshot,
  PageReadActivity,
  PageReadActivitySnapshot,
} from "@magi/chat/contracts"
import type { ConversationStore, TranscriptPage } from "@magi/storage"

type ConversationLiveEvent =
  | { readonly type: "change"; readonly change: ConversationEventRecord }
  | { readonly type: "progress"; readonly progress: RunProgressEvent }
  | { readonly type: "page-read"; readonly snapshot: PageReadActivitySnapshot }

interface ActiveProgress {
  readonly preparation?: RunProgressSnapshot["preparation"]
  readonly turnMessageId?: RunProgressEvent["turnMessageId"]
  readonly afterSequence?: number
  readonly conversationId: ConversationID
  readonly runId: RunID
  readonly sequence: number
  readonly parts: ReadonlyMap<string, RunProgressPart>
}

export class ConversationStreamHub {
  readonly #store: ConversationStore
  readonly #subscribers = new Map<ConversationID, Set<(event: ConversationLiveEvent) => void>>()
  readonly #progress = new Map<RunID, ActiveProgress>()
  readonly #activeRuns = new Set<RunID>()
  readonly #pendingProgress = new Map<RunID, RunProgressEvent[]>()
  readonly #connections = new Set<() => void>()
  readonly #pageReads = new Map<ConversationID, Map<string, PageReadActivity>>()
  #pageReadRevision = 0
  readonly #unsubscribeStore: () => void
  #closed = false

  constructor(store: ConversationStore) {
    this.#store = store
    this.#unsubscribeStore = store.subscribeConversationEvents((event) => this.#publishChange(event))
  }

  publishProgress(event: RunProgressEvent) {
    if (this.#closed) return
    if (this.#activeRuns.has(event.runId)) return this.#acceptProgress(event)
    const pending = this.#pendingProgress.get(event.runId)
    if (pending) {
      pending.push(event)
      return
    }
    const events = [event]
    this.#pendingProgress.set(event.runId, events)
    // PostgreSQL change publication can lag the provider. Validate cold publishers
    // without retaining an unbounded set of terminal-run tombstones.
    void Promise.resolve()
      .then(() => this.#store.getRun(event.runId))
      .then((run) => {
        if (this.#closed || this.#pendingProgress.get(event.runId) !== events) return
        this.#pendingProgress.delete(event.runId)
        if (run?.status !== "running") return
        this.#activeRuns.add(event.runId)
        events.forEach((item) => this.#acceptProgress(item))
      })
      .catch(() => {
        if (this.#pendingProgress.get(event.runId) === events) this.#pendingProgress.delete(event.runId)
      })
  }

  publishPageReadActivity(
    conversationId: ConversationID,
    runId: RunID,
    toolCallId: string,
    activity?: PageReadActivity,
  ) {
    if (this.#closed) return
    const key = `${runId}:${toolCallId}`
    const current = this.#pageReads.get(conversationId) ?? new Map<string, PageReadActivity>()
    if (activity) current.set(key, activity)
    else if (!current.delete(key)) return
    if (current.size) this.#pageReads.set(conversationId, current)
    else this.#pageReads.delete(conversationId)
    this.#pageReadRevision++
    this.#notify(conversationId, { type: "page-read", snapshot: this.pageReadSnapshot(conversationId) })
  }

  pageReadSnapshot(conversationId: ConversationID): PageReadActivitySnapshot {
    return {
      conversationId,
      revision: this.#pageReadRevision,
      activities: [...(this.#pageReads.get(conversationId)?.values() ?? [])].slice(0, 128),
    }
  }

  #acceptProgress(event: RunProgressEvent) {
    const current = this.#progress.get(event.runId)
    if (current && event.sequence <= current.sequence) return
    const parts = new Map(current?.turnMessageId === event.turnMessageId ? current?.parts : undefined)
    if (event.type === "attachment-preparation") {
      if (!["uploading", "processing", "ready"].includes(event.text)) return
      this.#progress.set(event.runId, {
        conversationId: event.conversationId,
        runId: event.runId,
        sequence: event.sequence,
        turnMessageId: event.turnMessageId,
        afterSequence: event.afterSequence,
        parts,
        preparation: event.text as RunProgressSnapshot["preparation"],
      })
      this.#notify(event.conversationId, { type: "progress", progress: event })
      return
    }
    const type = event.type === "text-delta" ? "text" : "reasoning"
    const part = parts.get(event.partId)
    parts.set(event.partId, {
      id: event.partId,
      type,
      text: `${part?.text ?? ""}${event.text}`,
    })
    this.#progress.set(event.runId, {
      conversationId: event.conversationId,
      runId: event.runId,
      sequence: event.sequence,
      turnMessageId: event.turnMessageId,
      afterSequence: event.afterSequence,
      parts,
    })
    this.#notify(event.conversationId, { type: "progress", progress: event })
  }

  response(
    conversationId: ConversationID,
    afterCursor: number | undefined,
    signal?: AbortSignal,
    page?: TranscriptPage,
  ) {
    if (this.#closed) return new Response(null, { status: 503 })
    const encoder = new TextEncoder()
    let cleanup: () => void = () => undefined
    const body = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        let closed = false
        let initialized = false
        let deliveredCursor = afterCursor ?? 0
        const deliveredProgress = new Map<RunID, number>()
        let deliveredPageReadRevision = -1
        const pending: Array<ConversationLiveEvent> = []
        const write = (event: string, data: unknown, id?: number) => {
          if (closed) return
          controller.enqueue(encoder.encode(sseFrame(event, data, id)))
        }
        const deliver = (event: ConversationLiveEvent) => {
          if (event.type === "page-read") {
            if (event.snapshot.revision <= deliveredPageReadRevision) return
            deliveredPageReadRevision = event.snapshot.revision
            write("page-read-activity", event.snapshot)
            return
          }
          if (event.type === "change") {
            if (event.change.cursor <= deliveredCursor) return
            deliveredCursor = event.change.cursor
            write("change", event.change, event.change.cursor)
            return
          }
          if (event.progress.sequence <= (deliveredProgress.get(event.progress.runId) ?? 0)) return
          deliveredProgress.set(event.progress.runId, event.progress.sequence)
          write("progress", event.progress)
        }
        const unsubscribe = this.#subscribe(conversationId, (event) => {
          if (initialized) deliver(event)
          else pending.push(event)
        })
        try {
          const state = await this.#store.getConversationStreamState(conversationId, page)
          if (!state) {
            unsubscribe()
            controller.close()
            return
          }

          const progress = this.progressSnapshots(conversationId)
          const pageReads = this.pageReadSnapshot(conversationId)
          deliveredPageReadRevision = pageReads.revision
          if (afterCursor === undefined || afterCursor > state.cursor) {
            const snapshot: ConversationStreamSnapshot = {
              cursor: state.cursor,
              conversation: state.snapshot,
              progress,
              pageReads,
            }
            deliveredCursor = state.cursor
            progress.forEach((item) => deliveredProgress.set(item.runId, item.sequence))
            write("snapshot", snapshot, state.cursor)
          } else {
            const events = await this.#store.listConversationEvents(conversationId, afterCursor)
            events
              .filter((event) => event.cursor <= state.cursor)
              .forEach((event) => deliver({ type: "change", change: event }))
            progress.forEach((item) => {
              deliveredProgress.set(item.runId, item.sequence)
              write("progress-snapshot", item)
            })
            // This authoritative replacement also clears stale activity after a process restart.
            write("page-read-snapshot", pageReads)
          }
        } catch (error) {
          unsubscribe()
          controller.error(error)
          return
        }

        initialized = true
        pending.forEach(deliver)
        const heartbeat = setInterval(() => write("heartbeat", {}), 15_000)
        heartbeat.unref?.()
        const dispose = () => {
          if (closed) return
          closed = true
          clearInterval(heartbeat)
          unsubscribe()
          this.#connections.delete(close)
          signal?.removeEventListener("abort", close)
        }
        const close = () => {
          dispose()
          controller.close()
        }
        cleanup = dispose
        this.#connections.add(close)
        signal?.addEventListener("abort", close, { once: true })
        if (signal?.aborted) close()
      },
      cancel: () => cleanup(),
    })

    return new Response(body, {
      headers: {
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "content-type": "text/event-stream; charset=utf-8",
        "x-accel-buffering": "no",
      },
    })
  }

  progressSnapshots(conversationId: ConversationID): ReadonlyArray<RunProgressSnapshot> {
    return [...this.#progress.values()]
      .filter((progress) => progress.conversationId === conversationId)
      .map((progress) => ({
        conversationId: progress.conversationId,
        runId: progress.runId,
        sequence: progress.sequence,
        turnMessageId: progress.turnMessageId,
        afterSequence: progress.afterSequence,
        parts: [...progress.parts.values()],
        ...(progress.preparation ? { preparation: progress.preparation } : {}),
      }))
  }

  isActive() {
    return this.#connections.size > 0 || this.#subscribers.size > 0
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    this.#unsubscribeStore()
    const connections = [...this.#connections]
    connections.forEach((close) => close())
    this.#subscribers.clear()
    this.#progress.clear()
    this.#activeRuns.clear()
    this.#pendingProgress.clear()
    this.#pageReads.clear()
  }

  #publishChange(change: ConversationEventRecord) {
    if (isRecord(change.data) && typeof change.data.runId === "string") {
      const runId = change.data.runId as RunID
      if (change.type === "tool-result-settled" && typeof change.data.toolCallId === "string")
        this.publishPageReadActivity(change.conversationId, runId, change.data.toolCallId)
      if (change.type === "run-finished") {
        for (const activity of this.#pageReads.get(change.conversationId)?.values() ?? []) {
          if (activity.runId === runId) this.publishPageReadActivity(change.conversationId, runId, activity.toolCallId)
        }
      }
      if (change.type === "run-paused") {
        const activities = [...(this.#pageReads.get(change.conversationId)?.values() ?? [])].filter(
          (activity) => activity.runId === runId,
        )
        // A delayed PostgreSQL pause event must not clear a newer Continue invocation.
        void Promise.resolve()
          .then(() => this.#store.getRun(runId))
          .then((run) => {
            if (this.#closed || run?.status !== "paused") return
            for (const activity of activities) {
              if (this.#pageReads.get(change.conversationId)?.get(`${runId}:${activity.toolCallId}`) === activity)
                this.publishPageReadActivity(change.conversationId, runId, activity.toolCallId)
            }
          })
          .catch(() => undefined)
      }
    }
    if (change.type === "run-started" && isRecord(change.data) && typeof change.data.runId === "string") {
      const runId = change.data.runId as RunID
      this.#activeRuns.add(runId)
      const pending = this.#pendingProgress.get(runId)
      this.#pendingProgress.delete(runId)
      pending?.forEach((event) => this.#acceptProgress(event))
    }
    if (change.type === "run-finished" && isRecord(change.data) && typeof change.data.runId === "string") {
      this.#activeRuns.delete(change.data.runId as RunID)
      this.#pendingProgress.delete(change.data.runId as RunID)
      this.#progress.delete(change.data.runId as RunID)
    }
    this.#notify(change.conversationId, { type: "change", change })
  }

  #subscribe(conversationId: ConversationID, listener: (event: ConversationLiveEvent) => void) {
    const subscribers = this.#subscribers.get(conversationId) ?? new Set()
    subscribers.add(listener)
    this.#subscribers.set(conversationId, subscribers)
    return () => {
      subscribers.delete(listener)
      if (subscribers.size === 0) this.#subscribers.delete(conversationId)
    }
  }

  #notify(conversationId: ConversationID, event: ConversationLiveEvent) {
    this.#subscribers.get(conversationId)?.forEach((subscriber) => subscriber(event))
  }
}

const sseFrame = (event: string, data: unknown, id?: number) =>
  `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
