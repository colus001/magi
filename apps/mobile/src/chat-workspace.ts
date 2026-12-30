import type {
  AttachmentPolicy,
  ChatSettings,
  ConversationID,
  ConversationListItem,
  ConversationSnapshot,
  ModelSelection,
  ModelVariant,
  MessageTiming,
  TopicID,
  TopicRecord,
  UpdateChatSettingsRequest,
} from "@magi/chat/contracts"
import { attachmentExpired, modelSupportsAttachment, supportedModelVariants } from "@magi/chat/contracts"
import { catalogModels, sameModel, type ModelOption } from "@magi/client/model-options"
import { activeMainRun, latestPausedMainRun } from "@magi/client/conversation-state"
import { chatErrorMessage, createConversationView } from "./conversation-view"
import type { MobileApi } from "./mobile-api"
import { captureMessageTime } from "./message-time"
import {
  createAttachmentUploads,
  validateAttachments,
  type PendingAttachment,
  type SelectedAttachment,
} from "./attachment-uploads"

export type ChatRoute =
  | { readonly kind: "draft"; readonly key: string; readonly topicId?: TopicID; readonly focus: boolean }
  | { readonly kind: "conversation"; readonly id: ConversationID; readonly focus?: boolean }
  | { readonly kind: "topic"; readonly id: TopicID }

export interface ComposerDraft {
  readonly text: string
  readonly model?: ModelSelection
  readonly variant?: ModelVariant
  readonly topicId?: TopicID
  readonly attachments?: ReadonlyArray<PendingAttachment>
}

export interface WorkspaceState {
  readonly route: ChatRoute
  readonly drafts: Readonly<Record<string, ComposerDraft>>
  readonly conversations: ReadonlyArray<ConversationListItem>
  readonly topics: ReadonlyArray<TopicRecord>
  readonly models: ReadonlyArray<ModelOption>
  readonly settings?: ChatSettings
  readonly attachmentPolicy?: AttachmentPolicy
  readonly loading: boolean
  readonly creating?: string
  readonly error?: string
}

export const routeDraftKey = (route: ChatRoute) =>
  route.kind === "conversation" ? route.id : route.kind === "draft" ? route.key : undefined

export const createChatWorkspace = (api: MobileApi, randomBytes?: () => Uint8Array) => {
  let nextDraft = 1
  let version = 0
  let state: WorkspaceState = {
    route: { kind: "draft", key: "draft:1", focus: false },
    drafts: { "draft:1": { text: "" } },
    conversations: [],
    topics: [],
    models: [],
    loading: true,
  }
  const listeners = new Set<() => void>()
  const views = new Map<ConversationID, ReturnType<typeof createConversationView>>()
  const submissions = new Map<
    ConversationID,
    { messageId: string; text: string; attachments: ReadonlyArray<PendingAttachment> }
  >()
  const update = (value: Partial<WorkspaceState>) => {
    state = { ...state, ...value }
    listeners.forEach((listener) => listener())
  }
  const uploads = createAttachmentUploads(api, (attachments) =>
    update({
      drafts: Object.fromEntries(
        Object.entries(state.drafts).map(([key, draft]) => [
          key,
          attachments[key] || draft.attachments ? { ...draft, attachments: attachments[key] ?? [] } : draft,
        ]),
      ),
    }),
  )
  const clearSubmission = (id: ConversationID) => {
    const sent = submissions.get(id)
    if (!sent) return
    submissions.delete(id)
    if (state.drafts[id]?.text === sent.text) setDraft(id, { text: "" })
    for (const attachment of sent.attachments) uploads.remove(attachment.key, true)
  }
  const getView = (id: ConversationID, seed?: ConversationSnapshot) => {
    const existing = views.get(id)
    if (existing) return existing
    const created = createConversationView(id, api, randomBytes, seed)
    views.set(id, created)
    let lastSnapshot: ConversationSnapshot | undefined
    created.subscribe(() => {
      const snapshot = created.getSnapshot().snapshot
      const sent = submissions.get(id)
      if (sent && snapshot?.messages.some(({ message }) => message.id === sent.messageId)) clearSubmission(id)
      const current = state.conversations.find((item) => item.id === id)
      if (!snapshot || snapshot === lastSnapshot || !current) return
      lastSnapshot = snapshot
      if (snapshot.conversation.updatedAt < current.updatedAt) return
      const run = activeMainRun(snapshot) ?? latestPausedMainRun(snapshot)
      const execution =
        run && (run.status === "pending" || run.status === "running" || run.status === "paused")
          ? {
              runId: run.id,
              status: run.status,
              pauseReason: run.pauseReason,
              resumeKind: run.resumeKind,
              checkpointRevision: run.checkpointRevision,
              executionGeneration: run.executionGeneration,
            }
          : undefined
      if (
        current.title === snapshot.conversation.title &&
        current.updatedAt === snapshot.conversation.updatedAt &&
        current.topicId === snapshot.conversation.topicId &&
        current.execution?.runId === execution?.runId &&
        current.execution?.status === execution?.status &&
        current.execution?.checkpointRevision === execution?.checkpointRevision
      )
        return
      update({
        conversations: state.conversations.map((item) =>
          item.id === id ? { ...snapshot.conversation, execution } : item,
        ),
      })
    })
    return created
  }
  const newChat = (topicId?: TopicID) => {
    const key = `draft:${++nextDraft}`
    const drafts = Object.fromEntries(
      Object.entries(state.drafts).filter(
        ([id, draft]) =>
          !id.startsWith("draft:") || draft.text.trim() || draft.attachments?.length || state.creating === id,
      ),
    )
    update({
      route: { kind: "draft", key, topicId, focus: true },
      drafts: { ...drafts, [key]: { text: "", topicId } },
      error: undefined,
    })
  }
  const setDraft = (key: string, changes: Partial<ComposerDraft>) =>
    update({
      drafts: { ...state.drafts, [key]: { ...state.drafts[key], text: state.drafts[key]?.text ?? "", ...changes } },
    })
  const invalidate = () => {
    version++
  }
  const sendPrompt = async (
    id: ConversationID,
    text: string,
    model: ModelSelection,
    attachments: ReadonlyArray<PendingAttachment>,
    variant?: ModelVariant,
    timing?: MessageTiming,
  ) => {
    const view = getView(id)
    if (view.getSnapshot().pending || activeMainRun(view.getSnapshot().snapshot)) return false
    const work = view.send(
      text,
      model,
      attachments.flatMap((attachment) => (attachment.record ? [attachment.record] : [])),
      variant,
      timing,
    )
    const request = view.getSnapshot().pending?.request
    if (request) submissions.set(id, { messageId: request.messageId, text, attachments })
    const accepted = await work
    if (accepted && view.getSnapshot().pending?.status !== "uncertain") clearSubmission(id)
    if (!accepted) submissions.delete(id)
    return accepted
  }

  return {
    api,
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getView,
    releaseView: (id: ConversationID, view: ReturnType<typeof createConversationView>) => {
      view.suspend()
      // Keep ambiguous admission receipts, not every previously opened transcript.
      if (views.get(id) === view && !view.getSnapshot().pending) views.delete(id)
    },
    newChat,
    setDraft,
    addAttachments: (key: string, attachments: ReadonlyArray<SelectedAttachment>) => {
      if (!attachments.length) return
      try {
        validateAttachments(state.attachmentPolicy, state.drafts[key]?.attachments?.length ?? 0, attachments)
        if (!state.drafts[key]) setDraft(key, {})
        uploads.add(key, attachments)
      } catch (reason) {
        attachments.forEach((asset) => asset.release())
        throw reason
      }
    },
    removeAttachment: uploads.remove,
    retryAttachment: uploads.retry,
    openDraft: (key: string) => {
      const draft = state.drafts[key]
      if (draft && key.startsWith("draft:"))
        update({ route: { kind: "draft", key, topicId: draft.topicId, focus: true }, error: undefined })
    },
    selectConversation: (id: ConversationID) => update({ route: { kind: "conversation", id }, error: undefined }),
    selectTopic: (id: TopicID) => update({ route: { kind: "topic", id }, error: undefined }),
    load: async () => {
      const current = ++version
      try {
        const [conversations, topics, catalog, providers, settings, attachmentPolicy] = await Promise.all([
          api.listConversations(),
          api.listTopics(),
          api.getCatalog(),
          api.listProviders(),
          api.getChatSettings(),
          api.getAttachmentPolicy().catch(() => undefined),
        ])
        if (current !== version) return
        update({
          conversations,
          topics,
          models: catalogModels(catalog, providers.providers),
          settings,
          attachmentPolicy,
          loading: false,
          error: undefined,
        })
      } catch (reason) {
        if (current === version) update({ loading: false, error: chatErrorMessage(reason) })
      }
    },
    suspend: () => {
      invalidate()
      views.forEach((view) => view.suspend())
    },
    dispose: () => {
      invalidate()
      views.forEach((view) => view.suspend())
      uploads.dispose()
    },
    send: async (key: string, model: ModelSelection, variant?: ModelVariant) => {
      const draft = state.drafts[key]
      if (!draft || (!draft.text.trim() && !draft.attachments?.length)) return false
      const text = draft.text
      const attachments = draft.attachments ?? []
      const metadata = state.models.find((option) => sameModel(option.selection, model))?.metadata
      if (
        attachments.some(
          (attachment) => attachment.status !== "ready" || !attachment.record || attachmentExpired(attachment.record),
        )
      )
        return false
      if (attachments.some(({ record }) => record && !modelSupportsAttachment(model, metadata, record.mediaType))) {
        update({ error: "The selected model cannot read this attachment." })
        return false
      }
      if (variant && !supportedModelVariants(model, metadata).includes(variant)) {
        update({ error: "This reasoning level is unavailable for the selected model." })
        return false
      }
      const timing = captureMessageTime()
      if (!key.startsWith("draft:")) {
        return await sendPrompt(key as ConversationID, text, model, attachments, variant, timing)
      }
      if (state.creating) return false
      update({ creating: key, error: undefined })
      try {
        const created = await api.createConversation(draft.topicId ? { topicId: draft.topicId } : {})
        invalidate()
        getView(created.conversation.id, {
          conversation: created.conversation,
          branches: [created.branch],
          messages: [],
          runs: [],
        })
        const { [key]: source, ...remaining } = state.drafts
        update({
          conversations: [created.conversation, ...state.conversations],
          drafts: {
            ...remaining,
            [created.conversation.id]: {
              ...source,
              text: source?.text ?? text,
              model: source?.model ?? model,
              variant: source?.model ? source.variant : variant,
            },
          },
          ...(routeDraftKey(state.route) === key
            ? { route: { kind: "conversation" as const, id: created.conversation.id, focus: true } }
            : {}),
        })
        uploads.move(key, created.conversation.id)
        return await sendPrompt(created.conversation.id, text, model, attachments, variant, timing)
      } catch (reason) {
        update({ error: chatErrorMessage(reason) })
        return false
      } finally {
        update({ creating: undefined })
      }
    },
    createTopic: async (title: string) => {
      const topic = await api.createTopic({ title })
      invalidate()
      update({ topics: [...state.topics, topic] })
      return topic
    },
    renameTopic: async (id: TopicID, title: string) => {
      const topic = await api.updateTopic(id, { title })
      invalidate()
      update({ topics: state.topics.map((item) => (item.id === id ? topic : item)) })
    },
    deleteTopic: async (id: TopicID) => {
      await api.deleteTopic(id)
      invalidate()
      update({
        topics: state.topics.filter((item) => item.id !== id),
        drafts: Object.fromEntries(
          Object.entries(state.drafts).map(([key, draft]) => [
            key,
            draft.topicId === id ? { ...draft, topicId: undefined } : draft,
          ]),
        ),
        ...(state.route.kind === "draft" && state.route.topicId === id
          ? { route: { ...state.route, topicId: undefined } }
          : {}),
      })
      if (state.route.kind === "topic" && state.route.id === id) newChat()
    },
    renameConversation: async (id: ConversationID, title: string) => {
      const conversation = await api.updateConversation(id, { title })
      invalidate()
      update({
        conversations: state.conversations.map((item) => (item.id === id ? { ...item, ...conversation } : item)),
      })
    },
    moveConversation: async (id: ConversationID, topicId: TopicID | null) => {
      const conversation = await api.updateConversation(id, { topicId })
      invalidate()
      update({
        conversations: state.conversations.map((item) =>
          item.id === id ? { ...item, ...conversation, topicId: conversation.topicId } : item,
        ),
      })
    },
    deleteConversation: async (id: ConversationID) => {
      await api.deleteConversation(id)
      invalidate()
      views.get(id)?.suspend()
      views.delete(id)
      submissions.delete(id)
      uploads.clear(id)
      const { [id]: _draft, ...drafts } = state.drafts
      update({ conversations: state.conversations.filter((item) => item.id !== id), drafts })
      if (state.route.kind === "conversation" && state.route.id === id) newChat()
    },
    setDefaultModel: async (model?: ModelSelection) => {
      const settings = await api.updateChatSettings({ defaultModel: model ?? null })
      invalidate()
      update({ settings })
    },
    saveSettings: async (input: UpdateChatSettingsRequest) => {
      const settings = await api.updateChatSettings(input)
      invalidate()
      update({ settings })
    },
    saveTopicInstructions: async (id: TopicID, systemPrompt: string | null) => {
      const topic = await api.updateTopic(id, { systemPrompt })
      invalidate()
      update({ topics: state.topics.map((item) => (item.id === id ? topic : item)) })
    },
  }
}

export type ChatWorkspace = ReturnType<typeof createChatWorkspace>
