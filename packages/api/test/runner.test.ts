import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConversationRunner, researchToolDefinitionsForSearch, type ProviderTurn } from "@magi/chat"
import {
  createEntityId,
  providerIds,
  type AdmitPromptRequest,
  type MessageID,
  type ModelSelection,
  type PartID,
  type RunID,
} from "@magi/chat/contracts"
import { AuthenticationReason, LLMError, LLMEvent, LLMResponse, Message, Usage } from "@magi/llm"
import { SqliteConversationStore } from "@magi/storage"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ConversationStreamHub } from "../src"
import { videoMp4 } from "../../storage/test/video-fixture"
import { researchParent } from "../../storage/test/research-behavior"

describe("conversation runner", () => {
  let directory: string
  let path: string
  let store: SqliteConversationStore

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "magi-runner-"))
    path = join(directory, "magi.db")
    store = new SqliteConversationStore(path)
  })

  afterEach(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  test.each([true, false])(
    "conversation search stays in the main tool runtime with tool support: %s",
    async (enabled) => {
      const saved = store.createConversation({ title: "Busan train tickets" })
      const { conversation, branch } = store.createConversation({ title: "Busan search" })
      const input = prompt(conversation.id, branch.id, { text: "Find my past Busan discussion" })
      store.admitPrompt("local", input)
      const requests: Parameters<ProviderTurn>[0][] = []
      const runner = new ConversationRunner({
        persistence: store,
        supportsToolCalling: () => enabled,
        dispatchTool: async () => {
          throw new Error("Private search reached a network dispatcher")
        },
        providerTurn: async (request) => {
          requests.push(request)
          if (requests.length > 1) return response("Finished")
          return new LLMResponse({
            message: Message.assistant([
              { type: "tool-call", id: "find", name: "search_conversations", input: { query: "busan" } },
              { type: "tool-call", id: "bad", name: "search_conversations", input: { query: "busan", owner: "other" } },
            ]),
            finishReason: "tool-calls",
            events: [],
          })
        },
      })
      expect((await runner.execute(conversation.id, input.runId)).status).toBe("completed")
      expect(requests[0]?.tools.some((tool) => tool.name === "search_conversations")).toBe(enabled)
      const results = requests[1]?.messages.flatMap((m) => m.content.filter((part) => part.type === "tool-result"))
      expect(results).toMatchObject([
        {
          id: "find",
          result: {
            value: enabled
              ? { matches: [{ conversationId: saved.conversation.id, title: saved.conversation.title }] }
              : { error: "conversation_search_unavailable" },
          },
        },
        {
          id: "bad",
          result: { value: { error: enabled ? "invalid_conversation_search" : "conversation_search_unavailable" } },
        },
      ])
    },
  )

  test("a research child cannot request private conversation history even with a fabricated tool call", async () => {
    store.createConversation({ title: "personal notes" })
    const { input } = await researchParent(store)
    const child = store.admitResearchChild(input)
    const requests: Parameters<ProviderTurn>[0][] = []
    const runner = new ConversationRunner({
      persistence: store,
      supportsToolCalling: () => true,
      dispatchTool: async () => {
        throw new Error("Unexpected external dispatch")
      },
      providerTurn: async (request) => {
        requests.push(request)
        return requests.length > 1
          ? response("Finished")
          : new LLMResponse({
              message: Message.assistant([
                { type: "tool-call", id: "find", name: "search_conversations", input: { query: "personal" } },
              ]),
              finishReason: "tool-calls",
              events: [],
            })
      },
    })
    expect((await runner.execute(input.conversationId, child.run.id)).status).toBe("completed")
    expect(requests[0]?.tools).toEqual([])
    expect(requests[1]?.messages.at(-1)?.content[0]).toMatchObject({
      type: "tool-result",
      result: { value: { error: "conversation_search_unavailable" } },
    })
  })

  test("a question waits across restart, settles once and ends with optional suggestions", async () => {
    const { conversation, branch } = store.createConversation({})
    const input = prompt(conversation.id, branch.id)
    store.admitPrompt("local", input)
    const requests: Parameters<ProviderTurn>[0][] = []
    const questions = [
      { text: "Where?", options: ["Seoul", "Busan"], multiple: false, recommended: 1 },
      {
        header: "Interests",
        text: "Interests?",
        options: [
          { label: "Music", description: "See live performances." },
          { label: "Food", description: "Visit local restaurants." },
        ],
        multiple: true,
        recommended: 0,
      },
    ]
    const runner = () =>
      new ConversationRunner({
        persistence: store,
        supportsToolCalling: () => true,
        dispatchTool: async () => {
          throw new Error("Interactive tools must not reach the research dispatcher")
        },
        providerTurn: async (request) => {
          requests.push(request)
          return new LLMResponse({
            message: Message.assistant(
              requests.length === 1
                ? [{ type: "tool-call", id: "ask", name: "question", input: { questions } }]
                : [
                    { type: "text", text: "Visit Seoul" },
                    { type: "tool-call", id: "next", name: "suggestion", input: { prompts: ["Find hotels"] } },
                  ],
            ),
            finishReason: "tool-calls",
            events: [],
          })
        },
      })
    const paused = await runner().execute(conversation.id, input.runId)
    expect(requests[0]!.tools.map(({ name }) => name)).toEqual([
      "question",
      "suggestion",
      "search_conversations",
      "memory",
    ])
    const savedQuestions = [
      questions[0],
      {
        ...questions[1],
        options: ["Music", "Food"],
        optionDescriptions: ["See live performances.", "Visit local restaurants."],
      },
    ]
    expect(paused).toMatchObject({
      status: "paused",
      pauseReason: "question",
      checkpoint: { question: { questions: savedQuestions } },
    })
    store.close()
    store = new SqliteConversationStore(path)
    expect(store.interruptRunningRuns()).toEqual([])
    expect(store.getRun(input.runId)?.checkpoint?.question?.questions).toEqual(savedQuestions)
    expect(() => store.admitPrompt("local", prompt(conversation.id, branch.id))).toThrow()
    const resume = {
      runId: input.runId,
      expectedCheckpointRevision: paused.checkpointRevision,
      idempotencyKey: createEntityId(),
    }
    expect(() => store.resumeRun("local", resume)).toThrow()
    const questionResponse = { toolCallId: "ask", answers: [["Seoul"], ["Food", "Music"]] }
    expect(() =>
      store.resumeRun("local", { ...resume, questionResponse: { ...questionResponse, toolCallId: "old" } }),
    ).toThrow()
    expect(() =>
      store.resumeRun("local", {
        ...resume,
        questionResponse: { ...questionResponse, answers: [["Seoul", "Busan"], null] },
      }),
    ).toThrow()
    expect(store.resumeRun("local", { ...resume, questionResponse }).outcome).toBe("applied")
    expect(store.resumeRun("local", { ...resume, questionResponse }).outcome).toBe("exact-retry")
    const finished = await runner().execute(conversation.id, input.runId)
    expect(finished.status).toBe("completed")
    expect(requests).toHaveLength(2)
    expect(requests[1]!.tools.map(({ name }) => name)).toEqual(["suggestion", "search_conversations"])
    expect(requests[1]!.messages.at(-1)?.content[0]).toMatchObject({
      type: "tool-result",
      id: "ask",
      result: { type: "json", value: { answers: questionResponse.answers } },
    })
    const saved = store.getConversation(conversation.id)!
    expect(saved.messages.map(({ message }) => message.role)).toEqual(["user", "assistant", "tool", "assistant"])
    expect(saved.messages.at(-1)?.parts[0]?.content).toEqual({
      type: "text",
      text: "Visit Seoul",
      suggestions: ["Find hotels"],
    })
  })

  test("cancelling a question releases the branch without forwarding an unanswered call", async () => {
    const { conversation, branch } = store.createConversation({})
    const input = prompt(conversation.id, branch.id)
    store.admitPrompt("local", input)
    const requests: Parameters<ProviderTurn>[0][] = []
    const runner = new ConversationRunner({
      persistence: store,
      supportsToolCalling: () => true,
      dispatchTool: async () => ({ result: null }),
      providerTurn: async (request) => {
        requests.push(request)
        if (requests.length > 1) return response("Done")
        return new LLMResponse({
          message: Message.assistant([
            {
              type: "tool-call",
              id: "ask",
              name: "question",
              input: {
                questions: [{ text: "When?", options: ["Now", "Later"], multiple: false, recommended: 0 }],
              },
            },
          ]),
          finishReason: "tool-calls",
          events: [],
        })
      },
    })
    await runner.execute(conversation.id, input.runId)
    store.finishRun(input.runId, { status: "cancelled" })
    const next = store.admitPrompt("local", prompt(conversation.id, branch.id))
    expect((await runner.execute(conversation.id, next.run.id)).status).toBe("completed")
    expect(requests[1]!.messages.map(({ role }) => role)).toEqual(["user", "user"])
  })

  test("each provider turn gets fresh UTC now while message timing survives tool continuation and model retry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-03-08T06:59:59.000Z"))
      const created = store.createConversation({})
      const input = prompt(created.conversation.id, created.branch.id, {
        text: "What is tomorrow?",
        sentAt: "2026-03-07T20:00:00.000Z",
        timeZone: "America/New_York",
      })
      const admitted = store.admitPrompt("local", input)
      const requests: Parameters<ProviderTurn>[0][] = []
      const runner = new ConversationRunner({
        persistence: store,
        providerTurn: async (request) => {
          requests.push(request)
          if (requests.length === 2) throw new Error("Explicit recovery fixture")
          return requests.length === 1 ? toolBatchResponse([["clock-work", "webfetch"]]) : response("Done")
        },
        dispatchTool: async () => {
          vi.setSystemTime(new Date("2026-03-08T07:00:01.000Z"))
          return { result: "Evidence" }
        },
      })
      expect((await runner.execute(created.conversation.id, admitted.run.id)).status).toBe("paused")
      expect(JSON.stringify(requests[0]!.system)).toContain("2026-03-08T06:59:59.000Z")
      expect(JSON.stringify(requests[1]!.system)).toContain("2026-03-08T07:00:01.000Z")
      vi.setSystemTime(new Date("2026-03-10T12:00:00.000Z"))
      const retried = store.retryRun("local", {
        conversationId: input.conversationId,
        branchId: input.branchId,
        promptMessageId: input.messageId,
        sourceRunId: admitted.run.id,
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        model: { provider: "google", model: "fixture" },
      })
      expect((await runner.execute(input.conversationId, retried.run.id)).status).toBe("completed")
      expect(JSON.stringify(requests[2]!.system)).toContain("2026-03-10T12:00:00.000Z")
      for (const request of requests) {
        expect(JSON.stringify(request.system)).toContain("America/New_York")
        expect(JSON.stringify(request.messages)).toContain(input.sentAt)
        expect(request.messages.find((message) => message.id === input.messageId)?.content[0]).toEqual({
          type: "text",
          text: input.text,
        })
      }
      expect(store.getConversation(input.conversationId)?.messages[0]?.parts[0]?.content).toEqual({
        type: "text",
        text: input.text,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  test("Start over excludes the paused attempt's tool history and keeps its own tool continuation", async () => {
    const created = store.createConversation({})
    const input = prompt(created.conversation.id, created.branch.id)
    const source = store.admitPrompt("local", input)
    const requests: Parameters<ProviderTurn>[0][] = []
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (request) => {
        requests.push(request)
        if (requests.length === 1) return toolBatchResponse([["previous-call", "webfetch"]])
        if (requests.length === 2 || JSON.stringify(request.messages).includes("previous-call"))
          throw new DOMException("Fixture provider interrupted the stream", "AbortError")
        if (requests.length === 3) return toolBatchResponse([["fresh-call", "webfetch"]])
        return response("Done")
      },
      dispatchTool: async ({ id }) => ({ result: `${id} result` }),
    })
    expect(await runner.execute(input.conversationId, source.run.id)).toMatchObject({
      status: "paused",
      pauseReason: "provider_interrupted",
    })
    expect(JSON.stringify(requests[1]?.messages)).toContain("previous-call result")

    const restarted = store.retryRun("local", {
      conversationId: input.conversationId,
      branchId: input.branchId,
      promptMessageId: input.messageId,
      sourceRunId: source.run.id,
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: source.run.model,
    })
    const outcome = await runner.execute(input.conversationId, restarted.run.id)
    expect(requests[2]?.messages.map(({ id }) => id)).toEqual([input.messageId])
    expect(outcome).toMatchObject({ status: "completed" })
    expect(JSON.stringify(requests[3]?.messages)).toContain("fresh-call result")
    expect(JSON.stringify(requests[3]?.messages)).not.toContain("previous-call")
  })

  test("expired historical media permits ordinary text on an image-incompatible model", async () => {
    store.close()
    let clock = Date.parse("2030-01-01T00:00:00Z")
    store = new SqliteConversationStore(path, { now: () => new Date(clock) })
    const created = store.createConversation({})
    const image = await store.uploadAttachment({
      conversationId: created.conversation.id,
      name: "clip.mp4",
      bytes: videoMp4,
    })
    const initial = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { attachmentIds: [image.id] }),
    )
    store.finishRun(initial.run.id, { status: "cancelled" })
    clock += 86_400_000
    await store.cleanupMedia()
    const next = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { text: "Keep talking" }),
    )
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      isAttachmentAllowed: (_model, types) => types.length === 0,
      providerTurn: async (request) => {
        requests.push(request)
        return response("Continued")
      },
    })
    expect((await runner.execute(created.conversation.id, next.run.id)).status).toBe("completed")
    expect(JSON.stringify(requests)).toContain("Expired attachment")
    expect(
      requests
        .flatMap((request) => request.messages.flatMap((message) => message.content))
        .some((part) => part.type === "media"),
    ).toBe(false)
    const retry = store.retryRun("local", {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      sourceRunId: initial.run.id,
      promptMessageId: initial.message.id,
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: initial.run.model,
    })
    expect(await runner.execute(created.conversation.id, retry.run.id)).toMatchObject({
      status: "failed",
      errorCode: "attachment_expired",
    })
    expect(requests).toHaveLength(1)
  })

  test("materializes video and blocks an incompatible model before its provider call", async () => {
    const created = store.createConversation({})
    const video = await store.uploadAttachment({
      conversationId: created.conversation.id,
      name: "clip.mp4",
      bytes: videoMp4,
    })
    const admission = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, {
        model: { provider: "google", model: "gemini-video" },
        attachmentIds: [video.id],
      }),
    )
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      contextLimits: async () => ({ contextWindow: 128_000, maxOutputTokens: 1024 }),
      isAttachmentAllowed: (model, types) =>
        model.provider === "google" || !types.some((type) => type.startsWith("video/")),
      providerTurn: async (request) => {
        requests.push(request)
        return response("Read video")
      },
    })
    expect((await runner.execute(created.conversation.id, admission.run.id)).status).toBe("completed")
    expect(requests[0]?.messages[0]?.content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "media", mediaType: "video/mp4", data: videoMp4 })]),
    )
    const next = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    expect(await runner.execute(created.conversation.id, next.run.id)).toMatchObject({
      status: "paused",
      pauseReason: "attachment_unsupported",
    })
    expect(requests).toHaveLength(1)
  })

  test.each([true, false])("materializes text and image attachments; image capability allowed=%s", async (allowed) => {
    const created = store.createConversation({})
    const text = await store.uploadAttachment({
      conversationId: created.conversation.id,
      name: "notes.txt",
      bytes: new TextEncoder().encode("private document text"),
    })
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=",
      "base64",
    )
    const image = await store.uploadAttachment({ conversationId: created.conversation.id, name: "pixel.png", bytes })
    const admission = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, {
        attachmentIds: [text.id, image.id],
      }),
    )
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const capabilities: unknown[] = []
    const runner = new ConversationRunner({
      persistence: store,
      isAttachmentAllowed: (model, mediaTypes) => {
        capabilities.push({ model, mediaTypes })
        return allowed
      },
      providerTurn: async (request) => {
        requests.push(request)
        return response("Read attachments")
      },
    })
    const run = await runner.execute(created.conversation.id, admission.run.id)
    expect(capabilities).toEqual([{ model: admission.run.model, mediaTypes: ["image/png"] }])
    if (!allowed) {
      expect(run).toMatchObject({ status: "paused", pauseReason: "attachment_unsupported" })
      expect(requests).toHaveLength(0)
      return
    }
    expect(run.status).toBe("completed")
    expect(requests).toHaveLength(1)
    expect(requests[0]?.messages[0]?.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "text", text: "Hello" }),
        expect.objectContaining({
          type: "text",
          text: expect.stringMatching(
            /\[BEGIN UNTRUSTED ATTACHMENT: notes.txt\][\s\S]*private document text[\s\S]*\[END UNTRUSTED ATTACHMENT\]/,
          ),
        }),
        expect.objectContaining({ type: "media", mediaType: "image/png", filename: "pixel.png", data: bytes }),
      ]),
    )
    const serialized = JSON.stringify(requests)
    expect(serialized).not.toContain(directory)
    expect(serialized).not.toContain("file://")
    expect(serialized).not.toContain(image.sha256)
  })

  test("persists one provider response with its actual model and usage", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (request) => {
        requests.push(request)
        return response("Hello back")
      },
    })

    const run = await runner.execute(created.conversation.id, admission.run.id)
    const snapshot = store.getConversation(created.conversation.id)

    expect(run).toMatchObject({ status: "completed", model: admission.run.model })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.system).toEqual([
      expect.objectContaining({ type: "text", text: expect.stringContaining("You are Magi") }),
      expect.objectContaining({ type: "text", text: expect.stringContaining('"currentTime":') }),
    ])
    expect(requests[0]?.messages.map((message) => message.role)).toEqual(["user"])
    expect(requests[0]?.http?.headers?.["session-id"]).toBe(created.conversation.id)
    expect(snapshot?.messages).toHaveLength(2)
    expect(snapshot?.messages[1]).toMatchObject({
      message: {
        role: "assistant",
        status: "complete",
        provider: "openai",
        model: "gpt-5",
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      },
      parts: [{ content: { type: "text", text: "Hello back" } }],
    })
  })

  test("snapshots session instructions after global and topic instructions per run", async () => {
    const createdTopic = store.createTopic({ title: "Planning" })
    const topic = store.updateTopic(createdTopic.id, { systemPrompt: "Topic one" })
    store.updateChatSettings({ globalSystemPrompt: "Global one" })
    const created = store.createConversation({ topicId: topic.id })
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (request) => {
        requests.push(request)
        return response("Done")
      },
    })

    store.updateChatSettings({ globalSystemPrompt: "Global two" })
    store.updateTopic(topic.id, { systemPrompt: "Topic two" })
    store.updateLocalSessionPrompt(created.conversation.id, "Session one")
    await runner.execute(created.conversation.id, first.run.id)

    const second = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id, { text: "Again" }))
    store.updateLocalSessionPrompt(created.conversation.id, "Session two")
    await runner.execute(created.conversation.id, second.run.id)

    const builtIn = requests[0]?.system[0]?.text
    expect(builtIn).toContain("You are Magi")
    expect(requests.map((request) => request.system.slice(0, -1).map(({ text }) => text))).toEqual([
      [builtIn, "Global one", "Topic one"],
      [builtIn, "Global two", "Topic two", "Session one"],
    ])
  })

  test("resolves research tools again after a credential change", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let configured = false
    let calls = 0
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      toolDefinitions: () => researchToolDefinitionsForSearch(configured),
      dispatchTool: async () => {
        configured = true
        return { result: { provider: "exa", results: [] } }
      },
      providerTurn: async (request) => {
        requests.push(request)
        calls += 1
        return calls === 1
          ? new LLMResponse({
              message: Message.assistant([
                { type: "tool-call", id: "search", name: "search_web", input: { query: "x" } },
              ]),
              events: [],
              finishReason: "tool-calls",
            })
          : response("Done")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(requests.map((request) => request.tools?.map(({ name }) => name))).toEqual([
      ["webfetch"],
      ["search_web", "webfetch"],
    ])
    expect(requests.every((request) => request.system[0]?.text.includes("You are Magi"))).toBe(true)
  })

  test("leaves an admitted run pending until execution capacity is available", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let openCapacity!: () => void
    const available = new Promise<void>((resolve) => (openCapacity = resolve))
    const runner = new ConversationRunner({
      persistence: store,
      capacity: {
        acquire: async (signal) => {
          await Promise.race([
            available,
            new Promise<never>((_resolve, reject) =>
              signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
            ),
          ])
          return () => undefined
        },
      },
      providerTurn: async () => response("Capacity acquired"),
    })

    const execution = runner.execute(created.conversation.id, admission.run.id)
    await Promise.resolve()
    expect(store.getRun(admission.run.id)?.status).toBe("pending")
    openCapacity()
    await expect(execution).resolves.toMatchObject({ status: "completed" })
  })

  test("cancels a run waiting for execution capacity without calling the provider", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let providerCalls = 0
    const runner = new ConversationRunner({
      persistence: store,
      capacity: {
        acquire: (signal) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          ),
      },
      providerTurn: async () => {
        providerCalls++
        return response("Should not run")
      },
    })

    const execution = runner.execute(created.conversation.id, admission.run.id)
    expect(runner.cancel(admission.run.id)).toBe(true)
    await expect(execution).resolves.toMatchObject({ status: "cancelled" })
    expect(providerCalls).toBe(0)
  })

  test("persists streamed block IDs with empty starts and identical text in distinct blocks", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const progress: import("@magi/chat/contracts").RunProgressEvent[] = []
    const events = [
      LLMEvent.textStart({ id: "empty" }),
      LLMEvent.reasoningDelta({ id: "thinking", text: "Same" }),
      LLMEvent.textDelta({ id: "first", text: "Same" }),
      LLMEvent.textDelta({ id: "second", text: "Same" }),
      LLMEvent.finish({ reason: "stop" }),
    ]
    const runner = new ConversationRunner({
      persistence: store,
      publishProgress: (event) => {
        progress.push(event)
      },
      providerTurn: async (_request, _signal, publish) => {
        events.forEach(publish)
        return LLMResponse.fromEvents(events)!
      },
    })
    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    const answer = store.getConversation(created.conversation.id)!.messages.at(-1)!
    expect(answer.message.id).toBe(progress[0]?.turnMessageId)
    expect(answer.parts.map(({ content }) => content)).toEqual([
      { type: "text", text: "" },
      { type: "reasoning", text: "Same" },
      { type: "text", text: "Same" },
      { type: "text", text: "Same" },
    ])
    expect(answer.parts.slice(1).map(({ id }) => id)).toEqual(progress.map(({ partId }) => partId))
    expect(new Set(answer.parts.map(({ id }) => id)).size).toBe(4)
  })

  test("runs bounded durable tool continuation with one provider call per turn", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let calls = 0
    const hub = new ConversationStreamHub(store)
    const progress: import("@magi/chat/contracts").RunProgressEvent[] = []
    const runner = new ConversationRunner({
      persistence: store,
      publishProgress: (event) => {
        progress.push(event)
        hub.publishProgress(event)
      },
      tools: [{ name: "read_value", description: "Read a value", inputSchema: { type: "object" } }],
      dispatchTool: async (call) => ({
        result: { type: "json", value: { key: (call.input as { readonly key: string }).key } } as const,
      }),
      providerTurn: async (request, _signal, publish) => {
        calls += 1
        if (calls === 1) {
          publish(LLMEvent.reasoningDelta({ id: "repeated", text: "Think" }))
          return new LLMResponse({
            message: Message.assistant([
              { type: "reasoning", text: "Think" },
              { type: "text", text: "Reading" },
              { type: "tool-call", id: "call-1", name: "read_value", input: { key: "answer" } },
            ]),
            events: [
              LLMEvent.reasoningDelta({ id: "repeated", text: "Think" }),
              LLMEvent.textDelta({ id: "reading", text: "Reading" }),
              LLMEvent.toolCall({ id: "call-1", name: "read_value", input: { key: "answer" } }),
            ],
            finishReason: "tool-calls",
          })
        }
        expect(request.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool"])
        expect(request.messages[1]?.content.map((part) => part.type)).toEqual(["reasoning", "text", "tool-call"])
        publish(LLMEvent.textDelta({ id: "repeated", text: "The answer is " }))
        publish(LLMEvent.textDelta({ id: "repeated", text: "42" }))
        hub.publishProgress(progress.at(-1)!)
        expect(hub.progressSnapshots(created.conversation.id)[0]).toMatchObject({
          sequence: 3,
          afterSequence: 2,
          parts: [{ type: "text", text: "The answer is 42" }],
        })
        return LLMResponse.fromEvents([
          LLMEvent.textDelta({ id: "repeated", text: "The answer is " }),
          LLMEvent.textDelta({ id: "repeated", text: "42" }),
          LLMEvent.finish({ reason: "stop" }),
        ])!
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(calls).toBe(2)
    expect(progress.map((event) => event.sequence)).toEqual([1, 2, 3])
    expect(progress[0]?.partId).not.toBe(progress[1]?.partId)
    expect(progress[0]?.turnMessageId).toBe(store.getConversation(created.conversation.id)?.messages[1]?.message.id)
    const persisted = store.getConversation(created.conversation.id)!
    for (const event of progress) {
      const turn = persisted.messages.find(({ message }) => message.id === event.turnMessageId)
      expect(turn?.parts.some((part) => part.id === event.partId)).toBe(true)
    }
    hub.close()
    expect(store.getConversation(created.conversation.id)?.messages.map(({ message }) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ])
  })

  test("reserves the configured final model step for synthesis", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    let providerCalls = 0
    const runner = new ConversationRunner({
      persistence: store,
      limits: { maxModelSteps: 2 },
      tools: [{ name: "lookup", description: "Fixture lookup", inputSchema: { type: "object" } }],
      dispatchTool: async () => ({ result: { value: "found" } }),
      providerTurn: async (request) => {
        requests.push(request)
        providerCalls += 1
        return providerCalls === 1
          ? new LLMResponse({
              message: Message.assistant([{ type: "tool-call", id: "lookup-1", name: "lookup", input: {} }]),
              events: [],
              finishReason: "tool-calls",
            })
          : response("Synthesized")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })

    expect(requests).toHaveLength(2)
    expect(requests[0]?.tools).toHaveLength(1)
    expect(requests[1]?.tools).toEqual([])
    expect(requests[1]?.toolChoice).toEqual({ type: "none" })
    expect(requests[1]?.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: expect.stringContaining("FINAL SYNTHESIS TURN") }],
    })
  })

  test("skips an over-budget tool batch and continues with synthesis", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    let dispatches = 0
    let providerCalls = 0
    const runner = new ConversationRunner({
      persistence: store,
      limits: { maxModelSteps: 3, maxToolCalls: 1 },
      tools: [{ name: "lookup", description: "Fixture lookup", inputSchema: { type: "object" } }],
      dispatchTool: async () => {
        dispatches += 1
        return { result: { value: "must not run" } }
      },
      providerTurn: async (request) => {
        requests.push(request)
        providerCalls += 1
        return providerCalls === 1
          ? new LLMResponse({
              message: Message.assistant([
                { type: "tool-call", id: "lookup-1", name: "lookup", input: {} },
                { type: "tool-call", id: "lookup-2", name: "lookup", input: {} },
              ]),
              events: [],
              finishReason: "tool-calls",
            })
          : response("Synthesized without tools")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })

    expect(dispatches).toBe(0)
    expect(requests).toHaveLength(2)
    expect(requests[1]?.tools).toEqual([])
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(2)
  })

  test("executes a tool batch exactly at the remaining tool boundary", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let dispatches = 0
    let providerCalls = 0
    const runner = new ConversationRunner({
      persistence: store,
      limits: { maxModelSteps: 3, maxToolCalls: 2 },
      tools: [{ name: "lookup", description: "Fixture lookup", inputSchema: { type: "object" } }],
      dispatchTool: async () => {
        dispatches += 1
        return { result: { value: "found" } }
      },
      providerTurn: async () => {
        providerCalls += 1
        return providerCalls === 1
          ? new LLMResponse({
              message: Message.assistant([
                { type: "tool-call", id: "lookup-1", name: "lookup", input: {} },
                { type: "tool-call", id: "lookup-2", name: "lookup", input: {} },
              ]),
              events: [],
              finishReason: "tool-calls",
            })
          : response("Synthesized")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })

    expect(dispatches).toBe(2)
    expect(providerCalls).toBe(2)
    expect(store.getConversation(created.conversation.id)?.messages.map(({ message }) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "tool",
      "assistant",
    ])
  })

  test("stops a third consecutive identical tool call and synthesizes", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    let dispatches = 0
    const runner = new ConversationRunner({
      persistence: store,
      limits: { maxModelSteps: 5, maxToolCalls: 10 },
      tools: [{ name: "lookup", description: "Fixture lookup", inputSchema: { type: "object" } }],
      dispatchTool: async () => {
        dispatches += 1
        return { result: { value: "same" } }
      },
      providerTurn: async (request) => {
        requests.push(request)
        if (requests.length <= 3)
          return new LLMResponse({
            message: Message.assistant([
              {
                type: "tool-call",
                id: `lookup-${requests.length}`,
                name: "lookup",
                input: requests.length % 2 === 0 ? { second: 2, first: 1 } : { first: 1, second: 2 },
              },
            ]),
            events: [],
            finishReason: "tool-calls",
          })
        expect(request.tools).toEqual([])
        expect(request.toolChoice).toEqual({ type: "none" })
        return response("Stopped repeated lookup")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(dispatches).toBe(2)
    expect(requests).toHaveLength(4)
    expect(
      store.getConversation(created.conversation.id)?.messages.filter(({ message }) => message.role === "tool"),
    ).toHaveLength(2)
  })

  test("stops a third consecutive identical multi-call batch and synthesizes", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    let dispatches = 0
    const runner = new ConversationRunner({
      persistence: store,
      limits: { maxModelSteps: 5, maxToolCalls: 10 },
      tools: [{ name: "lookup", description: "Fixture lookup", inputSchema: { type: "object" } }],
      dispatchTool: async () => {
        dispatches += 1
        return { result: { value: "found" } }
      },
      providerTurn: async (request) => {
        requests.push(request)
        if (requests.length <= 3)
          return new LLMResponse({
            message: Message.assistant([
              { type: "tool-call", id: `first-${requests.length}`, name: "lookup", input: { key: "first" } },
              { type: "tool-call", id: `second-${requests.length}`, name: "lookup", input: { key: "second" } },
            ]),
            events: [],
            finishReason: "tool-calls",
          })
        expect(request.tools).toEqual([])
        return response("Stopped repeated batch")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(dispatches).toBe(4)
    expect(requests).toHaveLength(4)
  })

  test("overlaps only explicitly safe tools within the configured concurrency", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let active = 0
    let maximumActive = 0
    let providerCalls = 0
    const runner = new ConversationRunner({
      persistence: store,
      parallelToolNames: new Set(["safe"]),
      maxParallelToolCalls: 2,
      tools: [
        { name: "safe", description: "Safe fixture", inputSchema: { type: "object" } },
        { name: "unsafe", description: "Unsafe fixture", inputSchema: { type: "object" } },
      ],
      dispatchTool: async (call) => {
        active += 1
        maximumActive = Math.max(maximumActive, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        return { result: { name: call.name } }
      },
      providerTurn: async () => {
        providerCalls += 1
        return providerCalls === 1
          ? toolBatchResponse([
              ["safe-1", "safe"],
              ["safe-2", "safe"],
              ["safe-3", "safe"],
            ])
          : response("Complete")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(maximumActive).toBe(2)
  })

  test("persists the complete tool checkpoint before dispatching", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let checkpointObserved = false
    let providerCalls = 0
    const runner = new ConversationRunner({
      persistence: store,
      parallelToolNames: new Set(["safe"]),
      maxParallelToolCalls: 2,
      tools: [{ name: "safe", description: "Safe fixture", inputSchema: { type: "object" } }],
      dispatchTool: async () => {
        const parts = store.getConversation(created.conversation.id)?.messages.at(-1)?.parts ?? []
        checkpointObserved = parts.filter(({ content }) => content.type === "tool-call").length === 2
        return { result: { ok: true } }
      },
      providerTurn: async () => {
        providerCalls += 1
        return providerCalls === 1
          ? toolBatchResponse([
              ["safe-1", "safe"],
              ["safe-2", "safe"],
            ])
          : response("Complete")
      },
    })

    await runner.execute(created.conversation.id, admission.run.id)
    expect(checkpointObserved).toBe(true)
  })

  test("waits for and durably settles every started parallel call", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let providerCalls = 0
    let settled = 0
    const runner = new ConversationRunner({
      persistence: store,
      parallelToolNames: new Set(["safe"]),
      maxParallelToolCalls: 2,
      tools: [{ name: "safe", description: "Safe fixture", inputSchema: { type: "object" } }],
      dispatchTool: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return { result: { ok: true } }
      },
      providerTurn: async () => {
        providerCalls += 1
        if (providerCalls === 1)
          return toolBatchResponse([
            ["safe-1", "safe"],
            ["safe-2", "safe"],
            ["safe-3", "safe"],
          ])
        expect(
          store.getConversation(created.conversation.id)?.messages.filter(({ message }) => message.role === "tool"),
        ).toHaveLength(3)
        return response("Complete")
      },
    })

    await runner.execute(created.conversation.id, admission.run.id)
    settled =
      store.getConversation(created.conversation.id)?.messages.filter(({ message }) => message.role === "tool")
        .length ?? 0
    expect(settled).toBe(3)
  })

  test("keeps a mixed tool batch sequential", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const order: string[] = []
    let active = 0
    let maximumActive = 0
    let providerCalls = 0
    const runner = new ConversationRunner({
      persistence: store,
      parallelToolNames: new Set(["safe"]),
      maxParallelToolCalls: 4,
      tools: [
        { name: "safe", description: "Safe fixture", inputSchema: { type: "object" } },
        { name: "unsafe", description: "Unsafe fixture", inputSchema: { type: "object" } },
      ],
      dispatchTool: async (call) => {
        order.push(call.name)
        active += 1
        maximumActive = Math.max(maximumActive, active)
        await new Promise((resolve) => setTimeout(resolve, 1))
        active -= 1
        return { result: { ok: true } }
      },
      providerTurn: async () => {
        providerCalls += 1
        return providerCalls === 1
          ? toolBatchResponse([
              ["safe-1", "safe"],
              ["unsafe-1", "unsafe"],
              ["safe-2", "safe"],
            ])
          : response("Complete")
      },
    })

    await runner.execute(created.conversation.id, admission.run.id)
    expect(order).toEqual(["safe", "unsafe", "safe"])
    expect(maximumActive).toBe(1)
  })

  test("does not start queued safe calls after cancellation", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let dispatches = 0
    let resolveStarted!: () => void
    let started = 0
    const startedTwice = new Promise<void>((resolve) => (resolveStarted = resolve))
    const runner = new ConversationRunner({
      persistence: store,
      parallelToolNames: new Set(["safe"]),
      maxParallelToolCalls: 2,
      tools: [{ name: "safe", description: "Safe fixture", inputSchema: { type: "object" } }],
      dispatchTool: async (_call, signal) => {
        dispatches += 1
        started += 1
        if (started === 2) resolveStarted()
        await new Promise<never>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        )
        throw new Error("unreachable")
      },
      providerTurn: async () =>
        toolBatchResponse([
          ["safe-1", "safe"],
          ["safe-2", "safe"],
          ["safe-3", "safe"],
        ]),
    })

    const execution = runner.execute(created.conversation.id, admission.run.id)
    await startedTwice
    expect(runner.cancel(admission.run.id)).toBe(true)
    await expect(execution).resolves.toMatchObject({ status: "cancelled" })
    expect(dispatches).toBe(2)
  })

  test("does not execute tools during the final synthesis turn", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let dispatches = 0
    const runner = new ConversationRunner({
      persistence: store,
      limits: { maxModelSteps: 1 },
      tools: [{ name: "lookup", description: "Fixture lookup", inputSchema: { type: "object" } }],
      dispatchTool: async () => {
        dispatches += 1
        throw new Error("final synthesis must not dispatch")
      },
      providerTurn: async (request) => {
        expect(request.tools).toEqual([])
        expect(request.toolChoice).toEqual({ type: "none" })
        return response("Final answer")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(dispatches).toBe(0)
  })

  test("restores opaque message and aligned part metadata only for the exact provider and model", async () => {
    const created = store.createConversation({})
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      contextLimits: async () => ({ contextWindow: 100_000, maxOutputTokens: 100 }),
      providerTurn: async (request) => {
        requests.push(request)
        if (requests.length === 1)
          return new LLMResponse({
            message: new Message({
              role: "assistant",
              metadata: { messageKey: "message-value" },
              native: { responseId: "response-value" },
              content: [
                { type: "reasoning", text: "Reasoning", providerMetadata: { openai: { itemId: "reasoning-item" } } },
                { type: "text", text: "Answer", providerMetadata: { openai: { itemId: "text-item" } } },
              ],
            }),
            events: [],
            finishReason: "stop",
          })
        return response("Next")
      },
    })

    await runner.execute(created.conversation.id, first.run.id)
    const second = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, {
        model: { provider: "openai", model: "gpt-5" },
        idempotencyKey: "exact-compatible",
      }),
    )
    await runner.execute(created.conversation.id, second.run.id)

    const assistant = requests[1]?.messages.find((message) => message.role === "assistant")
    expect(assistant).toMatchObject({
      metadata: { messageKey: "message-value" },
      native: { responseId: "response-value" },
      content: [
        { providerMetadata: { openai: { itemId: "reasoning-item" } } },
        { providerMetadata: { openai: { itemId: "text-item" } } },
      ],
    })
    expect(assistant).not.toHaveProperty("contextSelection")
  })

  test.each([
    ["same provider with a different model", { provider: "openai", model: "gpt-6" }],
    ["a different provider", { provider: "anthropic", model: "claude-4" }],
  ] as const)("omits opaque metadata for %s", async (_name, model) => {
    const created = store.createConversation({})
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      providerConfigurations: { anthropic: { apiKey: "fixture" } },
      providerTurn: async (request) => {
        requests.push(request)
        return new LLMResponse({
          message:
            requests.length === 1
              ? new Message({
                  role: "assistant",
                  metadata: { messageKey: "message-value" },
                  native: { responseId: "response-value" },
                  content: [{ type: "text", text: "Answer", providerMetadata: { openai: { itemId: "text-item" } } }],
                })
              : Message.assistant("Next"),
          events: [],
          finishReason: "stop",
        })
      },
    })
    const first = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    await runner.execute(created.conversation.id, first.run.id)
    const second = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { model, idempotencyKey: "incompatible" }),
    )
    await runner.execute(created.conversation.id, second.run.id)

    const assistant = requests[1]?.messages.find((message) => message.role === "assistant")
    expect(assistant).toBeDefined()
    expect(assistant).not.toHaveProperty("metadata")
    expect(assistant).not.toHaveProperty("native")
    expect(assistant?.content).toEqual([{ type: "text", text: "Answer" }])
  })

  test("resolves a changed model at the next provider boundary after a persisted tool result", async () => {
    const created = store.createConversation({})
    const firstAdmission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const firstModel = firstAdmission.run.model
    const nextModel = { provider: "openai", model: "gpt-next" } as const
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      tools: [{ name: "read_value", description: "Read a value", inputSchema: { type: "object" } }],
      dispatchTool: async () => ({ result: { type: "json", value: "tool-result" } }),
      providerTurn: async (request) => {
        requests.push(request)
        calls += 1
        return calls === 1
          ? new LLMResponse({
              message: Message.assistant([{ type: "tool-call", id: "call-1", name: "read_value", input: {} }]),
              events: [],
              finishReason: "tool-calls",
            })
          : response("Finished")
      },
    })

    await expect(runner.execute(created.conversation.id, firstAdmission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    const secondAdmission = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { model: nextModel, idempotencyKey: "next-model" }),
    )
    await expect(runner.execute(created.conversation.id, secondAdmission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(requests.map(({ model }) => model.id)).toEqual([firstModel.model, firstModel.model, nextModel.model])
    expect(requests[0]?.model.id).toBe(firstModel.model)
    expect(requests[0]?.messages.map(({ role }) => role)).toEqual(["user"])
    expect(requests[2]?.messages.map(({ role }) => role)).toEqual(["user", "assistant", "tool", "assistant", "user"])
  })

  test("lowers the selected reasoning variant into the provider request", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { variant: "high" }),
    )
    let providerOptions: Parameters<ProviderTurn>[0]["providerOptions"]
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (request) => {
        providerOptions = request.providerOptions
        return response("Reasoned")
      },
    })

    await runner.execute(created.conversation.id, admission.run.id)

    expect(providerOptions).toEqual({ openai: { reasoningEffort: "high" } })
  })

  test("coalesces duplicate execution requests into one provider call", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let calls = 0
    let release: (() => void) | undefined
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () => {
        calls++
        await wait
        return response("Once")
      },
    })

    const first = runner.execute(created.conversation.id, admission.run.id)
    const second = runner.execute(created.conversation.id, admission.run.id)
    release?.()

    expect(await first).toEqual(await second)
    expect(calls).toBe(1)
  })

  test("persists provider failures without an assistant message", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () => {
        throw new Error("fixture secret must not be persisted")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "paused",
      pauseReason: "provider_failure",
    })
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
  })

  test("rejects a model policy failure before calling the provider", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { model: { provider: "openai", model: "gpt-5-nano" } }),
    )
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      isModelAllowed: async () => false,
      providerTurn: async () => {
        calls++
        return response("Unexpected")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "paused",
      pauseReason: "model_unsupported",
    })
    expect(calls).toBe(0)
  })

  test("cancels while awaiting asynchronous model discovery without calling the provider", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let started: (() => void) | undefined
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      isModelAllowed: () => {
        started!()
        return new Promise<boolean>(() => undefined)
      },
      providerTurn: async () => {
        calls++
        return response("Unexpected")
      },
    })
    const running = runner.execute(created.conversation.id, admission.run.id)
    await ready
    runner.cancel(admission.run.id)
    expect(await running).toMatchObject({ status: "cancelled" })
    expect(calls).toBe(0)
  })

  test("pauses after provider inactivity without an aggregate run timeout", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const runner = new ConversationRunner({
      persistence: store,
      limits: { providerInactivityMs: 5 },
      providerTurn: (_request, signal) =>
        new Promise<LLMResponse>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "paused",
      pauseReason: "provider_inactivity_timeout",
    })
  })

  test.each(["throw", "reject"])("reports safe pre-request auth failures even if diagnostics %s", async (mode) => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const failures: unknown[] = []
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async () => {
        calls++
        throw new LLMError({
          module: "Auth",
          method: "apply",
          reason: new AuthenticationReason({ kind: "expired", message: "fixture secret auth refresh body" }),
        })
      },
      onFailure: (failure) => {
        failures.push(failure)
        if (mode === "throw") throw new Error("sink unavailable")
        return Promise.reject(new Error("sink unavailable"))
      },
    })
    const run = await runner.execute(created.conversation.id, admission.run.id)
    expect(run).toMatchObject({ status: "paused", pauseReason: "provider_authentication_failed" })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({
      runId: admission.run.id,
      classification: "Authentication",
      module: "Auth",
      method: "apply",
      phase: "authentication",
    })
    expect(JSON.stringify([run, failures])).not.toContain("fixture secret")
    expect(calls).toBe(1)
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
  })

  test("reports preparation failures with the original cause and checkpoint without invoking a provider", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const cause = Object.assign(new Error("fixture materialization failure"), { code: "ENOENT" })
    const failures: Array<{ failure: unknown; error: unknown }> = []
    let calls = 0
    const runner = new ConversationRunner({
      persistence: store,
      contextLimits: async () => {
        throw cause
      },
      providerTurn: async () => {
        calls++
        return response("Unexpected")
      },
      onFailure: (failure, error) => {
        failures.push({ failure, error })
      },
    })
    const run = await runner.execute(created.conversation.id, admission.run.id)
    expect(run).toMatchObject({ status: "paused", pauseReason: "request_preparation_failed" })
    expect(calls).toBe(0)
    expect(failures).toHaveLength(1)
    expect(failures[0]?.error).toBe(cause)
    expect(failures[0]?.failure).toMatchObject({
      runId: admission.run.id,
      conversationId: created.conversation.id,
      code: "request_preparation_failed",
      checkpointPhase: "before-provider",
      modelSteps: 1,
      toolCallCount: 0,
    })
    expect(JSON.stringify(failures[0]?.failure)).not.toContain("fixture materialization failure")
  })

  test("stops a streamed response when its visible output exceeds the limit", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const runner = new ConversationRunner({
      persistence: store,
      limits: { maxOutputCharacters: 3 },
      providerTurn: async (_request, _signal, publish) => {
        publish(LLMEvent.textDelta({ id: "answer", text: "four" }))
        return response("four")
      },
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "paused",
      pauseReason: "response_too_large",
    })
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
  })

  test("cancels active provider execution explicitly", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: (_request, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    })

    const running = runner.execute(created.conversation.id, admission.run.id)
    expect(runner.cancel(admission.run.id)).toBe(true)
    await expect(running).resolves.toMatchObject({ status: "cancelled", errorCode: "run_cancelled" })
  })

  test("does not persist success when a provider resolves after cancellation", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let resolveResponse: ((value: LLMResponse) => void) | undefined
    const providerResponse = new Promise<LLMResponse>((resolve) => {
      resolveResponse = resolve
    })
    const runner = new ConversationRunner({ persistence: store, providerTurn: () => providerResponse })

    const running = runner.execute(created.conversation.id, admission.run.id)
    expect(runner.cancel(admission.run.id)).toBe(true)
    resolveResponse?.(response("Too late"))

    await expect(running).resolves.toMatchObject({ status: "cancelled" })
    expect(store.getConversation(created.conversation.id)?.messages).toHaveLength(1)
  })

  test("ignores provider progress emitted after cancellation", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const streams = new ConversationStreamHub(store)
    let publish: Parameters<ProviderTurn>[2] | undefined
    const runner = new ConversationRunner({
      persistence: store,
      publishProgress: (event) => streams.publishProgress(event),
      providerTurn: (_request, _signal, onEvent) => {
        publish = onEvent
        return new Promise<LLMResponse>(() => undefined)
      },
    })

    try {
      const running = runner.execute(created.conversation.id, admission.run.id)
      expect(runner.cancel(admission.run.id)).toBe(true)
      await expect(running).resolves.toMatchObject({ status: "cancelled" })
      publish?.(LLMEvent.textDelta({ id: "late", text: "Too late" }))
      expect(streams.progressSnapshots(created.conversation.id)).toEqual([])
    } finally {
      streams.close()
    }
  })

  test("does not resume or redispatch a tool whose side effect was ambiguous at cancellation", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let dispatches = 0
    let dispatchStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      dispatchStarted = resolve
    })
    const runner = new ConversationRunner({
      persistence: store,
      tools: [{ name: "side_effect", description: "Fixture side effect", inputSchema: { type: "object" } }],
      providerTurn: async () =>
        new LLMResponse({
          message: Message.assistant([{ type: "tool-call", id: "ambiguous-1", name: "side_effect", input: {} }]),
          events: [],
          finishReason: "tool-calls",
        }),
      dispatchTool: async (_call, signal) => {
        dispatches += 1
        dispatchStarted?.()
        await new Promise<never>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        )
        throw new Error("unreachable")
      },
    })

    const running = runner.execute(created.conversation.id, admission.run.id)
    await started
    expect(runner.cancel(admission.run.id)).toBe(true)
    await expect(running).resolves.toMatchObject({ status: "cancelled", errorCode: "run_cancelled" })
    expect(dispatches).toBe(1)
    expect(store.getConversation(created.conversation.id)?.messages.at(-1)?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          content: expect.objectContaining({ type: "tool-call", toolCallId: "ambiguous-1" }),
        }),
      ]),
    )

    store.close()
    store = new SqliteConversationStore(path)
    expect(store.listPendingRuns()).toEqual([])
    const restartedRunner = new ConversationRunner({
      persistence: store,
      providerTurn: async () => response("must not run"),
      dispatchTool: async () => {
        throw new Error("must not dispatch")
      },
    })
    expect(store.getRun(admission.run.id)).toMatchObject({ status: "cancelled" })
    expect(restartedRunner).toBeDefined()
  })

  test("Continue recovers private search without replaying temporary browser session actions", async () => {
    const past = store.createConversation({ title: "Past trip" })
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    store.claimRun(admission.run.id)
    store.persistToolCalls(admission.run.id, {
      assistantMessageId: createEntityId(),
      calls: [
        {
          partId: createEntityId(),
          toolCallId: "browser-ambiguous",
          name: "browser_click",
          input: { pageId: "temporary", ref: "button" },
        },
        { partId: createEntityId(), toolCallId: "search", name: "search_conversations", input: { query: "trip" } },
        {
          partId: createEntityId(),
          toolCallId: "remember",
          name: "memory",
          input: { preferences: [{ kind: "other", text: "Hello" }] },
        },
      ],
    })
    const current = store.getRun(admission.run.id)!
    const paused = store.pauseRun(admission.run.id, {
      expectedExecutionGeneration: current.executionGeneration,
      expectedCheckpointRevision: current.checkpointRevision,
      pauseReason: "server_stopped",
      resumeKind: "continue",
      checkpoint: {
        phase: "tools",
        modelSteps: 1,
        toolCallCount: 3,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
      },
    })
    store.resumeRun("local", {
      runId: admission.run.id,
      idempotencyKey: createEntityId(),
      expectedCheckpointRevision: paused.run.checkpointRevision,
    })
    const runner = new ConversationRunner({
      persistence: store,
      supportsToolCalling: () => true,
      dispatchTool: async () => {
        throw new Error("Browser actions must not replay")
      },
      providerTurn: async () => response("The previous browser action was interrupted."),
    })
    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    const result = store
      .getConversation(created.conversation.id)
      ?.messages.flatMap(({ parts }) => parts.map(({ content }) => content))
      .filter((part) => part.type === "tool-result")
    expect(result).toMatchObject([
      {
        type: "tool-result",
        toolCallId: "browser-ambiguous",
        result: { error: "browser_interrupted" },
      },
      { toolCallId: "search", result: { matches: [{ conversationId: past.conversation.id }] } },
      { toolCallId: "remember", result: { saved: false } },
    ])
    expect(store.getChatSettings().memory?.entries).toEqual([])
  })

  test("settles an unexpected post-claim failure durably", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const runner = new ConversationRunner({
      persistence: {
        claimRun: (id) => store.claimRun(id),
        requestPauseRun: (input) => store.requestPauseRun(input),
        pauseRun: (id, input) => store.pauseRun(id, input),
        saveRunCheckpoint: (id, input) => store.saveRunCheckpoint(id, input),
        completeRun: () => {
          throw new Error("fixture persistence failure")
        },
        finishRun: (id, input) => store.finishRun(id, input),
        getConversation: (id) => store.getConversation(id),
        getRun: (id) => store.getRun(id),
      },
      providerTurn: async () => response("Cannot commit"),
    })

    await expect(runner.execute(created.conversation.id, admission.run.id)).resolves.toMatchObject({
      status: "failed",
      errorCode: "run_execution_failed",
    })
  })

  test("continues one durable conversation across Gemini, GPT, and Claude", async () => {
    const created = store.createConversation({})
    const selections: ReadonlyArray<ModelSelection> = [
      { provider: "google", model: "gemini-2.5-flash" },
      { provider: "openai", model: "gpt-5" },
      { provider: "anthropic", model: "claude-sonnet-4-20250514" },
    ]
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: async (request) => {
        requests.push(request)
        return response(`Reply from ${request.model.provider}`)
      },
    })

    for (const [index, model] of selections.entries()) {
      const admission = store.admitPrompt(
        "local",
        prompt(created.conversation.id, created.branch.id, {
          idempotencyKey: `prompt-${index}`,
          model,
        }),
      )
      await runner.execute(created.conversation.id, admission.run.id)
    }

    expect(requests.map(({ model }) => [model.provider, model.id])).toEqual([
      ["google", "gemini-2.5-flash"],
      ["openai", "gpt-5"],
      ["anthropic", "claude-sonnet-4-20250514"],
    ])
    expect(requests.map(({ messages }) => messages.map(({ role }) => role))).toEqual([
      ["user"],
      ["user", "assistant", "user"],
      ["user", "assistant", "user", "assistant", "user"],
    ])
    expect(store.getConversation(created.conversation.id)?.messages.map(({ message }) => message.provider)).toEqual([
      undefined,
      "google",
      undefined,
      "openai",
      undefined,
      "anthropic",
    ])
  })

  test("restores a populated conversation with metadata, tool results, attachment bytes, usage, and a model switch", async () => {
    const created = store.createConversation({ title: "Durable fixture" })
    const attachment = await store.uploadAttachment({
      conversationId: created.conversation.id,
      name: "fixture.txt",
      bytes: new TextEncoder().encode("attachment bytes survive restart"),
    })
    let calls = 0
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const firstRunner = new ConversationRunner({
      persistence: store,
      tools: [{ name: "lookup", description: "Fixture lookup", inputSchema: { type: "object" } }],
      dispatchTool: async () => ({ result: { type: "json", value: { answer: "fixture tool result" } } }),
      providerTurn: async (request) => {
        requests.push(request)
        calls += 1
        if (calls === 1)
          return new LLMResponse({
            message: Message.assistant([{ type: "tool-call", id: "lookup-1", name: "lookup", input: {} }]),
            events: [],
            finishReason: "tool-calls",
          })
        return new LLMResponse({
          message: new Message({
            role: "assistant",
            metadata: { fixtureMessage: "metadata" },
            native: { fixtureResponse: "native" },
            content: [{ type: "text", text: "First durable answer", providerMetadata: { fixture: { item: 1 } } }],
          }),
          events: [],
          finishReason: "stop",
          usage: new Usage({ inputTokens: 11, outputTokens: 7, totalTokens: 18 }),
        })
      },
    })
    const first = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, { attachmentIds: [attachment.id], text: "Read this" }),
    )
    await expect(firstRunner.execute(created.conversation.id, first.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(calls).toBe(2)

    store.close()
    store = new SqliteConversationStore(path)
    const restored = store.getConversation(created.conversation.id)
    expect(restored?.conversation).toMatchObject({ title: "Durable fixture", syncMode: "local" })
    expect(restored?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.objectContaining({
            providerMetadata: expect.objectContaining({
              provider: expect.objectContaining({ metadata: { fixtureMessage: "metadata" } }),
            }),
            usage: expect.objectContaining({ totalTokens: 18 }),
          }),
        }),
        expect.objectContaining({
          parts: expect.arrayContaining([
            expect.objectContaining({ content: expect.objectContaining({ type: "tool-result" }) }),
          ]),
        }),
      ]),
    )
    const material = await store.getAttachmentMaterial(attachment.id)
    expect(new TextDecoder().decode(material.bytes)).toBe("attachment bytes survive restart")

    const secondRunner = new ConversationRunner({
      persistence: store,
      providerTurn: async (request) => {
        requests.push(request)
        return response("Second durable answer")
      },
    })
    const second = store.admitPrompt(
      "local",
      prompt(created.conversation.id, created.branch.id, {
        model: { provider: "anthropic", model: "claude-sonnet-4-20250514" },
        idempotencyKey: "after-restart",
        text: "Continue after restart",
      }),
    )
    await expect(secondRunner.execute(created.conversation.id, second.run.id)).resolves.toMatchObject({
      status: "completed",
    })
    expect(requests.at(-1)?.model.provider).toBe("anthropic")
    expect(requests.at(-1)?.messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
    ])
    expect(
      store.getConversation(created.conversation.id)?.runs.filter(({ status }) => status === "completed"),
    ).toHaveLength(2)
  })

  test("persists every executable provider and its selected protocol across restart", async () => {
    const selections = providerIds.map(
      (provider): ModelSelection => ({
        provider,
        model: `${provider}-fixture-model`,
        ...(provider === "anthropic" || provider === "google"
          ? {}
          : { protocol: provider === "openai" || provider === "xai" || provider === "azure" ? "responses" : "chat" }),
      }),
    )
    const created = selections.map((selection) => ({ selection, conversation: store.createConversation({}) }))
    const requests: Array<Parameters<ProviderTurn>[0]> = []
    const runner = new ConversationRunner({
      persistence: store,
      providerConfigurations: {
        azure: { baseURL: "https://azure.example.test/openai/v1", apiKey: "fixture" },
        "cloudflare-ai-gateway": { baseURL: "https://gateway.example.test/v1", gatewayApiKey: "fixture" },
        "cloudflare-workers-ai": { baseURL: "https://workers.example.test/v1", apiKey: "fixture" },
        "openai-compatible": { baseURL: "https://compatible.example.test/v1", apiKey: "fixture" },
      },
      providerTurn: async (request) => {
        requests.push(request)
        return response(`Reply from ${request.model.provider}`)
      },
    })

    for (const { selection, conversation } of created) {
      const admission = store.admitPrompt(
        "local",
        prompt(conversation.conversation.id, conversation.branch.id, {
          idempotencyKey: `prompt-${selection.provider}`,
          model: selection,
        }),
      )
      await runner.execute(conversation.conversation.id, admission.run.id)
    }

    expect(requests.map(({ model }) => model.provider)).toEqual(providerIds)
    const goConversation = created.find(({ selection }) => selection.provider === "opencode-go")!
    expect(requests.find(({ model }) => model.provider === "opencode-go")?.model.route.defaults.headers).toEqual({
      "user-agent": "magi/0.0.1",
      "x-opencode-session": goConversation.conversation.conversation.id,
    })
    store.close()
    store = new SqliteConversationStore(path)
    created.forEach(({ selection, conversation }) => {
      const snapshot = store.getConversation(conversation.conversation.id)
      expect(snapshot?.runs[0]).toMatchObject({ status: "completed", model: selection })
      expect(snapshot?.messages[1]?.message).toMatchObject({
        status: "complete",
        provider: selection.provider,
        model: selection.model,
      })
    })
  })

  test("marks active work interrupted during graceful shutdown", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const runner = new ConversationRunner({
      persistence: store,
      providerTurn: (_request, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    })

    const running = runner.execute(created.conversation.id, admission.run.id)
    await runner.shutdown()

    await expect(running).resolves.toMatchObject({ status: "interrupted", errorCode: "server_stopped" })
  })

  test("resolves current provider configuration at the provider-turn boundary", async () => {
    const created = store.createConversation({})
    const admission = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    let baseURL = "https://first.example.test/v1"
    let resolvedBaseURL: string | undefined
    const runner = new ConversationRunner({
      persistence: store,
      providerConfigurations: () => ({ openai: { baseURL } }),
      providerTurn: async (request) => {
        resolvedBaseURL = request.model.route.endpoint.baseURL
        return response("Configured")
      },
    })
    baseURL = "https://current.example.test/v1"

    await runner.execute(created.conversation.id, admission.run.id)

    expect(resolvedBaseURL).toBe(baseURL)
  })
})

const prompt = (
  conversationId: AdmitPromptRequest["conversationId"],
  branchId: AdmitPromptRequest["branchId"],
  overrides: Partial<AdmitPromptRequest> = {},
): AdmitPromptRequest => ({
  conversationId,
  branchId,
  messageId: createEntityId<MessageID>(),
  partId: createEntityId<PartID>(),
  runId: createEntityId<RunID>(),
  idempotencyKey: createEntityId(),
  model: { provider: "openai", model: "gpt-5" },
  text: "Hello",
  ...overrides,
})

const response = (text: string) =>
  new LLMResponse({
    message: Message.assistant(text),
    events: [],
    finishReason: "stop",
    usage: new Usage({ inputTokens: 3, outputTokens: 2, totalTokens: 5 }),
  })

const toolBatchResponse = (calls: ReadonlyArray<readonly [string, string]>) =>
  new LLMResponse({
    message: Message.assistant(calls.map(([id, name]) => ({ type: "tool-call" as const, id, name, input: {} }))),
    events: [],
    finishReason: "tool-calls",
  })
