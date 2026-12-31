import {
  createEntityId,
  type AdmitPromptRequest,
  type AttachmentID,
  type BranchID,
  type ConversationID,
  type ConversationSnapshot,
  type MessageID,
  type PartID,
  type RunID,
} from "@magi/chat/contracts"
import { describe, expect, test } from "vitest"
import {
  assistantMarkdownForClipboard,
  contextNotice,
  groupTranscript,
  isCurrentConversationSnapshot,
  latestPausedMainRun,
  latestSuggestions,
  chooseAnswer,
  emptyAnswer,
  questionAnswers,
  questionStep,
  toggleCustom,
  writeAnswer,
  removeConversation,
  mergeProgress,
  mergeHistory,
  prependHistory,
  optimisticPrompt,
  projectTranscript,
  replaceProgress,
  replaceConversation,
  type TranscriptMessage,
} from "./conversation-state"

describe("conversation view state", () => {
  test("only validated conversation hits produce links in the shared transcript", () => {
    const input = prompt()
    const user = optimisticPrompt(input, 0)
    const hit = {
      conversationId: createEntityId<ConversationID>(),
      title: "Weekend",
      updatedAt: user.message.createdAt,
      excerpt: "Seoul",
    }
    const project = (matches: (typeof hit)[]) => {
      const call = { toolCallId: "lookup", name: "search_conversations" }
      const state: ConversationSnapshot = {
        ...snapshot(input),
        messages: [
          user,
          {
            message: { ...user.message, id: createEntityId(), role: "assistant", sequence: 1 },
            parts: [
              {
                ...user.parts[0]!,
                id: createEntityId(),
                content: { type: "tool-call", ...call, input: { query: "Seoul" } },
              },
            ],
          },
          {
            message: { ...user.message, id: createEntityId(), role: "tool", sequence: 2 },
            parts: [
              {
                ...user.parts[0]!,
                id: createEntityId(),
                content: { type: "tool-result", ...call, result: { matches } },
              },
            ],
          },
        ],
      }
      return projectTranscript(state, {}, undefined).at(-1)?.conversationSearch
    }
    expect(project([hit])).toEqual({ label: "Past conversations", query: "Seoul", matches: [hit] })
    expect(project([])?.label).toBe("No matches.")
    expect(project([{ ...hit, conversationId: "https://invalid.example" as ConversationID }])?.matches).toEqual([])
    expect(project([hit, hit])?.matches).toEqual([])
    expect(project([{ ...hit, updatedAt: "bad" }])?.matches).toEqual([])
  })
  test("a custom answer replaces a single choice and supplements a multi-select; delegation is explicit", () => {
    const single = { text: "Where?", options: ["Seoul", "Busan"], multiple: false, recommended: 1 }
    const multi = { ...single, multiple: true }
    const first = chooseAnswer(single, emptyAnswer(), "Busan")
    expect(questionAnswers([first, emptyAnswer()])).toBeUndefined()
    expect(questionAnswers([writeAnswer(single, first, " Tokyo "), writeAnswer(multi, first, "Seoul")])).toEqual([
      ["Tokyo"],
      ["Busan", "Seoul"],
    ])
    expect(questionAnswers([chooseAnswer(multi, first, "Busan")])).toBeUndefined()
    expect(questionAnswers([chooseAnswer(multi, first, null)])).toEqual([null])
  })

  test("question navigation returns to skipped answers and only submits active choices", () => {
    const single = { text: "Where?", options: ["Seoul", "Busan"], multiple: false, recommended: 1 }
    const multi = { ...single, multiple: true }
    const questions = [single, multi]
    const custom = writeAnswer(multi, chooseAnswer(multi, emptyAnswer(), "Busan"), "Tokyo")
    const last = questionStep(questions, [emptyAnswer(), custom], 1)
    expect(last).toMatchObject({ next: 0, submit: false, progress: [false, true] })
    const first = questionStep(questions, last.edit(toggleCustom(multi, custom)), 0)
    expect(first.options[0]).toEqual({ label: "Seoul", description: "" })
    const complete = questionStep(questions, first.edit(chooseAnswer(single, first.draft, null)), 1)
    expect(complete).toMatchObject({ submit: true, answers: [null, ["Busan"]] })
    expect(questionAnswers(complete.edit(toggleCustom(multi, complete.draft)))).toEqual([null, ["Busan", "Tokyo"]])
  })

  test("only the latest completed answer offers prompts and commands cannot be suggested", () => {
    const user = optimisticPrompt(prompt(), 0)
    const assistant = (suggestions: string[]): TranscriptMessage => ({
      message: { ...user.message, role: "assistant", status: "complete" },
      parts: [{ ...user.parts[0]!, content: { type: "text", text: "Done", suggestions } }],
    })
    const reply = assistant(["Find hotels"])
    expect(latestSuggestions([user, reply])).toEqual(["Find hotels"])
    expect(latestSuggestions([user, reply, user])).toEqual([])
    expect(latestSuggestions([assistant([" /undo"])])).toEqual([])
    expect(assistantMarkdownForClipboard([reply])).toBe("Done")
  })
  test("paging during a live update preserves the latest turn and rejects stale or disconnected pages", () => {
    const input = prompt()
    const state = snapshot(input)
    const [first, second, third, fourth] = [0, 1, 2, 3].map((sequence) =>
      optimisticPrompt({ ...input, messageId: createEntityId() }, sequence),
    )
    const recent = { ...state, history: { before: 2, previous: second!.message.id, reverted: 0 }, messages: [third!] }
    const older = { ...state, history: { reverted: 0 }, messages: [first!, second!] }
    const latest = { ...state, history: { before: 3, previous: third!.message.id, reverted: 0 }, messages: [fourth!] }
    const merged = prependHistory(mergeHistory(recent, latest), older, 2)!
    expect(merged.messages).toEqual([first, second, third, fourth])
    expect(merged.history?.before).toBeUndefined()
    expect(prependHistory(merged, older, 2)).toBe(merged)
    expect(mergeHistory(older, latest)).toBe(latest)
    expect(mergeHistory(merged, latest).messages).toEqual(merged.messages)
  })
  test.each(["pending", "running", "paused"] as const)(
    "Magi %s uses its council card without an ordinary retry placeholder",
    (status) => {
      const input = prompt()
      const user = optimisticPrompt(input, 0)
      const original = {
        ...user,
        message: { ...user.message, id: createEntityId<MessageID>(), role: "assistant" as const, sequence: 1 },
      }
      const member = { model: input.model }
      const state: ConversationSnapshot = {
        ...snapshot(input),
        messages: [user, original],
        runs: [
          {
            id: input.runId,
            branchId: input.branchId,
            promptMessageId: input.messageId,
            model: input.model,
            status,
            pauseRequested: false,
            checkpointRevision: 0,
            executionGeneration: 0,
            attempt: 2,
            createdAt: user.message.createdAt,
            checkpoint: {
              phase: "before-provider",
              modelSteps: 0,
              toolCallCount: 0,
              afterSequence: 0,
              partialMessageIds: [],
              synthesisRequested: false,
              inactivityRetryUsed: false,
              magi: {
                sourceRunId: createEntityId(),
                prompts: {
                  melchior: "Analyst",
                  balthasar: "Guardian",
                  casper: "Independent",
                  synthesis: "Synthesize",
                  input: "Review material",
                },
                settings: { melchior: member, balthasar: member, casper: member },
                reviews: [],
              },
            },
          },
        ],
      }
      expect(projectTranscript(state, {}, undefined).map(({ message }) => message.id)).toEqual([
        input.messageId,
        original.message.id,
      ])
    },
  )
  test("provider preparation survives snapshots without becoming model reasoning and clears on output", () => {
    const input = prompt()
    const event = {
      conversationId: input.conversationId,
      runId: input.runId,
      sequence: 1,
      type: "attachment-preparation" as const,
      partId: "preparation",
      text: "processing",
    }
    const progress = mergeProgress({}, event)
    expect(progress[input.runId]).toMatchObject({ preparation: "processing", parts: [] })
    const restored = replaceProgress(Object.values(progress))
    expect(restored[input.runId]?.preparation).toBe("processing")
    const output = mergeProgress(restored, {
      ...event,
      type: "text-delta",
      partId: "text",
      text: "Answer",
      sequence: 2,
    })
    expect(output[input.runId]?.preparation).toBeUndefined()
    expect(output[input.runId]?.parts).toEqual([{ id: "text", type: "text", text: "Answer" }])
    expect(mergeProgress(progress, { ...event, sequence: 0 })).toBe(progress)
  })
  test("keeps checkpoint reasoning, paired calls and repeated-ID continuation in causal order", () => {
    const input = prompt()
    const user = optimisticPrompt(input, 0)
    const turnMessageId = createEntityId<MessageID>()
    const message = {
      ...user.message,
      id: turnMessageId,
      role: "assistant" as const,
      sequence: 1,
      finishReason: "tool-calls",
    }
    const part = (content: import("@magi/chat/contracts").PartContent, sequence: number) => ({
      id: createEntityId<PartID>(),
      messageId: turnMessageId,
      content,
      sequence,
      createdAt: message.createdAt,
    })
    const checkpoint = {
      message,
      parts: [
        part({ type: "reasoning", text: "Think" }, 0),
        ...["read-1", "read-2"].map((toolCallId, index) =>
          part({ type: "tool-call", toolCallId, name: "read_page", input: { url: "https://example.com" } }, index + 1),
        ),
      ],
    }
    const state: ConversationSnapshot = {
      ...snapshot(input),
      messages: [
        user,
        checkpoint,
        ...["read-1", "read-2"].map((toolCallId, index) => ({
          message: { ...message, id: createEntityId<MessageID>(), role: "tool" as const, sequence: index + 2 },
          parts: [part({ type: "tool-result", toolCallId, name: "read_page", result: { content: "Source" } }, 0)],
        })),
      ],
      runs: [
        {
          id: input.runId,
          branchId: input.branchId,
          promptMessageId: input.messageId,
          model: input.model,
          attempt: 1,
          status: "running",
          pauseRequested: false,
          checkpointRevision: 0,
          executionGeneration: 0,
          createdAt: message.createdAt,
        },
      ],
    }
    const event = {
      conversationId: input.conversationId,
      runId: input.runId,
      turnMessageId,
      afterSequence: 0,
      sequence: 1,
      type: "reasoning-delta" as const,
      partId: "repeated",
      text: "Think",
    }
    const before = mergeProgress({}, event)
    expect(
      projectTranscript(state, before, undefined)
        .flatMap((item) => item.parts)
        .filter(({ content }) => content.type === "reasoning"),
    ).toHaveLength(1)
    const continuation = {
      ...event,
      turnMessageId: createEntityId<MessageID>(),
      afterSequence: 3,
      sequence: 2,
      type: "text-delta" as const,
      text: "Final",
    }
    const progress = mergeProgress(before, continuation)
    expect(mergeProgress(progress, continuation)).toBe(progress)
    const streaming = projectTranscript(state, replaceProgress(Object.values(progress)), undefined)
    const callEntries = (items: ReturnType<typeof projectTranscript>) =>
      items
        .filter((item) => item.parts.some(({ content }) => content.type === "tool-call"))
        .map((item) => item.message.id)
    expect(callEntries(projectTranscript({ ...state, messages: [user, checkpoint] }, before, undefined))).toEqual(
      callEntries(streaming),
    )
    expect(streaming.map((item) => item.parts.map(({ content }) => content.type))).toEqual([
      ["text"],
      ["reasoning"],
      ["tool-call", "tool-result"],
      ["tool-call", "tool-result"],
      ["text"],
    ])
    expect(streaming.at(-1)?.parts[0]?.content).toEqual({ type: "text", text: "Final" })
    const completed: ConversationSnapshot = {
      ...state,
      messages: [
        ...state.messages,
        {
          message: { ...message, id: continuation.turnMessageId, sequence: 4, finishReason: "stop" },
          parts: [part({ type: "text", text: "Final" }, 0)],
        },
      ],
      runs: state.runs.map((run) => ({ ...run, status: "completed", assistantMessageId: continuation.turnMessageId })),
    }
    const contents = (items: ReturnType<typeof projectTranscript>) =>
      items.map((item) => item.parts.map(({ content }) => content))
    expect(contents(projectTranscript(completed, progress, undefined))).toEqual(contents(streaming))
    expect(contents(projectTranscript(completed, {}, undefined))).toEqual(contents(streaming))
  })
  test("groups contiguous assistant activity only by explicit run ownership", () => {
    const input = prompt()
    const user = optimisticPrompt(input, 0)
    const assistant = (
      id: string,
      runId: RunID | undefined,
      sequence: number,
    ): ReturnType<typeof projectTranscript>[number] => ({
      message: {
        id,
        branchId: input.branchId,
        ...(runId ? { runId } : {}),
        sequence,
        role: "assistant",
        status: "complete",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      parts: [],
    })
    const otherRun = createEntityId<RunID>()
    const transcript = [
      user,
      assistant("reasoning", input.runId, 1),
      { ...assistant("tool", undefined, 1), sourceRunId: input.runId },
      assistant("answer", input.runId, 3),
      assistant("unknown", undefined, 4),
      assistant("retry", otherRun, 5),
    ]

    expect(groupTranscript(transcript).map((flow) => flow.items.map((item) => item.message.id))).toEqual([
      [input.messageId],
      ["reasoning", "tool", "answer"],
      ["unknown"],
      ["retry"],
    ])
  })
  test("copies only assistant text parts as raw Markdown", () => {
    const input = prompt()
    const createdAt = "2026-01-01T00:00:00.000Z"
    const assistantId = "assistant"
    const items: TranscriptMessage[] = [
      {
        message: {
          id: assistantId,
          branchId: input.branchId,
          sequence: 1,
          role: "assistant",
          status: "complete",
          createdAt,
        },
        parts: [
          {
            id: "reasoning",
            messageId: assistantId,
            sequence: 0,
            content: { type: "reasoning", text: "Private chain" },
            createdAt,
          },
          {
            id: "answer",
            messageId: assistantId,
            sequence: 1,
            content: { type: "text", text: "## Answer\n\n- first" },
            createdAt,
          },
          {
            id: "continued-answer",
            messageId: assistantId,
            sequence: 2,
            content: { type: "text", text: "**second**" },
            createdAt,
          },
        ],
      },
      {
        message: {
          id: "tool",
          branchId: input.branchId,
          sequence: 2,
          role: "tool",
          status: "complete",
          createdAt,
        },
        parts: [
          {
            id: "tool-text",
            messageId: "tool",
            sequence: 0,
            content: { type: "text", text: "Tool output" },
            createdAt,
          },
        ],
      },
    ]

    expect(assistantMarkdownForClipboard(items)).toBe("## Answer\n\n- first\n\n**second**")
  })
  test("never groups the same run across a user boundary", () => {
    const input = prompt()
    const first = optimisticPrompt(input, 0)
    const secondInput = { ...prompt(), conversationId: input.conversationId, branchId: input.branchId }
    const second = optimisticPrompt(secondInput, 2)
    const response = (id: string, sequence: number): ReturnType<typeof projectTranscript>[number] => ({
      message: {
        id,
        branchId: input.branchId,
        runId: input.runId,
        sequence,
        role: "assistant",
        status: "complete",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      parts: [],
    })

    const flows = groupTranscript([first, response("before", 1), second, response("after", 3)])
    expect(flows).toHaveLength(4)
    expect(new Set(flows.map(({ key }) => key)).size).toBe(4)
  })
  test("keeps a run flow key stable when transient output becomes durable", () => {
    const input = prompt()
    const response = (id: string): ReturnType<typeof projectTranscript>[number] => ({
      message: {
        id,
        branchId: input.branchId,
        runId: input.runId,
        sequence: 1,
        role: "assistant",
        status: "complete",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      parts: [],
    })

    expect(groupTranscript([response(`progress:${input.runId}`)])[0]?.key).toBe(
      groupTranscript([response("durable")])[0]?.key,
    )
  })
  test("applies authoritative list mutations by stable conversation ID", () => {
    const input = prompt()
    const conversation = snapshot(input).conversation
    const renamed = { ...conversation, title: "Renamed" }
    expect(replaceConversation([conversation], renamed)).toEqual([renamed])
    expect(removeConversation([renamed], conversation.id)).toEqual([])
  })
  test("explains omitted context and unknown limits without rendering opaque metadata", () => {
    expect(contextNotice({ providerMetadata: { contextSelection: { omittedMessages: 4, usedFallback: true } } })).toBe(
      "4 earlier messages were not sent in full to fit this model. Saved history is unchanged. Some model limits are unknown; provider defaults apply where limits are unavailable.",
    )
    expect(
      contextNotice({
        providerMetadata: { contextSelection: { omittedMessages: 4, compactedMessages: 2, compactedSources: 3 } },
      }),
    ).toBe(
      "4 earlier messages were not sent in full to fit this model. Saved history is unchanged. Extractive excerpts from 2 older messages (3 sources) may be included.",
    )
    expect(
      contextNotice({ providerMetadata: { contextSelection: { omittedMessages: 0, usedFallback: false } } }),
    ).toBeUndefined()
    expect(contextNotice({ providerMetadata: { native: { arbitrary: "opaque-state" } } })).toBeUndefined()
    expect(contextNotice({ providerMetadata: { contextSelection: "untrusted" } })).toBeUndefined()
  })
  test("reconciles an optimistic prompt by its stable message ID", () => {
    const input = prompt()
    const pending = optimisticPrompt(input, 0, "2026-01-01T00:00:00.000Z")
    const empty = snapshot(input)

    expect(projectTranscript(empty, {}, pending)).toMatchObject([
      { message: { id: input.messageId }, optimistic: true },
    ])
    const authoritative = {
      ...empty,
      messages: [{ message: pending.message, parts: pending.parts }],
    }
    expect(projectTranscript(authoritative, {}, pending)).toEqual(authoritative.messages)
  })

  test("projects text and multiple attachment parts optimistically", () => {
    const input = {
      ...prompt(),
      attachmentIds: [createEntityId<AttachmentID>(), createEntityId<AttachmentID>()],
    }
    const pending = optimisticPrompt(input, 0, "2026-01-01T00:00:00.000Z", [
      {
        content: {
          type: "attachment" as const,
          attachmentId: input.attachmentIds[0],
          name: "one.pdf",
          mediaType: "application/pdf",
        },
      },
      {
        content: {
          type: "attachment" as const,
          attachmentId: input.attachmentIds[1],
          name: "two.png",
          mediaType: "image/png",
        },
      },
    ])

    expect(pending.parts.map(({ content }) => content.type)).toEqual(["text", "attachment", "attachment"])
    expect(pending.parts.slice(1).map(({ content }) => content.type === "attachment" && content.attachmentId)).toEqual(
      input.attachmentIds,
    )
  })

  test("restores accumulated progress and ignores duplicate deltas", () => {
    const input = prompt()
    const initial = replaceProgress([
      {
        conversationId: input.conversationId,
        runId: input.runId,
        sequence: 1,
        parts: [{ id: "answer", type: "text", text: "Hel" }],
      },
    ])
    const duplicate = mergeProgress(initial, {
      conversationId: input.conversationId,
      runId: input.runId,
      sequence: 1,
      type: "text-delta",
      partId: "answer",
      text: "Hel",
    })
    const completed = mergeProgress(initial, {
      conversationId: input.conversationId,
      runId: input.runId,
      sequence: 2,
      type: "text-delta",
      partId: "answer",
      text: "lo",
    })

    expect(duplicate).toBe(initial)
    expect(completed[input.runId]?.parts).toEqual([{ id: "answer", type: "text", text: "Hello" }])
  })

  test("places a failed run after its prompt with an explicit retry source", () => {
    const input = prompt()
    const pending = optimisticPrompt(input, 0, "2026-01-01T00:00:00.000Z")
    const failed: ConversationSnapshot = {
      ...snapshot(input),
      messages: [{ message: pending.message, parts: pending.parts }],
      runs: [
        {
          id: input.runId,
          branchId: input.branchId,
          promptMessageId: input.messageId,
          model: input.model,
          attempt: 1,
          status: "failed",
          pauseRequested: false,
          checkpointRevision: 0,
          executionGeneration: 0,
          errorCode: "provider_failure",
          errorMessage: "Provider turn failed",
          createdAt: pending.message.createdAt,
          completedAt: pending.message.createdAt,
        },
      ],
    }

    expect(projectTranscript(failed, {}, undefined)[1]).toMatchObject({
      retryText: input.text,
      message: { role: "assistant", status: "failed" },
      parts: [{ content: { type: "error", code: "provider_failure", message: "Provider turn failed" } }],
    })
  })

  test("keeps durable partial output before a paused status and exposes continuation metadata", () => {
    const input = prompt()
    const pending = optimisticPrompt(input, 0, "2026-01-01T00:00:00.000Z")
    const partialMessageId = createEntityId<MessageID>()
    const partial = {
      message: {
        ...pending.message,
        id: partialMessageId,
        sequence: 1,
        role: "assistant" as const,
        status: "interrupted" as const,
      },
      parts: [
        {
          ...pending.parts[0]!,
          id: createEntityId<PartID>(),
          messageId: partialMessageId,
          content: { type: "text" as const, text: "Partial" },
        },
      ],
    }
    const paused: ConversationSnapshot = {
      ...snapshot(input),
      messages: [pending, partial],
      runs: [
        {
          id: input.runId,
          branchId: input.branchId,
          promptMessageId: input.messageId,
          model: input.model,
          attempt: 1,
          status: "paused",
          pauseRequested: false,
          pauseReason: "user_requested",
          resumeKind: "continue",
          checkpointRevision: 1,
          executionGeneration: 0,
          createdAt: pending.message.createdAt,
        },
      ],
    }
    const projected = projectTranscript(paused, {}, undefined)
    expect(projected.map(({ message }) => message.id)).toEqual([
      input.messageId,
      partial.message.id,
      `progress:${input.runId}`,
    ])
    expect(projected.at(-1)).toMatchObject({ paused: true, pauseReason: "user_requested", retryText: input.text })
  })

  test("shows only the latest attempt for a prompt", () => {
    const input = prompt()
    const pending = optimisticPrompt(input, 0, "2026-01-01T00:00:00.000Z")
    const base = {
      id: input.runId,
      branchId: input.branchId,
      promptMessageId: input.messageId,
      model: input.model,
      attempt: 1,
      status: "failed" as const,
      pauseRequested: false,
      checkpointRevision: 0,
      executionGeneration: 0,
      createdAt: pending.message.createdAt,
    }
    const next = {
      ...base,
      id: createEntityId<RunID>(),
      attempt: 2,
      status: "pending" as const,
      pauseRequested: false,
      checkpointRevision: 0,
      executionGeneration: 0,
      createdAt: "2026-01-02T00:00:00.000Z",
    }
    const projected = projectTranscript(
      { ...snapshot(input), messages: [{ message: pending.message, parts: pending.parts }], runs: [base, next] },
      {},
      undefined,
    )
    expect(projected.filter((item) => item.runId)).toHaveLength(1)
    expect(projected.at(-1)?.runId).toBe(next.id)

    const supersededPause: ConversationSnapshot = {
      ...snapshot(input),
      runs: [
        { ...base, status: "paused", pauseReason: "user_requested", resumeKind: "continue" },
        { ...next, status: "completed" },
      ],
    }
    expect(latestPausedMainRun(supersededPause)).toBeUndefined()
    const paused: ConversationSnapshot = {
      ...snapshot(input),
      messages: [{ message: pending.message, parts: pending.parts }],
      runs: [{ ...base, status: "paused", pauseReason: "provider_transport_failed", resumeKind: "retry-turn" }],
    }
    expect(latestPausedMainRun(paused)?.id).toBe(base.id)
    const newerPrompt = optimisticPrompt(
      { ...input, messageId: createEntityId<MessageID>(), partId: createEntityId<PartID>() },
      2,
      "2026-01-02T00:00:00.000Z",
    )
    expect(
      latestPausedMainRun({
        ...paused,
        messages: [...paused.messages, { message: newerPrompt.message, parts: newerPrompt.parts }],
        runs: [
          ...paused.runs,
          { ...next, promptMessageId: newerPrompt.message.id as MessageID, attempt: 1, status: "completed" },
        ],
      }),
    ).toBeUndefined()
    const undone: ConversationSnapshot = {
      ...paused,
      revertBoundaries: [{ branchId: input.branchId, messageId: input.messageId, sequence: 0, mode: "staged" }],
    }
    expect(latestPausedMainRun(undone)).toBeUndefined()
    expect(projectTranscript(undone, {}, undefined)).toEqual([])
    expect(
      latestPausedMainRun({
        ...paused,
        messages: [{ message: { ...pending.message, hidden: true }, parts: pending.parts }],
      }),
    ).toBeUndefined()
  })

  test("reconciles snapshot, progress, disconnect recovery, reconnect, and terminal replacement by durable IDs", () => {
    const input = prompt()
    const pending = optimisticPrompt(input, 0, "2026-01-01T00:00:00.000Z")
    const running: ConversationSnapshot = {
      ...snapshot(input),
      messages: [{ message: pending.message, parts: pending.parts }],
      runs: [
        {
          id: input.runId,
          branchId: input.branchId,
          promptMessageId: input.messageId,
          model: input.model,
          attempt: 1,
          status: "running",
          pauseRequested: false,
          checkpointRevision: 0,
          executionGeneration: 0,
          createdAt: pending.message.createdAt,
        },
      ],
    }
    const progress = mergeProgress(replaceProgress([]), {
      conversationId: input.conversationId,
      runId: input.runId,
      sequence: 1,
      type: "text-delta",
      partId: "answer",
      text: "Hello",
    })
    expect(projectTranscript(running, progress, pending)).toMatchObject([
      { message: { id: input.messageId } },
      { message: { id: `progress:${input.runId}` }, streaming: true, parts: [{ content: { text: "Hello" } }] },
    ])
    expect(projectTranscript(running, replaceProgress([{ ...progress[input.runId]! }]), undefined)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.objectContaining({ id: `progress:${input.runId}` }),
          streaming: true,
        }),
      ]),
    )

    const terminal: ConversationSnapshot = {
      ...running,
      runs: [{ ...running.runs[0]!, status: "completed", assistantMessageId: createEntityId<MessageID>() }],
      messages: [
        { message: pending.message, parts: pending.parts },
        {
          message: {
            ...pending.message,
            id: createEntityId<MessageID>(),
            sequence: 1,
            role: "assistant",
            status: "complete",
          },
          parts: [
            {
              ...pending.parts[0]!,
              id: createEntityId<PartID>(),
              messageId: createEntityId<MessageID>(),
              content: { type: "text", text: "Hello" },
            },
          ],
        },
      ],
    }
    expect(projectTranscript(terminal, {}, undefined).some(({ message }) => message.id.startsWith("progress:"))).toBe(
      false,
    )
  })

  test("keeps streamed message, part, and flow identity through authoritative completion", () => {
    const input = prompt()
    const user = optimisticPrompt(input, 0)
    const turnMessageId = createEntityId<MessageID>()
    const partId = createEntityId<PartID>()
    const running: ConversationSnapshot = {
      ...snapshot(input),
      messages: [user],
      runs: [
        {
          id: input.runId,
          branchId: input.branchId,
          promptMessageId: input.messageId,
          model: input.model,
          status: "running",
          attempt: 1,
          pauseRequested: false,
          checkpointRevision: 0,
          executionGeneration: 0,
          createdAt: user.message.createdAt,
        },
      ],
    }
    const progress = mergeProgress(
      {},
      {
        conversationId: input.conversationId,
        runId: input.runId,
        turnMessageId,
        partId,
        afterSequence: 0,
        sequence: 1,
        type: "text-delta",
        text: "Hello",
      },
    )
    const streamed = projectTranscript(running, progress, undefined)
    expect(streamed.at(-1)).toMatchObject({
      message: { id: turnMessageId },
      parts: [{ id: partId, messageId: turnMessageId }],
    })
    const completed: ConversationSnapshot = {
      ...running,
      runs: [{ ...running.runs[0]!, status: "completed", assistantMessageId: turnMessageId }],
      messages: [
        ...running.messages,
        {
          message: {
            ...user.message,
            id: turnMessageId,
            runId: input.runId,
            role: "assistant",
            sequence: 1,
          },
          parts: [{ ...user.parts[0]!, id: partId, messageId: turnMessageId }],
        },
      ],
    }
    const settled = projectTranscript(completed, {}, undefined)
    expect(settled.at(-1)?.message.id).toBe(streamed.at(-1)?.message.id)
    expect(settled.at(-1)?.parts).toEqual(streamed.at(-1)?.parts)
    expect(groupTranscript(settled).map(({ key }) => key)).toEqual(groupTranscript(streamed).map(({ key }) => key))
    expect(projectTranscript(completed, progress, undefined)).toEqual(settled)
  })

  test("does not let stale navigation or same-text prompts reconcile by position", () => {
    const first = prompt()
    const second = { ...prompt(), conversationId: first.conversationId, branchId: first.branchId, text: first.text }
    const firstOptimistic = optimisticPrompt(first, 0)
    const secondOptimistic = optimisticPrompt(second, 1)
    const projected = projectTranscript(snapshot(first), {}, secondOptimistic)
    expect(projected.map(({ message }) => message.id)).toEqual([second.messageId])
    expect(firstOptimistic.message.id).not.toBe(secondOptimistic.message.id)

    const otherConversation = {
      ...snapshot(first),
      conversation: { ...snapshot(first).conversation, id: createEntityId<ConversationID>() },
    }
    expect(isCurrentConversationSnapshot(first.conversationId, otherConversation)).toBe(false)
    expect(isCurrentConversationSnapshot(first.conversationId, snapshot(first))).toBe(true)
  })

  test("hides durable and staged reverted transcript messages", () => {
    const input = prompt()
    const first = optimisticPrompt(input, 0, "2026-01-01T00:00:00.000Z")
    const secondInput = { ...prompt(), conversationId: input.conversationId, branchId: input.branchId }
    const second = optimisticPrompt(secondInput, 2, "2026-01-02T00:00:00.000Z")
    const reverted: ConversationSnapshot = {
      ...snapshot(input),
      messages: [
        { message: first.message, parts: first.parts },
        { message: { ...second.message, hidden: true }, parts: second.parts },
      ],
      revertBoundaries: [{ branchId: input.branchId, messageId: first.message.id, sequence: 0, mode: "staged" }],
    }

    expect(projectTranscript(reverted, {}, undefined)).toEqual([])
  })
})

const prompt = (): AdmitPromptRequest => ({
  conversationId: createEntityId<ConversationID>(),
  branchId: createEntityId<BranchID>(),
  messageId: createEntityId<MessageID>(),
  partId: createEntityId<PartID>(),
  runId: createEntityId<RunID>(),
  idempotencyKey: createEntityId(),
  model: { provider: "openai", model: "gpt-5" },
  text: "Hello",
})

const snapshot = (input: AdmitPromptRequest): ConversationSnapshot => ({
  conversation: {
    id: input.conversationId,
    title: "New conversation",
    syncMode: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  branches: [{ id: input.branchId, conversationId: input.conversationId, createdAt: "2026-01-01T00:00:00.000Z" }],
  messages: [],
  runs: [],
})
