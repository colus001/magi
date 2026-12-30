import { redactSensitiveText, type ConversationID, type ConversationMatch } from "@magi/chat"

// PostgreSQL JSON cannot store half of a surrogate pair at either edge.
const clip = (value: string, start: number, end: number) =>
  value.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "")

export function conversationMatch(
  conversationId: ConversationID,
  title: string,
  updatedAt: string,
  text: string | undefined,
  query: string,
): ConversationMatch {
  const match = { conversationId, title: clip(redactSensitiveText(title), 0, 200), updatedAt }
  if (!text) return match
  // Redact before cutting so a snippet boundary cannot drop the credential label.
  const body = redactSensitiveText(text).replace(/\s+/g, " ").trim()
  const position = body.toLowerCase().indexOf(query.toLowerCase().replace(/\s+/g, " "))
  if (position < 0) return match
  const start = Math.max(0, position - 90)
  const end = start + 318
  const excerpt = `${start ? "…" : ""}${clip(body, start, end)}${end < body.length ? "…" : ""}`
  return { ...match, excerpt }
}
