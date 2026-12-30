import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { ConversationRunner, createResearchTaskDispatcher, type ToolDispatcherContext } from "@magi/chat"
import {
  createEntityId,
  type AdmitResearchChildResponse,
  type ModelSelection,
  type MessageTiming,
} from "@magi/chat/contracts"
import { LLMEvent, LLMResponse, Message, type ProviderMetadata } from "@magi/llm"
import { AnthropicMessages } from "@magi/llm/protocols/anthropic-messages"
import { Gemini } from "@magi/llm/protocols/gemini"
import { Effect } from "effect"
import { SqliteConversationStore } from "@magi/storage"
import { ConversationStreamHub, createApp } from "../src"

const done = () => new LLMResponse({ message: Message.assistant("Findings"), events: [], finishReason: "stop" })
const task = { id: "task-1", name: "task", input: { description: "Research", prompt: "Find sources" } }
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("research child execution", () => {
  let store: SqliteConversationStore
  beforeEach(() => {
    store = new SqliteConversationStore(":memory:")
  })
  afterEach(() => store.close())

  const parent = (timing: MessageTiming = {}) => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "openai", model: "gpt-5" },
      text: "Research",
      ...timing,
    })
    store.claimRun(admitted.run.id)
    store.persistToolCalls(admitted.run.id, {
      assistantMessageId: createEntityId(),
      calls: [{ partId: createEntityId(), toolCallId: task.id, name: task.name, input: task.input }],
    })
    const context: ToolDispatcherContext = {
      conversationId: created.conversation.id,
      parentRunId: admitted.run.id,
      parentBranchId: created.branch.id,
      parentModel: admitted.run.model,
    }
    return context
  }

  test("applies the built-in system prompt to research children", async () => {
    const context = parent({ sentAt: "2026-11-18T00:00:00Z", timeZone: "Asia/Seoul" })
    const child = store.admitResearchChild({
      ...task.input,
      conversationId: context.conversationId,
      parentBranchId: context.parentBranchId,
      parentRunId: context.parentRunId,
      parentToolCallId: task.id,
      model: context.parentModel,
    })
    let system: ReadonlyArray<{ readonly text: string }> = []
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (request) => {
        system = request.system
        return done()
      },
    })

    await expect(runner.execute(context.conversationId, child.run.id)).resolves.toMatchObject({ status: "completed" })
    expect(system).toEqual([
      expect.objectContaining({ text: expect.stringContaining("You are Magi") }),
      expect.objectContaining({ text: expect.stringContaining('"timeZone":"Asia/Seoul"') }),
    ])
  })

  test.each(["before", "during"] as const)("does not run an orphan when cancelled %s admission", async (when) => {
    const context = parent()
    const controller = new AbortController()
    let calls = 0
    let child: AdmitResearchChildResponse | undefined
    const gate = deferred<void>()
    const entered = deferred<void>()
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () => {
        calls++
        return done()
      },
    })
    const dispatch = createResearchTaskDispatcher({
      runner,
      snapshot: (id) => store.getConversation(id),
      admit: async (input) => {
        child = store.admitResearchChild(input)
        entered.resolve()
        await gate.promise
        return child
      },
    })
    if (when === "before") controller.abort()
    const executing = dispatch(task, controller.signal, context)
    const rejected = expect(executing).rejects.toMatchObject({ name: "AbortError" })
    if (when === "during") {
      await entered.promise
      controller.abort()
      gate.resolve()
    }
    await rejected
    expect(calls).toBe(0)
    if (when === "before") expect(child).toBeUndefined()
    else expect(store.getRun(child!.run.id)).toMatchObject({ status: "cancelled" })
    expect(runner.isActive()).toBe(false)
  })

  test("API cancellation reaches the child and late progress cannot resurrect its snapshot", async () => {
    const context = parent()
    const streams = new ConversationStreamHub(store)
    const entered = deferred<AbortSignal>()
    let child: AdmitResearchChildResponse | undefined
    const runner = new ConversationRunner({
      persistence: store,
      publishProgress: (event) => streams.publishProgress(event),
      providerTurn: async (_request, signal, publish) => {
        publish(LLMEvent.textDelta({ id: "answer", text: "Partial" }))
        entered.resolve(signal)
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
        publish(LLMEvent.textDelta({ id: "answer", text: "Late" }))
        return done()
      },
    })
    const root = new ConversationRunner({ persistence: store, providerTurn: async () => done() })
    const app = createApp(store, { runner: root, cancelRun: (id) => root.cancel(id) || runner.cancel(id) })
    const dispatch = createResearchTaskDispatcher({
      runner,
      snapshot: (id) => store.getConversation(id),
      admit: (input) => {
        child = store.admitResearchChild(input)
        return child
      },
    })
    const executing = dispatch(task, new AbortController().signal, context)
    try {
      const signal = await entered.promise
      const progress = streams.progressSnapshots(context.conversationId)[0]!
      expect(progress).toBeDefined()
      const response = await app.request(`/api/runs/${child!.run.id}/cancel`, { method: "POST" })
      expect(response.status).toBe(202)
      expect(signal.aborted).toBe(true)
      await expect(executing).resolves.toMatchObject({ result: { status: "cancelled" } })
      streams.publishProgress({
        ...progress,
        sequence: progress.sequence + 100,
        type: "text-delta",
        partId: "late",
        text: "late",
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(streams.progressSnapshots(context.conversationId)).toEqual([])
    } finally {
      await runner.shutdown()
      streams.close()
    }
  })

  test("validates and buffers progress when run-start publication was not observed", async () => {
    const context = parent()
    const streams = new ConversationStreamHub(store)
    const event = {
      conversationId: context.conversationId,
      runId: context.parentRunId,
      sequence: 1,
      type: "text-delta" as const,
      partId: "answer",
      text: "First",
    }
    try {
      streams.publishProgress(event)
      streams.publishProgress({ ...event, sequence: 2, text: " second" })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(streams.progressSnapshots(context.conversationId)[0]?.parts[0]?.text).toBe("First second")
      store.finishRun(context.parentRunId, { status: "cancelled" })
      streams.publishProgress({ ...event, sequence: 3, text: " late" })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(streams.progressSnapshots(context.conversationId)).toEqual([])
    } finally {
      streams.close()
    }
  })

  test("parent abort reaches an executing child", async () => {
    const context = parent()
    const entered = deferred<AbortSignal>()
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (_request, signal) => {
        entered.resolve(signal)
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
        return done()
      },
    })
    const dispatch = createResearchTaskDispatcher({
      runner,
      snapshot: (id) => store.getConversation(id),
      admit: (input) => store.admitResearchChild(input),
    })
    const controller = new AbortController()
    const executing = dispatch(task, controller.signal, context)
    const rejected = expect(executing).rejects.toMatchObject({ name: "AbortError" })
    const signal = await entered.promise
    controller.abort()
    await rejected
    expect(signal.aborted).toBe(true)
    expect(runner.isActive()).toBe(false)
  })

  test("ordinary prompt and retry routes cannot escape the research profile", async () => {
    const context = parent()
    const child = store.admitResearchChild({
      ...task.input,
      conversationId: context.conversationId,
      parentBranchId: context.parentBranchId,
      parentRunId: context.parentRunId,
      parentToolCallId: task.id,
      model: context.parentModel,
    })
    store.finishRun(child.run.id, { status: "cancelled" })
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () => {
        calls++
        return done()
      },
    })
    const app = createApp(store, { runner })
    const request = {
      conversationId: context.conversationId,
      branchId: child.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: context.parentModel,
      text: "Use the parent profile",
    }
    const prompt = await app.request(
      `/api/conversations/${context.conversationId}/branches/${child.branch.id}/prompts`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      },
    )
    expect(prompt.status).toBe(400)
    expect(await prompt.json()).toMatchObject({ error: { code: "research_branch_read_only" } })
    const retry = await app.request(`/api/runs/${child.run.id}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: context.conversationId,
        branchId: child.branch.id,
        sourceRunId: child.run.id,
        promptMessageId: child.message.id,
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        model: context.parentModel,
      }),
    })
    expect(retry.status).toBe(400)
    expect(await retry.json()).toMatchObject({ error: { code: "research_branch_read_only" } })
    expect(calls).toBe(0)
    expect(store.getConversation(context.conversationId)?.runs).toHaveLength(2)
  })

  test("returns sources from durable child tool results, not only citation parts", async () => {
    const context = parent()
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () =>
        ++calls === 1
          ? new LLMResponse({
              message: Message.assistant([
                { type: "tool-call", id: "search", name: "search_web", input: { query: "research" } },
              ]),
              events: [],
              finishReason: "tool-calls",
            })
          : done(),
      dispatchTool: async () => ({ result: { provider: "exa", results: [{ url: "https://example.com/source" }] } }),
    })
    const dispatch = createResearchTaskDispatcher({
      runner,
      snapshot: (id) => store.getConversation(id),
      admit: (input) => store.admitResearchChild(input),
    })
    await expect(dispatch(task, new AbortController().signal, context)).resolves.toMatchObject({
      result: {
        status: "completed",
        answer: "Findings",
        sourceUrls: ["https://example.com/source"],
        readSourceUrls: [],
        discoveredSourceUrls: ["https://example.com/source"],
        evidence: [],
      },
    })
  })

  test("pause during tool execution waits for the started call to settle", async () => {
    const context = parent()
    const child = store.admitResearchChild({
      ...task.input,
      conversationId: context.conversationId,
      parentBranchId: context.parentBranchId,
      parentRunId: context.parentRunId,
      parentToolCallId: task.id,
      model: context.parentModel,
    })
    let runner!: ConversationRunner
    runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () =>
        new LLMResponse({
          message: Message.assistant([
            { type: "tool-call", id: "fetch", name: "webfetch", input: { url: "https://example.com" } },
          ]),
          events: [],
          finishReason: "tool-calls",
        }),
      dispatchTool: async (_call, _signal) => {
        await runner.requestPause(child.run.id, store.getRun(child.run.id)!.executionGeneration)
        return { result: {} }
      },
    })
    await expect(runner.execute(context.conversationId, child.run.id)).resolves.toMatchObject({
      status: "paused",
      pauseReason: "user_requested",
    })
  })

  test.each([
    { provider: "anthropic", model: "claude-sonnet-4-6" },
    { provider: "google", model: "gemini-2.5-flash" },
  ] satisfies ModelSelection[])("preserves signed $provider tool checkpoints through durable reload", async (model) => {
    const context = parent()
    const child = store.admitResearchChild({
      ...task.input,
      conversationId: context.conversationId,
      parentBranchId: context.parentBranchId,
      parentRunId: context.parentRunId,
      parentToolCallId: task.id,
      model,
    })
    const signature: ProviderMetadata =
      model.provider === "anthropic"
        ? { anthropic: { signature: "fixture-signature" } }
        : { google: { thoughtSignature: "fixture-thought" } }
    let calls = 0
    let checkpointMetadata: unknown
    let checkpointContent: unknown
    let checkpointJson = ""
    let bodyJson = ""
    const runner = new ConversationRunner({
      persistence: store,
      contextLimits: async () => ({ contextWindow: 200_000, maxOutputTokens: 64_000 }),
      providerTurn: async (request) => {
        if (++calls === 1)
          return new LLMResponse({
            message: Message.make({
              role: "assistant",
              metadata: { fixture: "message-metadata" },
              content: [
                { type: "text", text: "Checking" },
                { type: "reasoning", text: "Thinking", providerMetadata: signature, encrypted: "fixture-encrypted" },
                {
                  type: "tool-call",
                  id: "fetch",
                  name: "webfetch",
                  input: { url: "https://example.com" },
                  providerMetadata: signature,
                },
              ],
            }),
            events: [],
            finishReason: "tool-calls",
          })
        const checkpoint = request.messages.find((message) => message.role === "assistant")!
        checkpointMetadata = checkpoint.metadata
        checkpointContent = checkpoint.content
        checkpointJson = JSON.stringify(checkpoint)
        if (model.provider === "anthropic") {
          const body = await Effect.runPromise(AnthropicMessages.protocol.body.from(request))
          bodyJson = JSON.stringify(body)
        } else {
          const body = await Effect.runPromise(Gemini.protocol.body.from(request))
          bodyJson = JSON.stringify(body)
        }
        return done()
      },
      dispatchTool: async () => ({ result: { url: "https://example.com", content: "source" } }),
    })
    const completed = await runner.execute(context.conversationId, child.run.id)
    expect(completed, JSON.stringify(completed)).toMatchObject({ status: "completed" })
    expect(calls).toBe(2)
    expect(checkpointMetadata).toEqual({ fixture: "message-metadata" })
    expect(checkpointContent).toMatchObject([
      { type: "text", text: "Checking" },
      {
        type: "reasoning",
        encrypted: "fixture-encrypted",
        providerMetadata: signature,
      },
      { type: "tool-call", providerMetadata: signature },
    ])
    expect(checkpointJson).not.toContain("providerContinuation")
    expect(bodyJson).toContain(
      model.provider === "anthropic" ? '"signature":"fixture-encrypted"' : '"thoughtSignature":"fixture-thought"',
    )
    expect(store.getConversation(context.conversationId)?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.objectContaining({
            finishReason: "tool-calls",
            providerMetadata: expect.objectContaining({ provider: expect.any(Object) }),
          }),
        }),
      ]),
    )
  })
})
