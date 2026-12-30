import { useState } from "react"
import { ScrollView } from "react-native"
import { File, Paths } from "expo-file-system"
import { getDocumentAsync } from "expo-document-picker"
import { isAvailableAsync, shareAsync } from "expo-sharing"
import { useI18n } from "@magi/i18n/react"
import type { ChatWorkspace, WorkspaceState } from "./chat-workspace"
import { chatErrorMessage } from "./conversation-view"
import { SettingsAction, SettingsNote } from "./settings-controls"
import { ui } from "./ui"

export function ArchiveSettings({
  workspace,
  state,
}: {
  readonly workspace: ChatWorkspace
  readonly state: WorkspaceState
}) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const conversationId = state.route.kind === "conversation" ? state.route.id : undefined
  const topicId =
    state.route.kind === "topic"
      ? state.route.id
      : state.route.kind === "draft"
        ? state.route.topicId
        : state.conversations.find((item) => item.id === conversationId)?.topicId
  const perform = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError("")
    setNotice("")
    try {
      await work()
    } catch (reason) {
      setError(chatErrorMessage(reason))
    } finally {
      setBusy(false)
    }
  }
  const restore = async (topic: boolean) => {
    const result = await getDocumentAsync({ type: "*/*", copyToCacheDirectory: true, multiple: false })
    if (result.canceled) return
    const file = new File(result.assets[0].uri)
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error("Archive exceeds the 64 MiB limit")
      const bytes = await file.bytes()
      // The server validates gzip contents and the archive schema, regardless of extension.
      await workspace.api.restoreArchive(new Uint8Array(bytes), topic)
      await workspace.load()
      setNotice(
        t(
          topic
            ? "Topic restored. Global instructions and provider credentials remain server-specific."
            : "Conversation restored. Provider credentials are configured separately.",
        ),
      )
    } finally {
      if (file.exists) file.delete()
    }
  }
  const exportFile = async (format: "archive" | "json" | "markdown" | "topic") => {
    if (!(await isAvailableAsync())) throw new Error(t("File sharing is unavailable on this device."))
    const target = format === "topic" ? topicId && { topicId } : conversationId && { conversationId, format }
    if (!target) return
    const bytes = await workspace.api.exportArchive(target)
    const extension = format === "markdown" ? "md" : format === "json" ? "json" : "magi"
    const file = new File(
      Paths.cache,
      `magi-${format === "topic" ? topicId : conversationId}-${Date.now()}.${extension}`,
    )
    try {
      file.create()
      file.write(bytes)
      await shareAsync(file.uri, {
        mimeType: extension === "magi" ? "application/gzip" : extension === "md" ? "text/markdown" : "application/json",
        UTI:
          extension === "magi" ? "org.gnu.gnu-zip-archive" : extension === "md" ? "public.plain-text" : "public.json",
      })
    } finally {
      if (file.exists) file.delete()
    }
  }
  return (
    <ScrollView contentContainerStyle={ui.section}>
      <SettingsNote>{t("Credentials are excluded. Only .magi archives can be imported back into Magi.")}</SettingsNote>
      {!conversationId ? <SettingsNote>{t("Open a conversation to export it.")}</SettingsNote> : null}
      {(["archive", "markdown", "json"] as const).map((format) => (
        <SettingsAction
          key={format}
          label={t(format === "archive" ? "Export archive" : format === "markdown" ? "Export Markdown" : "Export JSON")}
          disabled={busy || !conversationId}
          onPress={() => void perform(() => exportFile(format))}
        />
      ))}
      <SettingsAction
        label={t("Export topic")}
        disabled={busy || !topicId}
        onPress={() => void perform(() => exportFile("topic"))}
      />
      <SettingsNote>
        {t("Choose a .magi file to restore its history and attachments to this server. Up to 64 MiB.")}
      </SettingsNote>
      <SettingsAction label={t("Restore archive")} disabled={busy} onPress={() => void perform(() => restore(false))} />
      <SettingsAction label={t("Restore topic")} disabled={busy} onPress={() => void perform(() => restore(true))} />
      {busy ? <SettingsNote>{t("Loading...")}</SettingsNote> : null}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
      {notice ? <SettingsNote>{notice}</SettingsNote> : null}
    </ScrollView>
  )
}
