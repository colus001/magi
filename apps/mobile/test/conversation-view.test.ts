import { describe, expect, onTestFinished, test } from "vitest"
import {
  assertAdmitPromptRequest,
  assertResumeRunRequest,
  type ResumeRunRequest,
  createEntityId,
  type AdmitPromptRequest,
  type ConversationSnapshot,
  type MessageID,
  type ModelSelection,
  type PartID,
} from "@magi/chat/contracts"
import { projectTranscript } from "@magi/client/conversation-state"
import { createConversationView } from "../src/conversation-view"
import { createMobileApi, type MobileChatFetch } from "../src/mobile-api"

const model: ModelSelection = { provider: "openai", model: "fixture-model", protocol: "responses" }

const fixture = () => {
  const id = createEntityId<ConversationSnapshot["conversation"]["id"]>()
  const branchId = createEntityId<ConversationSnapshot["branches"][number]["id"]>()
  const timestamp = new Date().toISOString()
  let snapshot: ConversationSnapshot = {
    conversation: {
      id,
      title: "Fixture conversation",
      syncMode: "enabled",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    branches: [{ id: branchId, conversationId: id, kind: "conversation", createdAt: timestamp }],
    messages: [],
    runs: [],
  }
  let cursor = 0
  let starts = 0
  let cancellations = 0
  let disconnected = 0
  let lostAdmission = false
  let rejectAdmission = false
  let failReads = false
  let delayedRead: ((value: Response) => void) | undefined
  let holdRead = false
  const requests: AdmitPromptRequest[] = []
  const answers: ResumeRunRequest[] = []
  const subscribers = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const sendEvent = (event: string, data: unknown) => {
    for (const subscriber of subscribers)
      subscriber.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
  }
  const emitSnapshot = () => sendEvent("snapshot", { cursor: ++cursor, conversation: snapshot, progress: [] })
  const transport: MobileChatFetch = async (url, init) => {
    const parsed = new URL(url)
    expect(parsed.origin).toBe("https://cloud.example")
    expect(init.headers.authorization).toBe("Bearer fixture-access")
    expect(init.credentials).toBe("omit")
    expect(init.redirect).toBe("error")
    if (parsed.pathname.endsWith("/events")) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          subscribers.add(controller)
          controller.enqueue(
            new TextEncoder().encode(
              `event: snapshot\ndata: ${JSON.stringify({ cursor, conversation: snapshot, progress: [] })}\n\n`,
            ),
          )
        },
        cancel() {
          disconnected++
          subscribers.clear()
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    }
    if (parsed.pathname.endsWith("/prompts")) {
      if (typeof init.body !== "string") throw new Error("Expected a JSON prompt body")
      const input: unknown = JSON.parse(init.body!)
      assertAdmitPromptRequest(input)
      requests.push(input)
      if (rejectAdmission) {
        rejectAdmission = false
        return Response.json({ error: {} }, { status: 400 })
      }
      if (!snapshot.runs.some((run) => run.id === input.runId)) {
        starts++
        snapshot = {
          ...snapshot,
          messages: [
            ...snapshot.messages,
            {
              message: {
                id: input.messageId,
                branchId,
                sequence: snapshot.messages.length,
                role: "user",
                status: "complete",
                createdAt: timestamp,
              },
              parts: [
                {
                  id: input.partId,
                  messageId: input.messageId,
                  sequence: 0,
                  content: { type: "text", text: input.text },
                  createdAt: timestamp,
                },
              ],
            },
          ],
          runs: [
            ...snapshot.runs,
            {
              id: input.runId,
              branchId,
              promptMessageId: input.messageId,
              model: input.model,
              status: "running",
              attempt: 1,
              pauseRequested: false,
              checkpointRevision: 0,
              executionGeneration: 0,
              createdAt: timestamp,
            },
          ],
        }
      }
      if (lostAdmission) {
        lostAdmission = false
        throw new TypeError("Lost acknowledgement")
      }
      return Response.json({ outcome: "exact-retry" })
    }
    if (parsed.pathname.endsWith("/resume")) {
      const input: unknown = JSON.parse(String(init.body))
      assertResumeRunRequest(input)
      answers.push(input)
      if (answers.length === 1) throw new TypeError("Lost response")
      snapshot = { ...snapshot, runs: snapshot.runs.map((run) => ({ ...run, status: "running" })) }
      return Response.json({ outcome: "exact-retry", run: snapshot.runs[0] })
    }
    if (parsed.pathname.endsWith("/cancel")) {
      cancellations++
      return Response.json({ accepted: true })
    }
    if (failReads) throw new TypeError("Offline")
    if (holdRead) {
      holdRead = false
      const response = Response.json(snapshot)
      return new Promise<Response>((resolve) => {
        delayedRead = () => resolve(response)
      })
    }
    return Response.json(snapshot)
  }
  const api = createMobileApi(
    { mode: "cloud", origin: "https://cloud.example", session: { getAccessToken: async () => "fixture-access" } },
    transport,
  )
  const view = createConversationView(id, api)
  onTestFinished(() => view.suspend())
  const finish = (text: string) => {
    const run = snapshot.runs[0]!
    const messageId = createEntityId<MessageID>()
    snapshot = {
      ...snapshot,
      messages: [
        ...snapshot.messages,
        {
          message: {
            id: messageId,
            branchId,
            sequence: snapshot.messages.length,
            role: "assistant",
            status: "complete",
            model: model.model,
            createdAt: timestamp,
          },
          parts: [
            {
              id: createEntityId<PartID>(),
              messageId,
              sequence: 0,
              content: { type: "text", text },
              createdAt: timestamp,
            },
          ],
        },
      ],
      runs: snapshot.runs.map((value) => ({ ...value, status: "completed", assistantMessageId: messageId })),
    }
    return run.id
  }
  return {
    view,
    answers,
    ask: () => {
      snapshot = {
        ...snapshot,
        runs: snapshot.runs.map((run) => ({
          ...run,
          status: "paused",
          pauseReason: "question",
          checkpointRevision: 3,
          checkpoint: {
            phase: "tools",
            modelSteps: 1,
            toolCallCount: 1,
            synthesisRequested: false,
            afterSequence: 0,
            partialMessageIds: [],
            inactivityRetryUsed: false,
            question: {
              toolCallId: "choice",
              questions: [{ text: "Which?", options: ["A", "B"], multiple: false, recommended: 0 }],
            },
          },
        })),
      }
      emitSnapshot()
    },
    id,
    requests,
    sendEvent,
    emitSnapshot,
    finish,
    loseAdmission: () => {
      lostAdmission = true
      failReads = true
    },
    rejectAdmission: () => {
      rejectAdmission = true
    },
    reconnectReads: () => {
      failReads = false
    },
    delayRead: () => {
      holdRead = true
    },
    releaseRead: () => delayedRead?.(Response.json(snapshot)),
    readPending: () => Boolean(delayedRead),
    snapshot: () => snapshot,
    counts: () => ({ starts, cancellations, disconnected, subscribers: subscribers.size }),
  }
}

describe("native conversation client", () => {
  test("answers the saved question once across an ambiguous failure and repeated taps", async () => {
    const f = fixture()
    f.view.start()
    await expect.poll(() => f.view.getSnapshot().snapshot).toBeDefined()
    await f.view.send("Ask me", model)
    f.ask()
    await expect.poll(() => f.view.getSnapshot().snapshot?.runs[0]?.status).toBe("paused")
    expect(await f.view.send("Blocked", model)).toBe(false)
    await f.view.respond("stale", [["B"]])
    expect(f.answers).toHaveLength(0)
    await f.view.respond("choice", [["A"]])
    expect(f.view.getSnapshot().error).toBeDefined()
    await Promise.all([f.view.respond("choice", [["A"]]), f.view.respond("choice", [["A"]])])
    expect(f.answers).toHaveLength(2)
    expect(f.answers[0]).toEqual(f.answers[1])
    expect(f.answers[0]).toMatchObject({
      runId: f.requests[0]!.runId,
      expectedCheckpointRevision: 3,
      questionResponse: { toolCallId: "choice", answers: [["A"]] },
    })
    expect(f.view.getSnapshot().snapshot?.runs[0]?.status).toBe("running")
    expect(f.counts().starts).toBe(1)
  })
  test("a definitive admission rejection leaves the draft editable without a stuck optimistic message", async () => {
    const f = fixture()
    f.view.start()
    await expect.poll(() => f.view.getSnapshot().snapshot).toBeDefined()
    f.rejectAdmission()
    expect(await f.view.send("Keep this draft", model)).toBe(false)
    expect(f.view.getSnapshot().pending).toBeUndefined()
    expect(f.view.getSnapshot().optimistic).toBeUndefined()
    expect(f.counts().starts).toBe(0)
    expect(await f.view.send("Keep this draft", { provider: "anthropic", model: "available-model" })).toBe(true)
    expect(f.counts().starts).toBe(1)
  })
  test("retries ambiguous admission explicitly with the same IDs, model, and idempotency key", async () => {
    const f = fixture()
    f.view.start()
    await expect.poll(() => f.view.getSnapshot().snapshot?.conversation.id).toBe(f.id)
    f.loseAdmission()
    await f.view.send("First question", model, [], "high")
    expect(f.view.getSnapshot().pending?.request.variant).toBe("high")
    expect(f.view.getSnapshot().pending?.status).toBe("uncertain")
    expect(f.counts().starts).toBe(1)
    f.reconnectReads()
    await f.view.retryAdmission()
    expect(f.requests).toHaveLength(2)
    expect(f.requests[1]).toEqual(f.requests[0])
    expect(f.counts().starts).toBe(1)
    expect(f.view.getSnapshot().pending).toBeUndefined()
    const state = f.view.getSnapshot()
    expect(
      projectTranscript(state.snapshot!, state.progress, state.optimistic).filter(
        (item) => item.message.role === "user",
      ),
    ).toHaveLength(1)
  })

  test("deduplicates progress, accepts authoritative replacement, and ignores foreign conversations", async () => {
    const f = fixture()
    f.view.start()
    await expect.poll(() => f.view.getSnapshot().snapshot).toBeDefined()
    await f.view.send("Question", model)
    const runId = f.requests[0]!.runId
    const progress = { conversationId: f.id, runId, sequence: 1, type: "text-delta", partId: "text-1", text: "안" }
    f.sendEvent("progress", progress)
    f.sendEvent("progress", { ...progress, text: "duplicate" })
    f.sendEvent("progress", { ...progress, sequence: 2, text: "녕" })
    f.sendEvent("progress", { ...progress, conversationId: createEntityId(), sequence: 3, text: "foreign" })
    await expect.poll(() => f.view.getSnapshot().progress[runId]?.parts[0]?.text).toBe("안녕")
    f.sendEvent("progress-snapshot", {
      conversationId: f.id,
      runId,
      sequence: 2,
      parts: [{ id: "text-1", type: "text", text: "안녕하세요" }],
    })
    await expect.poll(() => f.view.getSnapshot().progress[runId]?.parts[0]?.text).toBe("안녕하세요")
    f.finish("Final answer")
    f.sendEvent("change", {
      id: createEntityId(),
      conversationId: f.id,
      cursor: 1,
      type: "run-finished",
      data: {},
      createdAt: new Date().toISOString(),
    })
    await expect.poll(() => f.view.getSnapshot().snapshot?.runs[0]?.status).toBe("completed")
    const state = f.view.getSnapshot()
    const messages = projectTranscript(state.snapshot!, state.progress, state.optimistic)
    expect(messages.filter((item) => item.message.role === "assistant")).toHaveLength(1)
    expect(messages.some((item) => item.streaming)).toBe(false)
    expect(state.progress[runId]).toBeUndefined()
    f.sendEvent("progress", { ...progress, sequence: 3, text: "late delta after completion" })
    f.sendEvent("progress-snapshot", {
      conversationId: f.id,
      runId,
      sequence: 4,
      parts: [{ id: "text-1", type: "text", text: "stale response" }],
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(f.view.getSnapshot().progress[runId]).toBeUndefined()
  })

  test("background disconnect does not cancel or resubmit a run, and foreground reloads its final result", async () => {
    const f = fixture()
    f.view.start()
    await expect.poll(() => f.view.getSnapshot().snapshot).toBeDefined()
    await f.view.send("Keep working", model)
    f.view.suspend()
    await expect.poll(() => f.counts().subscribers).toBe(0)
    f.finish("Completed while the app was backgrounded")
    f.view.start()
    await expect.poll(() => f.view.getSnapshot().snapshot?.runs[0]?.status).toBe("completed")
    expect(f.counts().starts).toBe(1)
    expect(f.counts().cancellations).toBe(0)
    await f.view.send("A new turn", { provider: "anthropic", model: "fixture-claude" })
    expect(f.requests[1]?.model.provider).toBe("anthropic")
  })

  test("an older JSON refresh cannot overwrite a newer stream snapshot", async () => {
    const f = fixture()
    f.view.start()
    await expect.poll(() => f.view.getSnapshot().snapshot).toBeDefined()
    await f.view.send("Question", model)
    f.delayRead()
    f.sendEvent("change", {
      id: createEntityId(),
      conversationId: f.id,
      cursor: 1,
      type: "run-started",
      data: {},
      createdAt: new Date().toISOString(),
    })
    await expect.poll(f.readPending).toBe(true)
    f.finish("Authoritative final answer")
    f.emitSnapshot()
    await expect.poll(() => f.view.getSnapshot().snapshot?.runs[0]?.status).toBe("completed")
    f.releaseRead()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(f.view.getSnapshot().snapshot?.runs[0]?.status).toBe("completed")
  })
})
