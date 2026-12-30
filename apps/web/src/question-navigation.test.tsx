import { createEntityId, type MessageID, type PartID } from "@magi/chat/contracts"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { Conversation, ConversationContent } from "@/components/ai-elements/conversation"
import { QuestionNavigation } from "./app"
import type { TranscriptMessage } from "@magi/client/conversation-state"

const prompt = (): TranscriptMessage => {
  const messageId = createEntityId<MessageID>()
  return {
    message: {
      id: messageId,
      branchId: createEntityId(),
      sequence: 0,
      role: "user",
      status: "complete",
      createdAt: "2026-09-16T00:00:00.000Z",
    },
    parts: [
      {
        id: createEntityId<PartID>(),
        messageId,
        sequence: 0,
        content: { type: "text", text: "Only question" },
        createdAt: "2026-09-16T00:00:00.000Z",
      },
    ],
    streaming: false,
    optimistic: false,
  }
}

describe("question navigation", () => {
  test("shows Jump to for one question", () => {
    const html = renderToStaticMarkup(
      <Conversation>
        <ConversationContent>
          <QuestionNavigation transcript={[prompt()]} />
        </ConversationContent>
      </Conversation>,
    )

    expect(html).toContain("<summary>Jump to</summary>")
    expect(html).toContain("Only question")
  })

  test("stays hidden without a question", () => {
    const html = renderToStaticMarkup(
      <Conversation>
        <ConversationContent>
          <QuestionNavigation transcript={[]} />
        </ConversationContent>
      </Conversation>,
    )

    expect(html).not.toContain("Jump to")
  })
})
