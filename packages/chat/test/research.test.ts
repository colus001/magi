import { describe, expect, test } from "vitest"
import {
  createResearchDispatcher,
  createResearchTaskDispatcher,
  parseReadPageInput,
  parseSearchInput,
  researchToolDefinitions,
  researchToolDefinitionsForSearch,
  researchSourceUrls,
  researchSources,
  ResearchError,
} from "../src/research"

describe("local research contracts", () => {
  test("bounds HTTP error details to valid status integers", () => {
    expect(new ResearchError("http_status", 403).message).toBe("Page request failed (HTTP 403)")
    for (const status of [NaN, Infinity, 403.5, 99, 600]) {
      expect(new ResearchError("http_status", status).message).toBe("Page request failed")
    }
  })

  test("keeps input validation safe and rethrows external cancellation", async () => {
    const controller = new AbortController()
    const failure = new TypeError("credential-bearing backend details")
    const dispatch = createResearchDispatcher({
      searchWeb: async () => {
        throw failure
      },
      readPage: async () => {
        controller.abort()
        throw failure
      },
    })
    await expect(
      dispatch({ id: "1", name: "webfetch", input: { url: "file:///secret" } }, controller.signal),
    ).resolves.toEqual({ result: { type: "error", value: "read_page requires an HTTP(S) URL without credentials" } })
    await expect(
      dispatch({ id: "1", name: "webfetch", input: { url: "https://example.com" } }, controller.signal),
    ).rejects.toBe(failure)
  })
  test("collects bounded, deduplicated HTTP sources only from known research results", () => {
    const search = (url: string) => ({
      type: "tool-result" as const,
      toolCallId: "search",
      name: "search_web",
      result: { results: [{ url }] },
    })
    expect(
      researchSourceUrls([
        search("https://example.com"),
        search("https://example.com/"),
        search("javascript:alert(1)"),
        search("https://user:password@example.com"),
        search("not a URL"),
        search(`https://example.com/${"a".repeat(4096)}`),
        { type: "tool-result", toolCallId: "unknown", name: "unknown", result: { url: "https://ignored.example" } },
        {
          type: "tool-result",
          toolCallId: "fetch",
          name: "webfetch",
          result: { url: "https://example.com", finalUrl: "https://example.com/final" },
        },
        { type: "tool-result", toolCallId: "legacy", name: "read_page", result: { url: "http://example.com/legacy" } },
      ]),
    ).toEqual(["https://example.com/", "https://example.com/final", "http://example.com/legacy"])
    expect(
      researchSourceUrls(Array.from({ length: 100 }, (_, index) => search(`https://example.com/${index}`))),
    ).toHaveLength(32)
  })
  test("distinguishes discovered links from successfully read evidence", () => {
    const sources = researchSources([
      {
        type: "tool-result",
        toolCallId: "search",
        name: "search_web",
        result: {
          results: [{ url: "https://example.com/read" }, { url: "https://example.com/discovered" }],
        },
      },
      {
        type: "tool-result",
        toolCallId: "read",
        name: "webfetch",
        result: {
          url: "https://example.com/read",
          finalUrl: "https://example.com/read",
          content: `  Direct evidence ${"x".repeat(2_000)}  `,
          start: 12_000,
          end: 14_000,
        },
      },
      {
        type: "tool-result",
        toolCallId: "failed",
        name: "webfetch",
        result: { type: "error", value: "Page request failed", url: "https://example.com/failed" },
      },
    ])

    expect(sources.read).toEqual(["https://example.com/read"])
    expect(sources.discovered).toEqual(["https://example.com/discovered"])
    expect(sources.evidence).toEqual([
      {
        url: "https://example.com/read",
        excerpt: expect.stringMatching(/^Direct evidence x+$/),
      },
    ])
    expect(sources.evidence[0]!.excerpt).toHaveLength(1_200)
  })
  test("exposes only bounded search and page tools", () => {
    expect(researchToolDefinitions.map((tool) => tool.name)).toEqual(["webfetch"])
    expect(researchToolDefinitionsForSearch(false).map((tool) => tool.name)).toEqual(["webfetch"])
    expect(researchToolDefinitionsForSearch(true).map((tool) => tool.name)).toEqual(["search_web", "webfetch"])
    expect(() => parseSearchInput({ query: "news", limit: 11 })).toThrow(TypeError)
    expect(() => parseReadPageInput({ url: "file:///etc/passwd" })).toThrow(TypeError)
    expect(() => parseReadPageInput({ url: "https://example.com", start: -1 })).toThrow(TypeError)
    expect(() => parseReadPageInput({ url: "https://example.com", maxCharacters: 12_001 })).toThrow(TypeError)
    expect(parseReadPageInput({ url: "https://example.com", start: 12_000, maxCharacters: 4_000 })).toEqual({
      url: "https://example.com",
      start: 12_000,
      maxCharacters: 4_000,
    })
  })

  test("validates calls and normalizes backend results as JSON", async () => {
    const dispatch = createResearchDispatcher({
      searchWeb: async () => ({ provider: "exa", results: [{ title: "A", url: "https://example.com", snippet: "B" }] }),
      readPage: async (input) => ({
        url: input.url,
        finalUrl: input.url,
        contentType: "text/plain",
        format: "text",
        content: "untrusted",
        start: 0,
        end: 9,
        totalCharacters: 9,
        hasMore: false,
        sourceTruncated: false,
      }),
    })
    const signal = new AbortController().signal
    await expect(dispatch({ id: "1", name: "search_web", input: { query: "x" } }, signal)).resolves.toEqual({
      result: { provider: "exa", results: [{ title: "A", url: "https://example.com", snippet: "B" }] },
    })
    await expect(
      dispatch({ id: "1", name: "webfetch", input: { url: "https://example.com" } }, signal),
    ).resolves.toMatchObject({
      result: { content: "untrusted" },
    })
    await expect(dispatch({ id: "1", name: "unknown", input: {} }, signal)).resolves.toEqual({
      result: { type: "error", value: "Unknown research tool: unknown" },
    })
  })

  test("settles backend failures as tool errors", async () => {
    const dispatch = createResearchDispatcher({
      searchWeb: async () => {
        throw new Error("secret upstream details")
      },
      readPage: async () => {
        throw new Error("unused")
      },
    })

    await expect(
      dispatch({ id: "1", name: "search_web", input: { query: "x" } }, new AbortController().signal),
    ).resolves.toEqual({ result: { type: "error", value: "Unable to execute search_web" } })
  })

  test.each([
    { status: "completed" as const, partial: false, answer: "Complete" },
    { status: "failed" as const, partial: true, answer: "What we found" },
    { status: "failed" as const, partial: false, answer: "" },
  ])("returns structured child result: $status/$partial", async ({ status, partial, answer }) => {
    const childBranch = "branch" as never
    const childRun = {
      id: "run",
      branchId: childBranch,
      status,
      assistantMessageId: "assistant" as never,
      errorCode: "context_window_exceeded",
      errorMessage: "  safe reason  ",
    } as never
    const snapshot = {
      messages: [
        {
          message: { id: "assistant", branchId: childBranch, role: "assistant", status: "complete", sequence: 1 },
          parts: answer
            ? [{ content: { type: "text", text: answer } }]
            : partial
              ? [
                  {
                    content: {
                      type: "tool-result",
                      name: "search_web",
                      toolCallId: "search",
                      result: { results: [{ url: "https://example.com" }] },
                    },
                  },
                ]
              : [],
        },
      ],
    } as never
    const dispatch = createResearchTaskDispatcher({
      admit: async () => ({ branch: { id: childBranch }, run: { id: "run" } }) as never,
      runner: { execute: async () => childRun },
      snapshot: async () => snapshot,
    })
    await expect(
      dispatch(
        { id: "task", name: "task", input: { description: "Research", prompt: "Find evidence" } },
        new AbortController().signal,
        {
          conversationId: "conversation" as never,
          parentBranchId: "parent" as never,
          parentRunId: "parent-run" as never,
          parentModel: { provider: "openai", model: "gpt-5" },
        },
      ),
    ).resolves.toMatchObject({
      result: { status, answer, partial, errorCode: "context_window_exceeded", errorMessage: "safe reason" },
    })
  })

  test("bounds child answer and omits unknown or empty error fields", async () => {
    const branch = "branch" as never
    const long = "x".repeat(110_000)
    const dispatch = createResearchTaskDispatcher({
      admit: async () => ({ branch: { id: branch }, run: { id: "run" } }) as never,
      runner: {
        execute: async () =>
          ({
            id: "run",
            branchId: branch,
            status: "failed",
            assistantMessageId: "assistant",
            errorCode: "provider_secret",
            errorMessage: "",
          }) as never,
      },
      snapshot: async () =>
        ({
          messages: [
            {
              message: { id: "assistant", branchId: branch, role: "assistant", status: "complete", sequence: 1 },
              parts: [{ content: { type: "text", text: long } }],
            },
          ],
        }) as never,
    })
    const result = await dispatch(
      { id: "task", name: "task", input: { description: "Research", prompt: "Find evidence" } },
      new AbortController().signal,
      {
        conversationId: "conversation" as never,
        parentBranchId: "parent" as never,
        parentRunId: "parent-run" as never,
        parentModel: { provider: "openai", model: "gpt-5" },
      },
    )
    expect(result.result).toMatchObject({ partial: true })
    expect((result.result as Record<string, unknown>).answer).toHaveLength(100_000)
    expect(result.result).not.toHaveProperty("errorCode")
    expect(result.result).not.toHaveProperty("errorMessage")
  })

  test("returns bounded read evidence when a child fails before synthesis", async () => {
    const branch = "branch" as never
    const dispatch = createResearchTaskDispatcher({
      admit: async () => ({ branch: { id: branch }, run: { id: "run" } }) as never,
      runner: {
        execute: async () =>
          ({
            id: "run",
            branchId: branch,
            status: "failed",
            errorCode: "context_window_exceeded",
          }) as never,
      },
      snapshot: async () =>
        ({
          messages: [
            {
              message: { id: "tool", branchId: branch, role: "tool", status: "complete", sequence: 1 },
              parts: [
                {
                  content: {
                    type: "tool-result",
                    name: "webfetch",
                    toolCallId: "page",
                    result: {
                      url: "https://example.com/source",
                      finalUrl: "https://example.com/source",
                      content: "A directly read claim",
                      start: 0,
                      end: 21,
                    },
                  },
                },
              ],
            },
          ],
        }) as never,
    })
    await expect(
      dispatch(
        { id: "task", name: "task", input: { description: "Research", prompt: "Find evidence" } },
        new AbortController().signal,
        {
          conversationId: "conversation" as never,
          parentBranchId: "parent" as never,
          parentRunId: "parent-run" as never,
          parentModel: { provider: "openai", model: "gpt-5" },
        },
      ),
    ).resolves.toMatchObject({
      result: {
        status: "failed",
        partial: true,
        readSourceUrls: ["https://example.com/source"],
        discoveredSourceUrls: [],
        evidence: [{ url: "https://example.com/source", excerpt: "A directly read claim" }],
      },
    })
  })
})
