import { describe, expect, test } from "vitest"
import {
  assertApiProviderCredential,
  assertCreateConversationRequest,
  assertCreateTopicRequest,
  assertProviderCredential,
  assertStartOpenAIAuthorizationRequest,
  assertUpdateConversationRequest,
  createEntityId,
  isEntityId,
  isModelSelection,
  isProviderId,
  isQuestionInput,
  isPersistToolCallsRequest,
  toolCheckpointParts,
  type PersistToolCallsRequest,
  MAX_SYSTEM_PROMPT_BYTES,
} from "../src/contracts"

test("questions accept legacy choices and validate structured options by their answer labels", () => {
  const valid = (options: unknown[], header?: string) =>
    isQuestionInput({ questions: [{ header, text: "Where?", multiple: false, recommended: 1, options }] })
  const coast = { label: "Busan", description: "Explore the coast." }
  const city = { label: "Seoul", description: "Visit palaces." }
  expect(valid(["Busan", "Seoul"])).toBe(true)
  expect(valid([coast, city], "Destination")).toBe(true)
  expect(valid([coast, city], "x".repeat(31))).toBe(false)
  expect(valid([coast, { ...city, label: " Busan " }])).toBe(false)
  expect(valid([coast, { ...city, description: " " }])).toBe(false)
  expect(valid([coast, { ...city, description: "x".repeat(241) }])).toBe(false)
  expect(valid([coast, "Seoul"])).toBe(false)
})

test("checkpoint continuation metadata does not alter normalized tool identities", () => {
  const input: PersistToolCallsRequest = {
    assistantMessageId: createEntityId(),
    calls: [{ partId: createEntityId(), toolCallId: "fetch", name: "webfetch", input: { url: "https://example.com" } }],
    providerMetadata: { provider: { parts: [{ google: { thoughtSignature: "fixture-signature" } }] } },
  }
  const parts = toolCheckpointParts(input)
  expect(isPersistToolCallsRequest({ ...input, parts })).toBe(true)
  expect(
    isPersistToolCallsRequest({
      ...input,
      parts: parts.map((part) => ({ ...part, content: { ...part.content, name: "task" } })),
    }),
  ).toBe(false)
  expect(
    isPersistToolCallsRequest({
      ...input,
      providerMetadata: () => "invalid",
    }),
  ).toBe(false)
})

describe("entity IDs", () => {
  test("accepts 80 bits from a native secure random source without a browser crypto global", () => {
    expect(createEntityId(0, new Uint8Array(10))).toBe("0".repeat(26))
    expect(createEntityId(0, new Uint8Array(10).fill(255))).toBe("0".repeat(10) + "Z".repeat(16))
    expect(() => createEntityId(0, new Uint8Array(9))).toThrow(RangeError)
    expect(() => createEntityId(0, new Uint8Array(11))).toThrow(RangeError)
  })
  test("creates browser-safe, time-sortable IDs", () => {
    const earlier = createEntityId(1_000)
    const later = createEntityId(2_000)

    expect(isEntityId(earlier)).toBe(true)
    expect(isEntityId(later)).toBe(true)
    expect(earlier).toHaveLength(26)
    expect(earlier < later).toBe(true)
  })

  test("rejects invalid timestamps and identifiers", () => {
    expect(() => createEntityId(-1)).toThrow(RangeError)
    expect(() => createEntityId(0x1000000000000)).toThrow(RangeError)
    expect(isEntityId("not-an-id")).toBe(false)
    expect(isEntityId("01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(true)
  })

  test("uses enough randomness to distinguish IDs from the same millisecond", () => {
    expect(new Set(Array.from({ length: 100 }, () => createEntityId(1_000))).size).toBe(100)
  })
})

describe("provider credential contracts", () => {
  test("accepts supported providers and non-empty API credentials", () => {
    expect(isProviderId("openai")).toBe(true)
    expect(isProviderId("other")).toBe(false)
    expect(() => assertApiProviderCredential({ type: "api", key: "secret" })).not.toThrow()
    expect(() => assertApiProviderCredential({ type: "api", key: " " })).toThrow(TypeError)
    expect(() => assertApiProviderCredential({ type: "api", key: "secret", metadata: { account: 1 } })).toThrow(
      TypeError,
    )
  })

  test("accepts model selections only for executable providers", () => {
    expect(isModelSelection({ provider: "openrouter", model: "openai/gpt-5", protocol: "chat" })).toBe(true)
    expect(isModelSelection({ provider: "catalog-only", model: "future-model" })).toBe(false)
  })

  test("accepts bounded OpenAI OAuth credentials and authorization methods", () => {
    expect(() =>
      assertProviderCredential({
        type: "oauth",
        methodId: "chatgpt-browser",
        refresh: "refresh",
        access: "",
        expires: 1_000,
        accountId: "account",
      }),
    ).not.toThrow()
    expect(() =>
      assertProviderCredential({ type: "oauth", methodId: "other", refresh: "refresh", access: "", expires: 0 }),
    ).toThrow(TypeError)
    expect(() => assertStartOpenAIAuthorizationRequest({ method: "chatgpt-headless" })).not.toThrow()
    expect(() => assertStartOpenAIAuthorizationRequest({ method: "api-key" })).toThrow(TypeError)
  })
})

describe("conversation settings contracts", () => {
  test("topic creation accepts optional bounded instructions and rejects malformed instructions", () => {
    for (const input of [
      { title: "Research" },
      { title: "Research", systemPrompt: "  한국어로 답해 주세요.\nCite sources.  " },
      { title: "Research", systemPrompt: "  " },
      { title: "Research", systemPrompt: "x".repeat(MAX_SYSTEM_PROMPT_BYTES) },
    ])
      expect(() => assertCreateTopicRequest(input)).not.toThrow()
    for (const systemPrompt of [
      null,
      1,
      {},
      [],
      "x".repeat(MAX_SYSTEM_PROMPT_BYTES + 1),
      "가".repeat(Math.floor(MAX_SYSTEM_PROMPT_BYTES / 3) + 1),
    ]) {
      expect(() => assertCreateTopicRequest({ title: "Research", systemPrompt })).toThrow(TypeError)
    }
  })

  test("rejects removed conversation-level instructions", () => {
    expect(() => assertCreateConversationRequest({ systemPrompt: "Per-conversation rule" })).toThrow(TypeError)
    expect(() => assertUpdateConversationRequest({ title: "Renamed", systemPrompt: "Per-conversation rule" })).toThrow(
      TypeError,
    )
  })
})
