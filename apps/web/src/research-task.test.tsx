import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import {
  createEntityId,
  type BranchID,
  type ConversationID,
  type ConversationSnapshot,
  type MessageID,
  type MessageWithParts,
  type PartContent,
  type PartID,
  type RunID,
  type RunRecord,
} from "@magi/chat/contracts"
import { projectTranscript, replaceProgress } from "@magi/client/conversation-state"
import { researchTaskCardFromParts, researchTaskDetails, type ResearchTaskCard } from "./research-view"
import { ResearchAgentTranscript, ResearchTaskProgress } from "./app"
import { LanguageProvider } from "@magi/i18n/react"

const time = "2026-09-15T10:00:00.000Z"
const later = "2026-09-15T10:01:00.000Z"
const model = { provider: "openai", model: "gpt-5" } as const
const message = (
  branchId: BranchID,
  sequence: number,
  role: MessageWithParts["message"]["role"],
  contents: PartContent[],
  createdAt = time,
): MessageWithParts => {
  const id = createEntityId<MessageID>()
  return {
    message: { id, branchId, sequence, role, status: "complete", createdAt },
    parts: contents.map((content, sequence) => ({
      id: createEntityId<PartID>(),
      messageId: id,
      sequence,
      content,
      createdAt,
    })),
  }
}
const call = (name = "task"): PartContent => ({
  type: "tool-call",
  toolCallId: "reused",
  name,
  input: { description: "Investigate", query: "Evidence" },
})
const result = (answer: string): PartContent => ({
  type: "tool-result",
  toolCallId: "reused",
  name: "task",
  result: { status: "completed", answer },
})
const fixture = () => {
  const conversationId = createEntityId<ConversationID>()
  const parentBranch = createEntityId<BranchID>()
  const childBranch = createEntityId<BranchID>()
  const prompt = message(parentBranch, 0, "user", [{ type: "text", text: "Question" }])
  const checkpoint = message(parentBranch, 1, "assistant", [call()])
  const childPrompt = message(childBranch, 0, "user", [{ type: "text", text: "Child question" }])
  const parentRun: RunRecord = {
    id: createEntityId<RunID>(),
    branchId: parentBranch,
    promptMessageId: prompt.message.id,
    model,
    attempt: 1,
    status: "running",
    pauseRequested: false,
    checkpointRevision: 0,
    executionGeneration: 0,
    createdAt: time,
    startedAt: time,
  }
  const childRun: RunRecord = {
    ...parentRun,
    id: createEntityId<RunID>(),
    branchId: childBranch,
    promptMessageId: childPrompt.message.id,
  }
  const snapshot: ConversationSnapshot = {
    conversation: { id: conversationId, title: "Research", syncMode: "local", createdAt: time, updatedAt: time },
    branches: [
      { id: parentBranch, conversationId, createdAt: time },
      {
        id: childBranch,
        conversationId,
        kind: "research",
        parentBranchId: parentBranch,
        parentRunId: parentRun.id,
        parentToolCallId: "reused",
        createdAt: time,
      },
    ],
    runs: [parentRun, childRun],
    messages: [prompt, checkpoint, childPrompt],
  }
  const card: ResearchTaskCard = { toolCallId: "reused", description: "Investigate", status: "running", sourceUrls: [] }
  return { snapshot, parentBranch, childBranch, prompt, checkpoint, childPrompt, parentRun, childRun, card }
}

describe("research task projection", () => {
  test.each([undefined, "Response stopped."])(
    "localizes generated status but preserves upstream error text: %s",
    (errorMessage) => {
      const { snapshot, childRun, childBranch } = fixture()
      const state: ConversationSnapshot = {
        ...snapshot,
        runs: snapshot.runs.map((run) =>
          run.id === childRun.id ? { ...run, status: "cancelled", errorMessage } : run,
        ),
      }
      const before = structuredClone(state)
      const html = renderToStaticMarkup(
        <LanguageProvider preference="ko" languages={["en-US"]} onChange={() => undefined}>
          <ResearchAgentTranscript branchId={childBranch} snapshot={state} />
        </LanguageProvider>,
      )
      expect(html).toContain(errorMessage ?? "응답이 중지되었습니다.")
      if (errorMessage) expect(html).not.toContain("응답이 중지되었습니다.")
      expect(state).toEqual(before)
    },
  )

  test("does not guess checkpoint ownership when retry execution timestamps overlap", () => {
    const { snapshot, parentRun } = fixture()
    const state = {
      ...snapshot,
      runs: [
        { ...parentRun, status: "failed" as const, completedAt: time },
        { ...parentRun, id: createEntityId<RunID>(), attempt: 2 },
      ],
    }
    const card = projectTranscript(state, {}, undefined).find((item) => researchTaskCardFromParts(item.parts))
    expect(card?.sourceRunId).toBeUndefined()
  })

  test("keeps a task card's identity stable while settlement arrives", () => {
    const { snapshot, parentBranch } = fixture()
    const pending = projectTranscript(snapshot, {}, undefined).find((item) => researchTaskCardFromParts(item.parts))
    const settled = projectTranscript(
      {
        ...snapshot,
        messages: [...snapshot.messages, message(parentBranch, 2, "tool", [result("Done")])],
      },
      {},
      undefined,
    ).filter((item) => researchTaskCardFromParts(item.parts))
    expect(settled).toHaveLength(1)
    expect(settled[0].message.id).toBe(pending?.message.id)
    expect(researchTaskCardFromParts(settled[0].parts)?.answer).toBe("Done")
  })

  test("shows child terminal errors and excludes hidden and staged child messages", () => {
    const { snapshot, parentRun, childRun, childBranch, card } = fixture()
    const hidden = message(childBranch, 1, "assistant", [{ type: "text", text: "Hidden child text" }])
    const staged = message(childBranch, 2, "assistant", [{ type: "text", text: "Staged child text" }])
    const state: ConversationSnapshot = {
      ...snapshot,
      messages: [...snapshot.messages, { ...hidden, message: { ...hidden.message, hidden: true } }, staged],
      runs: [
        parentRun,
        { ...childRun, status: "failed", errorCode: "provider_failure", errorMessage: "Child provider failed" },
      ],
      revertBoundaries: [{ branchId: childBranch, messageId: staged.message.id, sequence: 2, mode: "staged" }],
    }
    const cardHtml = renderToStaticMarkup(
      <ResearchTaskProgress card={card} snapshot={state} parentRunId={parentRun.id} />,
    )
    expect(cardHtml).toContain('aria-label="Research agent failed"')
    expect(cardHtml).toContain(`/research/${childBranch}`)
    expect(cardHtml).not.toContain("Child provider failed")
    const transcriptHtml = renderToStaticMarkup(<ResearchAgentTranscript branchId={childBranch} snapshot={state} />)
    expect(transcriptHtml).toContain('aria-label="Research brief"')
    expect(transcriptHtml).not.toContain("<span>You</span>")
    expect(transcriptHtml).toContain("Child provider failed")
    expect(transcriptHtml).toContain('role="alert"')
    expect(transcriptHtml).not.toContain("Hidden child text")
    expect(transcriptHtml).not.toContain("Staged child text")
  })

  test("labels partial evidence separately from a failed task", () => {
    const { snapshot, parentRun, card } = fixture()
    const state = { ...snapshot, runs: [parentRun, { ...snapshot.runs[1], status: "failed" as const }] }
    const html = renderToStaticMarkup(
      <ResearchTaskProgress
        card={{ ...card, status: "failed", partial: true, answer: "Evidence", error: "Safe reason" }}
        snapshot={state}
        parentRunId={parentRun.id}
      />,
    )
    expect(html).toContain("Partial result")
    expect(html).toContain('aria-label="Research agent failed"')
    expect(html).not.toContain("Research failure: Safe reason")
  })

  test("pairs reused call IDs by checkpoint across prompts and reloads", () => {
    const { snapshot, parentBranch, parentRun } = fixture()
    const secondPrompt = message(parentBranch, 3, "user", [{ type: "text", text: "Again" }], later)
    const secondRun = {
      ...parentRun,
      id: createEntityId<RunID>(),
      promptMessageId: secondPrompt.message.id,
      createdAt: later,
      startedAt: later,
    }
    const state = {
      ...snapshot,
      runs: [...snapshot.runs, secondRun],
      messages: [
        ...snapshot.messages,
        message(parentBranch, 2, "tool", [result("First")]),
        secondPrompt,
        message(parentBranch, 4, "assistant", [call()], later),
        message(parentBranch, 5, "tool", [result("Second")], later),
      ],
    }
    for (const reloaded of [state, JSON.parse(JSON.stringify(state)) as ConversationSnapshot]) {
      const cards = projectTranscript(reloaded, {}, undefined).filter((item) => researchTaskCardFromParts(item.parts))
      expect(cards.map((item) => researchTaskCardFromParts(item.parts)?.answer)).toEqual(["First", "Second"])
      expect(cards.map((item) => item.sourceRunId)).toEqual([parentRun.id, secondRun.id])
      expect(cards.every((item) => item.parts.length === 2)).toBe(true)
    }
  })

  test("keeps retry ownership and child result IDs separate from parent checkpoints", () => {
    const { snapshot, parentBranch, childBranch, parentRun } = fixture()
    const retry = { ...parentRun, id: createEntityId<RunID>(), attempt: 2, createdAt: later, startedAt: later }
    const state = {
      ...snapshot,
      runs: [{ ...parentRun, status: "failed" as const, completedAt: time }, snapshot.runs[1], retry],
      messages: [
        ...snapshot.messages,
        message(parentBranch, 2, "tool", [result("First")]),
        message(parentBranch, 3, "assistant", [call()], later),
        message(parentBranch, 4, "tool", [result("Retry")], later),
        message(childBranch, 1, "assistant", [call()]),
        message(childBranch, 2, "tool", [result("Child")]),
      ],
    }
    const cards = projectTranscript(state, {}, undefined).filter((item) => researchTaskCardFromParts(item.parts))
    expect(cards.map((item) => researchTaskCardFromParts(item.parts)?.answer)).toEqual(["First", "Retry"])
    expect(cards.map((item) => item.sourceRunId)).toEqual([parentRun.id, retry.id])
    const child = projectTranscript(state, {}, undefined, childBranch).find((item) =>
      researchTaskCardFromParts(item.parts),
    )
    expect(researchTaskCardFromParts(child!.parts)?.answer).toBe("Child")
  })

  test("prefers explicit branch IDs and otherwise requires the owning parent run", () => {
    const { snapshot, childBranch, parentRun, card } = fixture()
    const otherBranch = {
      ...snapshot.branches[1],
      id: createEntityId<BranchID>(),
      parentRunId: createEntityId<RunID>(),
    }
    const state = {
      ...snapshot,
      branches: [otherBranch, ...snapshot.branches],
      messages: [...snapshot.messages, message(otherBranch.id, 0, "user", [{ type: "text", text: "Other child" }])],
    }
    expect(researchTaskDetails(card, state, undefined, {}).transcript).toEqual([])
    expect(researchTaskDetails(card, state, parentRun.id, {}).transcript[0].message.branchId).toBe(childBranch)
    expect(
      researchTaskDetails({ ...card, branchId: otherBranch.id }, state, parentRun.id, {}).transcript[0].message
        .branchId,
    ).toBe(otherBranch.id)
  })

  test.each(["failed", "cancelled", "interrupted"] as const)(
    "uses terminal parent status without a child/result: %s",
    (status) => {
      const { snapshot, parentRun, card } = fixture()
      const state = {
        ...snapshot,
        branches: [snapshot.branches[0]],
        runs: [{ ...parentRun, status, errorMessage: "Stopped before admission" }],
      }
      expect(researchTaskDetails(card, state, parentRun.id, {})).toMatchObject({
        status,
        error: "Stopped before admission",
      })
      const html = renderToStaticMarkup(
        <ResearchTaskProgress card={card} snapshot={state} parentRunId={parentRun.id} />,
      )
      expect(html).toContain(`Research agent ${status}`)
      expect(html).toContain('role="alert"')
      expect(html).not.toContain("href=")
    },
  )

  test("keeps child live text out of the parent card and renders it on the agent route", () => {
    const { snapshot, parentRun, childRun, childBranch, card } = fixture()
    const turnMessageId = createEntityId<MessageID>()
    const progress = replaceProgress([
      {
        conversationId: snapshot.conversation.id,
        runId: childRun.id,
        turnMessageId,
        afterSequence: 0,
        sequence: 2,
        parts: [
          { id: "reason", type: "reasoning", text: "Checking evidence" },
          { id: "answer", type: "text", text: "Child answer" },
        ],
      },
    ])
    const main = projectTranscript(snapshot, progress, undefined)
    expect(main.every((item) => item.message.branchId !== childBranch)).toBe(true)
    const detail = researchTaskDetails(card, snapshot, parentRun.id, progress)
    expect(detail.transcript.at(-1)).toMatchObject({
      streaming: true,
      parts: [{ content: { text: "Checking evidence" } }, { content: { text: "Child answer" } }],
    })
    const html = renderToStaticMarkup(
      <ResearchTaskProgress card={card} snapshot={snapshot} parentRunId={parentRun.id} progress={progress} />,
    )
    expect(html).toContain("Research agent")
    expect(html).toContain(">Working</span>")
    expect(html).toContain(`/research/${childBranch}`)
    expect(html).not.toContain("Checking evidence")
    expect(html).not.toContain("Child answer")
    const agentHtml = renderToStaticMarkup(
      <ResearchAgentTranscript branchId={childBranch} snapshot={snapshot} progress={progress} />,
    )
    expect(agentHtml).toContain("Checking evidence")
    expect(agentHtml).toContain("Child answer")
    expect(agentHtml).toContain('data-streaming="true"')
    const final = message(childBranch, 1, "assistant", [{ type: "text", text: "Child answer" }])
    const completed = {
      ...snapshot,
      runs: [parentRun, { ...childRun, status: "completed" as const, assistantMessageId: final.message.id }],
      messages: [...snapshot.messages, final],
    }
    for (const remainingProgress of [progress, {}]) {
      const finalHtml = renderToStaticMarkup(
        <ResearchAgentTranscript branchId={childBranch} snapshot={completed} progress={remainingProgress} />,
      )
      expect(finalHtml.match(/Child answer/g)).toHaveLength(1)
      expect(finalHtml).not.toContain("Checking evidence")
    }
  })

  test("renders actual child sources, errors and safe links without duplicate tool cards", () => {
    const { snapshot, childBranch } = fixture()
    const taskResult: PartContent = {
      type: "tool-result",
      name: "task",
      toolCallId: "reused",
      result: {
        status: "failed",
        sourceUrls: ["https://example.com/", "http://[::ffff:127.0.0.1]/", "javascript:alert(1)"],
        readSourceUrls: ["https://example.com/"],
        discoveredSourceUrls: ["https://example.org/found"],
        evidence: [{ url: "https://example.net/evidence", excerpt: "Recovered direct evidence" }],
      },
    }
    const state = {
      ...snapshot,
      messages: [
        ...snapshot.messages,
        message(snapshot.branches[0].id, 2, "tool", [taskResult]),
        message(childBranch, 1, "assistant", [{ type: "reasoning", text: "Look for evidence" }, call("search_web")]),
        message(childBranch, 2, "tool", [
          {
            type: "tool-result",
            name: "search_web",
            toolCallId: "reused",
            result: {
              results: [{ title: "Evidence source", url: "https://example.com/", snippet: "Useful evidence" }],
            },
          },
        ]),
        message(childBranch, 3, "assistant", [
          { type: "tool-call", name: "webfetch", toolCallId: "page", input: { url: "https://example.com/" } },
        ]),
        message(childBranch, 4, "tool", [
          {
            type: "tool-result",
            name: "webfetch",
            toolCallId: "page",
            result: { type: "error", value: "Page request failed" },
          },
        ]),
      ],
    }
    const html = renderToStaticMarkup(<ResearchAgentTranscript branchId={childBranch} snapshot={state} />)
    expect(html.match(/aria-label="Web research activity"/g)).toHaveLength(1)
    expect(html.match(/aria-label="Web search"/g)).toHaveLength(1)
    expect(html.match(/aria-label="Page read"/g)).toHaveLength(1)
    expect(html).toContain("Research trail")
    expect(html).toContain("1 result")
    expect(html).toContain("failed")
    expect(html).toContain("Evidence source")
    expect(html).toContain("Useful evidence")
    expect(html).toContain("1 search · 1 failed")
    expect(html).toContain("Research error: Page request failed")
    expect(html).toContain('role="alert"')
    expect(html).toContain('href="https://example.com/"')
    expect(html).toContain('aria-label="Sources read"')
    expect(html).toContain('aria-label="Sources found"')
    expect(html).toContain('aria-label="Recovered evidence"')
    expect(html).toContain("Recovered direct evidence")
    expect(html).toContain('href="https://example.org/found"')
    expect(html).not.toContain('href="http://[')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('href="undefined"')
    expect(html).toContain("(source URL unavailable)</span>")
  })
})
