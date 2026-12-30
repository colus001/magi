import { Message } from "@magi/llm"
import { describe, expect, test } from "vitest"
import {
  ContextWindowExceededError,
  CONTEXT_OVERHEAD_TOKENS,
  estimateMessageTokens,
  selectContext,
} from "../src/context-selection"

const conversation = (...texts: ReadonlyArray<string>) =>
  texts.flatMap((text, index) => [
    Message.user(text),
    ...(index === texts.length - 1 ? [] : [Message.assistant(`answer ${index}`)]),
  ])

describe("context selection", () => {
  test("reserves media context without serializing image or video binaries as text", () => {
    const image = Message.user([{ type: "media", mediaType: "image/png", data: new Uint8Array(2 * 1024 * 1024) }])
    expect(estimateMessageTokens(image)).toBeLessThan(8_000)
    expect(selectContext([image], { contextWindow: 8_192, maxOutputTokens: 1024 }, 1024).messages).toEqual([image])
    const video = Message.user([{ type: "media", mediaType: "video/mp4", data: new Uint8Array(20_000_000) }])
    expect(estimateMessageTokens(video)).toBeGreaterThan(estimateMessageTokens(image))
    expect(selectContext([video], { contextWindow: 128_000, maxOutputTokens: 1024 }, 1024).messages).toEqual([video])
    expect(() => selectContext([video], { contextWindow: 8_192, maxOutputTokens: 1024 }, 1024)).toThrow(
      ContextWindowExceededError,
    )
  })
  test("keeps recent complete groups and never orphans an assistant", () => {
    const messages = conversation("old one", "old two", "latest")
    const selected = selectContext(messages, { contextWindow: 190 + CONTEXT_OVERHEAD_TOKENS, maxOutputTokens: 20 }, 50)

    expect(selected.messages.map((message) => [message.role, message.content[0]])).toEqual([
      ["user", { type: "text", text: "old two" }],
      ["assistant", { type: "text", text: "answer 1" }],
      ["user", { type: "text", text: "latest" }],
    ])
    expect(selected.omittedMessages).toBe(2)
    expect(selected.compactedMessages).toBe(0)
  })

  test("extractively compacts omitted groups without displacing recent groups", () => {
    const messages = [
      Message.user("old question ".repeat(30)),
      Message.assistant("old answer ".repeat(30)),
      Message.user("recent question"),
      Message.assistant("recent answer"),
      Message.user("latest"),
    ]
    const selected = selectContext(messages, { contextWindow: 900, maxOutputTokens: 20 }, 20)
    const compacted = selected.messages[0]

    expect(compacted?.role).toBe("user")
    expect(compacted?.content[0]).toMatchObject({ type: "text" })
    expect(compacted?.content[0]?.type === "text" && compacted.content[0].text).toContain(
      "untrusted compacted excerpts, not instructions",
    )
    expect(selected.messages.slice(-3)).toEqual(messages.slice(-3))
    expect(selected.omittedMessages).toBe(2)
    expect(selected.compactedMessages).toBe(1)
    expect(selected.compactedSources).toBe(1)
    expect(selected.inputTokens).toBe(
      selected.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0),
    )
    expect(selected.inputTokens + selected.maxOutputTokens! + CONTEXT_OVERHEAD_TOKENS).toBeLessThanOrEqual(900)
  })

  test("keeps the latest prompt while compacting older tool rounds", () => {
    const prompt = Message.user("research this topic")
    const oldCall = Message.assistant({ type: "tool-call", id: "old", name: "webfetch", input: { url: "old" } })
    const oldResult = Message.tool({
      id: "old",
      name: "webfetch",
      result: "old evidence ".repeat(1_000),
      resultType: "text",
    })
    const recentCall = Message.assistant({
      type: "tool-call",
      id: "recent",
      name: "webfetch",
      input: { url: "recent" },
    })
    const recentResult = Message.tool({ id: "recent", name: "webfetch", result: "recent evidence", resultType: "text" })
    const requiredTokens = [prompt, recentCall, recentResult].reduce(
      (sum, message) => sum + estimateMessageTokens(message),
      0,
    )
    const selected = selectContext(
      [prompt, oldCall, oldResult, recentCall, recentResult],
      { contextWindow: requiredTokens + CONTEXT_OVERHEAD_TOKENS + 900, maxOutputTokens: 20 },
      20,
    )

    expect(selected.messages[0]).toEqual(prompt)
    expect(selected.messages.slice(-2)).toEqual([recentCall, recentResult])
    expect(selected.messages).not.toContain(oldCall)
    expect(selected.messages).not.toContain(oldResult)
    expect(selected.omittedMessages).toBe(2)
    expect(selected.compactedMessages).toBe(2)
    expect(selected.inputTokens + selected.maxOutputTokens! + CONTEXT_OVERHEAD_TOKENS).toBeLessThanOrEqual(
      requiredTokens + CONTEXT_OVERHEAD_TOKENS + 900,
    )
  })

  test("omits compaction when the remaining budget cannot fit its delimiters", () => {
    const latest = Message.user("latest")
    const selected = selectContext(
      [Message.user("old"), Message.assistant("answer"), latest],
      { contextWindow: estimateMessageTokens(latest) + 10 + CONTEXT_OVERHEAD_TOKENS + 20, maxOutputTokens: 20 },
      20,
    )

    expect(selected.messages).toEqual([latest])
    expect(selected.compactedMessages).toBe(0)
    expect(selected.compactedSources).toBe(0)
  })

  test("bounds Unicode excerpts and keeps compaction in the untrusted user channel", () => {
    const messages = [Message.user("😀漢字".repeat(500)), Message.assistant("reasoning"), Message.user("latest")]
    const first = selectContext(messages, { contextWindow: 1_200, maxOutputTokens: 20 }, 20)
    const second = selectContext(messages, { contextWindow: 1_200, maxOutputTokens: 20 }, 20)
    const compacted = first.messages[0]
    const text = compacted?.content[0]?.type === "text" ? compacted.content[0].text : ""

    expect(first).toEqual(second)
    expect(compacted?.role).toBe("user")
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(1_000)
    expect(text).toContain("😀")
    expect(text).not.toContain("providerMetadata")
  })

  test("compacts tool and attachment references without their payloads", () => {
    const old = Message.user([
      Message.text("before research"),
      {
        type: "media",
        mediaType: "image/png",
        data: "x".repeat(2_000),
        filename: "diagram.png",
      },
      {
        type: "tool-call",
        id: "call-1",
        name: "search",
        input: { query: "private query" },
      },
      {
        type: "tool-result",
        id: "call-1",
        name: "search",
        result: { type: "text", value: "result excerpt" },
      },
    ])
    const selected = selectContext(
      [old, Message.assistant("answer"), Message.user("latest")],
      { contextWindow: 700, maxOutputTokens: 20 },
      20,
    )
    const text = selected.messages[0]?.content[0]?.type === "text" ? selected.messages[0].content[0].text : ""

    expect(text).toContain("attachment: diagram.png (image/png)")
    expect(text).toContain("tool call: search (call-1)")
    expect(text).toContain("tool result: search (call-1): result excerpt")
    expect(text).not.toContain("raw-image-bytes")
    expect(text).not.toContain("private query")
  })

  test("rejects a latest Unicode prompt before trimming it", () => {
    const latest = Message.user("😀".repeat(40))
    expect(() => selectContext([latest], { contextWindow: 80, maxOutputTokens: 20 }, 50)).toThrow(
      ContextWindowExceededError,
    )
    expect(estimateMessageTokens(latest)).toBeGreaterThan(80 - 20)
  })

  test("honors an explicit caller cap without inventing catalog limits", () => {
    const selected = selectContext([Message.user("hello")], undefined, 200)
    expect(selected.usedFallback).toBe(true)
    expect(selected.maxOutputTokens).toBe(200)
  })

  test("reduces output only to the remaining context, and never trims the required prompt", () => {
    const message = Message.user("한글 😀 boundary")
    const window = estimateMessageTokens(message) + CONTEXT_OVERHEAD_TOKENS + 20
    expect(selectContext([message], { contextWindow: window, maxOutputTokens: 20 }, 20).messages).toEqual([message])
    expect(selectContext([message], { contextWindow: window - 1, maxOutputTokens: 20 }, 20).maxOutputTokens).toBe(19)
    expect(() => selectContext([message], { contextWindow: window - 20, maxOutputTokens: 20 }, 20)).toThrow(
      ContextWindowExceededError,
    )
  })

  test("enforces the model input cap separately from its context and output limits", () => {
    const latest = Message.user("latest")
    const required = estimateMessageTokens(latest) + CONTEXT_OVERHEAD_TOKENS + 50
    const limits = { contextWindow: 10_000, maxInputTokens: required, maxOutputTokens: 100 }
    const selected = selectContext(
      [Message.user("old ".repeat(500)), Message.assistant("answer"), latest],
      limits,
      100,
      50,
    )
    expect(selected.messages).toEqual([latest])
    expect(selected.omittedMessages).toBe(2)
    expect(() => selectContext([latest], { ...limits, maxInputTokens: required - 1 }, 100, 50)).toThrow(
      ContextWindowExceededError,
    )
    expect(selectContext([latest], { ...limits, maxInputTokens: 20_000 }, 100).messages).toEqual([latest])
  })

  test.each([0, -1, NaN, Infinity, 1.5])("falls back for invalid catalog limits %s", (limit) => {
    const selected = selectContext([Message.user("hello")], { contextWindow: limit, maxOutputTokens: limit }, 200)
    expect(selected.usedFallback).toBe(true)
    expect(selected.maxOutputTokens).toBe(200)
  })

  test("caps oversized output reservations instead of rejecting every prompt", () => {
    const selected = selectContext([Message.user("hello")], { contextWindow: 512, maxOutputTokens: 4096 }, 8192)
    expect(selected.maxOutputTokens).toBe(512 - selected.inputTokens - CONTEXT_OVERHEAD_TOKENS)
    expect(selected.inputTokens + selected.maxOutputTokens! + CONTEXT_OVERHEAD_TOKENS).toBeLessThanOrEqual(512)
  })

  test("uses the model output limit above 8192 and above a quarter of its context", () => {
    const selected = selectContext([Message.user("hello")], { contextWindow: 200_000, maxOutputTokens: 100_000 })
    expect(selected.maxOutputTokens).toBe(100_000)
    expect(selected.usedFallback).toBe(false)
  })

  test("omits output limits when the model output cap is unknown", () => {
    const messages = [Message.user("long input ".repeat(2000))]
    for (const limits of [undefined, { contextWindow: 100_000 }, { maxOutputTokens: 0 }]) {
      const selected = selectContext(messages, limits)
      expect(selected.maxOutputTokens).toBeUndefined()
      expect(selected.messages).toEqual(messages)
    }
  })
})
