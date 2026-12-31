import type { ToolDefinition } from "@magi/llm"
import {
  isSuggestions,
  questionOptions,
  type JsonValue,
  type ResumeRunRequest,
  type RunRecord,
  type RunCheckpoint,
} from "./contracts"
import { resumedMagiCheckpoint } from "./magi-state"
import { prompt } from "./prompt"

const option = { type: "string", minLength: 1, maxLength: 120 }
export const questionTool: ToolDefinition.Input = {
  name: "question",
  description: prompt("question"),
  inputSchema: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          properties: {
            header: { type: "string", minLength: 1, maxLength: 30 },
            text: { type: "string", minLength: 1, maxLength: 500 },
            options: {
              type: "array",
              minItems: 2,
              maxItems: 6,
              items: {
                type: "object",
                properties: {
                  label: option,
                  description: { type: "string", minLength: 1, maxLength: 240 },
                },
                required: ["label", "description"],
                additionalProperties: false,
              },
            },
            multiple: { type: "boolean" },
            recommended: { type: "integer", minimum: 0, maximum: 6 },
          },
          required: ["header", "text", "options", "multiple", "recommended"],
          additionalProperties: false,
        },
      },
    },
    required: ["questions"],
    additionalProperties: false,
  },
}

export const suggestionTool: ToolDefinition.Input = {
  name: "suggestion",
  description: prompt("suggestion"),
  inputSchema: {
    type: "object",
    properties: { prompts: { type: "array", minItems: 1, maxItems: 3, items: option } },
    required: ["prompts"],
    additionalProperties: false,
  },
}

export const suggestionPrompts = (input: unknown) =>
  typeof input === "object" && input && "prompts" in input && isSuggestions(input.prompts)
    ? input.prompts.map((item) => item.trim())
    : undefined

export function interactionResult(
  name: string,
  input: unknown,
  toolCallId: string,
  question?: RunCheckpoint["question"],
): { result: JsonValue } | undefined {
  if (name === "suggestion") return { result: { displayedAfterAnswer: !!suggestionPrompts(input) } }
  if (name !== "question") return undefined
  if (question?.toolCallId === toolCallId && question.answers) return { result: { answers: question.answers } }
  return { result: { error: "question_unavailable" } }
}

export class QuestionResponseError extends TypeError {}

export function resumedCheckpoint(run: RunRecord, input: ResumeRunRequest) {
  const response = input.questionResponse
  const checkpoint = run.checkpoint
  if (run.pauseReason !== "question" || checkpoint?.question?.answers) {
    if (response) throw new QuestionResponseError("No question is awaiting a response")
    return resumedMagiCheckpoint(run, input)
  }
  const pending = checkpoint?.question
  if (
    !pending ||
    !response ||
    pending.toolCallId !== response.toolCallId ||
    (pending.approval &&
      !["approve", "reject"].some(
        (decision) =>
          response.answers.length === 1 && response.answers[0]?.length === 1 && response.answers[0][0] === decision,
      )) ||
    pending.questions.length !== response.answers.length ||
    pending.questions.some((question, index) => {
      const answer = response.answers[index]
      const labels = questionOptions(question).map(({ label }) => label)
      return (
        answer &&
        ((!question.multiple && answer.length > 1) || answer.filter((item) => !labels.includes(item)).length > 1)
      )
    })
  )
    throw new QuestionResponseError("Answer the current questions before continuing")
  return { ...checkpoint, question: { ...pending, answers: response.answers } }
}
