import type { ToolDefinition } from "@magi/llm"
import { isConversationSearchInput, type ConversationID, type JsonValue } from "./contracts"
import { prompt } from "./prompt"
import type { ConversationRunPersistence } from "./runner"

export const conversationSearchTool = {
  name: "search_conversations",
  description: prompt("search-conversations"),
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", minLength: 1, maxLength: 120 } },
    required: ["query"],
    additionalProperties: false,
  },
} satisfies ToolDefinition.Input

export async function searchConversations(
  persistence: ConversationRunPersistence,
  conversationId: ConversationID,
  input: unknown,
  allowed: boolean,
): Promise<{ result: JsonValue }> {
  if (!allowed || !persistence.searchConversations) return { result: { error: "conversation_search_unavailable" } }
  if (!isConversationSearchInput(input)) return { result: { error: "invalid_conversation_search" } }
  const matches = await persistence.searchConversations(input.query.trim(), conversationId)
  return { result: { matches } }
}
