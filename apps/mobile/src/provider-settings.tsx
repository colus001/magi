import { useEffect, useState } from "react"
import { Linking, View } from "react-native"
import { WebView } from "react-native-webview"
import { useI18n } from "@magi/i18n/react"
import type { ChatWorkspace } from "./chat-workspace"
import { useConnection } from "./connection-context"
import { managementNavigation, managementSource, type ManagementSource } from "./provider-management"
import { SettingsAction, SettingsNote } from "./settings-controls"
import { ui, useMobileTheme } from "./ui"

export function ProviderSettings({ workspace }: { readonly workspace: ChatWorkspace }) {
  const { state } = useConnection()
  const connection = state.connection!
  return (
    <ManagementView key={`${connection.mode}:${connection.origin}`} workspace={workspace} connection={connection} />
  )
}

function ManagementView({
  workspace,
  connection,
}: {
  readonly workspace: ChatWorkspace
  readonly connection: { readonly mode: "local" | "cloud"; readonly origin: string }
}) {
  const { t, locale } = useI18n()
  const theme = useMobileTheme()
  const [launch, setLaunch] = useState<{
    readonly workspace: ChatWorkspace
    readonly connection: typeof connection
    readonly source: ManagementSource
  }>()
  const source = launch?.workspace === workspace && launch.connection === connection ? launch.source : undefined
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setError("")
    setLaunch(undefined)
    void workspace.api
      .createProviderManagement()
      .then((value) => {
        if (active) setLaunch({ workspace, connection, source: managementSource(value, connection, locale) })
      })
      .catch(() => {
        if (active) setError(t("Could not open provider management."))
      })
    return () => {
      active = false
      void workspace.load()
    }
  }, [workspace, connection, attempt, t, locale])
  const openExternal = (url: string) => {
    if (!source || managementNavigation(url, source) !== "external") return
    void Linking.openURL(url).catch(() => setError(t("Could not open the browser.")))
  }
  if (error || !source)
    return (
      <View style={ui.section}>
        <SettingsNote error={Boolean(error)}>{error || t("Loading...")}</SettingsNote>
        {error ? <SettingsAction label={t("Try again")} onPress={() => setAttempt((value) => value + 1)} /> : null}
      </View>
    )
  return (
    <WebView
      key={attempt}
      source={source}
      style={{ flex: 1, backgroundColor: theme.paper }}
      incognito
      cacheEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      allowsBackForwardNavigationGestures={false}
      allowsLinkPreview={false}
      javaScriptCanOpenWindowsAutomatically={false}
      setSupportMultipleWindows
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) => {
        const policy = managementNavigation(request.url, source)
        if (policy === "external") openExternal(request.url)
        return policy === "internal"
      }}
      onOpenWindow={({ nativeEvent }) => openExternal(nativeEvent.targetUrl)}
      onError={() => setError(t("Could not open provider management."))}
      onHttpError={({ nativeEvent }) => {
        if (managementNavigation(nativeEvent.url, source) === "internal")
          setError(t("Reopen provider management from the app."))
      }}
      onContentProcessDidTerminate={() => setError(t("Reopen provider management from the app."))}
    />
  )
}
