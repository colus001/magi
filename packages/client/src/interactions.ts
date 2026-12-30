import {
  isQuestionInput,
  isSuggestions,
  type ChatQuestion,
  type QuestionAnswers,
  type RunRecord,
} from "@magi/chat/contracts"
import type { TranscriptMessage } from "./conversation-state"

export function pendingQuestion(run?: RunRecord) {
  const pending = run?.checkpoint?.question
  if (
    run?.status === "paused" &&
    run.pauseReason === "question" &&
    pending &&
    !pending.answers &&
    isQuestionInput(pending)
  )
    return pending
}

export function latestSuggestions(transcript: readonly TranscriptMessage[]) {
  const last = transcript.at(-1)
  if (last?.message.role !== "assistant" || last.message.status !== "complete" || last.magiReview) return []
  return last.parts
    .flatMap(({ content }) =>
      content.type === "text" && isSuggestions(content.suggestions) ? content.suggestions : [],
    )
    .slice(0, 3)
}

export interface QuestionDraft {
  readonly selected: readonly string[]
  readonly custom: string
  readonly delegated: boolean
}

export const emptyAnswer = (): QuestionDraft => ({ selected: [], custom: "", delegated: false })

export function chooseAnswer(question: ChatQuestion, draft: QuestionDraft, option: string | null): QuestionDraft {
  if (option === null) return { ...emptyAnswer(), delegated: true }
  if (!question.multiple) return { ...emptyAnswer(), selected: [option] }
  return {
    ...draft,
    delegated: false,
    selected: draft.selected.includes(option)
      ? draft.selected.filter((item) => item !== option)
      : [...draft.selected, option],
  }
}

export function writeAnswer(question: ChatQuestion, draft: QuestionDraft, custom: string): QuestionDraft {
  return { selected: question.multiple ? draft.selected : [], custom, delegated: false }
}

export function questionAnswers(drafts: readonly QuestionDraft[]): QuestionAnswers | undefined {
  const answers = drafts.map(({ delegated, selected, custom }) =>
    delegated ? null : [...new Set([...selected, custom.trim()].filter(Boolean))],
  )
  return answers.every((answer) => answer === null || answer.length) ? answers : undefined
}
