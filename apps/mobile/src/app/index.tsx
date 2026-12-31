import { useEffect, useState } from "react"
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import { isDevice } from "expo-device"
import { useI18n } from "@magi/i18n/react"
import { SafeAreaView } from "react-native-safe-area-context"
import { CloudSignInError } from "../cloud-auth"
import { NativeChat } from "../native-chat"
import { ServerConnectionError } from "../server-connection"
import { GlassSurface, Icon, ui, useMobileTheme } from "../ui"
import { LanguageButton } from "../language"
import { previousCloudOrigin, publicCloudOrigin } from "@magi/client/server-presets"
import { useConnection } from "../connection-context"
import { SettingsAction, SettingsNote } from "../settings-controls"

export default function HomeScreen() {
  const theme = useMobileTheme()
  const { t, statusText } = useI18n()
  const [origin, setOrigin] = useState("")
  const { state, controller } = useConnection()
  const { connection, busy } = state
  const [actionError, setActionError] = useState<unknown>()
  const error = actionError ?? state.error
  const [otherServers, setOtherServers] = useState(false)
  const [connectionTarget, setConnectionTarget] = useState<string>()

  useEffect(() => {
    if (state.savedOrigin) setOrigin(state.savedOrigin)
  }, [state.savedOrigin])

  const connect = async (address = origin) => {
    setConnectionTarget(address)
    setActionError(undefined)
    await controller.connect(address)
  }

  const changeServer = async () => {
    setActionError(undefined)
    try {
      await controller.changeServer()
      setOtherServers(true)
    } catch (reason) {
      setActionError(reason)
    }
  }

  if (connection) return <NativeChat key={`${connection.mode}:${connection.origin}`} connection={connection} />

  if (state.phase === "restoring")
    return (
      <SafeAreaView style={[ui.screen, styles.loading, { backgroundColor: theme.paper }]}>
        <Text style={[styles.wordmark, { color: theme.accent }]}>Magi</Text>
        <ActivityIndicator accessibilityLabel={t("Connecting to server")} color={theme.accent} />
        <Text accessibilityLiveRegion="polite" style={[ui.detail, { color: theme.secondary }]}>
          {t("Connecting to server")}
        </Text>
      </SafeAreaView>
    )

  if (state.phase === "recovery") {
    const needsSignIn = state.error instanceof CloudSignInError && state.error.code === "reconnect_required"
    return (
      <SafeAreaView style={[ui.screen, { backgroundColor: theme.paper }]}>
        <ScrollView contentContainerStyle={[styles.content, { justifyContent: "center" }]}>
          <Text style={[styles.wordmark, { color: theme.accent }]}>Magi</Text>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
            {t(needsSignIn ? "Sign in to reconnect" : "Could not restore your connection")}
          </Text>
          {state.savedOrigin ? <SettingsNote>{state.savedOrigin}</SettingsNote> : null}
          <SettingsNote error>{statusText(authMessage(error))}</SettingsNote>
          {state.savedOrigin === previousCloudOrigin && (
            <>
              <SettingsNote>
                {t("Magi Cloud has moved. Sign in again at {{origin}}.", { origin: publicCloudOrigin })}
              </SettingsNote>
              <SettingsAction
                label={t("Continue with Magi Cloud")}
                disabled={busy}
                onPress={() => void connect(publicCloudOrigin)}
              />
            </>
          )}
          {busy ? <ActivityIndicator accessibilityLabel={t("Connecting to server")} color={theme.accent} /> : null}
          <SettingsAction
            label={t(needsSignIn ? "Sign in" : "Try again")}
            disabled={busy}
            onPress={() => {
              setActionError(undefined)
              if (needsSignIn && state.savedOrigin) void controller.connect(state.savedOrigin)
              else void controller.restore()
            }}
          />
          <SettingsAction label={t("Use another server")} disabled={busy} onPress={() => void changeServer()} />
        </ScrollView>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={[ui.screen, { backgroundColor: theme.paper }]}>
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <Text style={[styles.wordmark, { color: theme.accent }]}>Magi</Text>
          <LanguageButton />
        </View>
        <View style={styles.introduction}>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
            {t("Get started with Magi")}
          </Text>
          <Text style={[ui.body, { color: theme.secondary }]}>{t("Choose where your conversations live.")}</Text>
        </View>
        <View style={styles.cloudSection}>
          <View style={[styles.cloudIcon, { backgroundColor: theme.selection }]}>
            <Icon name="cloud" color={theme.accent} size={30} />
          </View>
          <View style={styles.cloudIdentity}>
            <Text accessibilityRole="header" style={[styles.cloudTitle, { color: theme.text }]}>
              Magi Cloud
            </Text>
            <Text selectable style={[ui.detail, { color: theme.secondary }]}>
              {new URL(publicCloudOrigin).host}
            </Text>
          </View>
          <Text style={[ui.body, { color: theme.secondary }]}>
            {t("Keep conversations in your private account and pick up anywhere.")}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void connect(publicCloudOrigin)}
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: theme.button, opacity: busy ? 0.6 : pressed ? 0.8 : 1 },
            ]}
          >
            {busy ? (
              <ActivityIndicator accessibilityLabel={t("Connecting to server")} color={theme.onButton} />
            ) : (
              <>
                <Text style={[styles.buttonLabel, { color: theme.onButton }]}>{t("Continue with Magi Cloud")}</Text>
                <Icon name="arrow.right" color={theme.onButton} size={18} />
              </>
            )}
          </Pressable>
        </View>
        {Boolean(error) && (connectionTarget === publicCloudOrigin || !otherServers) ? (
          <Text accessibilityRole="alert" style={[ui.detail, { color: theme.danger }]}>
            {statusText(authMessage(error))}
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Use another server")}
          accessibilityState={{ expanded: otherServers, disabled: busy }}
          disabled={busy}
          onPress={() => setOtherServers(!otherServers)}
          style={({ pressed }) => [styles.alternativesToggle, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Text style={[styles.alternativesLabel, { color: theme.secondary }]}>{t("Use another server")}</Text>
          <Icon name={otherServers ? "chevron.down" : "chevron.right"} color={theme.secondary} size={12} />
        </Pressable>
        {otherServers ? (
          <>
            {!isDevice ? (
              <View style={styles.section}>
                <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{t("On this Mac")}</Text>
                <GlassSurface style={styles.localGlass} interactive={!busy}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Connect to local Device Hub in the simulator")}
                    disabled={busy}
                    onPress={() => void connect("http://127.0.0.1:4121")}
                    style={styles.localRow}
                  >
                    <View style={[styles.localIcon, { backgroundColor: theme.selection }]}>
                      <Icon name="desktopcomputer" color={theme.accent} size={23} />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={[styles.localTitle, { color: theme.text }]}>{t("Device Hub")}</Text>
                      <Text style={[ui.detail, { color: theme.secondary }]}>
                        {t("127.0.0.1:4121 · No account needed")}
                      </Text>
                    </View>
                    <Icon name="arrow.right" color={theme.secondary} size={17} />
                  </Pressable>
                </GlassSurface>
              </View>
            ) : null}
            <View style={styles.section}>
              <Text style={[ui.sectionLabel, { color: theme.secondary }]}>
                {t(isDevice ? "Server address" : "Or enter a server address")}
              </Text>
              <View style={[styles.panel, { backgroundColor: theme.surface }]}>
                <View style={styles.addressRow}>
                  <Icon name="link" color={theme.secondary} size={19} />
                  <TextInput
                    accessibilityLabel={t("Magi server address")}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    textContentType="URL"
                    editable={!busy}
                    placeholder="https://your-server.example"
                    placeholderTextColor={theme.muted}
                    value={origin}
                    onChangeText={setOrigin}
                    returnKeyType="go"
                    onSubmitEditing={() => {
                      if (!busy && origin.trim()) void connect()
                    }}
                    style={[styles.input, { color: theme.text }]}
                  />
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                disabled={busy || !origin.trim()}
                onPress={() => void connect()}
                style={({ pressed }) => [
                  styles.button,
                  {
                    backgroundColor: busy || !origin.trim() ? theme.surface : theme.button,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                {busy ? (
                  <ActivityIndicator accessibilityLabel={t("Connecting to server")} color={theme.secondary} />
                ) : (
                  <>
                    <Text style={[styles.buttonLabel, { color: origin.trim() ? theme.onButton : theme.muted }]}>
                      {t("Connect")}
                    </Text>
                    <Icon name="arrow.right" color={origin.trim() ? theme.onButton : theme.muted} size={18} />
                  </>
                )}
              </Pressable>
              {Boolean(error) && connectionTarget !== publicCloudOrigin ? (
                <Text accessibilityRole="alert" style={[ui.detail, { color: theme.danger }]}>
                  {statusText(authMessage(error))}
                </Text>
              ) : null}
              <Text style={[ui.detail, { color: theme.secondary }]}>
                {t("Device Hub connects directly. Cloud sign-in opens securely in your browser.")}
              </Text>
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

const authMessage = (reason: unknown) =>
  reason instanceof CloudSignInError || reason instanceof ServerConnectionError
    ? reason.message
    : "Could not connect to your server. Try again."

const styles = StyleSheet.create({
  loading: { alignItems: "center", justifyContent: "center", gap: 20 },
  content: { flexGrow: 1, paddingHorizontal: 28, paddingTop: 28, paddingBottom: 40, gap: 32 },
  wordmark: { fontSize: 26, fontWeight: "600", letterSpacing: -0.8 },
  introduction: { gap: 12, paddingTop: 24 },
  title: { fontSize: 30, fontWeight: "600", letterSpacing: -0.8 },
  section: { gap: 14 },
  cloudSection: { gap: 20 },
  cloudIcon: { width: 62, height: 62, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  cloudIdentity: { gap: 6 },
  cloudTitle: { fontSize: 24, fontWeight: "600", letterSpacing: -0.5 },
  alternativesToggle: { minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  alternativesLabel: { fontSize: 15, fontWeight: "500" },
  panel: { borderRadius: 16, paddingHorizontal: 16 },
  addressRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  input: { flex: 1, fontSize: 16, minHeight: 56 },
  button: {
    minHeight: 54,
    padding: 15,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 12,
  },
  buttonLabel: { fontSize: 17, fontWeight: "600" },
  localGlass: { borderRadius: 22 },
  localRow: { minHeight: 90, padding: 18, flexDirection: "row", alignItems: "center", gap: 14 },
  localIcon: { width: 46, height: 46, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  localTitle: { fontSize: 17, fontWeight: "600" },
})
