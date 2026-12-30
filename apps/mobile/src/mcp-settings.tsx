import { useEffect, useState, useSyncExternalStore } from "react"
import { Alert, Linking, ScrollView, Switch, Text, View } from "react-native"
import { createMcpSettings } from "@magi/client/conversation-api"
import { useI18n } from "@magi/i18n/react"
import type { ChatWorkspace } from "./chat-workspace"
import { SettingsAction, SettingsField, SettingsNote } from "./settings-controls"
import { ui, useMobileTheme } from "./ui"

export function McpSettings({ workspace }: { workspace: ChatWorkspace }) {
  const { t } = useI18n()
  const theme = useMobileTheme()
  const [settings] = useState(() => createMcpSettings(workspace.api))
  const { busy, connections, failed, attempt } = useSyncExternalStore(settings.subscribe, settings.snapshot)
  const [pin, setPin] = useState("")
  const [endpoint, setEndpoint] = useState("")
  const [token, setToken] = useState("")
  const [trust, setTrust] = useState(false)
  const [expanded, setExpanded] = useState<string>()
  useEffect(() => {
    void settings.load()
  }, [settings])
  const heading = [ui.body, { color: theme.text, fontWeight: "600" as const }]
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.section}>
      <SettingsNote>
        {t(
          "Connect only trusted services. Tool arguments go to the service and results go to the selected model. Changes require approval.",
        )}
      </SettingsNote>
      {busy && <SettingsNote>{t("Loading...")}</SettingsNote>}
      {failed && (
        <>
          <SettingsNote error>
            {t("MCP connection failed. Check the server and authorization, then reconnect.")}
          </SettingsNote>
          <SettingsAction label={t("Try again")} disabled={busy} onPress={() => void settings.load()} />
        </>
      )}
      {connections?.map((c) => (
        <View key={c.id} style={{ gap: 10, paddingVertical: 12 }}>
          <Text style={heading}>{c.id.startsWith("openfolio_") ? "OpenFolio" : new URL(c.endpoint).hostname}</Text>
          <SettingsNote>{c.endpoint}</SettingsNote>
          <SettingsAction
            label={`${t("Tools")} · ${c.tools.length}`}
            selected={expanded === c.id}
            onPress={() => setExpanded(expanded === c.id ? undefined : c.id)}
          />
          {expanded === c.id &&
            c.tools.map((tool) => (
              <SettingsNote key={tool.name}>
                {tool.name} · {t(tool.automatic ? "Automatic" : "Ask every time")}
              </SettingsNote>
            ))}
          <SettingsAction
            label={t("Disconnect")}
            danger
            disabled={busy}
            onPress={() =>
              Alert.alert(t("Disconnect this service?"), c.endpoint, [
                { text: t("Cancel"), style: "cancel" },
                { text: t("Disconnect"), style: "destructive", onPress: () => void settings.disconnect(c.id) },
              ])
            }
          />
        </View>
      ))}
      {connections && connections.length < 5 && !connections.some((c) => c.id.startsWith("openfolio_")) && (
        <View style={{ gap: 12, paddingVertical: 12 }}>
          <Text style={heading}>OpenFolio</Text>
          <SettingsNote>{t("Choose a project and permissions in OpenFolio. Reads run automatically.")}</SettingsNote>
          {!attempt ? (
            <SettingsAction
              label={t("Connect")}
              disabled={busy}
              onPress={() => {
                setPin("")
                void settings.start(async (url) => {
                  await Linking.openURL(url)
                })
              }}
            />
          ) : (
            <>
              <SettingsNote>{t("Enter the 8-digit code shown after authorization.")}</SettingsNote>
              <SettingsField
                label={t("Confirmation code")}
                keyboardType="number-pad"
                maxLength={8}
                value={pin}
                onChangeText={setPin}
              />
              <SettingsAction
                label={t("Continue")}
                disabled={busy || !/^\d{8}$/.test(pin)}
                onPress={() => void settings.finish(pin)}
              />
              <SettingsAction label={t("Cancel")} disabled={busy} onPress={settings.cancel} />
            </>
          )}
        </View>
      )}
      {connections && connections.length < 5 && (
        <>
          <Text style={heading}>{t("Remote MCP server")}</Text>
          <SettingsField
            label={t("HTTPS endpoint")}
            keyboardType="url"
            placeholder="https://example.com/mcp"
            maxLength={512}
            value={endpoint}
            onChangeText={setEndpoint}
          />
          <SettingsField
            label={t("Bearer token (optional)")}
            secureTextEntry
            autoComplete="off"
            maxLength={8192}
            value={token}
            onChangeText={setToken}
          />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View style={{ flex: 1 }}>
              <SettingsNote>{t("Trust this server to identify read-only tools for automatic use")}</SettingsNote>
            </View>
            <Switch
              accessibilityLabel={t("Trust this server to identify read-only tools for automatic use")}
              value={trust}
              onValueChange={setTrust}
            />
          </View>
          <SettingsAction
            label={t("Add server")}
            disabled={busy || !endpoint.trim()}
            onPress={() =>
              void settings.connect(endpoint, token, trust).then((ok) => {
                if (ok) {
                  setEndpoint("")
                  setToken("")
                  setTrust(false)
                }
              })
            }
          />
        </>
      )}
    </ScrollView>
  )
}
