import { useEffect, useState } from "react"
import { Alert, ScrollView, Switch, Text, View } from "react-native"
import {
  isValidSystemPrompt,
  magiPersonas,
  magiApprovalStrictnessLevels,
  isMagiSettings,
  supportedModelVariants,
  type MagiPersona,
  type MagiSettings,
  type PreferenceMemory,
  type UpdateChatSettingsRequest,
} from "@magi/chat/contracts"
import { sameModel } from "@magi/client/model-options"
import { useI18n } from "@magi/i18n/react"
import type { ChatWorkspace, WorkspaceState } from "./chat-workspace"
import { chatErrorMessage } from "./conversation-view"
import { ModelPicker } from "./chat-composer"
import { SettingsAction, SettingsField, SettingsNote } from "./settings-controls"
import { ui, useMobileTheme } from "./ui"

export function InstructionSettings({
  state,
  workspace,
  local,
}: {
  readonly state: WorkspaceState
  readonly workspace: ChatWorkspace
  readonly local: boolean
}) {
  const { t } = useI18n()
  const conversationId = state.route.kind === "conversation" ? state.route.id : undefined
  const topicId =
    state.route.kind === "topic"
      ? state.route.id
      : state.route.kind === "draft"
        ? state.route.topicId
        : state.conversations.find((item) => item.id === conversationId)?.topicId
  const topic = state.topics.find((item) => item.id === topicId)
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.section}>
      <SettingsNote>
        {t(
          "Effective instructions apply Magi's system prompt, then global, then topic, then local session instructions when set. Changes apply to new runs and retries.",
        )}
      </SettingsNote>
      <PromptEditor
        key={`global:${state.settings?.globalSystemPrompt ?? ""}`}
        label={t("Global instructions")}
        value={state.settings?.globalSystemPrompt ?? ""}
        save={(value) => workspace.saveSettings({ globalSystemPrompt: value || null })}
      />
      {topic ? (
        <PromptEditor
          key={`${topic.id}:${topic.updatedAt}`}
          label={`${t("Topic instructions")} · ${topic.title}`}
          value={topic.systemPrompt ?? ""}
          save={(value) => workspace.saveTopicInstructions(topic.id, value || null)}
        />
      ) : null}
      {local && conversationId ? (
        <SessionInstructions key={conversationId} workspace={workspace} id={conversationId} />
      ) : null}
      {state.settings?.memory && <MemorySettings memory={state.settings.memory} workspace={workspace} />}
    </ScrollView>
  )
}

function MemorySettings({ memory, workspace }: { memory: PreferenceMemory; workspace: ChatWorkspace }) {
  const { t } = useI18n()
  const theme = useMobileTheme()
  const [busy, setBusy] = useState(false)
  const save = async (input: UpdateChatSettingsRequest) => {
    if (busy) return
    setBusy(true)
    try {
      await workspace.saveSettings(input)
    } catch (error) {
      Alert.alert(t("Could not save the change"), chatErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <View style={{ gap: 12, paddingVertical: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text style={[ui.sectionLabel, { flex: 1, color: theme.secondary }]}>{t("Automatic memory")}</Text>
        <Switch
          accessibilityLabel={t("Automatic memory")}
          value={memory.enabled}
          disabled={busy}
          onValueChange={(enabled) => void save({ memoryEnabled: enabled })}
        />
      </View>
      <SettingsNote>
        {t(
          "Remember preferences on this server and share them with the selected model in future chats. Turning this off pauses saving and use.",
        )}
      </SettingsNote>
      {!memory.entries.length && <SettingsNote>{t("No saved preferences yet.")}</SettingsNote>}
      {memory.entries.map(({ id, text }) => (
        <View key={id} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Text style={[ui.body, { flex: 1, color: theme.text }]}>{text}</Text>
          <SettingsAction
            label={t("Forget")}
            accessibilityLabel={`${t("Forget")}: ${text}`}
            disabled={busy}
            onPress={() =>
              Alert.alert(t("Forget this preference?"), `${text}\n\n${t("Past messages will remain.")}`, [
                { text: t("Cancel"), style: "cancel" },
                { text: t("Forget"), style: "destructive", onPress: () => void save({ forgetMemory: id }) },
              ])
            }
          />
        </View>
      ))}
    </View>
  )
}

function SessionInstructions({
  workspace,
  id,
}: {
  readonly workspace: ChatWorkspace
  readonly id: Parameters<ChatWorkspace["api"]["getLocalSessionInstructions"]>[0]
}) {
  const { t } = useI18n()
  const [value, setValue] = useState<string>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let active = true
    void workspace.api
      .getLocalSessionInstructions(id)
      .then((result) => {
        if (active) {
          setValue(result.sessionPrompt ?? "")
          setError("")
        }
      })
      .catch((reason) => {
        if (active) setError(chatErrorMessage(reason))
      })
    return () => {
      active = false
    }
  }, [workspace, id, revision])
  return value !== undefined ? (
    <PromptEditor
      label={t("Local session instructions")}
      value={value}
      save={async (next) => {
        await workspace.api.updateLocalSessionInstructions(id, next || null)
      }}
    />
  ) : (
    <>
      <SettingsNote error={Boolean(error)}>{error || t("Loading...")}</SettingsNote>
      {error ? <SettingsAction label={t("Try again")} onPress={() => setRevision((current) => current + 1)} /> : null}
    </>
  )
}

function PromptEditor({
  label,
  value,
  save,
}: {
  readonly label: string
  readonly value: string
  readonly save: (value: string) => Promise<void>
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(value)
  const [saved, setSaved] = useState(value)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  return (
    <View style={{ gap: 12, paddingVertical: 12 }}>
      <SettingsField
        label={label}
        multiline
        value={draft}
        editable={!busy}
        onChangeText={(text) => {
          setDraft(text)
          setNotice("")
        }}
      />
      {!isValidSystemPrompt(draft) ? (
        <SettingsNote error>{t("Instructions exceed the 16 KiB limit.")}</SettingsNote>
      ) : null}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
      {notice ? <SettingsNote>{notice}</SettingsNote> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <SettingsAction label={t("Reset instructions")} disabled={busy || !draft} onPress={() => setDraft("")} />
        <SettingsAction
          label={t(busy ? "Saving…" : "Save changes")}
          disabled={busy || !isValidSystemPrompt(draft) || draft === saved}
          onPress={() => {
            setBusy(true)
            setError("")
            void save(draft)
              .then(() => {
                setSaved(draft)
                setNotice(t("Instructions saved."))
              })
              .catch((reason) => setError(chatErrorMessage(reason)))
              .finally(() => setBusy(false))
          }}
        />
      </View>
    </View>
  )
}

export function MagiSettingsPanel({
  state,
  workspace,
}: {
  readonly state: WorkspaceState
  readonly workspace: ChatWorkspace
}) {
  const { t } = useI18n()
  const theme = useMobileTheme()
  const [draft, setDraft] = useState<Partial<MagiSettings>>(state.settings?.magi ?? {})
  const [picker, setPicker] = useState<MagiPersona>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  return (
    <>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.section}>
        <SettingsNote>
          {t("Three AI agents review an answer for evidence, practical consequences, and overlooked assumptions.")}
        </SettingsNote>
        <SettingsAction
          label={t("Refresh models")}
          disabled={busy}
          onPress={() => {
            setBusy(true)
            setError("")
            void workspace.api
              .getCatalog(true)
              .then(() => workspace.load())
              .catch((reason) => setError(chatErrorMessage(reason)))
              .finally(() => setBusy(false))
          }}
        />
        {magiPersonas.map((persona) => {
          const member = draft[persona]
          const approvalStrictness = member?.approvalStrictness ?? draft.approvalStrictness ?? "balanced"
          const model = state.models.find((item) => sameModel(item.selection, member?.model))
          return (
            <View key={persona} style={{ gap: 12, paddingVertical: 12 }}>
              <Text accessibilityRole="header" style={[ui.sectionLabel, { color: theme.text }]}>
                {persona.toUpperCase()}
              </Text>
              <SettingsNote>
                {t(
                  persona === "melchior"
                    ? "Evidence, logic, and what we can actually know."
                    : persona === "balthasar"
                      ? "Your goals, the people affected, and practical consequences."
                      : "Hidden assumptions, overlooked possibilities, and another way forward.",
                )}
              </SettingsNote>
              <SettingsAction
                accessibilityLabel={`${persona.toUpperCase()} · ${t("Choose model")}`}
                label={model?.label ?? member?.model.model ?? t("Choose model")}
                disabled={busy}
                onPress={() => setPicker(persona)}
              />
              {member ? (
                <>
                  <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("Reasoning")}</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {supportedModelVariants(member.model, model?.metadata).map((variant) => (
                      <SettingsAction
                        key={variant}
                        accessibilityLabel={`${persona.toUpperCase()} · ${t("Reasoning")} · ${variant}`}
                        selected={(member.variant ?? "default") === variant}
                        label={`${(member.variant ?? "default") === variant ? "✓ " : ""}${variant === "default" ? t("Default") : variant}`}
                        disabled={busy}
                        onPress={() =>
                          setDraft((current) => ({
                            ...current,
                            [persona]: { ...member, variant: variant === "default" ? undefined : variant },
                          }))
                        }
                      />
                    ))}
                  </View>
                  <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("Approval strictness")}</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {magiApprovalStrictnessLevels.map((level) => (
                      <SettingsAction
                        key={level}
                        accessibilityLabel={`${persona.toUpperCase()} · ${t("Approval strictness")} · ${t(level === "lenient" ? "Lenient" : level === "balanced" ? "Balanced" : "Strict")}`}
                        label={t(level === "lenient" ? "Lenient" : level === "balanced" ? "Balanced" : "Strict")}
                        selected={approvalStrictness === level}
                        disabled={busy}
                        onPress={() => {
                          setDraft((current) => ({
                            ...current,
                            [persona]: { ...current[persona]!, approvalStrictness: level },
                          }))
                          setNotice("")
                        }}
                      />
                    ))}
                  </View>
                  <SettingsNote>
                    {t(
                      approvalStrictness === "lenient"
                        ? "Approve a sound, useful core despite tolerable weaknesses."
                        : approvalStrictness === "strict"
                          ? "Block approval on consequential evidence gaps or unresolved counterarguments."
                          : "Require adequate support for key premises and conclusions.",
                    )}
                  </SettingsNote>
                  <SettingsField
                    label={t("Additional instructions")}
                    accessibilityLabel={`${persona.toUpperCase()} · ${t("Additional instructions")}`}
                    multiline
                    value={member.instructions ?? ""}
                    editable={!busy}
                    onChangeText={(instructions) =>
                      setDraft((current) => ({ ...current, [persona]: { ...member, instructions } }))
                    }
                  />
                  <SettingsAction
                    label={t("Reset instructions")}
                    disabled={busy || !member.instructions}
                    onPress={() =>
                      setDraft((current) => ({ ...current, [persona]: { ...member, instructions: undefined } }))
                    }
                  />
                  {!isValidSystemPrompt(member.instructions ?? "") ? (
                    <SettingsNote error>{t("Instructions exceed the 16 KiB limit.")}</SettingsNote>
                  ) : null}
                </>
              ) : null}
            </View>
          )
        })}
        {error ? <SettingsNote error>{error}</SettingsNote> : null}
        {notice ? <SettingsNote>{notice}</SettingsNote> : null}
        <SettingsAction
          label={t(busy ? "Saving…" : "Save changes")}
          disabled={busy || !isMagiSettings(draft)}
          onPress={() => {
            if (!isMagiSettings(draft)) return
            setBusy(true)
            setError("")
            setNotice("")
            void workspace
              .saveSettings({ magi: draft })
              .then(() => setNotice(t("Council saved. Changes apply to the next review.")))
              .catch((reason) => setError(chatErrorMessage(reason)))
              .finally(() => setBusy(false))
          }}
        />
      </ScrollView>
      <ModelPicker
        open={Boolean(picker)}
        models={state.models}
        selection={picker ? draft[picker]?.model : undefined}
        onClose={() => setPicker(undefined)}
        onSelect={(model) => {
          if (picker && model)
            setDraft((current) => ({ ...current, [picker]: { ...current[picker], model, variant: undefined } }))
          setNotice("")
          setPicker(undefined)
        }}
      />
    </>
  )
}
