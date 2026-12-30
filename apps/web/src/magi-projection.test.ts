import { expect, test } from "vitest"
import {
  canStartMagiReview,
  createEntityId,
  magiReplacements,
  projectMagiMessages,
  runAttachmentIds,
  type AttachmentID,
  type ConversationSnapshot,
  type MessageID,
  type MessageRecord,
  type MessageWithParts,
  type PartID,
  type RunID,
  type RunRecord,
} from "@magi/chat/contracts"
import { assistantMarkdownForClipboard, groupTranscript, projectTranscript } from "@magi/client/conversation-state"
import { conversationUsage } from "./conversation-usage"

const fixture = () => {
  const conversationId = createEntityId<ConversationSnapshot["conversation"]["id"]>()
  const branchId = createEntityId<RunRecord["branchId"]>()
  const promptId = createEntityId<MessageID>()
  const laterPromptId = createEntityId<MessageID>()
  const sourceId = createEntityId<RunID>()
  const laterId = createEntityId<RunID>()
  const magiId = createEntityId<RunID>()
  const originalId = createEntityId<MessageID>()
  const improvedId = createEntityId<MessageID>()
  const laterAnswerId = createEntityId<MessageID>()
  const now = "2026-11-02T00:00:00.000Z"
  const model = { provider: "openai" as const, model: "fixture" }
  const member = { model }
  const message = (
    id: MessageID,
    role: MessageRecord["role"],
    sequence: number,
    text: string,
    runId?: RunID,
  ): MessageWithParts => ({
    message: { id, branchId, role, sequence, status: "complete", createdAt: now, ...(runId ? { runId } : {}) },
    parts: [{ id: createEntityId(), messageId: id, sequence: 0, createdAt: now, content: { type: "text", text } }],
  })
  const base = {
    branchId,
    model,
    status: "completed" as const,
    attempt: 1,
    pauseRequested: false,
    checkpointRevision: 0,
    executionGeneration: 0,
    createdAt: now,
  }
  const snapshot: ConversationSnapshot = {
    conversation: { id: conversationId, title: "Review", syncMode: "local", createdAt: now, updatedAt: now },
    branches: [{ id: branchId, conversationId, kind: "conversation", createdAt: now }],
    messages: [
      message(promptId, "user", 0, "Original question"),
      message(originalId, "assistant", 1, "Unreviewed answer", sourceId),
      message(laterPromptId, "user", 2, "Later question"),
      message(laterAnswerId, "assistant", 3, "Later answer", laterId),
      message(improvedId, "assistant", 4, "Refined answer", magiId),
    ],
    runs: [
      { ...base, id: sourceId, promptMessageId: promptId, assistantMessageId: originalId },
      { ...base, id: laterId, promptMessageId: laterPromptId, assistantMessageId: laterAnswerId },
      {
        ...base,
        id: magiId,
        attempt: 2,
        retryOfRunId: sourceId,
        promptMessageId: promptId,
        assistantMessageId: improvedId,
        checkpoint: {
          phase: "before-continuation",
          modelSteps: 0,
          toolCallCount: 0,
          synthesisRequested: false,
          inactivityRetryUsed: false,
          afterSequence: 3,
          partialMessageIds: [],
          magi: {
            sourceRunId: sourceId,
            settings: { melchior: member, balthasar: member, casper: member },
            reviews: [],
            prompts: {
              melchior: "Fixture",
              balthasar: "Fixture",
              casper: "Fixture",
              synthesis: "Fixture",
              input: "Fixture",
            },
            decision: {
              answer: "Refined answer",
              summary: "Corrected an unsupported assumption.",
              minorityReports: [],
            },
          },
        },
      },
    ],
  }
  return {
    snapshot,
    promptId,
    laterPromptId,
    originalId,
    improvedId,
    laterAnswerId,
    sourceId,
    laterId,
    magiId,
    branchId,
  }
}

test("a changed answer is a separate reply in saved order without copying review commentary", () => {
  const f = fixture()
  const snapshot = {
    ...f.snapshot,
    messages: f.snapshot.messages.map((entry) =>
      entry.message.id === f.improvedId
        ? {
            ...entry,
            parts: [
              ...entry.parts,
              {
                ...entry.parts[0]!,
                id: createEntityId<PartID>(),
                sequence: 1,
                content: { type: "text" as const, text: "Vote counts and opinions" },
              },
            ],
          }
        : entry,
    ),
  }
  const transcript = projectTranscript(snapshot, {}, undefined)
  expect(transcript.map(({ message }) => message.id)).toEqual([
    f.promptId,
    f.originalId,
    f.laterPromptId,
    f.laterAnswerId,
    f.improvedId,
  ])
  expect(transcript.at(-1)).toMatchObject({ magiRevision: f.magiId, message: { sequence: 4 } })
  expect(transcript[1]).toMatchObject({ magiReview: f.magiId })
  expect(assistantMarkdownForClipboard(groupTranscript(transcript).at(-1)!.items)).toBe("Refined answer")
  expect(projectMagiMessages(snapshot).map(({ message }) => message.id)).toEqual([
    f.promptId,
    f.improvedId,
    f.laterPromptId,
    f.laterAnswerId,
  ])
})

test("an unchanged answer is not repeated in the transcript", () => {
  const f = fixture()
  const transcript = projectTranscript(
    {
      ...f.snapshot,
      runs: f.snapshot.runs.map((run) =>
        run.id === f.magiId
          ? {
              ...run,
              checkpoint: {
                ...run.checkpoint!,
                magi: {
                  ...run.checkpoint!.magi!,
                  decision: { ...run.checkpoint!.magi!.decision!, answer: "Unreviewed answer" },
                },
              },
            }
          : run,
      ),
    },
    {},
    undefined,
  )
  expect(transcript.map(({ message }) => message.id)).toEqual([
    f.promptId,
    f.originalId,
    f.laterPromptId,
    f.laterAnswerId,
  ])
  expect(transcript.some(({ magiRevision }) => magiRevision)).toBe(false)
  expect(transcript[1]).toMatchObject({ magiReview: f.magiId })
})

test("native-compatible projection and attachment ordering do not require ES2023 array methods", () => {
  const f = fixture()
  const [first, second, third] = Array.from({ length: 3 }, () => createEntityId<AttachmentID>())
  const snapshot: ConversationSnapshot = {
    ...f.snapshot,
    messages: f.snapshot.messages.map((entry) =>
      entry.message.role !== "user"
        ? entry
        : {
            ...entry,
            parts: [
              ...entry.parts,
              ...(entry.message.id === f.promptId ? [first, second] : [first, third]).map((attachmentId, index) => ({
                id: createEntityId<PartID>(),
                messageId: entry.message.id,
                sequence: index + entry.parts.length,
                createdAt: entry.message.createdAt,
                content: { type: "attachment" as const, attachmentId, name: "fixture.txt", mediaType: "text/plain" },
              })),
            ],
          },
    ),
  }
  const before = structuredClone(snapshot)
  const sorted = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted")!
  const reversed = Object.getOwnPropertyDescriptor(Array.prototype, "toReversed")!
  const result = (() => {
    try {
      Object.defineProperty(Array.prototype, "toSorted", { ...sorted, value: undefined })
      Object.defineProperty(Array.prototype, "toReversed", { ...reversed, value: undefined })
      return {
        transcript: projectTranscript(snapshot, {}, undefined),
        attachments: runAttachmentIds(snapshot, snapshot.runs[1]!),
      }
    } finally {
      Object.defineProperty(Array.prototype, "toSorted", sorted)
      Object.defineProperty(Array.prototype, "toReversed", reversed)
    }
  })()
  expect(result.transcript.map(({ message }) => message.id)).toEqual([
    f.promptId,
    f.originalId,
    f.laterPromptId,
    f.laterAnswerId,
    f.improvedId,
  ])
  expect(result.transcript[1]?.message.sequence).toBe(1)
  expect(result.attachments).toEqual([third, first, second])
  expect(snapshot).toEqual(before)
})

test("completed reviews and synthesized answers are not summon targets, while another answer remains eligible", () => {
  const f = fixture()
  expect(canStartMagiReview(f.snapshot, f.sourceId)).toBe(false)
  expect(canStartMagiReview(f.snapshot, f.magiId)).toBe(false)
  expect(canStartMagiReview(f.snapshot, f.laterId)).toBe(true)
})

test("Undo and Redo restore the original or the same reviewed answer without starting another council", () => {
  const f = fixture()
  const staged: ConversationSnapshot = {
    ...f.snapshot,
    revertBoundaries: [{ branchId: f.branchId, messageId: f.laterPromptId, sequence: 2, mode: "staged" }],
  }
  expect(magiReplacements(staged)).toEqual([])
  expect(projectTranscript(staged, {}, undefined).map(({ message }) => message.id)).toEqual([f.promptId, f.originalId])
  expect(projectTranscript(staged, {}, undefined)[1]?.magiReview).toBeUndefined()
  expect(canStartMagiReview(staged, f.sourceId)).toBe(false)
  expect(projectTranscript({ ...staged, revertBoundaries: [] }, {}, undefined).at(-1)?.message.id).toBe(f.improvedId)
})

test("reviewing an earlier answer does not replace the latest logical response's usage measurement", () => {
  const f = fixture()
  const snapshot: ConversationSnapshot = {
    ...f.snapshot,
    messages: f.snapshot.messages.map((entry) => ({
      ...entry,
      message: {
        ...entry.message,
        ...(entry.message.id === f.originalId || entry.message.id === f.improvedId
          ? { usage: { totalTokens: 10 } }
          : entry.message.id === f.laterAnswerId
            ? { usage: { totalTokens: 20 } }
            : {}),
      },
    })),
  }
  expect(conversationUsage(snapshot, undefined, []).contextTokens).toBe(20)
})
