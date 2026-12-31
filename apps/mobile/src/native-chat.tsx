import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { Drawer } from "react-native-drawer-layout"
import { useRouter } from "expo-router"
import type { ConversationID, ConversationListItem, TopicID, TopicRecord } from "@magi/chat/contracts"
import {
  activeMainRun,
  latestPausedMainRun,
  latestSuggestions,
  mainBranchId,
  pendingQuestion,
  projectTranscript,
  type TranscriptMessage,
} from "@magi/client/conversation-state"
import { choiceFromLatestRun } from "@magi/client/session-state"
import { useI18n } from "@magi/i18n/react"
import { ChatComposer } from "./chat-composer"
import { ChatChoice, ChatQuestionForm } from "./chat-question"
import { ChatNavigation } from "./chat-navigation"
import { routeDraftKey, type ChatRoute, type ChatWorkspace, type WorkspaceState } from "./chat-workspace"
import { chatErrorMessage } from "./conversation-view"
import { MessageContent } from "./message-content"
import { messageCopyText, messageDisplayParts } from "./message-parts"
import { CopyButton } from "./copy-button"
import { createConversationScroll } from "./conversation-scroll"
import { attachmentsReadyToSend } from "./attachment-uploads"
import { resolveComposerChoice } from "./composer-choice"
import { useChatWorkspace } from "./connection-context"
import type { ServerConnection } from "./server-connection"
import { GlassSurface, Icon, IconButton, Notice, ui, useMobileTheme } from "./ui"

export function NativeChat({ connection }: { readonly connection: ServerConnection }) {
  const theme = useMobileTheme()
  const dimensions = useWindowDimensions()
  const { t, statusText } = useI18n()
  const workspace = useChatWorkspace()
  const router = useRouter()
  const state = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot)
  const [menu, setMenu] = useState(false)

  const perform = async (work: () => Promise<void>) => {
    try {
      await work()
    } catch (reason) {
      Alert.alert(t("Could not complete the change"), chatErrorMessage(reason))
    }
  }
  const promptName = (title: string, value: string, save: (name: string) => Promise<void>) => {
    Alert.prompt(
      title,
      undefined,
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Save"),
          onPress: (name) => {
            const trimmed = name?.trim()
            if (!trimmed) return
            if (trimmed.length > 200) {
              Alert.alert(t("Name too long"), t("Use 200 characters or fewer."))
              return
            }
            void perform(() => save(trimmed))
          },
        },
      ],
      "plain-text",
      value,
    )
  }
  const newChat = (topicId?: TopicID) => {
    Keyboard.dismiss()
    workspace.newChat(topicId)
    setMenu(false)
  }
  const createTopic = () =>
    promptName(t("New topic"), "", async (title) => {
      const topic = await workspace.createTopic(title)
      workspace.selectTopic(topic.id)
      setMenu(false)
    })
  const conversationActions = (conversation: ConversationListItem) => {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: conversation.title,
        options: [t("Rename"), t("Move to topic"), t("Delete conversation"), t("Instructions"), t("Cancel")],
        cancelButtonIndex: 4,
        destructiveButtonIndex: 2,
        disabledButtonIndices: conversation.execution && conversation.execution.status !== "paused" ? [2] : [],
      },
      (index) => {
        if (index === 3) {
          workspace.selectConversation(conversation.id)
          setMenu(false)
          router.push("/settings/instructions")
        }
        if (index === 0)
          promptName(t("Rename conversation"), conversation.title, (title) =>
            workspace.renameConversation(conversation.id, title),
          )
        if (index === 1)
          ActionSheetIOS.showActionSheetWithOptions(
            {
              title: t("Move conversation"),
              options: [t("No topic"), ...state.topics.map((topic) => topic.title), t("Cancel")],
              cancelButtonIndex: state.topics.length + 1,
            },
            (choice) => {
              if (choice <= state.topics.length)
                void perform(() =>
                  workspace.moveConversation(conversation.id, choice === 0 ? null : state.topics[choice - 1]!.id),
                )
            },
          )
        if (index === 2)
          Alert.alert(t("Delete conversation?"), t("This removes the saved conversation from this server."), [
            { text: t("Cancel"), style: "cancel" },
            {
              text: t("Delete"),
              style: "destructive",
              onPress: () => void perform(() => workspace.deleteConversation(conversation.id)),
            },
          ])
      },
    )
  }
  const topicActions = (topic: TopicRecord) => {
    const count = state.conversations.filter((conversation) => conversation.topicId === topic.id).length
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: topic.title,
        options: [t("New chat in topic"), t("Rename topic"), t("Delete topic"), t("Topic instructions"), t("Cancel")],
        cancelButtonIndex: 4,
        destructiveButtonIndex: 2,
        disabledButtonIndices: count ? [2] : [],
      },
      (choice) => {
        if (choice === 3) {
          workspace.selectTopic(topic.id)
          setMenu(false)
          router.push("/settings/instructions")
        }
        if (choice === 0) newChat(topic.id)
        if (choice === 1) promptName(t("Rename topic"), topic.title, (title) => workspace.renameTopic(topic.id, title))
        if (choice === 2)
          Alert.alert(t("Delete topic?"), undefined, [
            { text: t("Cancel"), style: "cancel" },
            {
              text: t("Delete"),
              style: "destructive",
              onPress: () => void perform(() => workspace.deleteTopic(topic.id)),
            },
          ])
      },
    )
  }
  const route = state.route
  const selected = route.kind === "conversation" ? state.conversations.find((item) => item.id === route.id) : undefined
  const topicId =
    state.route.kind === "topic"
      ? state.route.id
      : state.route.kind === "draft"
        ? state.route.topicId
        : selected?.topicId
  const topic = state.topics.find((item) => item.id === topicId)
  const title =
    state.route.kind === "topic"
      ? (topic?.title ?? t("Topic"))
      : state.route.kind === "draft"
        ? (topic?.title ?? t("New chat"))
        : (selected?.title ?? t("Conversations"))

  return (
    <>
      <Drawer
        open={menu}
        onOpen={() => {
          Keyboard.dismiss()
          setMenu(true)
          if (!menu) void workspace.load()
        }}
        onClose={() => setMenu(false)}
        drawerPosition="left"
        drawerType="front"
        drawerStyle={{
          width: Math.min(360, dimensions.width * 0.88),
          backgroundColor: theme.drawer,
          borderTopRightRadius: 28,
          borderBottomRightRadius: 28,
          overflow: "hidden",
        }}
        overlayStyle={{ backgroundColor: theme.dark ? "#00000070" : "#14243B2E" }}
        overlayAccessibilityLabel={t("Close navigation menu")}
        renderDrawerContent={() => (
          <ChatNavigation
            state={state}
            connection={connection}
            open={menu}
            onClose={() => setMenu(false)}
            onNew={() => newChat()}
            onCreateTopic={createTopic}
            onSelectTopic={(id) => {
              workspace.selectTopic(id)
              setMenu(false)
            }}
            onSelectConversation={(id) => {
              workspace.selectConversation(id)
              setMenu(false)
            }}
            onOpenDraft={(key) => {
              workspace.openDraft(key)
              setMenu(false)
            }}
            onTopicActions={topicActions}
            onConversationActions={conversationActions}
            onSettings={() => {
              setMenu(false)
              Keyboard.dismiss()
              router.push("/settings")
            }}
            onServer={() => {
              setMenu(false)
              Keyboard.dismiss()
              router.push({ pathname: "/settings", params: { focus: "server" } })
            }}
          />
        )}
        style={{ flex: 1, backgroundColor: theme.paper }}
      >
        <SafeAreaView edges={["top", "bottom", "left", "right"]} style={[ui.screen, { backgroundColor: theme.paper }]}>
          <View style={styles.header}>
            <IconButton
              name="line.3.horizontal"
              label={t("Open menu")}
              onPress={() => {
                Keyboard.dismiss()
                setMenu(true)
                void workspace.load()
              }}
            />
            <Pressable
              accessibilityRole={selected || topic ? "button" : "header"}
              accessibilityLabel={selected || topic ? t("Actions for {{title}}", { title }) : title}
              onPress={selected ? () => conversationActions(selected) : topic ? () => topicActions(topic) : undefined}
              style={styles.headerTitle}
            >
              <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>
                {title}
              </Text>
              {selected || topic ? <Icon name="chevron.down" color={theme.muted} size={10} /> : null}
            </Pressable>
            <IconButton name="square.and.pencil" label={t("New chat")} onPress={() => newChat(topicId)} />
          </View>
          {state.error ? (
            <Notice text={statusText(state.error)} action={t("Try again")} onAction={() => void workspace.load()} />
          ) : null}
          {state.route.kind === "topic" ? (
            <TopicPage
              topic={topic}
              state={state}
              onNew={() => newChat(topicId)}
              onSelect={workspace.selectConversation}
              onActions={conversationActions}
            />
          ) : (
            <ChatPane key={routeDraftKey(state.route)} workspace={workspace} state={state} topic={topic} />
          )}
        </SafeAreaView>
      </Drawer>
    </>
  )
}

function TopicPage({
  topic,
  state,
  onNew,
  onSelect,
  onActions,
}: {
  readonly topic?: TopicRecord
  readonly state: WorkspaceState
  readonly onNew: () => void
  readonly onSelect: (id: ConversationID) => void
  readonly onActions: (conversation: ConversationListItem) => void
}) {
  const theme = useMobileTheme()
  const conversations = state.conversations.filter((item) => topic && item.topicId === topic.id)
  const { t } = useI18n()
  return (
    <FlatList
      data={conversations}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.topicContent}
      ListHeaderComponent={
        <View style={styles.topicIntro}>
          <View style={[styles.topicIcon, { backgroundColor: theme.selection }]}>
            <Icon name="folder" color={theme.accent} size={29} />
          </View>
          <Text accessibilityRole="header" style={[styles.topicTitle, { color: theme.text }]}>
            {topic?.title ?? t("Topic unavailable")}
          </Text>
          <Text style={[ui.detail, { color: theme.secondary }]}>
            {t("{{count}} conversations", { count: conversations.length })}
          </Text>
          {topic ? (
            <GlassSurface style={styles.topicNew} interactive>
              <Pressable accessibilityRole="button" onPress={onNew} style={styles.topicNewButton}>
                <Icon name="plus" color={theme.accent} size={18} />
                <Text style={[styles.topicNewLabel, { color: theme.accent }]}>{t("New chat in this topic")}</Text>
              </Pressable>
            </GlassSurface>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        <Text style={[styles.topicEmpty, ui.body, { color: theme.secondary }]}>
          {t("Keep related conversations together.")}
        </Text>
      }
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => onSelect(item.id)}
          onLongPress={() => onActions(item)}
          style={({ pressed }) => [
            styles.topicConversation,
            { backgroundColor: pressed ? theme.surface : "transparent", borderBottomColor: theme.border },
          ]}
        >
          <Icon name="bubble.left" color={theme.secondary} size={18} />
          <Text style={[ui.body, { color: theme.text, flex: 1 }]}>{item.title}</Text>
          <Icon name="chevron.right" color={theme.muted} size={12} />
        </Pressable>
      )}
    />
  )
}

function ChatPane({
  workspace,
  state,
  topic,
}: {
  readonly workspace: ChatWorkspace
  readonly state: WorkspaceState
  readonly topic?: TopicRecord
}) {
  if (state.route.kind === "conversation")
    return <ConversationPane workspace={workspace} state={state} route={state.route} />
  if (state.route.kind !== "draft") return null
  return (
    <DraftPane workspace={workspace} state={state} draftKey={state.route.key} focus={state.route.focus} topic={topic} />
  )
}

function DraftPane({
  workspace,
  state,
  draftKey,
  focus,
  topic,
}: {
  readonly workspace: ChatWorkspace
  readonly state: WorkspaceState
  readonly draftKey: string
  readonly focus: boolean
  readonly topic?: TopicRecord
}) {
  const theme = useMobileTheme()
  const draft = state.drafts[draftKey] ?? { text: "" }
  const { t } = useI18n()
  const { model, variant } = resolveComposerChoice(state.models, draft, undefined, state.settings?.defaultModel)
  return (
    <KeyboardAvoidingView style={ui.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={styles.welcome}>
        <Text style={[styles.welcomeBrand, { color: theme.accent }]}>Magi</Text>
        <Text accessibilityRole="header" style={[styles.welcomeTitle, { color: theme.text }]}>
          {t("What’s on your mind?")}
        </Text>
        <Text style={[styles.welcomeDetail, { color: theme.secondary }]}>
          {topic
            ? t("A new conversation in {{title}}.", { title: topic.title })
            : t("A little curiosity goes a long way.")}
        </Text>
        {state.loading ? (
          <ActivityIndicator
            accessibilityLabel={t("Loading your models")}
            color={theme.accent}
            style={{ marginTop: 24 }}
          />
        ) : null}
      </View>
      {!state.loading && !state.models.length ? (
        <Notice
          text={t("No connected models are available on this server.")}
          action={t("Reload models")}
          onAction={() => void workspace.load()}
        />
      ) : null}
      <ChatComposer
        text={draft.text}
        attachments={draft.attachments}
        attachmentPolicy={state.attachmentPolicy}
        onAddAttachments={(attachments) => workspace.addAttachments(draftKey, attachments)}
        onRemoveAttachment={workspace.removeAttachment}
        onRetryAttachment={workspace.retryAttachment}
        variant={variant}
        onSelectVariant={(variant) => {
          if (model) workspace.setDraft(draftKey, { model: model.selection, variant })
        }}
        onChangeText={(text) => workspace.setDraft(draftKey, { text })}
        model={model}
        models={state.models}
        onSelectModel={(selection, variant) => workspace.setDraft(draftKey, { model: selection, variant })}
        onSend={() => {
          if (model) void workspace.send(draftKey, model.selection, variant)
        }}
        canSend={Boolean(
          model &&
            (draft.text.trim() || draft.attachments?.length) &&
            attachmentsReadyToSend(draft.attachments, model) &&
            !state.loading &&
            !state.creating,
        )}
        pending={Boolean(state.creating)}
        focusToken={focus ? draftKey : undefined}
      />
    </KeyboardAvoidingView>
  )
}

function ConversationPane({
  workspace,
  state,
  route,
}: {
  readonly workspace: ChatWorkspace
  readonly state: WorkspaceState
  readonly route: Extract<ChatRoute, { readonly kind: "conversation" }>
}) {
  const { id, focus } = route
  const theme = useMobileTheme()
  const view = workspace.getView(id)
  const { t, statusText, locale } = useI18n()
  const conversation = useSyncExternalStore(view.subscribe, view.getSnapshot)
  const draft = state.drafts[id] ?? { text: "" }
  const list = useRef<FlatList<TranscriptMessage>>(null)
  const viewportHeight = useRef(0)
  const contentHeight = useRef(0)
  const fillViewport = () => {
    if (viewportHeight.current > 0 && contentHeight.current > 0 && contentHeight.current <= viewportHeight.current + 80)
      void view.loadOlder()
  }
  const [following, setFollowing] = useState(true)
  const [scroll] = useState(() =>
    createConversationScroll({
      scrollToOffset: (offset, animated) => list.current?.scrollToOffset({ offset, animated }),
      onFollowingChange: setFollowing,
    }),
  )
  useLayoutEffect(() => {
    scroll.reset()
    return scroll.dispose
  }, [route, scroll])
  const branch = conversation.snapshot && mainBranchId(conversation.snapshot)
  const latest = choiceFromLatestRun(conversation.snapshot?.runs.filter((run) => run.branchId === branch) ?? [])
  const { model, variant } = resolveComposerChoice(state.models, draft, latest, state.settings?.defaultModel)
  const requestedModel = draft.model ?? latest?.model ?? state.settings?.defaultModel
  const fallback =
    requestedModel &&
    model &&
    (requestedModel.provider !== model.selection.provider || requestedModel.model !== model.selection.model)
  const transcript = conversation.snapshot
    ? projectTranscript(conversation.snapshot, conversation.progress, conversation.optimistic)
    : []
  const run = activeMainRun(conversation.snapshot)
  const paused = latestPausedMainRun(conversation.snapshot)
  const question = pendingQuestion(paused)
  const questionForm = question && paused && (
    <ChatQuestionForm
      key={`${paused.id}:${question.toolCallId}`}
      questions={question.questions}
      approval={question.approval}
      busy={conversation.answering}
      onAnswer={(answers) => void view.respond(question.toolCallId, answers)}
      onCancel={() => void view.respond(question.toolCallId)}
    />
  )
  const suggestions =
    !run && !paused && !conversation.pending && model && !draft.text && !draft.attachments?.length
      ? latestSuggestions(transcript)
      : []
  useEffect(() => {
    if (AppState.currentState === "active" || AppState.currentState === null) view.start()
    const lifecycle = AppState.addEventListener("change", (status) => {
      if (status === "active") view.start()
      else view.suspend()
    })
    return () => {
      lifecycle.remove()
      workspace.releaseView(id, view)
    }
  }, [view, workspace, id])
  return (
    <KeyboardAvoidingView style={ui.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={ui.screen}>
        <FlatList
          ref={list}
          data={transcript}
          keyExtractor={(item) => item.message.id}
          contentContainerStyle={styles.messages}
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={following ? undefined : { minIndexForVisible: 0 }}
          onLayout={(event) => {
            viewportHeight.current = event.nativeEvent.layout.height
            scroll.layout(viewportHeight.current)
            fillViewport()
          }}
          onScroll={(event) => {
            const metrics = scrollMetrics(event)
            scroll.scroll(metrics)
            if (!following && metrics.offset < 240) void view.loadOlder()
          }}
          onScrollBeginDrag={scroll.beginDrag}
          onScrollEndDrag={(event) => {
            const metrics = scrollMetrics(event)
            scroll.endDrag(metrics)
            if (metrics.offset < 240 && metrics.contentHeight - metrics.viewportHeight - metrics.offset >= 80)
              void view.loadOlder()
          }}
          onMomentumScrollBegin={scroll.beginMomentum}
          onMomentumScrollEnd={(event) => scroll.endMomentum(scrollMetrics(event))}
          scrollEventThrottle={100}
          onContentSizeChange={(_width, height) => {
            contentHeight.current = height
            scroll.contentSize(height)
            fillViewport()
          }}
          ListFooterComponent={
            question?.approval ? (
              questionForm
            ) : suggestions.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {suggestions.map((text) => (
                  <ChatChoice
                    key={text}
                    text={text}
                    onPress={() => {
                      if (!model) return
                      workspace.setDraft(id, { text })
                      void workspace.send(id, model.selection, variant)
                    }}
                  />
                ))}
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            <View style={styles.transcriptEmpty}>
              {conversation.snapshot ? (
                <Text style={[ui.body, { color: theme.secondary }]}>{t("Ask a question to begin.")}</Text>
              ) : (
                <ActivityIndicator accessibilityLabel={t("Loading saved conversation")} color={theme.accent} />
              )}
            </View>
          }
          renderItem={({ item }) => {
            if (item.mcp)
              return (
                <Text accessibilityLiveRegion="polite" style={[ui.detail, { color: theme.secondary }]}>
                  MCP · {item.mcp.tool} · {t(item.mcp.label)}
                </Text>
              )
            if (item.memorySaved !== undefined)
              return (
                <Text accessibilityLiveRegion="polite" style={[ui.detail, { color: theme.secondary }]}>
                  {t(item.memorySaved ? "Preferences saved" : "Preferences not saved")}
                </Text>
              )
            if (item.conversationSearch) {
              const { query, label, matches } = item.conversationSearch
              return (
                <View>
                  <Text accessibilityLiveRegion="polite" style={[ui.detail, { color: theme.secondary }]}>
                    {t(label)}
                    {query ? ` “${query}”` : ""}
                  </Text>
                  {matches.map(({ conversationId, title, updatedAt, excerpt }) => (
                    <Pressable
                      key={conversationId}
                      accessibilityRole="link"
                      onPress={() => workspace.selectConversation(conversationId)}
                      style={({ pressed }) => [
                        styles.topicConversation,
                        {
                          backgroundColor: pressed ? theme.surface : "transparent",
                          borderBottomColor: theme.border,
                        },
                      ]}
                    >
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={[ui.body, { color: theme.text, fontWeight: "600" }]}>{title}</Text>
                        {excerpt && <Text style={[ui.detail, { color: theme.secondary }]}>{excerpt}</Text>}
                        <Text style={[styles.responseModel, { color: theme.secondary }]}>
                          {new Date(updatedAt).toLocaleDateString(locale)}
                        </Text>
                      </View>
                      <Icon name="chevron.right" color={theme.muted} size={12} />
                    </Pressable>
                  ))}
                </View>
              )
            }
            const user = item.message.role === "user"
            const parts = messageDisplayParts(item.message.role, item.parts)
            const copyText = item.streaming ? "" : messageCopyText(parts)
            const sourceRun = conversation.snapshot?.runs.find((run) => run.id === item.runId)
            const applicationStatus = item.message.id.startsWith("progress:") && sourceRun && !sourceRun.errorMessage
            const source = state.models.find(
              (option) =>
                option.selection.provider === item.message.provider && option.selection.model === item.message.model,
            )
            return (
              <View
                style={[
                  styles.message,
                  user ? [styles.userMessage, { backgroundColor: theme.surface }] : styles.assistantMessage,
                ]}
              >
                {!user ? (
                  <View style={styles.responseIdentity}>
                    <Icon name="circle.hexagongrid" color={theme.secondary} size={13} />
                    <Text numberOfLines={1} style={[styles.responseModel, { color: theme.secondary }]}>
                      {source?.label ?? item.message.model ?? "Magi"}
                    </Text>
                    {item.streaming ? <ActivityIndicator size="small" color={theme.secondary} /> : null}
                  </View>
                ) : null}
                {item.magiRevision && (
                  <Text style={[styles.responseModel, { color: theme.secondary }]}>{t("Revised with MAGI")}</Text>
                )}
                {item.answeredQuestions?.map(({ text, answer }, index) => (
                  <View key={index}>
                    <Text style={[ui.detail, { color: theme.secondary }]}>{text}</Text>
                    <Text style={[ui.body, { color: theme.text }]}>{answer?.join(", ") ?? t("Decide for me")}</Text>
                  </View>
                ))}
                {parts.map((part) => (
                  <MessageContent
                    key={part.id}
                    markdown={item.message.role === "assistant"}
                    content={
                      applicationStatus && part.content.type === "error"
                        ? { ...part.content, message: statusText(part.content.message) }
                        : part.content
                    }
                  />
                ))}
                {copyText ? (
                  <View style={user ? styles.userCopy : styles.assistantCopy}>
                    <CopyButton text={copyText} />
                  </View>
                ) : null}
                {item.optimistic ? (
                  <Text style={[styles.sending, { color: theme.secondary }]}>{t("Sending…")}</Text>
                ) : null}
                {item.streaming && !item.parts.length ? (
                  <Text style={[ui.body, { color: theme.secondary }]}>{t("Thinking…")}</Text>
                ) : null}
              </View>
            )
          }}
        />
        {!following ? (
          <View style={styles.jump}>
            <IconButton
              name="arrow.down"
              label={t("Jump to latest message")}
              onPress={() => scroll.reset(!theme.reduceMotion)}
            />
          </View>
        ) : null}
      </View>
      {conversation.error ? (
        <Notice
          text={conversation.error}
          action={t(conversation.pending?.status === "uncertain" ? "Retry same request" : "Reconnect")}
          onAction={() => {
            if (conversation.pending?.status === "uncertain")
              void view.retryAdmission().then((text) => {
                if (text) workspace.setDraft(id, { text })
              })
            else view.start()
          }}
        />
      ) : null}
      {!conversation.error && conversation.connection === "reconnecting" ? (
        <Text accessibilityLiveRegion="polite" style={[styles.connectionStatus, { color: theme.secondary }]}>
          {t("Reconnecting to your conversation…")}
        </Text>
      ) : null}
      {fallback ? (
        <Text style={[styles.connectionStatus, { color: theme.secondary }]}>
          {t("Saved model unavailable. Next response uses {{model}}.", { model: model.label })}
        </Text>
      ) : null}
      {!question?.approval && questionForm}
      {!question && (
        <ChatComposer
          text={draft.text}
          attachments={draft.attachments}
          attachmentPolicy={state.attachmentPolicy}
          onAddAttachments={(attachments) => workspace.addAttachments(id, attachments)}
          onRemoveAttachment={workspace.removeAttachment}
          onRetryAttachment={workspace.retryAttachment}
          variant={variant}
          onSelectVariant={(variant) => {
            if (model) workspace.setDraft(id, { model: model.selection, variant })
          }}
          onChangeText={(text) => workspace.setDraft(id, { text })}
          model={model}
          models={state.models}
          onSelectModel={(selection, variant) => workspace.setDraft(id, { model: selection, variant })}
          onSend={() => {
            if (model) void workspace.send(id, model.selection, variant)
          }}
          canSend={Boolean(
            model &&
              (draft.text.trim() || draft.attachments?.length) &&
              attachmentsReadyToSend(draft.attachments, model) &&
              conversation.snapshot &&
              !run &&
              !conversation.pending,
          )}
          pending={Boolean(conversation.pending)}
          onStop={run ? view.stop : undefined}
          focusToken={focus ? id : undefined}
        />
      )}
    </KeyboardAvoidingView>
  )
}

const scrollMetrics = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => ({
  offset: nativeEvent.contentOffset.y,
  contentHeight: nativeEvent.contentSize.height,
  viewportHeight: nativeEvent.layoutMeasurement.height,
})

const styles = StyleSheet.create({
  header: {
    minHeight: 74,
    paddingHorizontal: 20,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
  },
  headerTitle: { flex: 1, minHeight: 44, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 7 },
  title: { fontSize: 17, fontWeight: "600", letterSpacing: -0.3, flexShrink: 1 },
  welcome: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, paddingBottom: 56 },
  welcomeBrand: { fontSize: 34, fontWeight: "600", letterSpacing: -1.3, marginBottom: 24 },
  welcomeTitle: { fontSize: 28, fontWeight: "600", letterSpacing: -0.7, textAlign: "center", lineHeight: 35 },
  welcomeDetail: { fontSize: 16, lineHeight: 24, textAlign: "center", marginTop: 12, maxWidth: 280 },
  topicContent: { paddingHorizontal: 24, paddingBottom: 32 },
  topicIntro: { alignItems: "flex-start", paddingVertical: 32, gap: 12 },
  topicIcon: {
    width: 62,
    height: 62,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  topicTitle: { fontSize: 30, fontWeight: "600", letterSpacing: -0.7 },
  topicNew: { marginTop: 16, borderRadius: 18, alignSelf: "stretch" },
  topicNewButton: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 16,
  },
  topicNewLabel: { fontSize: 16, fontWeight: "600" },
  topicEmpty: { paddingVertical: 20 },
  topicConversation: {
    minHeight: 72,
    paddingVertical: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  messages: { paddingHorizontal: 24, paddingTop: 20, paddingBottom: 28, gap: 28 },
  message: { gap: 10 },
  userCopy: { alignSelf: "flex-end", marginRight: -12, marginTop: -10, marginBottom: -10 },
  assistantCopy: { alignSelf: "flex-start", marginLeft: -12, marginTop: -6 },
  userMessage: { alignSelf: "flex-end", maxWidth: "90%", borderRadius: 22, paddingHorizontal: 18, paddingVertical: 13 },
  assistantMessage: { alignSelf: "stretch" },
  responseIdentity: { flexDirection: "row", gap: 7, alignItems: "center", minHeight: 20 },
  responseModel: { fontSize: 12, fontWeight: "500", flexShrink: 1 },
  sending: { fontSize: 11 },
  transcriptEmpty: { paddingVertical: 40, alignItems: "center" },
  jump: { position: "absolute", bottom: 10, right: 22 },
  connectionStatus: { fontSize: 13, lineHeight: 19, paddingHorizontal: 26, paddingVertical: 8 },
})
