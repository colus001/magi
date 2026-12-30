import { Redirect, useLocalSearchParams } from "expo-router"
import { useConnection } from "../../connection-context"
import { ChatSettings } from "../../chat-settings"

export default function SettingsScreen() {
  const { state } = useConnection()
  const { focus } = useLocalSearchParams<{ focus?: string }>()
  return state.connection ? <ChatSettings focusServer={focus === "server"} /> : <Redirect href="/" />
}
