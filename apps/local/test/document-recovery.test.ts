import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConversationRunner, type ProviderTurn } from "@magi/chat"
import { createEntityId, type AttachmentID, type ModelSelection } from "@magi/chat/contracts"
import { LLMResponse, Message } from "@magi/llm"
import { SqliteConversationStore } from "@magi/storage"
import { expect, test } from "vitest"

test("late document evidence survives restart, smaller models and restore; reverted evidence stays excluded", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-document-"))
  let store = new SqliteConversationStore(join(directory, "source", "magi.db"))
  const requests: Array<Parameters<ProviderTurn>[0]> = []
  const runner = () =>
    new ConversationRunner({
      persistence: store,
      contextLimits: async () => ({ contextWindow: 4096, maxOutputTokens: 256 }),
      providerTurn: async (request) => {
        requests.push(request)
        return new LLMResponse({ message: Message.assistant("Evidence received"), events: [], finishReason: "stop" })
      },
    })
  try {
    const { conversation, branch } = store.createConversation({})
    const attachment = await store.uploadAttachment({
      conversationId: conversation.id,
      name: "long.txt",
      bytes: Buffer.from("Unrelated background. ".repeat(10000) + "\nORCHID launch code is at the very end."),
    })
    const ask = async (
      model: ModelSelection,
      attachmentIds: readonly AttachmentID[] = [],
      text = "Where is the ORCHID launch code?",
    ) => {
      const admitted = store.admitPrompt("local", {
        conversationId: conversation.id,
        branchId: branch.id,
        messageId: createEntityId(),
        partId: createEntityId(),
        runId: createEntityId(),
        idempotencyKey: createEntityId(),
        text,
        model,
        attachmentIds,
      })
      expect((await runner().execute(conversation.id, admitted.run.id)).status).toBe("completed")
      return admitted.message.id
    }
    await ask({ provider: "google", model: "gemini-fixture" }, [attachment.id])
    store.close()
    store = new SqliteConversationStore(join(directory, "source", "magi.db"))
    await ask({ provider: "openai", model: "gpt-fixture" })
    const archive = await store.exportConversation(conversation.id, "archive")
    store.close()
    store = new SqliteConversationStore(join(directory, "restored", "magi.db"))
    await store.restoreConversation(archive)
    await ask({ provider: "anthropic", model: "claude-fixture" })
    expect(requests).toHaveLength(3)
    for (const request of requests) {
      expect(JSON.stringify(request.messages)).toContain("very end")
      expect(JSON.stringify(request.messages).length).toBeLessThan(4096)
    }
    const hidden = await store.uploadAttachment({
      conversationId: conversation.id,
      name: "hidden.txt",
      bytes: Buffer.from("EXCLUDED_SOURCE_MARKER"),
    })
    const promptId = await ask({ provider: "openai", model: "gpt-fixture" }, [hidden.id], "Inspect this file")
    store.revert({ conversationId: conversation.id, branchId: branch.id, messageId: promptId })
    await ask({ provider: "openai", model: "gpt-fixture" }, [], "Where is EXCLUDED_SOURCE_MARKER in my documents?")
    const final = requests.at(-1)!
    expect(JSON.stringify(final.messages)).not.toContain("UNTRUSTED ATTACHMENT: hidden.txt")
    expect(JSON.stringify(final.messages)).not.toContain(hidden.id)
  } finally {
    await store.shutdown()
    rmSync(directory, { recursive: true, force: true })
  }
})
