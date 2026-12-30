import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { gzipSync, gunzipSync } from "node:zlib"
import { ConversationRunner, type ConversationRunnerOptions, type ProviderTurn } from "@magi/chat"
import {
  createEntityId,
  magiPersonas,
  magiApprovalStrictnessLevels,
  type ConversationSnapshot,
  type MagiAnswerVersion,
  type MagiJudgment,
  type MagiVerdict,
} from "@magi/chat/contracts"
import { AuthenticationReason, LLMError, LLMResponse, Message, Usage, ToolCallPart } from "@magi/llm"
import { ArchiveError, SqliteConversationStore } from "@magi/storage"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { magiSettings, magiSource } from "../../storage/test/magi-behavior"
import { createApp } from "../src/app"
import { ProviderCatalog } from "../src/provider-catalog"

let directory: string
let path: string
let store: SqliteConversationStore
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "magi-council-"))
  path = join(directory, "magi.db")
  store = new SqliteConversationStore(path)
})
afterEach(() => {
  vi.restoreAllMocks()
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

interface Material {
  reviewRound?: "initial" | "final"
  answerVersion?: MagiAnswerVersion
  originalVersion?: MagiAnswerVersion
  judgments?: ReadonlyArray<{ persona: string; judgment: MagiJudgment }>
  userResponse?: string
  canAskUser?: boolean
  responses?: ReadonlyArray<{ concernId: string }>
  originalEvidence?: ReadonlyArray<unknown>
}
const material = (request: Parameters<ProviderTurn>[0]): Material => {
  const text = request.messages
    .findLast((entry) => entry.role === "user")!
    .content.flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
  return JSON.parse(text.slice(text.indexOf("\n{") + 1)) as Material
}
const response = (text: string) =>
  new LLMResponse({
    message: Message.assistant(text),
    events: [],
    finishReason: "stop",
    usage: new Usage({ inputTokens: 3, outputTokens: 2, totalTokens: 5 }),
  })
const judge = (
  data: Material,
  verdict: MagiVerdict,
  reason = verdict === "approve"
    ? "The answer is fit for the question and its stated assumptions."
    : "The core recommendation needs an evidence-based condition.",
  observations?: MagiJudgment["observations"],
) =>
  response(
    JSON.stringify({
      versionId: data.answerVersion!.id,
      verdict,
      reason,
      ...(observations ? { observations } : {}),
      concerns:
        verdict === "approve"
          ? []
          : [
              {
                problem: "No evidence of demand supports immediate commitment.",
                basis: "The supplied context does not establish demand or financial runway.",
                impact: "The recommendation may lead to an unjustified commitment.",
                requirement: "Validate demand or make the recommendation explicitly conditional.",
              },
            ],
    }),
  )
const revisedText = "Validate demand before leaving your job."
const revisionSummary = "Replaced the unconditional recommendation with a demand-validation step."
const revisionOutput = (data: Material) => ({
  sourceVersionId: data.originalVersion!.id,
  answer: revisedText,
  summary: revisionSummary,
  resolutions: data.judgments!.flatMap(({ judgment }) =>
    judgment.concerns.map((concern) => ({
      concernId: concern.id,
      status: "addressed",
      reason: "The answer now requires demand validation.",
    })),
  ),
})
const runnerFor = (
  providerTurn: ProviderTurn,
  options: Partial<Omit<ConversationRunnerOptions, "providerTurn" | "persistence">> = {},
) =>
  new ConversationRunner({
    persistence: store,
    contextLimits: async () => ({ contextWindow: 32_000 }),
    supportsToolCalling: async () => true,
    providerTurn,
    ...options,
  })
const approvingTurn: ProviderTurn = async (request) => judge(material(request), "approve")
const revisionTurn: ProviderTurn = async (request) => {
  const data = material(request)
  return data.answerVersion ? judge(data, data.reviewRound === "initial" ? "revise" : "approve") : response(revisedText)
}

test("the original model's Markdown, including quotes, formulas, fences and long text, is saved without JSON decoding", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store, { variant: "medium" })
  const admitted = store.retryRun("local", request)
  const answer =
    '# 개선 답변\n\n"가정"을 명시합니다. Δv = vₑ ln(m₀/m₁).\n\n```json\n{"example":"not a protocol envelope"}\n```\n\n' +
    "긴 설명입니다. ".repeat(4000)
  const result = await runnerFor(
    async (call) => {
      const data = material(call)
      if (data.answerVersion) return judge(data, data.reviewRound === "initial" ? "revise" : "approve")
      expect(call.model.id).toBe(admitted.run.model.model)
      expect(call.providerOptions).toEqual({ openai: { reasoningEffort: "medium" } })
      return response(answer)
    },
    { contextLimits: async () => ({ contextWindow: 500_000, maxOutputTokens: 100_000 }) },
  ).execute(created.conversation.id, admitted.run.id)
  expect(result.status).toBe("completed")
  expect(result.checkpoint?.magi?.decision?.answer).toBe(answer.trim())
  expect(result.checkpoint?.magi?.approval?.revision?.resolutions).toEqual([])
})

test("unsupported clarification tools do not add a planning call or block Markdown improvement", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const result = await runnerFor(
    async (call, signal, publish) => {
      calls++
      expect(call.tools).toHaveLength(0)
      if (!material(call).answerVersion) expect(material(call).canAskUser).toBe(false)
      return revisionTurn(call, signal, publish)
    },
    { supportsToolCalling: async () => false },
  ).execute(created.conversation.id, admitted.run.id)
  expect(result.status).toBe("completed")
  expect(calls).toBe(7)
})

test.each([undefined, 100_000])(
  "MAGI uses only the catalog output limit %s across reviews and revision",
  async (maxOutputTokens) => {
    store.updateChatSettings({ magi: magiSettings })
    const { request, created } = await magiSource(store)
    const admitted = store.retryRun("local", request)
    const calls: Array<number | undefined> = []
    const result = await runnerFor(
      async (call, signal, publish) => {
        calls.push(call.generation?.maxTokens)
        return revisionTurn(call, signal, publish)
      },
      { contextLimits: async () => ({ contextWindow: 500_000, maxOutputTokens }) },
    ).execute(created.conversation.id, admitted.run.id)
    expect(result.status).toBe("completed")
    expect(calls).toEqual(Array.from({ length: 7 }, () => maxOutputTokens))
  },
)

test.each([undefined, ...magiApprovalStrictnessLevels, "mixed" as const])(
  "approval strictness %s stays frozen through restart, both review rounds, and archive restore",
  async (approvalStrictness) => {
    const settings =
      approvalStrictness === "mixed"
        ? {
            ...magiSettings,
            approvalStrictness: "strict" as const,
            melchior: { ...magiSettings.melchior, approvalStrictness: "lenient" as const },
            balthasar: { ...magiSettings.balthasar, approvalStrictness: "balanced" as const },
            casper: { ...magiSettings.casper, approvalStrictness: "strict" as const },
          }
        : { ...magiSettings, approvalStrictness }
    store.updateChatSettings({ magi: settings })
    const { request, created } = await magiSource(store)
    const admitted = store.retryRun("local", request)
    const frozen = admitted.run.checkpoint!.magi!
    store.updateChatSettings({
      magi: { ...magiSettings, approvalStrictness: approvalStrictness === "strict" ? "lenient" : "strict" },
    })
    store.close()
    store = new SqliteConversationStore(path)
    expect(store.retryRun("local", request).run.checkpoint?.magi?.prompts).toEqual(frozen.prompts)
    const rounds: string[] = []
    const finished = await runnerFor(async (...args) => {
      const [call] = args
      const data = material(call)
      if (data.answerVersion) {
        const system = JSON.stringify(call.system)
        const persona = magiPersonas.find((name) => system.includes(`You are ${name.toUpperCase()}`))!
        const expected = settings[persona].approvalStrictness ?? settings.approvalStrictness ?? "balanced"
        expect(system).toContain(`Approval strictness: ${expected}.`)
        for (const other of magiApprovalStrictnessLevels.filter((level) => level !== expected))
          expect(system).not.toContain(`Approval strictness: ${other}.`)
        rounds.push(data.reviewRound!)
      }
      return revisionTurn(...args)
    }).execute(created.conversation.id, admitted.run.id)
    expect(finished.status).toBe("completed")
    expect(rounds.filter((round) => round === "initial")).toHaveLength(3)
    expect(rounds.filter((round) => round === "final")).toHaveLength(3)
    const archive = await store.exportConversation(created.conversation.id, "archive")
    store.close()
    store = new SqliteConversationStore(join(directory, "strictness-restored.db"))
    const restored = await store.restoreConversation(archive)
    const restoredMagi = restored.runs.find((run) => run.id === finished.id)?.checkpoint?.magi
    expect(restoredMagi?.settings).toEqual(frozen.settings)
    expect(restoredMagi?.prompts).toEqual(frozen.prompts)
  },
)

test("three independent approvals adopt the original verbatim without a representative call", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const original = "These are assumed inputs: their product is 0.349%, not a measured population rate."
  const { request, created } = await magiSource(store, { answer: original })
  const admission = store.retryRun("local", request)
  const requests: Parameters<ProviderTurn>[0][] = []
  let arrived = 0
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const runner = runnerFor(async (call) => {
    requests.push(call)
    const data = material(call)
    expect(data.reviewRound).toBe("initial")
    expect(data.judgments).toBeUndefined()
    if (++arrived === 3) release()
    await barrier
    return judge(data, "approve")
  })
  const finished = await runner.execute(created.conversation.id, admission.run.id)
  expect(finished.status).toBe("completed")
  expect(requests.map((call) => call.model.id)).toEqual(["gpt-5", "claude-sonnet-4", "gemini-2.5-pro"])
  const magi = finished.checkpoint!.magi!
  expect(magi.approval?.result).toMatchObject({
    status: "approved",
    round: "initial",
    counts: { approve: 3, revise: 0, withhold: 0 },
  })
  expect(magi.approval?.versions).toHaveLength(1)
  expect(magi.approval?.revision).toBeUndefined()
  expect(magi.decision?.answer).toBe(original)
  expect(magi.usage).toBeUndefined()
  expect(magi.finalUsage?.totalTokens).toBe(5)
  expect(requests[0]?.providerOptions).toEqual({ openai: { reasoningEffort: "high" } })
  expect(requests[2]?.providerOptions).toEqual({
    gemini: { thinkingConfig: { thinkingBudget: 32768, includeThoughts: true } },
  })
})

test("one model can approve while retaining three distinct non-blocking opinions through archiving", async () => {
  const member = { model: { provider: "openai" as const, model: "gpt-5" }, variant: "low" as const }
  store.updateChatSettings({ magi: { melchior: member, balthasar: member, casper: member } })
  const opinions = {
    melchior: {
      reason: "The stated assumptions support a calculation example, not an observed rate.",
      point: "The denominator is hypothetical.",
      implication: "The result does not establish a measured frequency.",
    },
    balthasar: {
      reason: "The requested illustrative comment can be used within its stated scope.",
      point: "Audience interpretation matters.",
      implication: "The number should be read as an illustration of combined conditions.",
    },
    casper: {
      reason: "The conditional result is adoptable, with a useful sensitivity perspective.",
      point: "The result depends on the chosen conditions.",
      implication: "Changing an assumed input changes the result proportionally.",
    },
  }
  const { request, created } = await magiSource(store, {
    answer: "Assumed inputs give 0.349%, not a measured population rate.",
  })
  const admitted = store.retryRun("local", request)
  let calls = 0
  const result = await runnerFor(async (call) => {
    calls++
    const persona = JSON.stringify(call.system).includes("You are MELCHIOR")
      ? "melchior"
      : JSON.stringify(call.system).includes("You are BALTHASAR")
        ? "balthasar"
        : "casper"
    const opinion = opinions[persona]
    return judge(material(call), "approve", opinion.reason, [
      { point: opinion.point, implication: opinion.implication },
    ])
  }).execute(created.conversation.id, admitted.run.id)
  expect(calls).toBe(3)
  expect(result.checkpoint?.magi?.approval?.result?.status).toBe("approved")
  for (const opinion of Object.values(opinions))
    expect(result.checkpoint?.magi?.decision?.summary).toContain(opinion.implication)
  const archive = await store.exportConversation(created.conversation.id, "archive")
  store.close()
  store = new SqliteConversationStore(join(directory, "opinion-restored.db"))
  const restored = await store.restoreConversation(archive)
  expect(restored.runs.find((run) => run.id === result.id)?.checkpoint?.magi?.reviews).toEqual(
    result.checkpoint?.magi?.reviews,
  )
})

test("a material revision receives three new version-bound judgments before approval", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store, { variant: "medium" })
  const admission = store.retryRun("local", request)
  const calls: Parameters<ProviderTurn>[0][] = []
  const runner = runnerFor(async (call, signal, publish) => {
    calls.push(call)
    return revisionTurn(call, signal, publish)
  })
  const finished = await runner.execute(created.conversation.id, admission.run.id)
  const magi = finished.checkpoint!.magi!
  expect(finished.status).toBe("completed")
  expect(calls.map((call) => call.model.id)).toEqual([
    "gpt-5",
    "claude-sonnet-4",
    "gemini-2.5-pro",
    "gpt-5",
    "gpt-5",
    "claude-sonnet-4",
    "gemini-2.5-pro",
  ])
  expect(calls[3]?.providerOptions).toEqual({ openai: { reasoningEffort: "medium" } })
  expect(magi.reviews).toHaveLength(6)
  expect(magi.approval?.result).toMatchObject({
    status: "approved-after-revision",
    round: "final",
    counts: { approve: 3 },
  })
  const [original, revised] = magi.approval!.versions
  expect(revised!.id).not.toBe(original!.id)
  expect(
    magi.reviews
      .filter((review) => review.round === "final")
      .every((review) => review.judgment?.versionId === revised!.id),
  ).toBe(true)
  expect(magi.decision).toMatchObject({ answer: revisedText, minorityReports: [] })
  expect(magi.approval?.revision?.resolutions).toEqual([])
  expect(magi.approval?.revision?.summary).toBeUndefined()
  expect(magi.decision?.summary).toContain("MELCHIOR")
  expect(
    store.getConversation(created.conversation.id)?.messages.filter(({ message }) => message.role === "assistant"),
  ).toHaveLength(2)
})

test("reviewers receive durable original tool evidence without later-question leakage or new research calls", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store, {
    evidence: { text: "Original read-source evidence", url: "https://public.example/evidence" },
  })
  const later = store.admitPrompt("local", {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    text: "Later unrelated question",
    model: magiSettings.melchior.model,
  })
  store.claimRun(later.run.id)
  store.persistToolCalls(later.run.id, {
    assistantMessageId: createEntityId(),
    calls: [
      {
        partId: createEntityId(),
        toolCallId: "later-evidence",
        name: "webfetch",
        input: { url: "https://public.example/later" },
      },
    ],
  })
  store.settleToolCall(later.run.id, { toolCallId: "later-evidence", result: { text: "Later evidence must not leak" } })
  store.completeRun(later.run.id, {
    assistantMessageId: createEntityId(),
    parts: [{ id: createEntityId(), content: { type: "text", text: "Later answer" } }],
    provider: later.run.model.provider,
    model: later.run.model.model,
    finishReason: "stop",
  })
  const admitted = store.retryRun("local", request)
  let calls = 0
  const result = await runnerFor(async (call) => {
    calls++
    expect(JSON.stringify(material(call).originalEvidence)).toContain("Original read-source evidence")
    expect(JSON.stringify(call.messages)).not.toContain("Later evidence must not leak")
    expect(JSON.stringify(call.messages)).not.toContain("Later unrelated question")
    expect(call.tools).toHaveLength(0)
    return judge(material(call), "approve")
  }).execute(created.conversation.id, admitted.run.id)
  expect(result.status).toBe("completed")
  expect(calls).toBe(3)
})

test("two original approvals do not transfer to a revised answer that introduces new concerns", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const runner = runnerFor(async (call) => {
    calls++
    const data = material(call)
    if (!data.answerVersion) return response(revisedText)
    const casper = JSON.stringify(call.system).includes("You are CASPER")
    return judge(
      data,
      data.reviewRound === "initial" ? (casper ? "revise" : "approve") : casper ? "approve" : "withhold",
    )
  })
  const finished = await runner.execute(created.conversation.id, admitted.run.id)
  expect(finished.status).toBe("completed")
  expect(calls).toBe(7)
  expect(finished.checkpoint?.magi?.approval?.result).toMatchObject({
    status: "disputed",
    counts: { approve: 1, revise: 0, withhold: 2 },
  })
  expect(finished.checkpoint?.magi?.decision?.minorityReports.map((entry) => entry.persona)).toEqual([
    "melchior",
    "balthasar",
  ])
})

test("final disagreement ends the run without majority approval or another rewrite loop", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const runner = runnerFor(async (call) => {
    calls++
    const data = material(call)
    if (!data.answerVersion) return response(revisedText)
    return judge(
      data,
      data.reviewRound === "initial"
        ? "revise"
        : JSON.stringify(call.system).includes("You are CASPER")
          ? "revise"
          : "approve",
    )
  })
  const finished = await runner.execute(created.conversation.id, admitted.run.id)
  expect(finished.status).toBe("completed")
  expect(calls).toBe(7)
  expect(finished.checkpoint?.magi?.approval?.result).toMatchObject({
    status: "disputed",
    counts: { approve: 2, revise: 1, withhold: 0 },
  })
  expect(finished.checkpoint?.magi?.decision?.minorityReports[0]?.report).toContain("Validate demand")
})

test("justified rejection of a concern may retain the original, but all three still review it again", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const runner = runnerFor(async (call) => {
    calls++
    const data = material(call)
    if (data.answerVersion) return judge(data, data.reviewRound === "initial" ? "withhold" : "approve")
    return response(data.originalVersion!.text)
  })
  const result = await runner.execute(created.conversation.id, admitted.run.id)
  expect(result.checkpoint?.magi?.approval?.result).toMatchObject({ status: "approved", round: "final" })
  expect(result.checkpoint?.magi?.approval?.versions).toHaveLength(1)
  expect(result.checkpoint?.magi?.decision?.answer).toBe("Start immediately.")
  expect(calls).toBe(7)
})

test("one question survives restart; finishing with current information is not reviewer approval", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const turn: ProviderTurn = async (call) => {
    calls++
    const data = material(call)
    if (data.userResponse) expect(JSON.stringify(call.system)).toContain("America/New_York")
    if (data.answerVersion)
      return judge(
        data,
        data.reviewRound === "initial" || JSON.stringify(call.system).includes("You are CASPER")
          ? "withhold"
          : "approve",
      )
    if (data.userResponse) {
      expect(call.tools.map((tool) => tool.name)).toEqual(["magi_ask_user"])
      expect(call.toolChoice).toEqual({ type: "none" })
      expect(
        call.messages.some(
          (message) =>
            message.role === "tool" && JSON.stringify(message.content).includes("Finish with current information."),
        ),
      ).toBe(true)
      return response(revisedText)
    }
    expect(data.canAskUser).toBe(true)
    expect(call.tools.map((tool) => tool.name)).toEqual(["magi_ask_user"])
    return new LLMResponse({
      message: Message.assistant([
        ToolCallPart.make({
          id: "clarification-call",
          name: "magi_ask_user",
          input: { text: "Which priority matters most?", options: ["Stability", "Speed"] },
        }),
      ]),
      events: [],
      finishReason: "tool-calls",
      usage: new Usage({ inputTokens: 3, outputTokens: 2, totalTokens: 5 }),
    })
  }
  const paused = await runnerFor(turn).execute(created.conversation.id, admitted.run.id)
  expect(paused).toMatchObject({ status: "paused", pauseReason: "magi_question" })
  expect(calls).toBe(4)
  expect((await runnerFor(turn).execute(created.conversation.id, admitted.run.id)).status).toBe("paused")
  expect(calls).toBe(4)
  const question = paused.checkpoint!.magi!.approval!.question!
  expect(paused.checkpoint?.toolCallCount).toBe(1)
  expect(paused.checkpoint?.magi?.approval?.questionCallId).toBe("clarification-call")
  const archivedQuestion = await store.exportConversation(created.conversation.id, "archive")
  const restoredStore = new SqliteConversationStore(join(mkdtempSync(join(directory, "question-restore-")), "magi.db"))
  try {
    const restored = await restoredStore.restoreConversation(archivedQuestion)
    expect(restored.runs.find((run) => run.id === paused.id)?.checkpoint?.magi?.approval).toMatchObject({
      question,
      questionCallId: "clarification-call",
    })
  } finally {
    restoredStore.close()
  }
  store.close()
  store = new SqliteConversationStore(path)
  store.resumeRun("local", {
    runId: paused.id,
    idempotencyKey: createEntityId(),
    expectedCheckpointRevision: paused.checkpointRevision,
    magiResponse: {
      questionId: question.id,
      text: "Finish with current information.",
      sentAt: "2026-03-08T07:00:00.000Z",
      timeZone: "America/New_York",
    },
  })
  const result = await runnerFor(turn).execute(created.conversation.id, admitted.run.id)
  expect(result.status).toBe("completed")
  expect(calls).toBe(8)
  expect(result.checkpoint?.magi?.approval?.question?.id).toBe(question.id)
  expect(result.checkpoint?.magi?.approval?.versions).toHaveLength(2)
  expect(result.checkpoint?.magi?.approval?.result).toMatchObject({
    status: "disputed",
    counts: { approve: 2, withhold: 1 },
  })
  expect(result.checkpoint?.magi?.usage?.totalTokens).toBe(10)
})

test("a failed final judgment retries only that persona and keeps the saved candidate and configuration", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  const requests: Parameters<ProviderTurn>[0][] = []
  let fail = true
  const turn: ProviderTurn = async (call, signal, publish) => {
    requests.push(call)
    if (material(call).reviewRound === "final" && call.model.id === "claude-sonnet-4" && fail)
      throw new TypeError("Fixture disconnect")
    return revisionTurn(call, signal, publish)
  }
  const paused = await runnerFor(turn).execute(created.conversation.id, admitted.run.id)
  expect(paused.status).toBe("paused")
  expect(paused.checkpoint?.magi?.reviews).toHaveLength(5)
  expect(paused.checkpoint?.magi?.approval?.result).toBeUndefined()
  const candidate = paused.checkpoint!.magi!.approval!.revision!.versionId
  store.close()
  store = new SqliteConversationStore(path)
  store.updateChatSettings({ magi: null })
  fail = false
  store.resumeRun("local", {
    runId: paused.id,
    expectedCheckpointRevision: paused.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  const result = await runnerFor(turn).execute(created.conversation.id, admitted.run.id)
  expect(result.status).toBe("completed")
  expect(requests).toHaveLength(8)
  expect(material(requests[7]!).reviewRound).toBe("final")
  expect(material(requests[7]!).answerVersion?.id).toBe(candidate)
  expect(requests[7]?.model.id).toBe("claude-sonnet-4")
  expect(result.checkpoint?.magi?.reviews).toHaveLength(6)
})

test("pause after revision resumes only the final review, never another rewrite", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const runner = runnerFor(async (call, signal, publish) => {
    calls++
    if (material(call).originalVersion && !material(call).answerVersion)
      store.requestPauseRun({ runId: admitted.run.id, expectedExecutionGeneration: 0 })
    return revisionTurn(call, signal, publish)
  })
  const paused = await runner.execute(created.conversation.id, admitted.run.id)
  expect(paused).toMatchObject({ status: "paused", pauseReason: "user_requested" })
  expect(calls).toBe(4)
  expect(paused.checkpoint?.magi?.approval?.revision).toBeDefined()
  store.resumeRun("local", {
    runId: paused.id,
    expectedCheckpointRevision: paused.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  const result = await runnerFor(async (call) => {
    calls++
    expect(material(call).reviewRound).toBe("final")
    return judge(material(call), "approve")
  }).execute(created.conversation.id, admitted.run.id)
  expect(result.status).toBe("completed")
  expect(calls).toBe(7)
})

test("a judgment for the wrong version is never counted or published as an approval", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const runner = runnerFor(async (call, signal, publish) => {
    calls++
    const data = material(call)
    if (data.reviewRound === "final" && call.model.id === "gpt-5")
      return response(
        JSON.stringify({
          versionId: admitted.run.checkpoint!.magi!.approval!.versions[0]!.id,
          verdict: "approve",
          reason: "Wrong version fixture",
          concerns: [],
        }),
      )
    return revisionTurn(call, signal, publish)
  })
  const paused = await runner.execute(created.conversation.id, admitted.run.id)
  expect(paused).toMatchObject({ status: "paused", pauseReason: "magi_review_failed" })
  expect(paused.checkpoint?.magi?.validationErrors).toMatchObject([{ code: "judgment_version" }])
  expect(paused.checkpoint?.magi?.approval?.result).toBeUndefined()
  expect(paused.checkpoint?.magi?.rejectedUsage).toMatchObject([{ usage: { totalTokens: 5 } }])
  expect(calls).toBe(7)
})

test("an empty representative response pauses while original judgments remain saved", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let bad = true
  let calls = 0
  const failures: unknown[] = []
  const turn: ProviderTurn = async (call, signal, publish) => {
    calls++
    if (!material(call).answerVersion && bad) return response("")
    return revisionTurn(call, signal, publish)
  }
  const paused = await runnerFor(turn, {
    onFailure: (failure) => {
      failures.push(failure)
    },
  }).execute(created.conversation.id, admitted.run.id)
  expect(failures).toMatchObject([
    {
      code: "magi_answer_empty",
      classification: "MagiValidation",
      method: "decodeRevision",
      outputCharacters: 0,
      finishReason: "stop",
    },
  ])
  expect(paused.checkpoint?.magi?.reviews).toHaveLength(3)
  expect(paused.checkpoint?.magi?.validationErrors).toMatchObject([{ code: "magi_answer_empty" }])
  expect(paused.checkpoint?.magi?.executionFailures).toMatchObject([
    { stage: "revision", model: { provider: "openai", model: "gpt-5" }, code: "magi_answer_empty" },
  ])
  bad = false
  store.resumeRun("local", {
    runId: paused.id,
    expectedCheckpointRevision: paused.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  expect((await runnerFor(turn).execute(created.conversation.id, admitted.run.id)).status).toBe("completed")
  expect(calls).toBe(8)
})

test("continuing a legacy JSON failure reuses three saved reviews and the user's clarification", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store, { variant: "medium" })
  const admitted = store.retryRun("local", request)
  const failed = await runnerFor(async (call) =>
    material(call).answerVersion ? judge(material(call), "revise") : response(""),
  ).execute(created.conversation.id, admitted.run.id)
  store.resumeRun("local", {
    runId: failed.id,
    expectedCheckpointRevision: failed.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  store.claimRun(failed.id)
  const current = store.getRun(failed.id)!
  const magi = current.checkpoint!.magi!
  const paused = store.pauseRun(failed.id, {
    expectedExecutionGeneration: current.executionGeneration,
    expectedCheckpointRevision: current.checkpointRevision,
    pauseReason: "magi_review_failed",
    resumeKind: "retry-turn",
    checkpoint: {
      ...current.checkpoint!,
      magi: {
        ...magi,
        revisionFormat: undefined,
        prompts: { ...magi.prompts!, synthesis: "Return ONLY JSON for the legacy revision.", questionTool: undefined },
        approval: {
          ...magi.approval!,
          question: { id: "legacy-scope", text: "Which scope?", options: ["One stage", "Two stages"] },
        },
        response: { questionId: "legacy-scope", text: "1단 비행 + 2단 Δv 근사 회계로 자른다" },
      },
    },
  }).run
  const resumed = store.resumeRun("local", {
    runId: paused.id,
    expectedCheckpointRevision: paused.checkpointRevision,
    idempotencyKey: createEntityId(),
  }).run
  expect(resumed.checkpoint?.magi?.previousRevisionPrompt).toBe("Return ONLY JSON for the legacy revision.")
  const calls: Parameters<ProviderTurn>[0][] = []
  const completed = await runnerFor(async (call, signal, publish) => {
    calls.push(call)
    return revisionTurn(call, signal, publish)
  }).execute(created.conversation.id, resumed.id)
  expect(completed.status).toBe("completed")
  expect(calls).toHaveLength(4)
  expect(material(calls[0]!).userResponse).toBe("1단 비행 + 2단 Δv 근사 회계로 자른다")
  expect(material(calls[0]!).canAskUser).toBe(false)
  expect(JSON.stringify(calls[0]!.system)).toContain("natural Markdown")
  expect(JSON.stringify(calls[0]!.system)).not.toContain("Return ONLY JSON")
  expect(completed.checkpoint?.magi?.reviews.slice(0, 3)).toEqual(magi.reviews)
})

test("a token-limited representative response cannot publish even valid JSON and preserves completed reviewers on retry", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const turn: ProviderTurn = async (call) => {
    calls++
    const result = await revisionTurn(call, new AbortController().signal, () => undefined)
    return material(call).answerVersion ? result : new LLMResponse({ ...result, finishReason: "length" })
  }
  const paused = await runnerFor(turn).execute(created.conversation.id, admitted.run.id)
  expect(calls).toBe(4)
  expect(paused.checkpoint?.magi?.reviews).toHaveLength(3)
  expect(paused.checkpoint?.magi?.executionFailures).toMatchObject([{ stage: "revision", code: "magi_output_length" }])
  expect(paused.checkpoint?.magi?.rejectedUsage).toMatchObject([{ usage: { totalTokens: 5 } }])
  expect(paused.checkpoint?.magi?.approval?.revision).toBeUndefined()
  store.resumeRun("local", {
    runId: paused.id,
    expectedCheckpointRevision: paused.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  const completed = await runnerFor(async (call, signal, publish) => {
    calls++
    return revisionTurn(call, signal, publish)
  }).execute(created.conversation.id, admitted.run.id)
  expect(completed.status).toBe("completed")
  expect(calls).toBe(8)
})

test("provider authentication failure identifies the representative without leaking upstream secrets", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const runner = runnerFor(async (call) => {
    calls++
    const data = material(call)
    if (data.answerVersion) return judge(data, "revise")
    throw new LLMError({
      module: "ProviderTurn",
      method: "generate",
      reason: new AuthenticationReason({
        message: "private-provider-secret must not enter a snapshot",
        kind: "invalid",
      }),
    })
  })
  const paused = await runner.execute(created.conversation.id, admitted.run.id)
  expect(paused.status).toBe("paused")
  expect(calls).toBe(4)
  expect(paused.checkpoint?.magi?.executionFailures).toMatchObject([
    { stage: "revision", model: { provider: "openai", model: "gpt-5" }, code: "provider_authentication_failed" },
  ])
  expect(JSON.stringify(paused)).not.toContain("private-provider-secret")
})

test("failed finalization remains actionable after three approvals and does not repeat any model call", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  const failure = vi.spyOn(store, "completeRun").mockImplementationOnce(() => {
    throw new Error("Fixture persistence failure")
  })
  let calls = 0
  const paused = await runnerFor(async (call) => {
    calls++
    return judge(material(call), "approve")
  }).execute(created.conversation.id, admitted.run.id)
  expect(paused.status).toBe("paused")
  expect(paused.checkpoint?.magi?.approval?.result?.counts.approve).toBe(3)
  expect(paused.checkpoint?.magi?.executionFailures).toMatchObject([
    { stage: "finalization", code: "magi_finalization_failed" },
  ])
  failure.mockRestore()
  store.resumeRun("local", {
    runId: paused.id,
    expectedCheckpointRevision: paused.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  const completed = await runnerFor(async () => {
    calls++
    throw new Error("A model must not run during finalization recovery")
  }).execute(created.conversation.id, admitted.run.id)
  expect(completed.status).toBe("completed")
  expect(calls).toBe(3)
  expect(completed.checkpoint?.magi?.executionFailures).toEqual([])
})

test("a pause requested after the result checkpoint resumes finalization without losing saved approvals", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  const saveCheckpoint = store.saveRunCheckpoint.bind(store)
  let requested = false
  vi.spyOn(store, "saveRunCheckpoint").mockImplementation((runId, input) => {
    const saved = saveCheckpoint(runId, input)
    if (input.checkpoint.magi?.approval?.result && !requested) {
      requested = true
      store.requestPauseRun({ runId, expectedExecutionGeneration: saved.executionGeneration })
    }
    return saved
  })
  let calls = 0
  const pauseAtPublish = await runnerFor(async (call) => {
    calls++
    return judge(material(call), "approve")
  }).execute(created.conversation.id, admitted.run.id)
  expect(pauseAtPublish.status).toBe("paused")
  expect(pauseAtPublish.checkpoint?.magi?.approval?.result?.counts.approve).toBe(3)
  expect(pauseAtPublish.assistantMessageId).toBeUndefined()

  store.resumeRun("local", {
    runId: pauseAtPublish.id,
    expectedCheckpointRevision: pauseAtPublish.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  const completed = await runnerFor(async () => {
    calls++
    throw new Error("Saved judgments must be reused during publication recovery")
  }).execute(created.conversation.id, admitted.run.id)
  expect(completed.status).toBe("completed")
  expect(completed.checkpoint?.magi?.approval?.result?.counts.approve).toBe(3)
  expect(calls).toBe(3)
})

test("follow-up models receive the final answer and its disputed status, not the replaced original", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  await runnerFor(async (call, signal, publish) =>
    material(call).reviewRound === "final" && call.model.id === "gemini-2.5-pro"
      ? judge(material(call), "withhold", "Critical evidence is still missing.")
      : revisionTurn(call, signal, publish),
  ).execute(created.conversation.id, admitted.run.id)
  const followup = store.admitPrompt("local", {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    text: "Continue with that answer.",
    model: magiSettings.melchior.model,
  })
  let context = ""
  await runnerFor(async (call) => {
    context = JSON.stringify(call.messages)
    return response("Follow-up")
  }).execute(created.conversation.id, followup.run.id)
  expect(context).toContain(revisedText)
  expect(context).toContain("disputed")
  expect(context).toContain("Critical evidence is still missing.")
  expect(context).not.toContain("Start immediately.")
})

test("archives preserve version-bound votes and reject forged result counts or target versions", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  const finished = await runnerFor(revisionTurn).execute(created.conversation.id, admitted.run.id)
  const archive = await store.exportConversation(created.conversation.id, "archive")
  store.close()
  store = new SqliteConversationStore(join(directory, "restored.db"))
  const restored = await store.restoreConversation(archive)
  expect(restored.runs.find((run) => run.id === finished.id)?.checkpoint?.magi).toEqual(finished.checkpoint?.magi)
  for (const mutate of [
    (magi: NonNullable<NonNullable<typeof finished.checkpoint>["magi"]>) => ({
      ...magi,
      approval: {
        ...magi.approval!,
        result: { ...magi.approval!.result!, counts: { approve: 2, revise: 1, withhold: 0 } },
      },
    }),
    (magi: NonNullable<NonNullable<typeof finished.checkpoint>["magi"]>) => ({
      ...magi,
      approval: { ...magi.approval!, result: { ...magi.approval!.result!, versionId: magi.approval!.versions[0]!.id } },
    }),
  ]) {
    const tampered = JSON.parse(gunzipSync(archive).toString("utf8")) as { snapshot: ConversationSnapshot }
    tampered.snapshot = {
      ...tampered.snapshot,
      runs: tampered.snapshot.runs.map((run) =>
        run.id === finished.id
          ? { ...run, checkpoint: { ...run.checkpoint!, magi: mutate(run.checkpoint!.magi!) } }
          : run,
      ),
    }
    await expect(store.restoreConversation(gzipSync(JSON.stringify(tampered)))).rejects.toBeInstanceOf(ArchiveError)
  }
  const mismatchedAnswer = JSON.parse(gunzipSync(archive).toString("utf8")) as {
    snapshot: ConversationSnapshot
  }
  const reviewedRun = mismatchedAnswer.snapshot.runs.find((run) => run.id === finished.id)!
  mismatchedAnswer.snapshot = {
    ...mismatchedAnswer.snapshot,
    messages: mismatchedAnswer.snapshot.messages.map((entry) =>
      entry.message.id === reviewedRun.assistantMessageId
        ? {
            ...entry,
            parts: entry.parts.map((part, index) =>
              index === 0 ? { ...part, content: { type: "text" as const, text: "Forged displayed answer" } } : part,
            ),
          }
        : entry,
    ),
  }
  await expect(store.restoreConversation(gzipSync(JSON.stringify(mismatchedAnswer)))).rejects.toBeInstanceOf(
    ArchiveError,
  )
})

test("completed JSON revision archives retain their original summary and concern responses", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  const finished = await runnerFor(revisionTurn).execute(created.conversation.id, admitted.run.id)
  const magi = finished.checkpoint!.magi!
  const report = revisionOutput({
    originalVersion: magi.approval!.versions[0]!,
    judgments: magi.reviews
      .filter((review) => review.round === "initial")
      .map((review) => ({ persona: review.persona, judgment: review.judgment! })),
  })
  const legacy = JSON.parse(
    gunzipSync(await store.exportConversation(created.conversation.id, "archive")).toString("utf8"),
  ) as { snapshot: ConversationSnapshot }
  legacy.snapshot = {
    ...legacy.snapshot,
    runs: legacy.snapshot.runs.map((run) =>
      run.id !== finished.id
        ? run
        : {
            ...run,
            checkpoint: {
              ...run.checkpoint!,
              magi: {
                ...magi,
                revisionFormat: undefined,
                prompts: { ...magi.prompts!, synthesis: "Legacy JSON revision prompt", questionTool: undefined },
                approval: {
                  ...magi.approval!,
                  revision: {
                    ...magi.approval!.revision!,
                    summary: report.summary,
                    resolutions: report.resolutions.map((resolution) => ({
                      ...resolution,
                      status: "addressed" as const,
                    })),
                  },
                },
                decision: { ...magi.decision!, summary: report.summary },
              },
            },
          },
    ),
  }
  const target = new SqliteConversationStore(join(mkdtempSync(join(directory, "legacy-json-restore-")), "magi.db"))
  try {
    const restored = await target.restoreConversation(gzipSync(JSON.stringify(legacy)))
    const saved = restored.runs.find((run) => run.id === finished.id)!.checkpoint!.magi!
    expect(saved.revisionFormat).toBeUndefined()
    expect(saved.decision?.summary).toBe(revisionSummary)
    expect(saved.approval?.revision?.resolutions).toHaveLength(3)
  } finally {
    target.close()
  }
})

test("earlier completed archives stay readable without retrospective approvals", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  store.claimRun(admitted.run.id)
  store.saveRunCheckpoint(admitted.run.id, {
    expectedExecutionGeneration: 0,
    expectedCheckpointRevision: 0,
    checkpoint: {
      ...admitted.run.checkpoint!,
      magi: {
        ...admitted.run.checkpoint!.magi!,
        protocol: "issues-v1",
        approval: undefined,
        reviews: magiPersonas.map((persona) => ({
          persona,
          text: "Earlier assessment",
          assessment: { summary: "Earlier assessment", issues: [], preserve: [] },
        })),
        decision: {
          answer: "Earlier reviewed answer.",
          summary: "Earlier summary.",
          minorityReports: [],
          audit: { changeType: "unchanged", outcome: "unchanged", changes: [], resolutions: [] },
        },
      },
    },
  })
  store.completeRun(admitted.run.id, {
    assistantMessageId: createEntityId(),
    parts: [{ id: createEntityId(), content: { type: "text", text: "Earlier reviewed answer." } }],
    provider: admitted.run.model.provider,
    model: admitted.run.model.model,
    finishReason: "stop",
  })
  const archive = await store.exportConversation(created.conversation.id, "archive")
  store.close()
  store = new SqliteConversationStore(join(directory, "legacy-restored.db"))
  const restored = await store.restoreConversation(archive)
  const legacy = restored.runs.find((run) => run.id === admitted.run.id)!.checkpoint!.magi!
  expect(legacy.approval).toBeUndefined()
  expect(legacy.reviews.every((review) => !review.judgment)).toBe(true)
  expect(legacy.decision?.summary).toBe("Earlier summary.")
})

test("completed reviews remain single-use while an exact admission retry returns the saved result", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  await runnerFor(approvingTurn).execute(created.conversation.id, admitted.run.id)
  const scheduled: string[] = []
  const app = createApp(store, {
    scheduleRun: (_id, runId) => {
      scheduled.push(runId)
    },
  })
  const retry = (input: typeof request) =>
    app.request(`/api/runs/${input.sourceRunId}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  for (const sourceRunId of [request.sourceRunId, admitted.run.id]) {
    const result = await retry({ ...request, sourceRunId, runId: createEntityId(), idempotencyKey: createEntityId() })
    expect(result.status).toBe(409)
  }
  expect(await (await retry(request)).json()).toMatchObject({ outcome: "exact-retry", run: { status: "completed" } })
  expect(scheduled).toEqual([])
})

test("persona variants stay independent across both judgment rounds", async () => {
  const model = { provider: "openai" as const, model: "gpt-6.1-terra", protocol: "responses" as const }
  store.updateChatSettings({
    magi: {
      melchior: { model, variant: "low" },
      balthasar: { model, variant: "max" },
      casper: { model, variant: "xhigh" },
    },
  })
  const { request, created } = await magiSource(store, { variant: "medium" })
  const admitted = store.retryRun("local", request)
  const requests: Parameters<ProviderTurn>[0][] = []
  const finished = await runnerFor(async (call, signal, publish) => {
    requests.push(call)
    return revisionTurn(call, signal, publish)
  }).execute(created.conversation.id, admitted.run.id)
  expect(finished.status).toBe("completed")
  expect(requests.map((call) => call.providerOptions?.openai?.reasoningEffort)).toEqual([
    "low",
    "max",
    "xhigh",
    "medium",
    "low",
    "max",
    "xhigh",
  ])
})

test("Magi settings validate reasoning choices against exact authenticated model metadata", async () => {
  const model = { provider: "openai" as const, model: "gpt-6.1-terra", protocol: "responses" as const }
  const providerCatalog = new ProviderCatalog({
    fetch: async () => Response.json({}),
    openAIModels: async () => ({
      stale: false,
      models: [
        {
          id: model.model,
          name: "Terra",
          inputModalities: ["text"],
          outputModalities: ["text"],
          reasoning: true,
          reasoningVariants: ["high", "xhigh", "max"],
          toolCalling: true,
          attachment: false,
        },
      ],
    }),
  })
  const app = createApp(store, { providerCatalog })
  const settings = {
    melchior: { model, variant: "high" },
    balthasar: { model, variant: "xhigh" },
    casper: { model, variant: "max" },
  }
  const update = (magi: unknown) =>
    app.request("/api/chat/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ magi }),
    })
  expect((await update(settings)).status).toBe(200)
  expect(await (await app.request("/api/chat/settings")).json()).toMatchObject({ magi: settings })
  expect((await update({ ...settings, melchior: { model, variant: "low" } })).status).toBe(400)
  expect((await update({ ...settings, melchior: { model, variant: "invalid" } })).status).toBe(400)
  expect(store.getChatSettings().magi).toEqual(settings)
})

test("inactivity and unknown context limits pause without automatic model replays", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  let calls = 0
  const paused = await runnerFor(
    async () => {
      calls++
      return new Promise<LLMResponse>(() => {})
    },
    { limits: { providerInactivityMs: 20 } },
  ).execute(created.conversation.id, admitted.run.id)
  expect(paused.status).toBe("paused")
  expect(calls).toBe(3)
  store.resumeRun("local", {
    runId: paused.id,
    expectedCheckpointRevision: paused.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  const overflow = await runnerFor(
    async () => {
      calls++
      return response("Must not execute")
    },
    { contextLimits: async () => ({ contextWindow: 128, maxOutputTokens: 32 }) },
  ).execute(created.conversation.id, admitted.run.id)
  expect(overflow).toMatchObject({ status: "paused", resumeKind: "action-required" })
  expect(calls).toBe(3)
})

test("earlier-format unfinished records never replay or acquire approval labels automatically", async () => {
  store.updateChatSettings({ magi: magiSettings })
  const { request, created } = await magiSource(store)
  const admitted = store.retryRun("local", request)
  store.claimRun(admitted.run.id)
  const checkpoint = {
    ...admitted.run.checkpoint!,
    magi: {
      ...admitted.run.checkpoint!.magi!,
      protocol: undefined,
      approval: undefined,
      reviews: [{ persona: "melchior" as const, text: "Earlier free-form assessment" }],
    },
  }
  const paused = store.pauseRun(admitted.run.id, {
    expectedExecutionGeneration: 0,
    expectedCheckpointRevision: 0,
    pauseReason: "server_stopped",
    resumeKind: "continue",
    checkpoint,
  })
  store.resumeRun("local", {
    runId: paused.run.id,
    expectedCheckpointRevision: paused.run.checkpointRevision,
    idempotencyKey: createEntityId(),
  })
  let calls = 0
  const result = await runnerFor(async () => {
    calls++
    return response("Must not execute")
  }).execute(created.conversation.id, admitted.run.id)
  expect(result).toMatchObject({
    status: "paused",
    pauseReason: "magi_review_upgrade_required",
    resumeKind: "action-required",
  })
  expect(result.checkpoint?.magi?.approval).toBeUndefined()
  expect(calls).toBe(0)
})
