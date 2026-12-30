import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, Pressable, Text } from "react-native"
import { File, Paths } from "expo-file-system"
import { getRandomBytes } from "expo-crypto"
import { attachmentByteLimit, createEntityId, type AttachmentID } from "@magi/chat/contracts"
import { useI18n } from "@magi/i18n/react"
import { useChatWorkspace } from "./connection-context"
import { Icon, ui, useMobileTheme } from "./ui"

export function AttachmentFile({
  id,
  name,
  mediaType,
}: {
  readonly id: AttachmentID
  readonly name: string
  readonly mediaType: string
}) {
  const { api } = useChatWorkspace()
  const theme = useMobileTheme()
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const cache = useRef<File | undefined>(undefined)
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    setBusy(false)
    setFailed(false)
    return () => {
      request.current?.abort()
      request.current = undefined
      deleteCachedFile(cache.current)
      cache.current = undefined
    }
  }, [api, id])
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("View {{name}}", { name })}
      disabled={busy}
      onPress={async () => {
        if (request.current) return
        const controller = new AbortController()
        request.current = controller
        setBusy(true)
        setFailed(false)
        try {
          if (!cache.current?.exists) {
            const policy = await api.getAttachmentPolicy()
            controller.signal.throwIfAborted()
            const bytes = await api.getAttachment(id, attachmentByteLimit(policy, mediaType), controller.signal)
            controller.signal.throwIfAborted()
            const extension =
              mediaType === "application/pdf"
                ? "pdf"
                : mediaType.startsWith("video/")
                  ? mediaType === "video/webm"
                    ? "webm"
                    : mediaType === "video/quicktime"
                      ? "mov"
                      : "mp4"
                  : "txt"
            const file = new File(
              Paths.cache,
              `magi-file-${createEntityId(Date.now(), getRandomBytes(10))}.${extension}`,
            )
            cache.current = file
            file.create()
            file.write(bytes)
          }
          if (!(await cache.current.canPreview({ mimeType: mediaType }))) throw new Error("Preview unavailable")
          controller.signal.throwIfAborted()
          await cache.current.preview({ title: name, mimeType: mediaType })
        } catch {
          if (!controller.signal.aborted) {
            deleteCachedFile(cache.current)
            cache.current = undefined
            setFailed(true)
          }
        } finally {
          if (!controller.signal.aborted) {
            request.current = undefined
            setBusy(false)
          }
        }
      }}
      style={[ui.row, { backgroundColor: theme.surface, borderRadius: 14, gap: 10 }]}
    >
      {busy ? <ActivityIndicator color={theme.secondary} /> : <Icon name="doc" color={theme.secondary} size={20} />}
      <Text numberOfLines={2} style={[ui.detail, { color: theme.text, flexShrink: 1 }]}>
        {name}
      </Text>
      {failed ? (
        <Text accessibilityRole="alert" style={[ui.detail, { color: theme.danger }]}>
          {t("Could not open file. Tap to retry.")}
        </Text>
      ) : null}
    </Pressable>
  )
}

const deleteCachedFile = (file?: File) => {
  try {
    if (file?.exists) file.delete()
  } catch {
    // The OS may already have reclaimed the private cache file.
  }
}
