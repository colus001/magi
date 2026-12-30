import { Redirect, useLocalSearchParams } from "expo-router"
import { useConnection } from "../../connection-context"
import { ChatSettings, isSettingsSection } from "../../chat-settings"

export default function SettingsDetailScreen() {
  const { state } = useConnection()
  const { section } = useLocalSearchParams<{ section: string }>()
  return state.connection && isSettingsSection(section) ? <ChatSettings section={section} /> : <Redirect href="/" />
}
