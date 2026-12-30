import { expect, test } from "vitest"
import { LLMResponse, Message, ToolCallPart } from "@magi/llm"
import {
  decodeMagiJudgment,
  decodeMagiRevision,
  decodeMagiMarkdownRevision,
  deriveMagiResult,
  decisionForApproval,
  MagiValidationError,
  validateMagiRecord,
} from "../src/magi-review"
import {
  createEntityId,
  magiPersonas,
  type MagiAnswerVersion,
  type MagiCheckpoint,
  type MagiPersona,
  type MagiReview,
  type MagiReviewRound,
  type MagiVerdict,
} from "../src/contracts"

const original: MagiAnswerVersion = {
  id: "original-version",
  kind: "original",
  text: "조건별 비율은 가정값입니다. 그 곱은 약 0.349%, 대략 300명 중 1명입니다. 실제 조사 결과는 아닙니다.",
}

test("Markdown revision permits only one bounded clarification tool before the user responds", () => {
  const call = ToolCallPart.make({
    id: "question-call",
    name: "magi_ask_user",
    input: { text: "Which scope?", options: ["One stage", "Two stages"] },
  })
  const result = (content: Parameters<typeof Message.assistant>[0]) =>
    new LLMResponse({ message: Message.assistant(content), events: [], finishReason: "tool-calls" })
  expect(decodeMagiMarkdownRevision(result([call]), original.id, true)).toMatchObject({
    questionCallId: "question-call",
    question: { text: "Which scope?" },
  })
  expect(() => decodeMagiMarkdownRevision(result([call]), original.id, false)).toThrow(MagiValidationError)
  expect(() => decodeMagiMarkdownRevision(result([call, call]), original.id, true)).toThrow(MagiValidationError)
  expect(() =>
    decodeMagiMarkdownRevision(result([ToolCallPart.make({ ...call, name: "webfetch" })]), original.id, true),
  ).toThrow(MagiValidationError)
  expect(() =>
    decodeMagiMarkdownRevision(
      result([ToolCallPart.make({ ...call, input: { text: "Question", options: [] } })]),
      original.id,
      true,
    ),
  ).toThrow(MagiValidationError)
  expect(
    decodeMagiMarkdownRevision(result('Not JSON: "quoted"\n```text\nexample\n```'), original.id, false).answer,
  ).toContain('Not JSON: "quoted"')
})
const revised: MagiAnswerVersion = {
  id: "revised-version",
  kind: "revised",
  text: "실제 충족 비율은 알 수 없습니다. ‘300명 중 1명’은 가정한 숫자를 곱한 산술 예시이며, 실측 빈도가 아닙니다.",
}
const reason = "질문이 요청한 가정에 따른 계산으로서 한계가 충분히 명시되어 있으므로 승인합니다."
const concern = {
  problem: "가정에 따른 숫자가 실제 비율처럼 받아들여질 수 있습니다.",
  basis: "조건부 통과율을 측정한 자료가 없습니다.",
  impact: "실제 인구 비율에 대한 결론을 내릴 수 없습니다.",
  requirement: "실측 추정과 가정에 따른 예시를 명확히 구분해야 합니다.",
}
const output = (version: MagiAnswerVersion, verdict: MagiVerdict) => ({
  versionId: version.id,
  verdict,
  reason,
  concerns: verdict === "approve" ? [] : [concern],
})
const vote = (
  persona: MagiPersona,
  verdict: MagiVerdict,
  version = original,
  round: MagiReviewRound = "initial",
): MagiReview => ({
  persona,
  round,
  text: reason,
  judgment: decodeMagiJudgment(JSON.stringify(output(version, verdict)), version, persona, round),
})
const initial = [vote("melchior", "approve"), vote("balthasar", "approve"), vote("casper", "revise")]
const revisionOutput = {
  sourceVersionId: original.id,
  answer: revised.text,
  summary: "실제 비율을 알 수 없다는 결론을 먼저 제시했습니다.",
  resolutions: [
    {
      concernId: "initial:casper:concern:1",
      status: "addressed",
      reason: "가정에 따른 산술 예시와 실제 빈도를 구분했습니다.",
    },
  ],
}
const fixture = (): MagiCheckpoint => {
  const model = { provider: "openai" as const, model: "fixture" }
  const final = magiPersonas.map((persona) => vote(persona, "approve", revised, "final"))
  const reviews = [...initial, ...final]
  const result = deriveMagiResult(reviews, revised, "final")
  const approval = {
    versions: [original, revised],
    revision: {
      sourceVersionId: original.id,
      versionId: revised.id,
      summary: revisionOutput.summary,
      resolutions: [{ ...revisionOutput.resolutions[0]!, status: "addressed" as const }],
    },
    result,
  }
  return {
    protocol: "approval-v1",
    sourceRunId: createEntityId(),
    settings: { melchior: { model }, balthasar: { model }, casper: { model } },
    prompts: { melchior: "Fixture", balthasar: "Fixture", casper: "Fixture", input: "Fixture", synthesis: "Fixture" },
    reviews,
    approval,
    decision: decisionForApproval(approval, reviews, result),
  }
}

test("a justified hypothetical calculation receives positive approvals without manufacturing concerns", () => {
  const votes = magiPersonas.map((persona) => vote(persona, "approve"))
  expect(deriveMagiResult(votes, original, "initial")).toMatchObject({
    status: "approved",
    versionId: original.id,
    counts: { approve: 3, revise: 0, withhold: 0 },
  })
  expect(votes.every((entry) => entry.judgment?.reason === reason && entry.judgment.concerns.length === 0)).toBe(true)
})

test("approval keeps an independent non-blocking observation without creating a revision request", () => {
  const observations = [
    {
      point: "결과는 입력 가정에 민감합니다.",
      implication: "조건별 비율을 바꾸면 계산 결과도 비례해 바뀝니다.",
      suggestion: "실제 인구 빈도가 아닌 조건 조합 예시로 해석할 수 있습니다.",
    },
  ]
  const judgment = decodeMagiJudgment(
    JSON.stringify({
      ...output(original, "approve"),
      reason: "계산 예시로 채택하되, 조건 선택의 민감도를 중심으로 봅니다.",
      observations,
    }),
    original,
    "casper",
    "initial",
  )
  expect(judgment.verdict).toBe("approve")
  expect(judgment.concerns).toEqual([])
  expect(judgment.observations).toEqual(observations)
  const reviews = [
    vote("melchior", "approve"),
    vote("balthasar", "approve"),
    { persona: "casper" as const, round: "initial" as const, text: judgment.reason, judgment },
  ]
  const result = deriveMagiResult(reviews, original, "initial")
  expect(result.status).toBe("approved")
  expect(decisionForApproval({ versions: [original] }, reviews, result).summary).toContain(observations[0]!.implication)
})

test("approval is explicit and cannot contain blocking concerns", () => {
  expect(() =>
    decodeMagiJudgment(
      JSON.stringify({ ...output(original, "approve"), concerns: [concern] }),
      original,
      "melchior",
      "initial",
    ),
  ).toThrow(MagiValidationError)
  expect(() =>
    decodeMagiJudgment(
      JSON.stringify({ ...output(original, "revise"), concerns: [] }),
      original,
      "melchior",
      "initial",
    ),
  ).toThrow(MagiValidationError)
  expect(() =>
    decodeMagiJudgment(
      JSON.stringify({ versionId: original.id, reason, concerns: [] }),
      original,
      "melchior",
      "initial",
    ),
  ).toThrow(MagiValidationError)
})

test("a revision request may identify a missing premise without quoting any existing sentence", () => {
  const review = vote("casper", "withhold")
  expect(review.judgment).toMatchObject({
    verdict: "withhold",
    concerns: [{ id: "initial:casper:concern:1", ...concern }],
  })
})

test("natural rewrites do not need an edit list, verbatim reconstruction, or removal of a quoted phrase", () => {
  const result = decodeMagiRevision(JSON.stringify(revisionOutput), original, initial, true)
  expect(result.answer).toBe(revised.text)
  expect(result.answer).toContain("300명 중 1명")
  expect("changes" in result).toBe(false)
})

test("complete fenced JSON is accepted without accepting surrounding prose or broken JSON", () => {
  expect(
    decodeMagiRevision(
      `\u0060\u0060\u0060json\n${JSON.stringify(revisionOutput)}\n\u0060\u0060\u0060`,
      original,
      initial,
      true,
    ).answer,
  ).toBe(revised.text)
  expect(
    decodeMagiJudgment(
      `\u0060\u0060\u0060json\n${JSON.stringify(output(original, "approve"))}\n\u0060\u0060\u0060`,
      original,
      "melchior",
      "initial",
    ).verdict,
  ).toBe("approve")
  for (const text of [
    `Here is the answer: ${JSON.stringify(revisionOutput)}`,
    JSON.stringify(revisionOutput).slice(0, -1),
  ])
    expect(() => decodeMagiRevision(text, original, initial, true)).toThrow("invalid JSON")
})

test("revision schema failures name only known fields, never model-generated values", () => {
  for (const invalid of [undefined, "", "x".repeat(32_001), { private: "private-response" }]) {
    try {
      decodeMagiRevision(JSON.stringify({ ...revisionOutput, answer: invalid }), original, initial, true)
      expect.unreachable("invalid answer accepted")
    } catch (error) {
      expect(error).toBeInstanceOf(MagiValidationError)
      expect((error as MagiValidationError).failure.message).toContain("fields: answer")
      expect((error as MagiValidationError).failure.message).not.toContain("private-response")
    }
  }
})

test("the representative can retain the original with a reason, but cannot declare it approved", () => {
  const result = decodeMagiRevision(
    JSON.stringify({
      ...revisionOutput,
      answer: original.text,
      approved: true,
      resolutions: [
        {
          ...revisionOutput.resolutions[0]!,
          status: "not_adopted",
          reason: "질문이 실제 통계가 아닌 계산 예시를 요청했고 원문에 이미 한계가 있습니다.",
        },
      ],
    }),
    original,
    initial,
    true,
  )
  expect(result.answer).toBe(original.text)
  expect("approved" in result).toBe(false)
  expect(() => deriveMagiResult(initial, original, "final")).toThrow(MagiValidationError)
})

test("every material concern has one response and unknown or duplicate references are rejected", () => {
  for (const resolutions of [
    [],
    [...revisionOutput.resolutions, ...revisionOutput.resolutions],
    [{ ...revisionOutput.resolutions[0]!, concernId: "unknown" }],
  ])
    expect(() =>
      decodeMagiRevision(JSON.stringify({ ...revisionOutput, resolutions }), original, initial, true),
    ).toThrow(MagiValidationError)
})

test("approvals of the original never transfer to a rewritten version or to another review round", () => {
  const approvals = magiPersonas.map((persona) => vote(persona, "approve"))
  expect(() => deriveMagiResult(approvals, revised, "final")).toThrow(MagiValidationError)
  expect(() => decodeMagiJudgment(JSON.stringify(output(original, "approve")), revised, "melchior", "final")).toThrow(
    MagiValidationError,
  )
})

test("two approvals do not hide a material revision request or a withheld judgment", () => {
  for (const verdict of ["revise", "withhold"] as const) {
    const final = [
      vote("melchior", "approve", revised, "final"),
      vote("balthasar", "approve", revised, "final"),
      vote("casper", verdict, revised, "final"),
    ]
    const result = deriveMagiResult([...initial, ...final], revised, "final")
    expect(result.status).toBe("disputed")
    expect(result.counts.approve).toBe(2)
    const decision = decisionForApproval(fixture().approval!, final, result)
    expect(decision.minorityReports).toMatchObject([{ persona: "casper" }])
    expect(decision.minorityReports[0]?.report).toContain(concern.requirement)
  }
})

test("revised answers require three explicit final approvals", () => {
  const record = fixture()
  expect(record.approval?.result).toMatchObject({
    status: "approved-after-revision",
    round: "final",
    versionId: revised.id,
    counts: { approve: 3 },
  })
  expect(() => validateMagiRecord(record, original.text)).not.toThrow()
})

test("archives cannot attach a judgment or approval count to a different version", () => {
  const record = fixture()
  const result = record.approval!.result!
  expect(() =>
    validateMagiRecord(
      { ...record, approval: { ...record.approval!, result: { ...result, versionId: original.id } } },
      original.text,
    ),
  ).toThrow()
  expect(() =>
    validateMagiRecord(
      {
        ...record,
        approval: { ...record.approval!, result: { ...result, counts: { approve: 2, revise: 1, withhold: 0 } } },
      },
      original.text,
    ),
  ).toThrow()
  expect(() => validateMagiRecord({ ...record, protocol: "issues-v1" }, original.text)).toThrow()
})

test("one clarification round is allowed without treating the user's response as an approval", () => {
  const question = { text: "어떤 기준을 우선할까요?", options: ["안정성", "속도"] }
  expect(
    decodeMagiRevision(JSON.stringify({ ...revisionOutput, question }), original, initial, true).question,
  ).toBeDefined()
  expect(
    decodeMagiRevision(JSON.stringify({ ...revisionOutput, question }), original, initial, false).question,
  ).toBeUndefined()
  const record = fixture()
  expect(() =>
    validateMagiRecord(
      { ...record, response: { questionId: "wrong", text: "Finish with current information" } },
      original.text,
    ),
  ).toThrow()
})
