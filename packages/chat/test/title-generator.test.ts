import { LLMResponse, Message } from "@magi/llm"
import { describe, expect, test, vi } from "vitest"
import {
  createEntityId,
  type BranchID,
  type ConversationID,
  type ConversationRecord,
  type ConversationSnapshot,
  type ConversationTitleJob,
  type MessageID,
  type PartID,
  type RunID,
} from "../src/contracts"
import { ConversationTitleGenerator, normalizeTitle, type ConversationTitlePersistence } from "../src/title-generator"
import type { ProviderTurn } from "../src/runner"

const fixture = () => {
  const conversationId = createEntityId<ConversationID>()
  const branchId = createEntityId<BranchID>()
  const promptMessageId = createEntityId<MessageID>()
  const runId = createEntityId<RunID>()
  const now = "2026-09-17T00:00:00.000Z"
  const conversation: ConversationRecord = {
    id: conversationId,
    title: "New conversation",
    syncMode: "local",
    createdAt: now,
    updatedAt: now,
  }
  const job: ConversationTitleJob = {
    conversationId,
    promptMessageId,
    runId,
    model: { provider: "openai", model: "gpt-5" },
    status: "pending",
  }
  const snapshot: ConversationSnapshot = {
    conversation,
    branches: [{ id: branchId, conversationId, createdAt: now }],
    messages: [
      {
        message: {
          id: promptMessageId,
          branchId,
          sequence: 0,
          role: "user",
          status: "complete",
          createdAt: now,
        },
        parts: [
          {
            id: createEntityId<PartID>(),
            messageId: promptMessageId,
            sequence: 0,
            content: { type: "text", text: "한국의 장기 태양광 정책을 조사해줘" },
            createdAt: now,
          },
        ],
      },
    ],
    runs: [
      {
        id: runId,
        branchId,
        promptMessageId,
        model: job.model,
        attempt: 1,
        status: "running",
        pauseRequested: false,
        checkpointRevision: 0,
        executionGeneration: 0,
        createdAt: now,
      },
    ],
  }
  return { conversation, conversationId, job, snapshot }
}

describe("conversation title generation", () => {
  test("normalizes plain titles and rejects punctuation-only output", () => {
    expect(normalizeTitle("한국 태양광 정책 조사")).toBe("한국 태양광 정책 조사")
    expect(normalizeTitle("Hello world")).toBe("Hello world")
    expect(normalizeTitle('<think>draft</think>\n# "한국 태양광 정책"')).toBe("한국 태양광 정책")
    expect(normalizeTitle("<REASONING>draft</reasoning>“Title”<think>unfinished")).toBe("Title")
    expect(normalizeTitle("<think>unfinished")).toBe("")
    expect(normalizeTitle("--- !!!")).toBe("")
    expect(normalizeTitle("\n  Title  \nIgnored explanation")).toBe("Title")
    expect(normalizeTitle("가".repeat(101))).toBe(`${"가".repeat(97)}...`)
  })

  test("generates one bounded title without mutating the transcript", async () => {
    const { conversation, conversationId, job, snapshot } = fixture()
    let claimed = false
    let completedTitle: string | undefined
    const store: ConversationTitlePersistence = {
      getConversation: () => snapshot,
      listTitleJobs: () => [],
      recoverTitleJobs: () => undefined,
      claimTitleJob: () => {
        if (claimed) return undefined
        claimed = true
        return { ...job, status: "running" }
      },
      completeTitleJob: (input) => {
        completedTitle = input.title
        return { ...conversation, title: input.title }
      },
    }
    let providerRequest: Parameters<ProviderTurn>[0] | undefined
    const providerTurn = vi.fn<ProviderTurn>(async (request) => {
      providerRequest = request
      return new LLMResponse({
        message: Message.assistant('<reasoning>ignore</reasoning>\n# "한국 태양광 정책"'),
        events: [],
        finishReason: "stop",
      })
    })
    const generator = new ConversationTitleGenerator({ store, providerConfigurations: {}, providerTurn })

    generator.schedule(conversationId)
    await generator.shutdown()

    expect(completedTitle).toBe("한국 태양광 정책")
    expect(providerTurn).toHaveBeenCalledTimes(1)
    expect(snapshot.messages).toHaveLength(1)
    expect(providerRequest?.system).toEqual([
      expect.objectContaining({ text: expect.stringContaining("You are a title generator") }),
    ])
    expect(providerRequest?.system[0]?.text).not.toContain("You are Magi")
    expect(providerRequest?.tools).toEqual([])
    expect(providerRequest?.toolChoice).toBeUndefined()
    expect(providerRequest?.generation).toBeUndefined()
    expect(providerRequest?.messages.map((message) => message.content)).toEqual([
      Message.user("Generate a title for this conversation:\n").content,
      Message.user("한국의 장기 태양광 정책을 조사해줘").content,
    ])
  })

  test.each(["provider failure", "empty response"])("keeps the existing title after %s", async (failure) => {
    const { conversation, conversationId, job, snapshot } = fixture()
    let completedTitle: string | undefined
    let completedStatus: string | undefined
    const store: ConversationTitlePersistence = {
      getConversation: () => snapshot,
      listTitleJobs: () => [],
      recoverTitleJobs: () => undefined,
      claimTitleJob: () => ({ ...job, status: "running" }),
      completeTitleJob: (input) => {
        completedTitle = input.title
        completedStatus = input.status
        return { ...conversation, title: input.title }
      },
    }
    const generator = new ConversationTitleGenerator({
      store,
      providerConfigurations: {},
      providerTurn: async () => {
        if (failure === "provider failure") throw new Error("offline")
        return new LLMResponse({ message: Message.assistant(""), events: [], finishReason: "stop" })
      },
    })

    generator.schedule(conversationId)
    await generator.shutdown()

    expect(completedTitle).toBe("New conversation")
    expect(completedStatus).toBe("failed")
  })
})
