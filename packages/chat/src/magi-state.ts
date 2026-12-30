import {
  canStartMagiReview,
  magiQuestion,
  magiApprovalProtocol,
  type ConversationSnapshot,
  type MagiSettings,
  type RetryRunRequest,
  type RunCheckpoint,
  type RunRecord,
  type ResumeRunRequest,
} from "./contracts"
import { prompt } from "./prompt"

export class MagiReviewConflictError extends Error {
  readonly code = "magi_review_conflict"
  constructor() {
    super("This answer already has a MAGI review, or is itself a MAGI result. Continue an unfinished review instead.")
    this.name = "MagiReviewConflictError"
  }
}

export const createMagiCheckpoint = (
  settings: MagiSettings | undefined,
  source: RunRecord,
  snapshot: Pick<ConversationSnapshot, "messages" | "revertBoundaries" | "runs">,
): RunCheckpoint => {
  if (!canStartMagiReview(snapshot, source.id)) throw new MagiReviewConflictError()
  if (!settings) throw new TypeError("Configure all three Magi personas in Settings > Magi first")
  const original = snapshot.messages.find(({ message }) => message.id === source.assistantMessageId)!
  const reviewerPrompt = (persona: "melchior" | "balthasar" | "casper") => {
    const level = settings[persona].approvalStrictness ?? settings.approvalStrictness ?? "balanced"
    return `${prompt("magi-assessment")}\n\n${prompt(`magi-approval-${level}`)}\n\n${prompt(`magi-${persona}`)}`
  }
  return {
    phase: "before-provider",
    modelSteps: 0,
    toolCallCount: 0,
    synthesisRequested: false,
    inactivityRetryUsed: false,
    afterSequence: 0,
    partialMessageIds: [],
    magi: {
      protocol: magiApprovalProtocol,
      revisionFormat: "markdown-v1",
      sourceRunId: source.id,
      settings,
      reviews: [],
      approval: {
        versions: [
          {
            id: original.message.id,
            kind: "original",
            text: original.parts.flatMap(({ content }) => (content.type === "text" ? [content.text] : [])).join("\n\n"),
          },
        ],
      },
      prompts: {
        melchior: reviewerPrompt("melchior"),
        balthasar: reviewerPrompt("balthasar"),
        casper: reviewerPrompt("casper"),
        synthesis: prompt("magi-revision"),
        questionTool: prompt("magi-question-tool"),
        input: prompt("magi-input"),
      },
    },
  }
}

export const magiRetryModelMatches = (input: RetryRunRequest, source: RunRecord) =>
  !input.magi ||
  (input.model.provider === source.model.provider &&
    input.model.model === source.model.model &&
    input.model.protocol === source.model.protocol &&
    !input.variant)

export const resumedMagiCheckpoint = (run: RunRecord, input: ResumeRunRequest): RunCheckpoint | undefined => {
  const magi = run.checkpoint?.magi
  const question = magi && magiQuestion(magi)
  if (input.magiResponse && (!magi || !question || magi.response || question.id !== input.magiResponse.questionId))
    throw new TypeError("This Magi question is no longer awaiting a response")
  if (question && !magi?.response && !input.magiResponse)
    throw new TypeError("Answer the Magi question or choose to finish with current information")
  if (!run.checkpoint || !magi) return run.checkpoint
  const upgrade =
    magi.protocol === magiApprovalProtocol && !magi.revisionFormat && magi.prompts && !magi.approval?.revision
  return {
    ...run.checkpoint,
    magi: {
      ...magi,
      ...(upgrade
        ? {
            revisionFormat: "markdown-v1" as const,
            previousRevisionPrompt: magi.prompts!.synthesis,
            prompts: {
              ...magi.prompts!,
              synthesis: prompt("magi-revision"),
              questionTool: prompt("magi-question-tool"),
            },
          }
        : {}),
      ...(input.magiResponse ? { response: input.magiResponse } : {}),
    },
  }
}
