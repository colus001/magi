import { describe, expect, test } from "vitest"
import {
  researchCardFromParts,
  researchTaskCardFromParts,
  researchTrailFromEntries,
  safeExternalUrl,
} from "./research-view"
import type { RunRecord } from "@magi/chat/contracts"

describe("research transcript views", () => {
  test("keeps malformed task inputs visible for parent failure reconciliation", () => {
    expect(
      researchTaskCardFromParts([{ content: { type: "tool-call", toolCallId: "invalid", name: "task", input: null } }]),
    ).toMatchObject({ toolCallId: "invalid", description: "Research task" })
  })
  test.each([
    "http://localhost./",
    "http://LOCALHOST.../",
    "http://a.localhost/",
    "http://localhost.localdomain./",
    "http://metadata.google.internal/",
    "http://127.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://0.1.2.3/",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://169.254.169.254/",
    "http://100.64.0.1/",
    "http://192.0.2.1/",
    "http://192.88.99.1/",
    "http://198.18.0.1/",
    "http://198.51.100.1/",
    "http://203.0.113.1/",
    "http://[::]/",
    "http://[0:0:0:0:0:0:0:1]/",
    "http://[::127.0.0.1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:192.168.1.1]/",
    "http://[::ffff:169.254.1.2]/",
    "http://[0:0:0:0:0:ffff:ac10:1]/",
    "http://[::ffff:a00:1]/",
    "http://[fc00::1]/",
    "http://[fdff::1]/",
    "http://[fe80::1]/",
    "http://[febf::1]/",
    "http://[fec0::1]/",
    "http://[2001:db8::1]/",
    "http://[2002:7f00:1::]/",
    "http://[3fff::1]/",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://user:pass@example.com/",
  ])("rejects unsafe external URL %s", (url) => {
    expect(safeExternalUrl(url)).toBeUndefined()
  })

  test.each([
    "https://example.com/",
    "https://8.8.8.8/",
    "https://172.32.0.1/",
    "https://192.0.3.1/",
    "https://198.51.101.1/",
    "https://203.0.114.1/",
    "https://[2606:4700:4700::1111]/",
    "https://[::ffff:808:808]/",
  ])("keeps public URL %s", (url) => {
    expect(safeExternalUrl(url)).toBe(url)
  })

  test("recognizes terminal task error results", () => {
    expect(
      researchTaskCardFromParts([
        { content: { type: "tool-call", name: "task", toolCallId: "task", input: { description: "Research" } } },
        {
          content: {
            type: "tool-result",
            name: "task",
            toolCallId: "task",
            result: { type: "error", value: "Research failed" },
          },
        },
      ]),
    ).toMatchObject({ status: "failed", error: "Research failed" })
  })
  test("projects structured partial results and preserves legacy results", () => {
    const partial = researchTaskCardFromParts([
      { content: { type: "tool-call", name: "task", toolCallId: "task", input: { description: "Research" } } },
      {
        content: {
          type: "tool-result",
          name: "task",
          toolCallId: "task",
          result: {
            branchId: "branch",
            runId: "run",
            status: "failed",
            answer: "Evidence",
            sourceUrls: ["https://example.com"],
            readSourceUrls: ["https://example.com/read"],
            discoveredSourceUrls: ["https://example.com/found"],
            evidence: [{ url: "https://example.com/read", excerpt: "Recovered claim" }],
            partial: true,
            errorCode: "run_timeout",
            errorMessage: "Safe reason",
          },
        },
      },
    ])
    expect(partial).toMatchObject({
      partial: true,
      answer: "Evidence",
      error: "Safe reason",
      errorCode: "run_timeout",
      readSourceUrls: ["https://example.com/read"],
      discoveredSourceUrls: ["https://example.com/found"],
      evidence: [{ url: "https://example.com/read", excerpt: "Recovered claim" }],
    })
    expect(
      researchTaskCardFromParts([
        { content: { type: "tool-call", name: "task", toolCallId: "legacy", input: { description: "Old" } } },
        {
          content: {
            type: "tool-result",
            name: "task",
            toolCallId: "legacy",
            result: { status: "completed", answer: "Old answer" },
          },
        },
      ]),
    ).toMatchObject({ status: "completed", answer: "Old answer", partial: false, sourceUrls: [] })
  })
  test("pairs a page result by call identity rather than result position", () => {
    expect(
      researchCardFromParts([
        {
          content: { type: "tool-call", toolCallId: "page", name: "read_page", input: { url: "https://example.com" } },
        },
        { content: { type: "tool-result", toolCallId: "other", name: "read_page", result: { content: "Wrong" } } },
        { content: { type: "tool-result", toolCallId: "page", name: "read_page", result: { content: "Right" } } },
      ]),
    ).toMatchObject({ kind: "page", summary: "Right" })
  })
  test("recognizes canonical webfetch page calls", () => {
    expect(
      researchCardFromParts([
        { content: { type: "tool-call", toolCallId: "page", name: "webfetch", input: { url: "https://example.com" } } },
        {
          content: {
            type: "tool-result",
            toolCallId: "page",
            name: "webfetch",
            result: { finalUrl: "https://example.com", content: "Readable content" },
          },
        },
      ]),
    ).toMatchObject({ kind: "page", url: "https://example.com/", summary: "Readable content" })
  })
  test.each(["desktop", "cloud"])("shows the authoritative %s page execution location", (execution) => {
    const card = researchCardFromParts([
      {
        content: {
          type: "tool-result",
          toolCallId: "page",
          name: "webfetch",
          result: { execution, content: "Evidence" },
        },
      },
    ])
    expect(card).toMatchObject({ kind: "page", execution, summary: "Evidence" })
    expect(
      researchCardFromParts([
        {
          content: {
            type: "tool-result",
            toolCallId: "page",
            name: "webfetch",
            result: { execution: "untrusted-location" },
          },
        },
      ]),
    ).not.toHaveProperty("execution")
  })
  test("formats bounded search sources and rejects unsafe links", () => {
    const card = researchCardFromParts([
      { content: { type: "tool-call", toolCallId: "call", name: "search_web", input: { query: "climate" } } },
      {
        content: {
          type: "tool-result",
          toolCallId: "call",
          name: "search_web",
          result: {
            provider: "exa",
            results: [
              { title: "A title", url: "https://example.com/article", snippet: "A useful result" },
              { title: "Private", url: "javascript:alert(1)", snippet: "Do not show" },
            ],
          },
        },
      },
    ])

    expect(card).toMatchObject({
      kind: "search",
      query: "climate",
      results: [{ title: "A title", url: "https://example.com/article" }],
    })
    expect(safeExternalUrl("https://user:pass@example.com")).toBeUndefined()
    expect(safeExternalUrl("http://127.0.0.1/private")).toBeUndefined()
  })

  test("shows a bounded final page summary and tool errors without raw JSON", () => {
    const card = researchCardFromParts([
      {
        content: {
          type: "tool-result",
          toolCallId: "page",
          name: "read_page",
          result: { type: "error", value: "Page request failed" },
        },
      },
    ])
    expect(card).toEqual({ kind: "page", status: "failed", error: "Page request failed" })
  })

  test("bounds readable page content", () => {
    const card = researchCardFromParts([
      {
        content: {
          type: "tool-result",
          toolCallId: "page",
          name: "read_page",
          result: { finalUrl: "https://example.com", content: "one\n\n" + "word ".repeat(200) },
        },
      },
    ])
    expect(card?.kind).toBe("page")
    expect(card?.kind === "page" ? card.summary?.length : 0).toBeLessThanOrEqual(420)
  })

  test("derives bounded operation and child durations plus trail counts", () => {
    const search = researchCardFromParts([
      {
        createdAt: "2026-09-15T10:00:00.000Z",
        content: { type: "tool-call", toolCallId: "search", name: "search_web", input: { query: "climate" } },
      },
      {
        createdAt: "2026-09-15T10:00:01.250Z",
        content: { type: "tool-result", toolCallId: "search", name: "search_web", result: { results: [] } },
      },
    ])
    const failedRead = researchCardFromParts([
      {
        createdAt: "2026-09-15T10:00:02.000Z",
        content: { type: "tool-call", toolCallId: "read", name: "webfetch", input: { url: "https://example.com" } },
      },
      {
        createdAt: "2026-09-15T10:00:03.000Z",
        content: {
          type: "tool-result",
          toolCallId: "read",
          name: "webfetch",
          result: { type: "error", value: "No access" },
        },
      },
    ])
    const trail = researchTrailFromEntries(
      [{ card: search! }, { card: failedRead! }],
      {
        startedAt: "2026-09-15T10:00:00.000Z",
        completedAt: "2026-09-15T10:00:04.500Z",
        pauseRequested: false,
        checkpointRevision: 0,
        executionGeneration: 0,
      } as RunRecord,
      2,
    )
    expect(search).toMatchObject({ durationMs: 1250 })
    expect(trail).toMatchObject({
      searches: 1,
      reads: 1,
      readSources: 0,
      evidence: 2,
      failed: 1,
      partial: true,
      durationMs: 4500,
    })
    expect(trail.entries.map(({ label, status }) => [label, status])).toEqual([
      ["climate", "completed"],
      ["https://example.com/", "failed"],
    ])
  })
})
