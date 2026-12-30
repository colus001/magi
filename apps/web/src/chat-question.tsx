import { useState } from "react"
import { Check } from "lucide-react"
import type { ChatQuestion, QuestionAnswers, McpApproval } from "@magi/chat/contracts"
import { chooseAnswer, emptyAnswer, questionAnswers, writeAnswer } from "@magi/client/conversation-state"
import { useI18n } from "@magi/i18n/react"
import { Button } from "@/components/ui/button"

export function ChatQuestionForm({
  approval,
  questions,
  busy,
  onAnswer,
  onCancel,
}: {
  questions: readonly ChatQuestion[]
  approval?: McpApproval
  busy: boolean
  onAnswer: (answers: QuestionAnswers) => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const [drafts, setDrafts] = useState(() => questions.map(emptyAnswer))
  const answers = questionAnswers(drafts)
  const instant = questions.length === 1 && !questions[0]!.multiple
  if (approval)
    return (
      <section className="chat-question mcp-approval" aria-busy={busy}>
        <strong>{t("Approve this action?")}</strong>
        <p dir="ltr">
          {approval.endpoint} · <b>{approval.tool}</b>
        </p>
        {approval.preview && (
          <>
            <p>{t("Service preview")}</p>
            <pre tabIndex={0}>{approval.preview}</pre>
          </>
        )}
        <p>{t("Data to send")}</p>
        <pre tabIndex={0} dir="ltr">
          {approval.arguments}
        </pre>
        <div className="magi-question-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={() => onAnswer([["reject"]])}>
            {t("Reject")}
          </Button>
          <Button type="button" disabled={busy} onClick={() => onAnswer([["approve"]])}>
            {t("Approve once")}
          </Button>
        </div>
      </section>
    )
  return (
    <form
      className="chat-question"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault()
        if (answers && !busy) onAnswer(answers)
      }}
    >
      {questions.map((question, index) => {
        const draft = drafts[index]!
        return (
          <fieldset key={index} disabled={busy}>
            <legend>{question.text}</legend>
            {question.multiple && <p>{t("Select all that apply")}</p>}
            <div className="chat-choices">
              {[...question.options, null].map((option, position) => {
                const selected = option === null ? draft.delegated : draft.selected.includes(option)
                return (
                  <button
                    key={position}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      const next = drafts.with(index, chooseAnswer(question, draft, option))
                      setDrafts(next)
                      if (instant) onAnswer(questionAnswers(next)!)
                    }}
                  >
                    {selected && <Check aria-hidden="true" />}
                    <span>{option ?? t("Decide for me")}</span>
                    {question.recommended === position + 1 && <small>{t("Recommended")}</small>}
                  </button>
                )
              })}
            </div>
            <input
              maxLength={1000}
              value={draft.custom}
              placeholder={t("Type your own answer")}
              aria-label={t("Type your own answer")}
              onChange={(event) => setDrafts(drafts.with(index, writeAnswer(question, draft, event.target.value)))}
            />
          </fieldset>
        )
      })}
      <div className="magi-question-actions">
        {(!instant || answers) && (
          <Button type="submit" disabled={!answers || busy}>
            {t("Send answers")}
          </Button>
        )}
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          {t("Cancel")}
        </Button>
      </div>
    </form>
  )
}
