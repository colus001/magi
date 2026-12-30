import type { ConversationListItem, TopicID, TopicRecord } from "@magi/chat/contracts"
import type { ComposerDraft } from "./chat-workspace"

export type NavigationItem =
  | { readonly kind: "heading"; readonly key: string; readonly title: "Drafts" | "Topics" | "Conversations" }
  | { readonly kind: "draft"; readonly key: string; readonly draft: ComposerDraft }
  | {
      readonly kind: "topic"
      readonly key: string
      readonly topic: TopicRecord
      readonly count: number
      readonly expanded: boolean
    }
  | {
      readonly kind: "conversation"
      readonly key: string
      readonly conversation: ConversationListItem
      readonly nested: boolean
    }

export const navigationItems = (
  conversations: ReadonlyArray<ConversationListItem>,
  topics: ReadonlyArray<TopicRecord>,
  drafts: Readonly<Record<string, ComposerDraft>>,
  expanded: ReadonlySet<TopicID>,
  search: string,
): ReadonlyArray<NavigationItem> => {
  const query = search.trim().toLowerCase()
  const result: NavigationItem[] = []
  const pending = Object.entries(drafts).filter(
    ([key, draft]) =>
      key.startsWith("draft:") &&
      (draft.text.trim() || draft.attachments?.length) &&
      (!query ||
        `${draft.text} ${draft.attachments?.map(({ asset }) => asset.name).join(" ") ?? ""}`
          .toLowerCase()
          .includes(query)),
  )
  if (pending.length)
    result.push(
      { kind: "heading", key: "drafts", title: "Drafts" },
      ...pending.map(([key, draft]) => ({ kind: "draft" as const, key, draft })),
    )
  const topicRows = topics.flatMap((topic): NavigationItem[] => {
    const children = conversations.filter((conversation) => conversation.topicId === topic.id)
    const matches = !query || topic.title.toLowerCase().includes(query)
    const visible = matches
      ? children
      : children.filter((conversation) => conversation.title.toLowerCase().includes(query))
    if (!matches && !visible.length) return []
    const open = Boolean(query) || expanded.has(topic.id)
    return [
      { kind: "topic", key: topic.id, topic, count: children.length, expanded: open },
      ...(open
        ? visible.map((conversation) => ({
            kind: "conversation" as const,
            key: conversation.id,
            conversation,
            nested: true,
          }))
        : []),
    ]
  })
  if (topicRows.length) result.push({ kind: "heading", key: "topics", title: "Topics" }, ...topicRows)
  const ungrouped = conversations.filter(
    (conversation) => !conversation.topicId && (!query || conversation.title.toLowerCase().includes(query)),
  )
  result.push(
    { kind: "heading", key: "conversations", title: "Conversations" },
    ...ungrouped.map((conversation) => ({
      kind: "conversation" as const,
      key: conversation.id,
      conversation,
      nested: false,
    })),
  )
  return result
}
