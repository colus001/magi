import { useRef, useState } from "react"
import { Download, FileJson, FileText, Package, Upload } from "lucide-react"
import type { ConversationID, ConversationSnapshot, TopicID, TopicRecord } from "@magi/chat/contracts"
import { useApi } from "./api-context"
import { Button } from "./components/ui/button"
import { downloadFile } from "./download"
import { useI18n } from "@magi/i18n/react"

const exportFormats = [
  {
    format: "archive",
    label: "Export archive",
    name: "Magi archive",
    description: "History and attachments. Import back into Magi.",
    extension: ".magi",
    icon: Package,
  },
  {
    format: "markdown",
    label: "Export Markdown",
    name: "Markdown",
    description: "A readable copy of the visible conversation.",
    extension: ".md",
    icon: FileText,
  },
  {
    format: "json",
    label: "Export JSON",
    name: "JSON",
    description: "Structured conversation data for reading.",
    extension: ".json",
    icon: FileJson,
  },
] as const

export function ConversationFiles({
  conversationId,
  onRestored,
  onTopicRestored,
  topicId,
  mode = "all",
}: {
  readonly conversationId?: ConversationID
  readonly onRestored: (snapshot: ConversationSnapshot, navigate: boolean) => void
  readonly onTopicRestored?: (result: {
    readonly topic: TopicRecord
    readonly conversations: ReadonlyArray<ConversationSnapshot>
  }) => void
  readonly topicId?: TopicID
  readonly mode?: "all" | "import" | "export"
}) {
  const api = useApi()
  const { t, statusText } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const topicInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState("")
  const [error, setError] = useState("")
  const restore = async (file: File) => {
    if (busy) return
    setError("")
    setStatus("")
    if (file.size > 64 * 1024 * 1024) {
      setError("Archive exceeds the 64 MiB limit")
      return
    }
    setBusy(true)
    setStatus("Validating and restoring archive...")
    const location = window.location.pathname
    try {
      const restored = await api.restoreConversation(file)
      onRestored(restored, window.location.pathname === location)
      setStatus("Conversation restored. Provider credentials are configured separately.")
    } catch (reason) {
      setStatus("")
      setError(reason instanceof Error ? reason.message : "Restore failed")
    } finally {
      setBusy(false)
    }
  }
  const download = async (format: "archive" | "json" | "markdown") => {
    if (!conversationId) return
    setBusy(true)
    setError("")
    setStatus("Preparing export...")
    try {
      const blob = await api.exportConversation(conversationId, format)
      downloadFile(
        blob,
        `conversation-${conversationId}.${format === "archive" ? "magi" : format === "json" ? "json" : "md"}`,
      )
      setStatus("Export downloaded.")
    } catch (reason) {
      setStatus("")
      setError(reason instanceof Error ? reason.message : "Export failed")
    } finally {
      setBusy(false)
    }
  }
  const downloadTopic = async () => {
    if (!topicId) return
    setBusy(true)
    setError("")
    setStatus("Preparing topic archive...")
    try {
      downloadFile(await api.exportTopic(topicId), `topic-${topicId}.magi`)
      setStatus("Topic archive downloaded.")
    } catch (reason) {
      setStatus("")
      setError(reason instanceof Error ? reason.message : "Topic export failed")
    } finally {
      setBusy(false)
    }
  }
  const restoreTopic = async (file: File) => {
    if (busy || !onTopicRestored) return
    setError("")
    setStatus("")
    if (file.size > 64 * 1024 * 1024) {
      setError("Archive exceeds the 64 MiB limit")
      return
    }
    setBusy(true)
    setStatus("Validating and restoring topic archive...")
    try {
      onTopicRestored(await api.restoreTopic(file))
      setStatus("Topic restored. Global instructions and provider credentials remain server-specific.")
    } catch (reason) {
      setStatus("")
      setError(reason instanceof Error ? reason.message : "Topic restore failed")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="conversation-files" data-mode={mode}>
      {mode !== "import" && (
        <>
          <div className="conversation-export-options" aria-label={t("Conversation export formats")}>
            {exportFormats.map(({ format, label, name, description, extension, icon: Icon }) => (
              <Button
                key={format}
                className="conversation-export-option"
                variant="outline"
                aria-label={t(label)}
                disabled={!conversationId || busy}
                onClick={() => void download(format)}
              >
                <Icon aria-hidden="true" />
                <span className="export-option-copy">
                  <strong>
                    {name === "Magi archive" ? t("Magi archive") : name} <span>{extension}</span>
                  </strong>
                  <span>{t(description)}</span>
                </span>
                <Download aria-hidden="true" />
              </Button>
            ))}
          </div>
          <p className="conversation-file-note">
            {t("Credentials are excluded. Only .magi archives can be imported back into Magi.")}
          </p>
          {!conversationId && <p className="conversation-file-note">{t("Open a conversation to export it.")}</p>}
        </>
      )}
      {mode === "all" && onTopicRestored && (
        <div className="conversation-file-restore">
          <div>
            <strong>{t("Topic archive")}</strong>
            <p>{t("Export the current topic with all conversations, or restore a topic archive.")}</p>
          </div>
          <div className="conversation-file-actions">
            <Button variant="outline" disabled={!topicId || busy} onClick={() => void downloadTopic()}>
              {t("Export topic")}
            </Button>
            <input
              className="sr-only"
              ref={topicInput}
              type="file"
              accept=".magi,application/gzip"
              aria-label={t("Restore topic archive")}
              tabIndex={-1}
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ""
                if (file) void restoreTopic(file)
              }}
            />
            <Button variant="outline" disabled={busy} onClick={() => topicInput.current?.click()}>
              {t("Restore topic")}
            </Button>
          </div>
        </div>
      )}
      {mode !== "export" && (
        <div className="conversation-file-restore">
          <div>
            <strong>{t("Magi archive")}</strong>
            <p>{t("Choose a .magi file to restore its history and attachments to this server. Up to 64 MiB.")}</p>
          </div>
          <input
            className="sr-only"
            ref={input}
            type="file"
            accept=".magi,application/gzip"
            aria-label={t("Restore conversation archive")}
            tabIndex={-1}
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) void restore(file)
            }}
          />
          <Button variant="outline" disabled={busy} onClick={() => input.current?.click()}>
            <Upload aria-hidden="true" />
            {t(mode === "import" ? "Choose .magi file" : "Restore archive")}
          </Button>
        </div>
      )}
      {status && <p role="status">{statusText(status)}</p>}
      {error && (
        <p className="conversation-file-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
