import { ConversationRunner, createEntityId, type ProviderTurn } from "@magi/chat"
import { LLMResponse, Message } from "@magi/llm"
import { expect, test, onTestFinished } from "vitest"
import { SqliteConversationStore } from "@magi/storage"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("memory applies grounded preferences across chats and stops on disable or forget", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-memory-"))
  const path = join(directory, "test.db")
  let store = new SqliteConversationStore(path)
  onTestFinished(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const preference = "답변은 짧게 해줘"
  const chat = async (text: string, save?: string, disableDuringTurn = false) => {
    const { conversation, branch } = await store.createConversation({})
    const { run } = await store.admitPrompt("memory-test", {
      conversationId: conversation.id,
      branchId: branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      model: { provider: "openai", model: "gpt-5" },
      text,
    })
    const requests: Parameters<ProviderTurn>[0][] = []
    const runner = new ConversationRunner({
      persistence: store,
      supportsToolCalling: () => true,
      dispatchTool: async () => {
        throw new Error("Memory must stay local to the selected server")
      },
      providerTurn: async (request) => {
        requests.push(request)
        if (!save || requests.length > 1)
          return new LLMResponse({ message: Message.assistant("OK"), finishReason: "stop", events: [] })
        if (disableDuringTurn) await store.updateChatSettings({ memoryEnabled: false })
        return new LLMResponse({
          message: Message.assistant([
            { type: "tool-call", name: "memory", id: "save", input: { preferences: [{ kind: "detail", text: save }] } },
          ]),
          finishReason: "tool-calls",
          events: [],
        })
      },
    })
    expect((await runner.execute(conversation.id, run.id)).status).toBe("completed")
    return { requests, conversation }
  }
  const entries = () => store.getChatSettings().memory!.entries
  const rejected = await chat("Hello", preference)
  expect(rejected.requests[1]?.messages.at(-1)?.content[0]).toMatchObject({ result: { value: { saved: false } } })
  expect(entries()).toEqual([])
  const saved = await chat(`앞으로 ${preference}.`, preference)
  expect(saved.requests[1]?.messages.at(-1)?.content[0]).toMatchObject({ result: { value: { saved: true } } })
  expect(saved.requests[1]?.tools.some((tool) => tool.name === "memory")).toBe(false)
  const entry = entries()[0]!
  expect(entry.text).toBe(preference)
  store.close()
  store = new SqliteConversationStore(path)
  const fresh = await chat("오늘 날씨")
  expect(JSON.stringify(fresh.requests[0]?.system)).toContain(preference)
  const archive = await store.exportConversation(fresh.conversation.id, "json")
  expect(new TextDecoder().decode(archive)).not.toContain(preference)
  await chat(preference, preference)
  expect(entries()).toEqual([entry])
  const longer = "자세하게 답해줘"
  const conflict = await chat(longer, longer, true)
  expect(conflict.requests[1]?.messages.at(-1)?.content[0]).toMatchObject({ result: { value: { saved: false } } })
  const disabled = await chat(longer, longer)
  expect(JSON.stringify(disabled.requests[0]?.system)).not.toContain(preference)
  expect(disabled.requests[0]?.tools.some((tool) => tool.name === "memory")).toBe(false)
  expect(entries()).toEqual([entry])
  store.updateChatSettings({ memoryEnabled: true })
  await chat(longer, longer)
  expect(entries()).toMatchObject([{ text: longer }])
  store.updateChatSettings({ forgetMemory: entries()[0]!.id })
  expect(JSON.stringify((await chat("새 대화")).requests[0]?.system)).not.toContain(longer)
})
