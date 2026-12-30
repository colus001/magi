import { useState } from "react"
import { useI18n } from "@magi/i18n/react"
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import type { ConversationID, ConversationListItem, TopicID, TopicRecord } from "@magi/chat/contracts"
import type { WorkspaceState } from "./chat-workspace"
import type { ServerConnection } from "./server-connection"
import { navigationItems, type NavigationItem } from "./navigation-items"
import { GlassSurface, Icon, IconButton, ui, useMobileTheme } from "./ui"

export function ChatNavigation({
  state,
  connection,
  open,
  onClose,
  onNew,
  onCreateTopic,
  onSelectTopic,
  onSelectConversation,
  onOpenDraft,
  onTopicActions,
  onConversationActions,
  onSettings,
  onServer,
}: {
  readonly state: WorkspaceState
  readonly connection: ServerConnection
  readonly open: boolean
  readonly onClose: () => void
  readonly onNew: () => void
  readonly onCreateTopic: () => void
  readonly onSelectTopic: (id: TopicID) => void
  readonly onSelectConversation: (id: ConversationID) => void
  readonly onOpenDraft: (key: string) => void
  readonly onTopicActions: (topic: TopicRecord) => void
  readonly onConversationActions: (conversation: ConversationListItem) => void
  readonly onSettings: () => void
  readonly onServer: () => void
}) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  const [search, setSearch] = useState("")
  const [expanded, setExpanded] = useState<ReadonlySet<TopicID>>(new Set())
  const items = navigationItems(state.conversations, state.topics, state.drafts, expanded, search)
  const toggleTopic = (id: TopicID) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const renderItem = ({ item }: { readonly item: NavigationItem }) => {
    if (item.kind === "heading")
      return (
        <View style={styles.sectionHeading}>
          <Text accessibilityRole="header" style={[ui.sectionLabel, { color: theme.secondary }]}>
            {t(item.title === "Drafts" ? "Drafts" : item.title === "Topics" ? "Topics" : "Conversations")}
          </Text>
          {item.title !== "Drafts" ? (
            <IconButton
              plain
              name="plus"
              label={t(item.title === "Topics" ? "Create topic" : "New chat")}
              onPress={item.title === "Topics" ? onCreateTopic : onNew}
              disabled={state.loading}
            />
          ) : null}
        </View>
      )
    if (item.kind === "topic") {
      const selected = state.route.kind === "topic" && state.route.id === item.topic.id
      return (
        <View style={[styles.topicRow, { backgroundColor: selected ? theme.selection : "transparent" }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => onSelectTopic(item.topic.id)}
            onLongPress={() => onTopicActions(item.topic)}
            style={styles.topicLabel}
          >
            <Icon
              name={item.expanded ? "folder.fill" : "folder"}
              color={selected ? theme.accent : theme.secondary}
              size={18}
            />
            <Text
              numberOfLines={1}
              style={[styles.rowTitle, { color: theme.text, fontWeight: selected ? "600" : "500" }]}
            >
              {item.topic.title}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Actions for {{title}}", { title: item.topic.title })}
            onPress={() => onTopicActions(item.topic)}
            style={styles.smallAction}
          >
            <Icon name="ellipsis" color={theme.secondary} size={18} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t(item.expanded ? "Collapse {{title}}" : "Expand {{title}}", { title: item.topic.title })}, ${t("{{count}} conversations", { count: item.count })}`}
            accessibilityState={{ expanded: item.expanded }}
            onPress={() => toggleTopic(item.topic.id)}
            style={styles.smallAction}
          >
            <Icon name={item.expanded ? "chevron.down" : "chevron.right"} color={theme.secondary} size={11} />
          </Pressable>
        </View>
      )
    }
    if (item.kind === "draft")
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Open draft: {{text}}", {
            text: (item.draft.text || item.draft.attachments?.[0]?.asset.name || t("Attachments")).slice(0, 80),
          })}
          onPress={() => onOpenDraft(item.key)}
          style={({ pressed }) => [
            styles.conversationRow,
            { backgroundColor: pressed ? theme.surface : "transparent" },
          ]}
        >
          <Icon name="square.and.pencil" color={theme.secondary} size={17} />
          <View style={styles.rowCopy}>
            <Text numberOfLines={1} style={[styles.rowTitle, { color: theme.text }]}>
              {item.draft.text || item.draft.attachments?.[0]?.asset.name || t("Attachments")}
            </Text>
            <Text style={[styles.rowCaption, { color: theme.secondary }]}>{t("Draft")}</Text>
          </View>
        </Pressable>
      )
    const selected = state.route.kind === "conversation" && state.route.id === item.conversation.id
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityActions={[{ name: "showMenu", label: t("Conversation actions") }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "showMenu") onConversationActions(item.conversation)
        }}
        onPress={() => onSelectConversation(item.conversation.id)}
        onLongPress={() => onConversationActions(item.conversation)}
        style={({ pressed }) => [
          styles.conversationRow,
          item.nested && styles.nestedRow,
          { backgroundColor: selected ? theme.selection : pressed ? theme.surface : "transparent" },
        ]}
      >
        <Icon name="bubble.left" color={selected ? theme.accent : theme.secondary} size={16} />
        <View style={styles.rowCopy}>
          <Text
            numberOfLines={2}
            style={[styles.rowTitle, { color: theme.text, fontWeight: selected ? "600" : "400" }]}
          >
            {item.conversation.title}
          </Text>
          {item.conversation.execution ? (
            <Text style={[styles.rowCaption, { color: theme.secondary }]}>
              {t(
                item.conversation.execution.status === "paused"
                  ? item.conversation.execution.pauseReason === "question"
                    ? "Awaiting your answer"
                    : "Paused"
                  : "Responding",
              )}
            </Text>
          ) : null}
        </View>
      </Pressable>
    )
  }
  return (
    <SafeAreaView
      edges={["top", "bottom", "left"]}
      accessibilityViewIsModal={open}
      onAccessibilityEscape={onClose}
      style={[ui.screen, { backgroundColor: theme.drawer }]}
    >
      <View style={styles.brandRow}>
        <Text accessibilityRole="header" style={[styles.wordmark, { color: theme.accent }]}>
          Magi
        </Text>
        <IconButton plain name="xmark" label={t("Close menu")} onPress={onClose} />
      </View>
      <View style={styles.topActions}>
        <GlassSurface style={styles.newChat} interactive>
          <Pressable accessibilityRole="button" onPress={onNew} style={styles.newChatButton}>
            <Icon name="square.and.pencil" color={theme.accent} size={20} />
            <Text style={[styles.newChatText, { color: theme.text }]}>{t("New chat")}</Text>
          </Pressable>
        </GlassSurface>
        <View style={[styles.search, { backgroundColor: theme.surface }]}>
          <Icon name="magnifyingglass" color={theme.secondary} size={17} />
          <TextInput
            accessibilityLabel={t("Search conversations and topics")}
            placeholder={t("Search")}
            placeholderTextColor={theme.muted}
            value={search}
            onChangeText={setSearch}
            autoCorrect={false}
            style={[styles.searchInput, { color: theme.text }]}
          />
          {search ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Clear search")}
              onPress={() => setSearch("")}
              style={styles.smallAction}
            >
              <Icon name="xmark.circle.fill" color={theme.secondary} size={16} />
            </Pressable>
          ) : null}
        </View>
      </View>
      <FlatList
        data={items}
        keyExtractor={(item) => `${item.kind}:${item.key}`}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        ListFooterComponent={
          <>
            {!state.loading && !items.some((item) => item.kind !== "heading") ? (
              <Text style={[styles.empty, ui.detail, { color: theme.secondary }]}>
                {t(search ? "No matches." : "Your conversations will appear here.")}
              </Text>
            ) : null}
            {!state.topics.length && !search ? (
              <Pressable
                accessibilityRole="button"
                disabled={state.loading}
                onPress={onCreateTopic}
                style={styles.createTopic}
              >
                <Icon name="folder.badge.plus" color={theme.secondary} size={18} />
                <Text style={[ui.detail, { color: theme.secondary }]}>{t("Create a topic")}</Text>
              </Pressable>
            ) : null}
          </>
        }
      />
      <View style={[styles.footer, { borderTopColor: theme.border }]}>
        <GlassSurface style={styles.serverGlass} interactive>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Actions for {{title}}", { title: connection.name })}
            onPress={onServer}
            style={styles.serverRow}
          >
            <Icon name={connection.mode === "local" ? "desktopcomputer" : "cloud"} color={theme.accent} size={22} />
            <View style={styles.rowCopy}>
              <Text numberOfLines={1} style={[styles.serverName, { color: theme.text }]}>
                {connection.mode === "local" ? t("Device Hub") : connection.name}
              </Text>
              <Text numberOfLines={1} style={[styles.rowCaption, { color: theme.secondary }]}>
                {new URL(connection.origin).host}
              </Text>
            </View>
            <Icon name="chevron.up.chevron.down" color={theme.secondary} size={12} />
          </Pressable>
        </GlassSurface>
        <Pressable accessibilityRole="button" onPress={onSettings} style={styles.settings}>
          <Icon name="gearshape" color={theme.secondary} size={19} />
          <Text style={[styles.rowTitle, { color: theme.text }]}>{t("Settings")}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  brandRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingLeft: 26,
    paddingRight: 14,
    paddingTop: 10,
    paddingBottom: 12,
  },
  wordmark: { fontSize: 27, fontWeight: "600", letterSpacing: -0.9 },
  topActions: { paddingHorizontal: 20, gap: 14, paddingBottom: 12 },
  newChat: { borderRadius: 18 },
  newChatButton: { minHeight: 54, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16 },
  newChatText: { fontSize: 17, fontWeight: "600" },
  search: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 14, borderRadius: 13 },
  searchInput: { flex: 1, minHeight: 46, fontSize: 16 },
  list: { paddingHorizontal: 12, paddingBottom: 24 },
  sectionHeading: {
    flexDirection: "row",
    minHeight: 52,
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 14,
    paddingTop: 12,
  },
  topicRow: { minHeight: 52, flexDirection: "row", alignItems: "center", borderRadius: 12 },
  topicLabel: { flex: 1, minHeight: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14 },
  smallAction: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  rowTitle: { fontSize: 16, lineHeight: 23, flexShrink: 1 },
  conversationRow: {
    minHeight: 54,
    paddingHorizontal: 14,
    paddingVertical: 13,
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    borderRadius: 12,
  },
  nestedRow: { marginLeft: 20 },
  rowCopy: { flex: 1, gap: 3 },
  rowCaption: { fontSize: 12, lineHeight: 17 },
  empty: { padding: 16 },
  createTopic: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 10, padding: 14 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 20, paddingTop: 16, gap: 6 },
  serverGlass: { borderRadius: 20 },
  serverRow: { minHeight: 76, padding: 16, flexDirection: "row", alignItems: "center", gap: 14 },
  serverName: { fontSize: 15, fontWeight: "600" },
  settings: { minHeight: 50, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 12 },
})
