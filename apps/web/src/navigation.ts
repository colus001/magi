import {
  isEntityId,
  type RunID,
  type BranchID,
  type ConversationID,
  type ConversationRecord,
  type TopicID,
  type TopicRecord,
} from "@magi/chat/contracts"

export type AppRoute =
  | { readonly kind: "new" }
  | { readonly kind: "topic"; readonly id: TopicID }
  | { readonly kind: "conversation"; readonly id: ConversationID }
  | { readonly kind: "research"; readonly conversationId: ConversationID; readonly branchId: BranchID }
  | {
      readonly kind: "magi"
      readonly conversationId: ConversationID
      readonly runId: RunID
    }

export const routeForPath = (pathname: string): AppRoute | undefined => {
  if (pathname === "/" || pathname === "") return { kind: "new" }
  const topic = pathname.match(/^\/t\/([^/]+)$/)
  if (topic) {
    if (!isEntityId(topic[1])) return undefined
    return { kind: "topic", id: topic[1] as TopicID }
  }
  const research = pathname.match(/^\/s\/([^/]+)\/research\/([^/]+)$/)
  if (research) {
    if (!isEntityId(research[1]) || !isEntityId(research[2])) return undefined
    return {
      kind: "research",
      conversationId: research[1] as ConversationID,
      branchId: research[2] as BranchID,
    }
  }
  const magi = pathname.match(/^\/s\/([^/]+)\/magi\/([^/]+)$/)
  if (magi) {
    if (!isEntityId(magi[1]) || !isEntityId(magi[2])) return undefined
    return { kind: "magi", conversationId: magi[1] as ConversationID, runId: magi[2] as RunID }
  }
  const match = pathname.match(/^\/s\/([^/]+)$/)
  if (!match || !isEntityId(match[1])) return undefined
  return { kind: "conversation", id: match[1] as ConversationID }
}

export const pathForRoute = (route: AppRoute) => {
  if (route.kind === "new") return "/"
  if (route.kind === "topic") return `/t/${route.id}`
  if (route.kind === "conversation") return `/s/${route.id}`
  if (route.kind === "magi") return `/s/${route.conversationId}/magi/${route.runId}`
  return `/s/${route.conversationId}/research/${route.branchId}`
}

export const routeFromLocation = (
  location: Pick<Location, "pathname">,
  conversations: ReadonlyArray<ConversationRecord>,
  topics?: ReadonlyArray<TopicRecord>,
) => {
  const route = routeForPath(location.pathname)
  if (!route) return { route: { kind: "new" } as const, missing: false, malformed: true }
  if (route.kind === "topic" && topics && !topics.some(({ id }) => id === route.id))
    return { route, missing: true, malformed: false }
  const conversationId =
    route.kind === "conversation"
      ? route.id
      : route.kind === "research" || route.kind === "magi"
        ? route.conversationId
        : undefined
  if (conversationId && !conversations.some(({ id }) => id === conversationId))
    return { route, missing: true, malformed: false }
  return { route, missing: false, malformed: false }
}

export const shouldHandleAnchorClick = (
  event: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
