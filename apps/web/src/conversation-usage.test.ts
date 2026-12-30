import { describe, expect, test } from "vitest"
import {
  createEntityId,
  type ConversationID,
  type BranchID,
  type MessageID,
  type ConversationSnapshot,
  type ProviderCatalogResponse,
  type RunRecord,
} from "@magi/chat/contracts"
import { conversationUsage } from "./conversation-usage"

const fixture = () => {
  const conversationId = createEntityId<ConversationID>()
  const branchId = createEntityId<BranchID>()
  const messageId = createEntityId<MessageID>()
  const now = "2026-01-01T00:00:00Z"
  const snapshot: ConversationSnapshot = {
    conversation: { id: conversationId, title: "Usage", syncMode: "local", createdAt: now, updatedAt: now },
    branches: [{ id: branchId, conversationId, kind: "conversation", createdAt: now }],
    messages: [
      {
        message: {
          id: messageId,
          branchId,
          sequence: 0,
          role: "assistant",
          status: "complete",
          provider: "openai",
          model: "fixture",
          createdAt: now,
          usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 },
        },
        parts: [
          {
            id: createEntityId(),
            messageId,
            sequence: 0,
            createdAt: now,
            content: { type: "text", text: "Saved answer" },
          },
        ],
      },
    ],
    runs: [],
  }
  const catalog: ProviderCatalogResponse = {
    source: "built-in",
    stale: false,
    fetchedAt: now,
    providers: [
      {
        id: "openai",
        name: "OpenAI",
        environmentVariables: [],
        capabilities: { catalog: true, credentials: true, execution: true, protocols: ["responses"] },
        models: [
          {
            id: "fixture",
            name: "Fixture",
            contextWindow: 10_000,
            inputModalities: ["text"],
            outputModalities: ["text"],
            reasoning: false,
            toolCalling: true,
            attachment: false,
            pricing: { input: 2, output: 4 },
          },
        ],
      },
    ],
  }
  return { snapshot, catalog, branchId, messageId }
}

describe("conversation usage accounting", () => {
  test("Magi context uses only final synthesis while cumulative usage includes council models and rejected output", () => {
    const { snapshot, catalog, branchId, messageId } = fixture()
    const model = { provider: "openai" as const, model: "fixture" }
    const run: RunRecord = {
      id: createEntityId(),
      branchId,
      promptMessageId: messageId,
      model,
      attempt: 2,
      status: "completed",
      pauseRequested: false,
      checkpointRevision: 4,
      executionGeneration: 0,
      createdAt: snapshot.conversation.createdAt,
      checkpoint: {
        phase: "before-continuation",
        modelSteps: 0,
        toolCallCount: 0,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
        magi: {
          sourceRunId: createEntityId(),
          prompts: {
            melchior: "Analyst",
            balthasar: "Guardian",
            casper: "Independent",
            synthesis: "Synthesize",
            input: "Review material",
          },
          settings: {
            melchior: { model },
            balthasar: { model },
            casper: { model: { provider: "google", model: "other" } },
          },
          reviews: [
            { persona: "melchior", text: "A", usage: { inputTokens: 100, outputTokens: 50 } },
            { persona: "balthasar", text: "B", usage: { inputTokens: 100, outputTokens: 50 } },
            { persona: "casper", text: "C", usage: { inputTokens: 100, outputTokens: 50 } },
          ],
          usage: { inputTokens: 400, outputTokens: 200 },
          finalUsage: { inputTokens: 200, outputTokens: 100 },
          rejectedUsage: [{ model, usage: { inputTokens: 100, outputTokens: 50 } }],
        },
      },
    }
    const result = conversationUsage(
      {
        ...snapshot,
        runs: [run],
        messages: [
          ...snapshot.messages,
          {
            ...snapshot.messages[0]!,
            message: {
              ...snapshot.messages[0]!.message,
              id: createEntityId(),
              sequence: 1,
              runId: run.id,
              usage: run.checkpoint!.magi!.finalUsage,
            },
          },
        ],
      },
      catalog,
      [],
    )
    expect(result).toMatchObject({
      contextTokens: 300,
      contextPercent: 3,
      totalTokens: 2700,
      inputTokens: 1800,
      outputTokens: 900,
      pricedMessages: 5,
      unpricedMessages: 1,
    })
    expect(result.cost).toBeCloseTo(0.0068)
  })
  test("uses reported request tokens and their model limit, without double-counting cache or reasoning", () => {
    const { snapshot, catalog, branchId, messageId } = fixture()
    expect(conversationUsage(snapshot, catalog, [])).toMatchObject({
      lastInputTokens: 1000,
      contextModel: "openai / fixture",
      contextTokens: 1500,
      contextLimit: 10_000,
      contextPercent: 15,
      totalTokens: 1500,
    })
    const reverted = conversationUsage(
      { ...snapshot, revertBoundaries: [{ branchId, messageId, sequence: 0, mode: "staged" }] },
      catalog,
      [],
    )
    expect(reverted.lastInputTokens).toBeUndefined()
    expect(reverted.contextPercent).toBeUndefined()
    expect(reverted.totalTokens).toBe(1500)
  })

  test("Undo hides context measurements while retaining incurred usage and costs", () => {
    const { snapshot, catalog, branchId, messageId } = fixture()
    const original = conversationUsage(snapshot, catalog, [])
    expect(original).toMatchObject({
      totalTokens: 1500,
      inputTokens: 1000,
      outputTokens: 500,
      cost: 0.004,
      pricedMessages: 1,
    })
    const reverted = conversationUsage(
      { ...snapshot, revertBoundaries: [{ branchId, messageId, sequence: 0, mode: "staged" }] },
      catalog,
      [],
    )
    expect(reverted.contextTokens).toBeUndefined()
    expect(reverted.totalTokens).toBe(original.totalTokens)
    expect(reverted.cost).toBe(original.cost)
    const committed = conversationUsage(
      {
        ...snapshot,
        messages: snapshot.messages.map((item) => ({ ...item, message: { ...item.message, hidden: true } })),
      },
      catalog,
      [],
    )
    expect(committed.contextTokens).toBe(reverted.contextTokens)
    expect(committed.totalTokens).toBe(1500)
  })

  test("finds the last visible response with usage and uses its exact provider/model metadata", () => {
    const { snapshot, catalog, messageId } = fixture()
    const switchedCatalog: ProviderCatalogResponse = {
      ...catalog,
      providers: [
        ...catalog.providers,
        {
          ...catalog.providers[0]!,
          id: "azure",
          models: [{ ...catalog.providers[0]!.models[0]!, contextWindow: 100_000 }],
        },
      ],
    }
    const switched = {
      ...snapshot,
      messages: [
        ...snapshot.messages,
        {
          ...snapshot.messages[0]!,
          message: {
            ...snapshot.messages[0]!.message,
            id: createEntityId<MessageID>(),
            sequence: 1,
            provider: "azure" as const,
            usage: { inputTokens: 20_000, outputTokens: 5_000, cachedInputTokens: 10_000, reasoningTokens: 3_000 },
          },
        },
        {
          ...snapshot.messages[0]!,
          message: { ...snapshot.messages[0]!.message, id: createEntityId<MessageID>(), sequence: 2, usage: undefined },
        },
        {
          ...snapshot.messages[0]!,
          message: {
            ...snapshot.messages[0]!.message,
            id: createEntityId<MessageID>(),
            sequence: 3,
            hidden: true,
            usage: { totalTokens: 99_000 },
          },
        },
      ],
    }
    expect(conversationUsage(switched, switchedCatalog, [])).toMatchObject({
      contextModel: "azure / fixture",
      contextTokens: 25_000,
      contextLimit: 100_000,
      contextPercent: 25,
      totalTokens: 125_500,
    })
    expect(
      conversationUsage(
        {
          ...switched,
          revertBoundaries: [{ branchId: snapshot.branches[0]!.id, messageId, sequence: 1, mode: "staged" }],
        },
        switchedCatalog,
        [],
      ),
    ).toMatchObject({
      contextModel: "openai / fixture",
      contextTokens: 1500,
      contextLimit: 10_000,
      contextPercent: 15,
    })
    expect(conversationUsage(switched, undefined, []).contextPercent).toBeUndefined()
    expect(conversationUsage(switched, catalog, []).contextPercent).toBeUndefined()
  })

  test("does not present a byte estimate or incomplete usage as measured context", () => {
    const { snapshot, catalog } = fixture()
    for (const usage of [undefined, { inputTokens: 1000 }]) {
      const result = conversationUsage(
        { ...snapshot, messages: snapshot.messages.map((item) => ({ ...item, message: { ...item.message, usage } })) },
        catalog,
        [],
      )
      expect(result.contextTokens).toBeUndefined()
      expect(result.contextPercent).toBeUndefined()
    }
  })
  test("does not invent subscription, cached-token or unknown costs", () => {
    const { snapshot, catalog } = fixture()
    expect(conversationUsage(snapshot, undefined, [])).toMatchObject({ pricedMessages: 0, unpricedMessages: 1 })
    expect(
      conversationUsage(snapshot, catalog, [{ provider: "openai", configured: true, authentication: "oauth" }]),
    ).toMatchObject({ pricedMessages: 0, unpricedMessages: 1 })
    const cached = {
      ...snapshot,
      messages: snapshot.messages.map((item) => ({
        ...item,
        message: { ...item.message, usage: { ...item.message.usage, cachedInputTokens: 100 } },
      })),
    }
    expect(conversationUsage(cached, catalog, [])).toMatchObject({ pricedMessages: 0, unpricedMessages: 1 })
  })
})
