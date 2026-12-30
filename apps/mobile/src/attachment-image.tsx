import { useEffect, useState } from "react"
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from "react-native"
import { File, Paths } from "expo-file-system"
import { getRandomBytes } from "expo-crypto"
import { createEntityId, type AttachmentID } from "@magi/chat/contracts"
import { useI18n } from "@magi/i18n/react"
import { useChatWorkspace } from "./connection-context"
import { Icon, Sheet, ui, useMobileTheme } from "./ui"

export function AttachmentImage({
  id,
  name,
  mediaType,
}: {
  readonly id: AttachmentID
  readonly name: string
  readonly mediaType: string
}) {
  const { api } = useChatWorkspace()
  const { t } = useI18n()
  const theme = useMobileTheme()
  const [uri, setUri] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const extension =
      mediaType === "image/png"
        ? "png"
        : mediaType === "image/gif"
          ? "gif"
          : mediaType === "image/webp"
            ? "webp"
            : "jpg"
    const file = new File(Paths.cache, `magi-image-${createEntityId(Date.now(), getRandomBytes(10))}.${extension}`)
    setUri(undefined)
    setFailed(false)
    void api
      .getAttachmentImage(id, controller.signal)
      .then((bytes) => {
        if (controller.signal.aborted) return
        file.create()
        file.write(bytes)
        setUri(file.uri)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      try {
        if (file.exists) file.delete()
      } catch {
        // The OS may reclaim a cache file before the view's cleanup runs.
      }
    }
  }, [api, id, mediaType, attempt])
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failed ? t("Retry image preview") : t("View {{name}}", { name })}
        onPress={() => (failed ? setAttempt(attempt + 1) : uri && setOpen(true))}
        style={[styles.preview, { backgroundColor: theme.surface }]}
      >
        {uri && !failed ? (
          <Image
            source={{ uri }}
            accessibilityLabel={name}
            resizeMode="contain"
            style={styles.image}
            onError={() => setFailed(true)}
          />
        ) : failed ? (
          <View style={styles.placeholder}>
            <Icon name="photo" color={theme.secondary} size={24} />
            <Text style={[ui.detail, { color: theme.secondary }]}>{t("Image unavailable. Tap to retry.")}</Text>
          </View>
        ) : (
          <ActivityIndicator
            accessibilityLabel={t("Loading image")}
            color={theme.secondary}
            style={styles.placeholder}
          />
        )}
        <Text numberOfLines={1} style={[ui.detail, styles.name, { color: theme.secondary }]}>
          {name}
        </Text>
      </Pressable>
      <Sheet title={name} open={open} onClose={() => setOpen(false)}>
        {uri ? (
          <Image source={{ uri }} accessibilityLabel={name} resizeMode="contain" style={styles.fullImage} />
        ) : null}
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  preview: { width: 240, maxWidth: "100%", borderRadius: 16, overflow: "hidden" },
  image: { width: "100%", height: 180 },
  placeholder: { height: 180, alignItems: "center", justifyContent: "center", gap: 12, padding: 16 },
  name: { paddingHorizontal: 12, paddingVertical: 8 },
  fullImage: { flex: 1, margin: 16 },
})
