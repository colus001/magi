import { useState } from "react"
import { Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { PartContent } from "@magi/chat/contracts"
import { useI18n } from "@magi/i18n/react"
import { Icon, ui, useMobileTheme } from "./ui"
import { safeExternalUrl } from "./external-links"
import { MarkdownContent } from "./markdown-content"
import { AttachmentImage } from "./attachment-image"
import { AttachmentFile } from "./attachment-file"

const openLink = (value: string) => {
  const url = safeExternalUrl(value)
  if (url) void Linking.openURL(url).catch(() => undefined)
}

export function MessageContent({
  content,
  markdown = false,
}: {
  readonly content: PartContent
  readonly markdown?: boolean
}) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  if (content.type === "tool-call" || content.type === "tool-result" || content.type === "reasoning")
    return (
      <View style={[styles.detail, { backgroundColor: theme.surface }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.disclosure}
        >
          <Icon
            name={content.type === "reasoning" ? "text.alignleft" : "wrench.and.screwdriver"}
            color={theme.secondary}
            size={15}
          />
          <Text style={[styles.detailLabel, { color: theme.secondary }]}>
            {content.type === "reasoning" ? t("Reasoning") : content.name}
          </Text>
          <Icon name={expanded ? "chevron.up" : "chevron.down"} color={theme.secondary} size={10} />
        </Pressable>
        {expanded && content.type === "reasoning" ? (
          <View style={styles.detailBody}>
            <MarkdownContent text={content.text} />
          </View>
        ) : expanded && content.type !== "reasoning" ? (
          <Text
            selectable
            style={[
              ui.detail,
              styles.detailBody,
              {
                color: theme.secondary,
                fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
                fontSize: 12,
              },
            ]}
          >
            {JSON.stringify(content.type === "tool-call" ? content.input : content.result, null, 2)}
          </Text>
        ) : null}
      </View>
    )
  if (content.type === "citation")
    return (
      <Pressable
        accessibilityRole="link"
        onPress={() => openLink(content.url)}
        style={[styles.citation, { backgroundColor: theme.surface }]}
      >
        <Icon name="link" color={theme.accent} size={15} />
        <Text numberOfLines={2} style={[ui.detail, { color: theme.accent, flexShrink: 1 }]}>
          {content.title ?? content.url}
        </Text>
        <Icon name="arrow.up.right" color={theme.secondary} size={11} />
      </Pressable>
    )
  if (content.type === "attachment")
    return content.mediaType.startsWith("image/") ? (
      <AttachmentImage id={content.attachmentId} name={content.name} mediaType={content.mediaType} />
    ) : (
      <AttachmentFile id={content.attachmentId} name={content.name} mediaType={content.mediaType} />
    )
  if (content.type === "error")
    return (
      <Text accessibilityRole="alert" style={[ui.detail, { color: theme.danger }]}>
        {content.message}
      </Text>
    )
  if (markdown) return <MarkdownContent text={content.text} />
  if (Platform.OS === "ios")
    return (
      <TextInput
        multiline
        readOnly
        scrollEnabled={false}
        value={content.text}
        style={[styles.body, { color: theme.text, padding: 0 }]}
      />
    )
  return (
    <Text selectable style={[styles.body, { color: theme.text }]}>
      {content.text}
    </Text>
  )
}

const styles = StyleSheet.create({
  body: { fontSize: 17, lineHeight: 28 },
  detail: { borderRadius: 14, overflow: "hidden" },
  disclosure: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 14 },
  detailLabel: { flex: 1, fontSize: 13, fontWeight: "500" },
  detailBody: { paddingHorizontal: 14, paddingBottom: 14 },
  citation: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    alignSelf: "flex-start",
  },
})
