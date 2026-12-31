import {
  isQuestionInput,
  isSuggestions,
  questionOption,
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
  readonly customOn: boolean
  readonly delegated: boolean
}

export const emptyAnswer = (): QuestionDraft => ({ selected: [], custom: "", customOn: false, delegated: false })

export function chooseAnswer(question: ChatQuestion, draft: QuestionDraft, option: string | null): QuestionDraft {
  if (option === null) return { ...emptyAnswer(), custom: draft.custom, delegated: !draft.delegated }
  if (!question.multiple) return { ...emptyAnswer(), custom: draft.custom, selected: [option] }
  return {
    ...draft,
    delegated: false,
    selected: draft.selected.includes(option)
      ? draft.selected.filter((item) => item !== option)
      : [...draft.selected, option],
  }
}

export function writeAnswer(question: ChatQuestion, draft: QuestionDraft, custom: string): QuestionDraft {
  return { selected: question.multiple ? draft.selected : [], custom, customOn: true, delegated: false }
}

export function toggleCustom(question: ChatQuestion, draft: QuestionDraft): QuestionDraft {
  return draft.customOn && question.multiple
    ? { ...draft, customOn: false }
    : writeAnswer(question, draft, draft.custom)
}

function answer({ delegated, selected, custom, customOn }: QuestionDraft) {
  if (delegated) return null
  return customOn && custom.trim() ? [...new Set([...selected, custom.trim()])] : selected
}

const answered = (draft: QuestionDraft) =>
  draft.delegated || draft.selected.length > 0 || (draft.customOn && !!draft.custom.trim())

export function questionAnswers(drafts: readonly QuestionDraft[]): QuestionAnswers | undefined {
  return drafts.every(answered) ? drafts.map(answer) : undefined
}

export function questionStep(questions: readonly ChatQuestion[], drafts: readonly QuestionDraft[], index: number) {
  const question = questions[index]!
  const draft = drafts[index]!
  const progress = drafts.map(answered)
  const last = index === drafts.length - 1
  const missing = progress.indexOf(false)
  return {
    question,
    draft,
    progress,
    options: question.options.map(questionOption),
    next: last ? missing : index + 1,
    submit: last && (missing === -1 || missing === index),
    answers: questionAnswers(drafts),
    edit: (value: QuestionDraft) => drafts.map((item, i) => (i === index ? value : item)),
  }
}
