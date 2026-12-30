import { useState } from "react"
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { ChatQuestion, QuestionAnswers, McpApproval } from "@magi/chat/contracts"
import {
  chooseAnswer,
  emptyAnswer,
  questionAnswers,
  writeAnswer,
  type QuestionDraft,
} from "@magi/client/conversation-state"
import { useI18n } from "@magi/i18n/react"
import { Icon, ui, useMobileTheme } from "./ui"

export function ChatChoice({
  text,
  selected,
  recommended,
  disabled,
  onPress,
}: {
  text: string
  selected?: boolean
  recommended?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        {
          borderColor: selected ? theme.accent : theme.border,
          backgroundColor: pressed || selected ? theme.selection : theme.paper,
          opacity: disabled ? 0.55 : 1,
        },
      ]}
    >
      {selected && <Icon name="checkmark" color={theme.accent} size={15} />}
      <Text style={[styles.label, { color: theme.text }]}>{text}</Text>
      {recommended && <Text style={[ui.sectionLabel, { color: theme.accent }]}>{t("Recommended")}</Text>}
    </Pressable>
  )
}

export function ChatQuestionForm({
  approval,
  questions,
  busy,
  onAnswer,
  onCancel,
}: {
  questions: readonly ChatQuestion[]
  approval?: McpApproval
  busy?: boolean
  onAnswer: (answers: QuestionAnswers) => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const theme = useMobileTheme()
  const [drafts, setDrafts] = useState(() => questions.map(emptyAnswer))
  const answers = questionAnswers(drafts)
  const instant = questions.length === 1 && !questions[0]!.multiple
  if (approval)
    return (
      <View style={styles.form}>
        <Text accessibilityRole="header" style={[ui.body, { color: theme.text, fontWeight: "600" }]}>
          {t("Approve this action?")}
        </Text>
        <Text style={[ui.detail, { color: theme.secondary }]}>
          {approval.endpoint} · {approval.tool}
        </Text>
        {approval.preview && (
          <>
            <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("Service preview")}</Text>
            <Text selectable style={[ui.detail, { color: theme.text }]}>
              {approval.preview}
            </Text>
          </>
        )}
        <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("Data to send")}</Text>
        <Text
          selectable
          style={[ui.detail, { color: theme.text, backgroundColor: theme.surface, padding: 12, borderRadius: 10 }]}
        >
          {approval.arguments}
        </Text>
        <View style={styles.choices}>
          <ChatChoice text={t("Reject")} disabled={busy} onPress={() => onAnswer([["reject"]])} />
          <ChatChoice text={t("Approve once")} disabled={busy} onPress={() => onAnswer([["approve"]])} />
        </View>
      </View>
    )
  const edit = (index: number, draft: QuestionDraft, submit = false) => {
    const next = drafts.map((item, i) => (i === index ? draft : item))
    setDrafts(next)
    if (submit) onAnswer(questionAnswers(next)!)
  }
  return (
    <View style={styles.form}>
      {questions.map((question, index) => {
        const draft = drafts[index]!
        return (
          <View key={index} style={styles.group}>
            <Text accessibilityRole="header" style={[ui.body, { color: theme.text, fontWeight: "600" }]}>
              {question.text}
            </Text>
            {question.multiple && (
              <Text style={[ui.detail, { color: theme.secondary }]}>{t("Select all that apply")}</Text>
            )}
            <View style={styles.choices}>
              {[...question.options, null].map((option, position) => (
                <ChatChoice
                  key={position}
                  text={option ?? t("Decide for me")}
                  disabled={busy}
                  selected={option === null ? draft.delegated : draft.selected.includes(option)}
                  recommended={question.recommended === position + 1}
                  onPress={() => edit(index, chooseAnswer(question, draft, option), instant)}
                />
              ))}
            </View>
            <TextInput
              accessibilityLabel={`${question.text} · ${t("Type your own answer")}`}
              editable={!busy}
              maxLength={1000}
              placeholder={t("Type your own answer")}
              placeholderTextColor={theme.secondary}
              value={draft.custom}
              onChangeText={(text) => edit(index, writeAnswer(question, draft, text))}
              style={[styles.choice, { color: theme.text, borderColor: theme.border, fontSize: 16 }]}
            />
          </View>
        )
      })}
      <View style={styles.choices}>
        {(!instant || answers) && (
          <ChatChoice
            text={t("Send answers")}
            disabled={busy || !answers}
            onPress={() => answers && onAnswer(answers)}
          />
        )}
        <ChatChoice text={t("Cancel")} disabled={busy} onPress={onCancel} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: 18 },
  group: { gap: 10 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: {
    minHeight: 44,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  label: { flexShrink: 1, fontSize: 16, lineHeight: 22 },
})
