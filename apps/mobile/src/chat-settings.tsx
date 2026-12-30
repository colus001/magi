import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from "react"
import { Stack, useRouter } from "expo-router"
import { useHeaderHeight } from "expo-router/react-navigation"
import { SafeAreaView } from "react-native-safe-area-context"
import {
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"
import { magiSourceUrl } from "@magi/chat/contracts"
import { languageNames, locales } from "@magi/i18n"
import { useI18n } from "@magi/i18n/react"
import { sameModel } from "@magi/client/model-options"
import { useConnection, useChatWorkspace } from "./connection-context"
import { chatErrorMessage } from "./conversation-view"
import { ModelPicker } from "./chat-composer"
import { Icon, Sheet, ui, useMobileTheme } from "./ui"
import { ProviderSettings } from "./provider-settings"
import { InstructionSettings, MagiSettingsPanel } from "./instruction-settings"
import { ArchiveSettings } from "./archive-settings"
import { McpSettings } from "./mcp-settings"
import { SettingsAction, SettingsNote } from "./settings-controls"

const sections = [
  { id: "providers", label: "Providers", icon: "key" },
  { id: "mcp", label: "MCP", icon: "link" },
  { id: "instructions", label: "Instructions", icon: "text.alignleft" },
  { id: "magi", label: "Magi", icon: "circle.hexagongrid" },
  { id: "files", label: "Import & export", icon: "square.and.arrow.up" },
] as const
export type SettingsSection = (typeof sections)[number]["id"]
export const isSettingsSection = (value: unknown): value is SettingsSection =>
  sections.some((section) => section.id === value)

export function ChatSettings({
  section,
  focusServer = false,
}: {
  readonly section?: SettingsSection
  readonly focusServer?: boolean
}) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  const router = useRouter()
  const headerHeight = useHeaderHeight()
  const { state: connectionState, controller } = useConnection()
  const connection = connectionState.connection!
  const workspace = useChatWorkspace()
  const state = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot)
  const [picker, setPicker] = useState(false)
  const [languagePicker, setLanguagePicker] = useState(false)
  const [busy, setBusy] = useState(false)
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const serverFocused = useRef(false)
  const { preference, setPreference } = useI18n()
  useEffect(() => {
    void workspace.load()
  }, [workspace])
  const currentSection = sections.find((item) => item.id === section)
  const title = currentSection?.label === "Magi" ? "MAGI" : t(currentSection?.label ?? "Settings")
  const selectedModel = state.models.find((item) => sameModel(item.selection, state.settings?.defaultModel))
  const perform = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try {
      await work()
    } catch (reason) {
      Alert.alert(t("Could not save the change"), chatErrorMessage(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Stack.Screen
        options={{
          title,
          headerShown: true,
          headerBackButtonDisplayMode: "minimal",
          gestureEnabled: true,
        }}
      />
      <SafeAreaView style={[ui.screen, { backgroundColor: theme.paper }]} edges={["bottom", "left", "right"]}>
        <KeyboardAvoidingView
          style={ui.screen}
          keyboardVerticalOffset={headerHeight}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          {(section === "instructions" || section === "magi") && !state.settings ? (
            <View style={ui.section}>
              <SettingsNote error={Boolean(state.error)}>{state.error ?? t("Loading...")}</SettingsNote>
              {state.error ? <SettingsAction label={t("Try again")} onPress={() => void workspace.load()} /> : null}
            </View>
          ) : section === "providers" ? (
            <ProviderSettings workspace={workspace} />
          ) : section === "mcp" ? (
            <McpSettings key={connection.origin} workspace={workspace} />
          ) : section === "instructions" ? (
            <InstructionSettings workspace={workspace} state={state} local={connection.mode === "local"} />
          ) : section === "magi" ? (
            <MagiSettingsPanel workspace={workspace} state={state} />
          ) : section === "files" ? (
            <ArchiveSettings workspace={workspace} state={state} />
          ) : (
            <ScrollView
              ref={scroll}
              contentContainerStyle={ui.section}
              onContentSizeChange={() => {
                if (focusServer && !serverFocused.current) {
                  serverFocused.current = true
                  requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }))
                }
              }}
            >
              <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("General")}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Language")}
                accessibilityValue={{ text: preference === "system" ? t("Follow system") : languageNames[preference] }}
                onPress={() => setLanguagePicker(true)}
                style={[styles.row, { backgroundColor: theme.surface }]}
              >
                <Icon name="globe" color={theme.accent} />
                <Text style={[styles.rowTitle, { color: theme.text, flex: 1 }]}>{t("Language")}</Text>
                <Text style={[ui.detail, { color: theme.secondary }]}>
                  {preference === "system" ? t("Follow system") : languageNames[preference]}
                </Text>
                <Icon name="chevron.down" color={theme.secondary} size={12} />
              </Pressable>
              <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("Appearance")}</Text>
              <View style={[styles.segments, { backgroundColor: theme.surface }]}>
                {(["system", "light", "dark"] as const).map((appearance) => (
                  <Pressable
                    key={appearance}
                    accessibilityRole="button"
                    accessibilityLabel={t("Use {{appearance}} appearance", {
                      appearance: t(appearance === "system" ? "System" : appearance === "light" ? "Light" : "Dark"),
                    })}
                    accessibilityState={{ selected: theme.appearance === appearance, disabled: busy }}
                    disabled={busy}
                    onPress={() => void perform(() => theme.setAppearance(appearance))}
                    style={[
                      styles.segment,
                      { backgroundColor: theme.appearance === appearance ? theme.paper : "transparent" },
                    ]}
                  >
                    <Icon
                      name={
                        appearance === "system" ? "circle.lefthalf.filled" : appearance === "light" ? "sun.max" : "moon"
                      }
                      color={theme.appearance === appearance ? theme.accent : theme.secondary}
                      size={18}
                    />
                    <Text style={{ fontSize: 13, color: theme.text }}>
                      {t(appearance === "system" ? "System" : appearance === "light" ? "Light" : "Dark")}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("New conversations")}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Default model")}
                disabled={busy || !state.settings}
                accessibilityState={{ disabled: busy || !state.settings }}
                onPress={() => setPicker(true)}
                style={[styles.row, { backgroundColor: theme.surface }]}
              >
                <Icon name="circle.hexagongrid" color={theme.accent} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[styles.rowTitle, { color: theme.text }]}>{t("Default model")}</Text>
                  <Text style={[ui.detail, { color: theme.secondary }]}>
                    {selectedModel?.label ?? state.settings?.defaultModel?.model ?? t("Automatic")}
                  </Text>
                </View>
                <Icon name="chevron.down" color={theme.secondary} size={12} />
              </Pressable>
              <View style={{ gap: 12, paddingVertical: 16 }}>
                {sections.map((item) => (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={item.id === "magi" ? "MAGI" : t(item.label)}
                    onPress={() => router.push({ pathname: "/settings/[section]", params: { section: item.id } })}
                    style={({ pressed }) => [
                      styles.row,
                      { backgroundColor: pressed ? theme.selection : theme.surface },
                    ]}
                  >
                    <Icon name={item.icon} color={theme.accent} />
                    <Text style={[styles.rowTitle, { color: theme.text, flex: 1 }]}>
                      {item.id === "magi" ? "MAGI" : t(item.label)}
                    </Text>
                    <Icon name="chevron.right" color={theme.secondary} size={12} />
                  </Pressable>
                ))}
              </View>
              <Text accessibilityRole="header" style={[ui.sectionLabel, { color: theme.secondary }]}>
                {t("Selected server")}
              </Text>
              <View style={[styles.server, { backgroundColor: theme.surface }]}>
                <Icon name={connection.mode === "local" ? "desktopcomputer" : "cloud"} color={theme.accent} size={25} />
                <Text style={[styles.rowTitle, { color: theme.text }]}>
                  {connection.mode === "local" ? t("Device Hub") : connection.name}
                </Text>
                <SettingsNote>
                  {t(connection.mode === "local" ? "Local, account-free connection" : "Cloud account connection")}
                </SettingsNote>
                <SettingsNote>{connection.origin}</SettingsNote>
              </View>
              <SettingsAction
                label={t("Reload server data")}
                disabled={busy}
                onPress={() => void perform(() => workspace.load())}
              />
              <SettingsAction
                label={t("Connect another server")}
                disabled={busy || connectionState.busy}
                onPress={() =>
                  void perform(async () => {
                    await controller.changeServer()
                    router.dismissAll()
                  })
                }
              />
              <SettingsAction
                label={t(connection.mode === "local" ? "Disconnect" : "Sign out")}
                danger
                disabled={busy || connectionState.busy}
                onPress={() =>
                  void perform(async () => {
                    await controller.disconnect()
                    router.dismissAll()
                  })
                }
              />
              <SettingsAction
                label={`${t("Source code and license")} · AGPL-3.0`}
                onPress={() =>
                  void perform(async () => {
                    await Linking.openURL(magiSourceUrl)
                  })
                }
              />
              <SettingsNote>© 2026 {t("Magi contributors. No warranty.")}</SettingsNote>
            </ScrollView>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
      <Sheet title={t("Language")} open={languagePicker} onClose={() => setLanguagePicker(false)}>
        <ScrollView contentContainerStyle={ui.section}>
          {(["system", ...locales] as const).map((value) => (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: preference === value }}
              onPress={() => {
                setPreference(value)
                setLanguagePicker(false)
              }}
              style={ui.row}
            >
              <Text style={[styles.rowTitle, { color: theme.text, flex: 1 }]}>
                {value === "system" ? t("Follow system") : languageNames[value]}
              </Text>
              {preference === value ? <Icon name="checkmark" color={theme.accent} size={18} /> : null}
            </Pressable>
          ))}
          <SettingsNote>
            {t("Language applies to this device. Conversation content stays in its original language.")}
          </SettingsNote>
        </ScrollView>
      </Sheet>
      <ModelPicker
        open={picker}
        models={state.models}
        selection={state.settings?.defaultModel}
        allowAutomatic
        onClose={() => setPicker(false)}
        onSelect={(model) =>
          void perform(async () => {
            await workspace.setDefaultModel(model)
            setPicker(false)
          })
        }
      />
    </>
  )
}

const styles = StyleSheet.create({
  row: { minHeight: 60, padding: 16, borderRadius: 16, flexDirection: "row", alignItems: "center", gap: 12 },
  rowTitle: { fontSize: 16, fontWeight: "500", flexShrink: 1 },
  segments: { flexDirection: "row", borderRadius: 16, padding: 4, gap: 4 },
  segment: {
    flex: 1,
    minHeight: 74,
    gap: 7,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 13,
    paddingVertical: 12,
  },
  server: { padding: 18, borderRadius: 18, gap: 14 },
})
