import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import {
  createEntityId,
  type ConversationSnapshot,
  type PageReadActivitySnapshot,
  type RunID,
} from "@magi/chat/contracts"
import { PageReaderIndicator, mergePageReads, pageReadingLabel, visiblePageReads } from "./page-reader"
import { parsePageReadActivitySnapshot } from "./api"
import { TooltipProvider } from "@/components/ui/tooltip"

const time = "2026-10-01T00:00:00.000Z"
const conversationId = createEntityId<ConversationSnapshot["conversation"]["id"]>()
const branchId = createEntityId<ConversationSnapshot["branches"][number]["id"]>()
const runId = createEntityId<RunID>()
const state: PageReadActivitySnapshot = {
  conversationId,
  revision: 2,
  activities: [
    { runId, toolCallId: "page", url: "https://example.com/article", state: "desktop-reading", fallback: false },
  ],
}
const snapshot: ConversationSnapshot = {
  conversation: { id: conversationId, title: "Research", syncMode: "enabled", createdAt: time, updatedAt: time },
  branches: [{ id: branchId, conversationId, createdAt: time }],
  messages: [],
  runs: [
    {
      id: runId,
      branchId,
      promptMessageId: createEntityId(),
      model: { provider: "openai", model: "gpt-5" },
      attempt: 1,
      status: "running",
      pauseRequested: false,
      checkpointRevision: 0,
      executionGeneration: 0,
      createdAt: time,
    },
  ],
}

test("the Desktop badge is visible only for a confirmed connection to the selected cloud", () => {
  const render = (overrides: Partial<Parameters<typeof PageReaderIndicator>[0]> = {}) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <PageReaderIndicator
          cloud
          research={{ search: { provider: "exa", configured: false }, pageReader: { desktopConnected: true } }}
          reconnecting={false}
          signInRequired={false}
          {...overrides}
        />
      </TooltipProvider>,
    )
  expect(render()).toContain('aria-label="Desktop connected"')
  expect(render()).not.toContain(">Desktop</span>")
  expect(render()).toContain('role="status"')
  expect(render()).toContain('aria-atomic="true"')
  expect(render({ cloud: false })).toBe("")
  expect(render({ research: undefined })).toBe("")
  expect(render({ research: { search: { provider: "exa", configured: false } } })).toBe("")
  expect(
    render({ research: { search: { provider: "exa", configured: false }, pageReader: { desktopConnected: false } } }),
  ).toBe("")
  expect(render({ reconnecting: true })).toBe("")
  expect(render({ signInRequired: true })).toBe("")
})

test("tool activity labels retain the actual reading location and fallback", () => {
  expect(pageReadingLabel(state.activities[0])).toBe("Reading example.com on Desktop")
  expect(pageReadingLabel({ ...state.activities[0], state: "desktop-requested" })).toBe(
    "Requesting example.com on Desktop",
  )
  const fallback = { ...state.activities[0], state: "cloud-reading" as const, fallback: true }
  expect(pageReadingLabel(fallback)).toBe("Reading example.com in Cloud after Desktop fallback")
})

test("a settled call, paused run, or different conversation cannot leave a reading indicator", () => {
  expect(visiblePageReads(snapshot, state)).toHaveLength(1)
  expect(visiblePageReads(snapshot, { ...state, conversationId: createEntityId() })).toEqual([])
  expect(
    visiblePageReads({ ...snapshot, runs: snapshot.runs.map((run) => ({ ...run, status: "paused" })) }, state),
  ).toEqual([])
  const id = createEntityId<ConversationSnapshot["messages"][number]["message"]["id"]>()
  const settled: ConversationSnapshot = {
    ...snapshot,
    messages: [
      {
        message: { id, runId, branchId, sequence: 2, role: "tool", status: "complete", createdAt: time },
        parts: [
          {
            id: createEntityId(),
            messageId: id,
            sequence: 0,
            createdAt: time,
            content: { type: "tool-result", name: "webfetch", toolCallId: "page", result: { execution: "desktop" } },
          },
        ],
      },
    ],
  }
  expect(visiblePageReads(settled, state)).toEqual([])
  expect(
    visiblePageReads(settled, { ...state, activities: [{ ...state.activities[0], toolCallId: "another-page" }] }),
  ).toHaveLength(1)
})

test("duplicate revisions are ignored and an authoritative reconnect may replace a newer old-server state", () => {
  expect(mergePageReads(state, { ...state, revision: 1, activities: [] })).toBe(state)
  expect(mergePageReads(state, state)).toBe(state)
  const ended = { ...state, revision: 3, activities: [] }
  expect(mergePageReads(state, ended)).toBe(ended)
  const replacement = parsePageReadActivitySnapshot(JSON.stringify({ ...state, revision: 0, activities: [] }))
  expect(visiblePageReads(snapshot, replacement)).toEqual([])
  expect(() =>
    parsePageReadActivitySnapshot(
      JSON.stringify({ ...state, activities: [{ ...state.activities[0], state: "invalid" }] }),
    ),
  ).toThrow("Invalid page reading")
  expect(() =>
    parsePageReadActivitySnapshot(JSON.stringify({ ...state, activities: Array(129).fill(state.activities[0]) })),
  ).toThrow("Invalid page reading")
})
