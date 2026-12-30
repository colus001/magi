import { Schema } from "effect"
import type { LLMResponse } from "@magi/llm"
import {
  createEntityId,
  isMessageTiming,
  magiPersonas,
  providerIds,
  type MagiAnswerVersion,
  type MagiApprovalResult,
  type MagiApprovalState,
  type MagiCheckpoint,
  type MagiConcern,
  type MagiConcernResolution,
  type MagiDecision,
  type MagiJudgment,
  type MagiPersona,
  type MagiReview,
  type MagiReviewRound,
  type MagiValidationFailure,
} from "./contracts"

const text = Schema.String.check(Schema.isMaxLength(32_000))
const nonempty = text.check(Schema.isMinLength(1), Schema.isPattern(/\S/u))
const note = nonempty.check(Schema.isMaxLength(2000))
const reference = nonempty.check(Schema.isMaxLength(80))
const roundSchema = Schema.Literals(["initial", "final"])
const verdictSchema = Schema.Literals(["approve", "revise", "withhold"])
const observationText = nonempty.check(Schema.isMaxLength(1000))
const observationsSchema = Schema.Array(
  Schema.Struct({ point: observationText, implication: observationText, suggestion: Schema.optional(observationText) }),
).check(Schema.isMaxLength(2))
const concernFields = { problem: note, basis: note, impact: note, requirement: note }
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(3))
const questionWire = Schema.Struct({
  text: note,
  options: Schema.Array(note.check(Schema.isMaxLength(500))).check(Schema.isMinLength(2), Schema.isMaxLength(4)),
})
export const magiQuestionToolName = "magi_ask_user"
export const magiQuestionInputSchema = {
  type: "object",
  properties: {
    text: { type: "string", minLength: 1, maxLength: 2000 },
    options: { type: "array", minItems: 2, maxItems: 4, items: { type: "string", minLength: 1, maxLength: 500 } },
  },
  required: ["text", "options"],
  additionalProperties: false,
} as const
export const decodeMagiQuestion = (input: unknown) => Schema.decodeUnknownSync(questionWire)(input)
const question = Schema.Struct({ id: reference, ...questionWire.fields })
const resolutionSchema = Schema.Struct({
  concernId: reference,
  status: Schema.Literals(["addressed", "not_adopted", "unresolved"]),
  reason: note,
})
const judgmentWire = Schema.Struct({
  versionId: reference,
  reason: note,
  observations: Schema.optional(observationsSchema),
  concerns: Schema.Array(Schema.Struct(concernFields)).check(Schema.isMaxLength(3)),
  verdict: verdictSchema,
})
const revisionWire = Schema.Struct({
  sourceVersionId: reference,
  answer: nonempty,
  summary: note,
  resolutions: Schema.Array(resolutionSchema).check(Schema.isMaxLength(9)),
  question: Schema.optional(questionWire),
})

export const magiJudgmentSchema = Schema.Struct({
  versionId: reference,
  verdict: verdictSchema,
  reason: note,
  observations: Schema.optional(observationsSchema),
  concerns: Schema.Array(Schema.Struct({ id: reference, ...concernFields })).check(Schema.isMaxLength(3)),
})
export const magiApprovalStateSchema = Schema.Struct({
  versions: Schema.Array(
    Schema.Struct({
      id: reference,
      kind: Schema.Literals(["original", "revised"]),
      text: Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/\S/u), Schema.isMaxLength(1_000_000)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(2)),
  question: Schema.optional(question),
  questionSummary: Schema.optional(note),
  questionCallId: Schema.optional(nonempty.check(Schema.isMaxLength(2000))),
  revision: Schema.optional(
    Schema.Struct({
      sourceVersionId: reference,
      versionId: reference,
      summary: Schema.optional(note),
      resolutions: Schema.optional(Schema.Array(resolutionSchema).check(Schema.isMaxLength(9))),
    }),
  ),
  result: Schema.optional(
    Schema.Struct({
      status: Schema.Literals(["approved", "approved-after-revision", "disputed"]),
      round: roundSchema,
      versionId: reference,
      counts: Schema.Struct({ approve: count, revise: count, withhold: count }),
    }),
  ),
})
export const magiValidationFailureSchema = Schema.Struct({
  stage: Schema.Literals(["review", "synthesis"]),
  persona: Schema.optional(Schema.Literals(magiPersonas)),
  versionId: Schema.optional(reference),
  code: note,
  message: note,
})
export const magiExecutionFailureSchema = Schema.Struct({
  stage: Schema.Literals(["initial-review", "revision", "final-review", "finalization"]),
  persona: Schema.optional(Schema.Literals(magiPersonas)),
  versionId: Schema.optional(reference),
  model: Schema.optional(
    Schema.Struct({
      provider: Schema.Literals(providerIds),
      model: Schema.String,
      protocol: Schema.optional(Schema.Literals(["responses", "chat"])),
    }),
  ),
  code: reference,
  message: note,
  status: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(100), Schema.isLessThanOrEqualTo(599))),
  providerCode: Schema.optional(reference),
})

// Earlier completed records remain readable, but these fields cannot confer approval.
const legacyKind = Schema.Literals(["substantive", "wording"])
export const magiAssessmentSchema = Schema.Struct({
  summary: note,
  issues: Schema.Array(
    Schema.Struct({
      id: reference,
      quote: nonempty,
      problem: note,
      evidence: note,
      suggestion: note,
      importance: Schema.Literals(["major", "minor"]),
      kind: legacyKind,
    }),
  ).check(Schema.isMaxLength(4)),
  preserve: Schema.Array(Schema.Struct({ id: reference, quote: nonempty, reason: note })).check(Schema.isMaxLength(2)),
})
export const magiAuditSchema = Schema.Struct({
  changeType: Schema.Literals(["unchanged", "wording", "revised"]),
  outcome: Schema.Literals(["unchanged", "wording", "revised", "unresolved"]),
  changes: Schema.Array(
    Schema.Struct({
      id: reference,
      issueIds: Schema.Array(reference),
      before: nonempty,
      after: text,
      kind: legacyKind,
      reason: note,
    }),
  ).check(Schema.isMaxLength(12)),
  resolutions: Schema.Array(
    Schema.Struct({
      issueId: reference,
      status: Schema.Literals(["accepted", "rejected", "unresolved"]),
      reason: note,
    }),
  ).check(Schema.isMaxLength(12)),
})

export class MagiValidationError extends Error {
  diagnostics?: { readonly outputCharacters: number; readonly finishReason: string }
  constructor(readonly failure: MagiValidationFailure) {
    super(failure.message)
    this.name = "MagiValidationError"
  }
}

// Accept only a complete JSON document, optionally wrapped in one Markdown fence.
// Never extract fragments or repair missing fields from untrusted model output.
const parseOutput = (output: string): unknown => {
  const trimmed = output.trim()
  const opening = /^```(?:json)?[^\S\n]*\n/i.exec(trimmed)
  if (opening && trimmed.endsWith("\n```")) return JSON.parse(trimmed.slice(opening[0].length, -4))
  return JSON.parse(trimmed)
}

const invalid = (
  stage: MagiValidationFailure["stage"],
  versionId: string,
  code: string,
  message: string,
  persona?: MagiPersona,
): never => {
  throw new MagiValidationError({ stage, versionId, code, message, ...(persona ? { persona } : {}) })
}

export const decodeMagiJudgment = (
  output: string,
  version: MagiAnswerVersion,
  persona: MagiPersona,
  round: MagiReviewRound,
): MagiJudgment => {
  let decoded: typeof judgmentWire.Type
  try {
    decoded = Schema.decodeUnknownSync(judgmentWire)(parseOutput(output))
  } catch {
    return invalid(
      "review",
      version.id,
      "judgment_format",
      "A reviewer must return an explicit approval, revision request, or withheld judgment with a reason.",
      persona,
    )
  }
  if (decoded.versionId !== version.id)
    return invalid("review", version.id, "judgment_version", "The reviewer judged a different answer version.", persona)
  if ((decoded.verdict === "approve") !== (decoded.concerns.length === 0))
    return invalid(
      "review",
      version.id,
      "judgment_inconsistent",
      "Approval cannot contain blocking concerns; revision requests and withheld judgments must explain a material concern.",
      persona,
    )
  return {
    ...decoded,
    concerns: decoded.concerns.map((concern, index) => ({
      ...concern,
      id: `${round}:${persona}:concern:${index + 1}`,
    })),
  }
}

export const judgmentsFor = (
  reviews: ReadonlyArray<MagiReview>,
  round: MagiReviewRound,
  versionId: string,
): ReadonlyArray<MagiReview> =>
  reviews.filter((review) => review.round === round && review.judgment?.versionId === versionId)

export const originalConcerns = (reviews: ReadonlyArray<MagiReview>): ReadonlyArray<MagiConcern> =>
  reviews.filter((review) => review.round === "initial").flatMap((review) => review.judgment?.concerns ?? [])

const validateResolutions = (
  resolutions: ReadonlyArray<MagiConcernResolution>,
  reviews: ReadonlyArray<MagiReview>,
  versionId: string,
) => {
  const concerns = new Set(originalConcerns(reviews).map((concern) => concern.id))
  const recorded = new Set(resolutions.map((entry) => entry.concernId))
  if (
    recorded.size !== resolutions.length ||
    recorded.size !== concerns.size ||
    [...recorded].some((id) => !concerns.has(id))
  )
    return invalid(
      "synthesis",
      versionId,
      "concerns_unaccounted",
      "Every original material concern needs a recorded response, without invented or duplicate references.",
    )
}

export const decodeMagiRevision = (
  output: string,
  original: MagiAnswerVersion,
  reviews: ReadonlyArray<MagiReview>,
  allowQuestion: boolean,
) => {
  let decoded: typeof revisionWire.Type
  let value: unknown
  try {
    value = parseOutput(output)
  } catch {
    return invalid(
      "synthesis",
      original.id,
      "revision_format",
      "The representative returned invalid JSON. The revision was not saved; completed reviews are preserved.",
    )
  }
  try {
    decoded = Schema.decodeUnknownSync(revisionWire)(value)
  } catch {
    const fields =
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.entries(revisionWire.fields).flatMap(([key, schema]) => {
            try {
              Schema.decodeUnknownSync(schema)((value as Record<string, unknown>)[key])
              return []
            } catch {
              return [key]
            }
          })
        : []
    return invalid(
      "synthesis",
      original.id,
      "revision_format",
      fields.length
        ? `The revision has missing or invalid fields: ${fields.join(", ")}. Check field types and length limits. Completed reviews are preserved.`
        : "The representative must return a JSON object containing an answer, summary, and responses to the original concerns.",
    )
  }
  if (decoded.sourceVersionId !== original.id)
    return invalid(
      "synthesis",
      original.id,
      "revision_version",
      "The representative used a different original answer version.",
    )
  const initial = judgmentsFor(reviews, "initial", original.id)
  if (initial.length !== 3 || new Set(initial.map((review) => review.persona)).size !== 3)
    return invalid(
      "synthesis",
      original.id,
      "judgments_missing",
      "All three original judgments are required before revision.",
    )
  validateResolutions(decoded.resolutions, initial, original.id)
  const { question: proposedQuestion, ...revision } = decoded
  return {
    ...revision,
    ...(allowQuestion && proposedQuestion ? { question: { ...proposedQuestion, id: createEntityId() } } : {}),
  }
}

export const decodeMagiMarkdownRevision = (response: LLMResponse, versionId: string, canAskUser: boolean) => {
  const calls = response.message.content.filter((part) => part.type === "tool-call")
  const answer = response.message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim()
  if (calls.length) {
    const call = calls[0]!
    if (
      !canAskUser ||
      calls.length !== 1 ||
      call.name !== magiQuestionToolName ||
      call.providerExecuted === true ||
      !call.id.trim() ||
      call.id.length > 2000
    )
      return invalid(
        "synthesis",
        versionId,
        "magi_question_invalid",
        "Only one available clarification tool may be called, before a user response has been received.",
      )
    try {
      const question = decodeMagiQuestion(call.input)
      return { answer, question: { ...question, id: createEntityId() }, questionCallId: call.id }
    } catch {
      return invalid(
        "synthesis",
        versionId,
        "magi_question_format",
        "The clarification needs a nonempty question and two to four bounded options.",
      )
    }
  }
  if (!answer)
    return invalid(
      "synthesis",
      versionId,
      "magi_answer_empty",
      "The original model returned no improved answer. Completed reviews are preserved.",
    )
  return { answer }
}

export const deriveMagiResult = (
  reviews: ReadonlyArray<MagiReview>,
  version: MagiAnswerVersion,
  round: MagiReviewRound,
): MagiApprovalResult => {
  const votes = judgmentsFor(reviews, round, version.id)
  if (votes.length !== 3 || new Set(votes.map((review) => review.persona)).size !== 3)
    return invalid(
      "review",
      version.id,
      "judgments_missing",
      "A final result requires one judgment from every persona on this answer version.",
    )
  const counts = { approve: 0, revise: 0, withhold: 0 }
  votes.forEach((review) => {
    counts[review.judgment!.verdict] += 1
  })
  return {
    status: counts.approve === 3 ? (version.kind === "original" ? "approved" : "approved-after-revision") : "disputed",
    round,
    versionId: version.id,
    counts,
  }
}

export const decisionForApproval = (
  state: MagiApprovalState,
  reviews: ReadonlyArray<MagiReview>,
  result: MagiApprovalResult,
): MagiDecision => {
  const version = state.versions.find((entry) => entry.id === result.versionId)!
  const votes = magiPersonas.flatMap((persona) =>
    judgmentsFor(reviews, result.round, version.id).filter((review) => review.persona === persona),
  )
  return {
    answer: version.text,
    summary:
      state.revision?.summary ??
      votes.map((review) => `${review.persona.toUpperCase()}: ${magiOpinionText(review.judgment!)}`).join("\n\n"),
    minorityReports: votes
      .filter((review) => review.judgment!.verdict !== "approve")
      .map((review) => ({
        persona: review.persona,
        report: [
          magiOpinionText(review.judgment!),
          ...review.judgment!.concerns.map(
            (concern) => `${concern.problem}\n\n${concern.impact}\n\n${concern.requirement}`,
          ),
        ].join("\n\n"),
      })),
  }
}

export const magiOpinionText = (judgment: MagiJudgment) =>
  [
    judgment.reason,
    ...(judgment.observations ?? []).map(
      (entry) => `${entry.point}\n\n${entry.implication}${entry.suggestion ? `\n\n${entry.suggestion}` : ""}`,
    ),
  ].join("\n\n")

export const validateMagiRecord = (record: MagiCheckpoint, originalText: string) => {
  if (record.protocol !== "approval-v1") {
    if (record.approval) throw new TypeError("Approval records require the approval protocol")
    return
  }
  const state = record.approval
  if (!state) throw new TypeError("Missing approval state")
  if (
    !record.prompts ||
    ([...magiPersonas, "synthesis", "input"] as const).some((name) => typeof record.prompts?.[name] !== "string")
  )
    throw new TypeError("Missing frozen approval prompts")
  Schema.decodeUnknownSync(magiApprovalStateSchema)(state)
  const original = state.versions[0]
  if (
    !original ||
    original.kind !== "original" ||
    original.text !== originalText ||
    new Set(state.versions.map((version) => version.id)).size !== state.versions.length ||
    state.versions.slice(1).some((version) => version.kind !== "revised" || version.text === original.text)
  )
    throw new TypeError("Invalid answer versions")
  const seen = new Set<string>()
  for (const review of record.reviews) {
    const version = state.versions.find((entry) => entry.id === review.judgment?.versionId)
    if (
      !version ||
      !review.round ||
      !review.judgment ||
      (review.round === "initial" && version.id !== original.id) ||
      (review.round === "final" && version.id !== state.revision?.versionId)
    )
      throw new TypeError("A judgment is bound to the wrong version or round")
    const key = `${review.round}:${review.persona}`
    if (seen.has(key)) throw new TypeError("Duplicate persona judgment")
    seen.add(key)
    const checked = decodeMagiJudgment(JSON.stringify(review.judgment), version, review.persona, review.round)
    if (review.judgment.concerns.some((entry, index) => entry.id !== checked.concerns[index]?.id))
      throw new TypeError("Invalid concern references")
  }
  if (state.revision) {
    if (
      state.revision.sourceVersionId !== original.id ||
      !state.versions.some((entry) => entry.id === state.revision!.versionId) ||
      (state.revision.versionId === original.id
        ? state.versions.length !== 1
        : state.versions[1]?.id !== state.revision.versionId) ||
      deriveMagiResult(record.reviews, original, "initial").status === "approved"
    )
      throw new TypeError("Invalid revision round")
    if (!record.revisionFormat && (!state.revision.summary || !state.revision.resolutions))
      throw new TypeError("Missing legacy revision report")
    if (state.revision.resolutions && (!record.revisionFormat || state.revision.resolutions.length))
      validateResolutions(state.revision.resolutions, record.reviews, original.id)
  } else if (state.versions.length !== 1) throw new TypeError("An unreviewed version has no revision record")
  if (state.question && deriveMagiResult(record.reviews, original, "initial").status === "approved")
    throw new TypeError("An approved original cannot require a clarification")
  if (state.question && state.revision && !record.response)
    throw new TypeError("A clarification must be answered before revision")
  if (record.response && record.response.questionId !== state.question?.id)
    throw new TypeError("A response is bound to the wrong question")
  if (record.response && !isMessageTiming(record.response)) throw new TypeError("Invalid clarification timing metadata")
  if (state.questionCallId && (!state.question || record.revisionFormat !== "markdown-v1"))
    throw new TypeError("Invalid saved clarification tool call")
  if (state.result) {
    const version = state.versions.find((entry) => entry.id === state.result!.versionId)
    if (
      !version ||
      state.result.round !== (state.revision ? "final" : "initial") ||
      state.result.versionId !== (state.revision?.versionId ?? original.id) ||
      (!state.revision && state.result.status !== "approved")
    )
      throw new TypeError("Invalid result version")
    const result = deriveMagiResult(record.reviews, version, state.result.round)
    if (
      result.status !== state.result.status ||
      result.counts.approve !== state.result.counts.approve ||
      result.counts.revise !== state.result.counts.revise ||
      result.counts.withhold !== state.result.counts.withhold
    )
      throw new TypeError("Approval result does not match the version-specific judgments")
    const decision = decisionForApproval(state, record.reviews, result)
    if (
      !record.decision ||
      record.decision.answer !== decision.answer ||
      record.decision.summary !== decision.summary ||
      record.decision.minorityReports.length !== decision.minorityReports.length ||
      record.decision.minorityReports.some(
        (entry, index) =>
          entry.persona !== decision.minorityReports[index]?.persona ||
          entry.report !== decision.minorityReports[index]?.report,
      )
    )
      throw new TypeError("The displayed answer or dissent does not match the final judgments")
  } else if (record.decision) throw new TypeError("An answer cannot be finalized without its judgments")
}
