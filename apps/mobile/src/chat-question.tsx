import { useRef, useState, type ComponentRef } from "react"
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import type { ChatQuestion, QuestionAnswers, McpApproval } from "@magi/chat/contracts"
import { chooseAnswer, emptyAnswer, questionStep, toggleCustom, writeAnswer } from "@magi/client/conversation-state"
import { useI18n } from "@magi/i18n/react"
import { Icon, IconButton, ui, useMobileTheme } from "./ui"

export function ChatChoice({ text, disabled, onPress }: { text: string; disabled?: boolean; onPress: () => void }) {
  const theme = useMobileTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        {
          borderColor: theme.border,
          backgroundColor: pressed ? theme.selection : theme.paper,
          opacity: disabled ? 0.55 : 1,
        },
      ]}
    >
      <Text style={[styles.label, { color: theme.text }]}>{text}</Text>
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
  const [index, setIndex] = useState(0)
  const [collapsed, setCollapsed] = useState(false)
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const input = useRef<ComponentRef<typeof TextInput>>(null)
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
  const { question, options, progress, draft, edit, next, submit, answers } = questionStep(questions, drafts, index)
  const go = (position: number) => {
    setIndex(position)
    setCollapsed(false)
  }
  const stepLabel = (position: number) =>
    t("Question {{current}}/{{total}}", {
      current: position + 1,
      total: questions.length,
    })
  const keepInputVisible = () => {
    if (input.current?.isFocused()) scroll.current?.scrollToEnd({ animated: false })
  }
  const disabled = busy || !progress[index]
  return (
    <View style={[styles.dock, { borderColor: theme.border, backgroundColor: theme.paper }]}>
      <View style={styles.top}>
        <Text accessibilityLiveRegion="polite" style={[ui.sectionLabel, { color: theme.secondary }]}>
          {stepLabel(index)}
        </Text>
        <Text numberOfLines={1} style={[ui.sectionLabel, { flex: 1, color: theme.secondary, marginHorizontal: 8 }]}>
          {question.header}
        </Text>
        {questions.length > 1 &&
          progress.map((answered, i) => (
            <Pressable
              key={i}
              accessibilityRole="button"
              disabled={busy}
              accessibilityLabel={`${stepLabel(i)} · ${questions[i]!.header ?? questions[i]!.text}`}
              accessibilityState={{ selected: i === index, disabled: busy }}
              onPress={() => go(i)}
              style={styles.segment}
            >
              <View
                style={{
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: i === index ? theme.accent : answered ? theme.muted : theme.border,
                }}
              />
            </Pressable>
          ))}
        <IconButton
          plain
          name={collapsed ? "chevron.up" : "chevron.down"}
          label={t(collapsed ? "Expand question" : "Collapse question")}
          disabled={busy}
          onPress={() => setCollapsed(!collapsed)}
        />
      </View>
      <ScrollView
        ref={scroll}
        key={index}
        style={{ flexGrow: 0 }}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        onLayout={keepInputVisible}
        onContentSizeChange={keepInputVisible}
      >
        <Text
          accessibilityRole="header"
          numberOfLines={collapsed ? 1 : undefined}
          style={[ui.body, { color: theme.text, fontWeight: "600", paddingHorizontal: 10 }]}
        >
          {question.text}
        </Text>
        {!collapsed && (
          <>
            <View style={styles.hint}>
              <Text style={[ui.detail, { color: theme.secondary, flexShrink: 1 }]}>
                {t(question.multiple ? "Select all that apply" : "Select one")}
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                accessibilityState={{ selected: draft.delegated }}
                onPress={() => setDrafts(edit(chooseAnswer(question, draft, null)))}
                style={styles.delegate}
              >
                {draft.delegated && <Icon name="checkmark" size={14} color={theme.accent} />}
                <Text style={[ui.detail, { color: draft.delegated ? theme.accent : theme.secondary }]}>
                  {t("Decide for me")}
                </Text>
              </Pressable>
            </View>
            {[...options, null].map((option, position) => {
              const checked = option ? draft.selected.includes(option.label) : draft.customOn
              return (
                <Pressable
                  key={position}
                  disabled={busy}
                  accessibilityRole={question.multiple ? "checkbox" : "radio"}
                  accessibilityState={{ checked, disabled: busy }}
                  onPress={() => {
                    if (option) setDrafts(edit(chooseAnswer(question, draft, option.label)))
                    else if (draft.customOn && !question.multiple) input.current?.focus()
                    else {
                      setDrafts(edit(toggleCustom(question, draft)))
                      if (!draft.customOn) requestAnimationFrame(() => input.current?.focus())
                    }
                  }}
                  style={({ pressed }) => [
                    styles.option,
                    { backgroundColor: checked || pressed ? theme.selection : theme.paper },
                  ]}
                >
                  <Icon
                    name={
                      question.multiple
                        ? checked
                          ? "checkmark.square.fill"
                          : "square"
                        : checked
                          ? "largecircle.fill.circle"
                          : "circle"
                    }
                    color={checked ? theme.accent : theme.secondary}
                    size={20}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.label, { color: theme.text, fontWeight: "500" }]}>
                      {option?.label ?? t("Type your own answer")}
                      {question.recommended === position + 1 && (
                        <Text style={[ui.sectionLabel, { color: theme.accent }]}> {t("Recommended")}</Text>
                      )}
                    </Text>
                    {!!option?.description && (
                      <Text style={[ui.detail, { color: theme.secondary }]}>{option.description}</Text>
                    )}
                  </View>
                </Pressable>
              )
            })}
            {draft.customOn && (
              <TextInput
                ref={input}
                multiline
                onFocus={keepInputVisible}
                accessibilityLabel={t("Type your own answer")}
                editable={!busy}
                maxLength={1000}
                value={draft.custom}
                onChangeText={(text) => setDrafts(edit(writeAnswer(question, draft, text)))}
                style={[styles.input, { color: theme.text, borderColor: theme.border }]}
              />
            )}
          </>
        )}
      </ScrollView>
      {!collapsed && (
        <View style={[styles.footer, { borderColor: theme.border }]}>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={onCancel}
            style={[styles.action, { marginRight: "auto" }]}
          >
            <Text style={{ color: theme.secondary }}>{t("Cancel")}</Text>
          </Pressable>
          {index > 0 && <ChatChoice text={t("Previous")} disabled={busy} onPress={() => go(index - 1)} />}
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            accessibilityState={{ disabled }}
            onPress={() => {
              if (!submit) go(next)
              else if (answers) onAnswer(answers)
            }}
            style={({ pressed }) => [
              styles.action,
              { backgroundColor: theme.button, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
            ]}
          >
            <Text style={{ color: theme.onButton, fontWeight: "600" }}>{t(submit ? "Send answers" : "Next")}</Text>
          </Pressable>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: 18 },
  dock: { maxHeight: "75%", flexShrink: 1, marginHorizontal: 10, marginBottom: 8, borderRadius: 18, borderWidth: 1 },
  top: { flexDirection: "row", alignItems: "center", paddingLeft: 18 },
  segment: { width: 26, paddingHorizontal: 2, height: 44, justifyContent: "center" },
  body: { paddingHorizontal: 8, paddingBottom: 10 },
  hint: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 10 },
  delegate: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44 },
  option: { flexDirection: "row", minHeight: 44, padding: 10, gap: 10, borderRadius: 10 },
  input: {
    fontSize: 16,
    minHeight: 44,
    maxHeight: 100,
    marginLeft: 40,
    marginRight: 10,
    marginTop: 6,
    padding: 10,
    borderWidth: 1,
    borderRadius: 10,
  },
  footer: { flexDirection: "row", flexWrap: "wrap", padding: 10, borderTopWidth: StyleSheet.hairlineWidth, gap: 8 },
  action: { minHeight: 44, paddingHorizontal: 12, justifyContent: "center", borderRadius: 12 },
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
