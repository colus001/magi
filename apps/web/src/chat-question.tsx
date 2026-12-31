import { useId, useLayoutEffect, useRef, useState } from "react"
import { ArrowRight, Check, ChevronDown, ChevronUp } from "lucide-react"
import type { ChatQuestion, QuestionAnswers, McpApproval } from "@magi/chat/contracts"
import { chooseAnswer, emptyAnswer, questionStep, toggleCustom, writeAnswer } from "@magi/client/conversation-state"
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
  const [index, setIndex] = useState(0)
  const [collapsed, setCollapsed] = useState(false)
  const title = useId()
  const body = useRef<HTMLDivElement>(null)
  const custom = useRef<HTMLButtonElement>(null)
  const focusInput = useRef(false)
  const { question, options, draft, progress, answers, next, submit, edit } = questionStep(questions, drafts, index)
  useLayoutEffect(() => {
    const panel = body.current
    if (!panel || collapsed) return
    panel.scrollTop = 0
    const selected = panel.querySelector<HTMLButtonElement>('[aria-checked="true"], [aria-pressed="true"]')
    const first = panel.querySelector<HTMLButtonElement>(".question-option")
    if (!document.querySelector('[aria-modal="true"]')) (selected ?? first)?.focus({ preventScroll: true })
  }, [index, collapsed])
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
  const go = (position: number) => {
    setIndex(position)
    setCollapsed(false)
  }
  const advance = () => {
    if (busy || !progress[index]) return
    if (!submit) go(next)
    else if (answers) onAnswer(answers)
  }
  const stepLabel = (position: number) =>
    t("Question {{current}}/{{total}}", {
      current: position + 1,
      total: questions.length,
    })
  const role = question.multiple ? "checkbox" : "radio"
  return (
    <section
      className="chat-question question-dock"
      aria-labelledby={title}
      aria-busy={busy}
      onKeyDown={(event) => {
        if (busy || event.nativeEvent.isComposing || event.defaultPrevented) return
        if (event.key === "Escape") {
          event.preventDefault()
          if (event.target instanceof HTMLTextAreaElement) custom.current?.focus()
          else if (!event.repeat) onCancel()
        } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !collapsed) {
          event.preventDefault()
          if (!event.repeat) advance()
        } else if (event.target instanceof HTMLButtonElement && event.target.matches(".question-option")) {
          const rows = Array.from(body.current!.querySelectorAll<HTMLButtonElement>(".question-option"))
          const position = rows.indexOf(event.target)
          const moves: Record<string, number> = {
            ArrowDown: position + 1,
            ArrowRight: position + 1,
            ArrowUp: position - 1,
            ArrowLeft: position - 1,
            Home: 0,
            End: rows.length - 1,
          }
          const target = moves[event.key]
          if (target !== undefined) {
            event.preventDefault()
            rows[target]?.focus()
          }
        }
      }}
    >
      <div className="question-top">
        <span aria-live="polite">{stepLabel(index)}</span>
        <strong>{question.header}</strong>
        {questions.length > 1 &&
          progress.map((answered, i) => (
            <button
              type="button"
              key={i}
              className="question-segment"
              aria-label={`${stepLabel(i)} · ${questions[i]!.header ?? questions[i]!.text}`}
              aria-current={i === index ? "step" : undefined}
              data-answered={answered}
              title={questions[i]!.header ?? questions[i]!.text}
              onClick={() => go(i)}
              disabled={busy}
            />
          ))}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-expanded={!collapsed}
          aria-label={t(collapsed ? "Expand question" : "Collapse question")}
          disabled={busy}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronUp /> : <ChevronDown />}
        </Button>
      </div>
      <div className="question-body" key={index} ref={body}>
        <h3 id={title} className={collapsed ? "truncate" : undefined}>
          {question.text}
        </h3>
        {!collapsed && (
          <>
            <div className="question-hint">
              <span>{t(question.multiple ? "Select all that apply" : "Select one")}</span>
              <button
                type="button"
                aria-pressed={draft.delegated}
                disabled={busy}
                onClick={() => setDrafts(edit(chooseAnswer(question, draft, null)))}
              >
                {draft.delegated && <Check aria-hidden="true" size={14} />}
                {t("Decide for me")}
              </button>
            </div>
            <div role={question.multiple ? "group" : "radiogroup"} aria-labelledby={title}>
              {options.map(({ label, description }, position) => (
                <button
                  type="button"
                  key={label}
                  className="question-option"
                  role={role}
                  aria-checked={draft.selected.includes(label)}
                  disabled={busy}
                  onClick={() => setDrafts(edit(chooseAnswer(question, draft, label)))}
                >
                  <span className="question-mark" aria-hidden="true">
                    {question.multiple && <Check />}
                  </span>
                  <span>
                    {label}
                    {question.recommended === position + 1 && <small>{t("Recommended")}</small>}
                    {description && <span className="question-description">{description}</span>}
                  </span>
                </button>
              ))}
              <div className="question-custom">
                <button
                  type="button"
                  className="question-option"
                  ref={custom}
                  role={role}
                  aria-checked={draft.customOn}
                  disabled={busy}
                  onClick={() => {
                    if (draft.customOn && !question.multiple) body.current?.querySelector("textarea")?.focus()
                    else {
                      focusInput.current = !draft.customOn
                      setDrafts(edit(toggleCustom(question, draft)))
                    }
                  }}
                >
                  <span className="question-mark" aria-hidden="true">
                    {question.multiple && <Check />}
                  </span>
                  {t("Type your own answer")}
                </button>
                {draft.customOn && (
                  <textarea
                    ref={(element) => {
                      if (element && focusInput.current) {
                        focusInput.current = false
                        element.focus()
                      }
                    }}
                    rows={1}
                    maxLength={1000}
                    disabled={busy}
                    value={draft.custom}
                    aria-label={t("Type your own answer")}
                    onChange={(event) => setDrafts(edit(writeAnswer(question, draft, event.target.value)))}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.metaKey &&
                        !event.ctrlKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault()
                        custom.current?.focus()
                      }
                    }}
                  />
                )}
              </div>
            </div>
          </>
        )}
      </div>
      {!collapsed && (
        <div className="question-footer">
          <Button type="button" variant="ghost" size="lg" disabled={busy} onClick={onCancel} aria-keyshortcuts="Escape">
            {t("Cancel")}
          </Button>
          {index > 0 && (
            <Button type="button" variant="outline" size="lg" disabled={busy} onClick={() => go(index - 1)}>
              {t("Previous")}
            </Button>
          )}
          <Button
            type="button"
            size="lg"
            disabled={busy || !progress[index]}
            onClick={advance}
            aria-keyshortcuts="Meta+Enter Control+Enter"
          >
            {t(submit ? "Send answers" : "Next")}
            {!submit && <ArrowRight aria-hidden="true" />}
          </Button>
        </div>
      )}
    </section>
  )
}
