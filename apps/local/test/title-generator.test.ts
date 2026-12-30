import { createServer, type Server } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConversationTitleGenerator, type ProviderConfigurations } from "@magi/chat"
import { createEntityId, type AdmitPromptRequest } from "@magi/chat/contracts"
import { OpenAI } from "@magi/llm/providers"
import { SqliteConversationStore } from "@magi/storage"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { generateProviderTurn } from "../src/provider-turn"

describe("conversation titles over the real provider transport", () => {
  let directory: string
  let store: SqliteConversationStore
  let server: Server
  let baseURL: string
  let generator: ConversationTitleGenerator | undefined
  let reply: "title" | "empty" | "error" | "partial" | "large"
  let calls: Array<{ body: Record<string, unknown>; sessionId: string | undefined }>

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "magi-title-"))
    store = new SqliteConversationStore(join(directory, "magi.db"))
    generator = undefined
    reply = "title"
    calls = []
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
      const sessionId = request.headers["session-id"]
      calls.push({ body, sessionId: typeof sessionId === "string" ? sessionId : undefined })
      if (reply === "error" || body.tool_choice !== undefined || body.max_output_tokens !== undefined) {
        response.writeHead(400, { "content-type": "application/json" })
        response.end(JSON.stringify({ error: { code: "unsupported_parameter", param: "tool_choice" } }))
        return
      }
      response.writeHead(200, { "content-type": "text/event-stream" })
      const title = reply === "large" ? "가".repeat(32_001) : "한국 태양광 정책 조사\nIgnored explanation"
      const message = {
        type: "message",
        id: "title-message",
        role: "assistant",
        content: [{ type: "output_text", text: title, annotations: [] }],
      }
      const events: Readonly<Record<string, unknown>>[] =
        reply === "empty"
          ? []
          : [
              { type: "response.output_item.added", output_index: 0, item: { ...message, content: [] } },
              {
                type: "response.output_text.delta",
                item_id: message.id,
                output_index: 0,
                content_index: 0,
                delta: title,
              },
            ]
      if (reply !== "partial") {
        if (reply !== "empty") events.push({ type: "response.output_item.done", output_index: 0, item: message })
        response.end(
          [
            ...events,
            {
              type: "response.completed",
              response: { id: "title-response", status: "completed", output: reply === "empty" ? [] : [message] },
            },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
        )
      } else {
        response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Fixture server did not expose a TCP address")
    baseURL = `http://127.0.0.1:${address.port}/v1`
  })

  afterEach(async () => {
    await generator?.shutdown()
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  const admit = () => {
    const created = store.createConversation({})
    const input: AdmitPromptRequest = {
      conversationId: created.conversation.id,
      branchId: created.branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      text: "한국의 장기 태양광 정책을 조사해줘",
      model: { provider: "openai", model: "gpt-5", protocol: "responses" },
    }
    store.admitPrompt("local", input)
    return input
  }

  const titles = (oauth = true) => {
    const providerConfigurations: ProviderConfigurations = {
      openai: oauth
        ? { ...OpenAI.chatGPT(async () => ({ access: "fixture-token", accountId: "fixture-account" })), baseURL }
        : { apiKey: "fixture-key", baseURL },
    }
    generator = new ConversationTitleGenerator({ store, providerConfigurations, providerTurn: generateProviderTurn })
    return generator
  }

  test.each([true, false])("generates the first line with Hena's request shape (ChatGPT OAuth=%s)", async (oauth) => {
    const input = admit()
    const before = store.getConversation(input.conversationId)
    const titleGenerator = titles(oauth)
    titleGenerator.schedule(input.conversationId)
    await titleGenerator.shutdown()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.sessionId).toBe(input.conversationId)
    expect(calls[0]?.body).toMatchObject({ model: "gpt-5", stream: true, store: false })
    expect(calls[0]?.body).not.toHaveProperty("tool_choice")
    expect(calls[0]?.body).not.toHaveProperty("max_output_tokens")
    expect(calls[0]?.body).not.toHaveProperty("tools")
    const body = JSON.stringify(calls[0]?.body)
    expect(body).toContain("You are a title generator")
    expect(body).toContain("Generate a title for this conversation:")
    expect(body).toContain(input.text)
    const after = store.getConversation(input.conversationId)
    expect(after?.conversation.title).toBe("한국 태양광 정책 조사")
    expect(after?.messages).toEqual(before?.messages)
    expect(after?.runs).toEqual(before?.runs)
    expect(
      store.listConversationEvents(input.conversationId).filter((event) => event.type === "conversation-renamed"),
    ).toHaveLength(1)
  })

  test.each(["empty", "error", "partial", "large"] as const)(
    "preserves the default title after %s without immediate retry",
    async (failure) => {
      reply = failure
      const input = admit()
      const titleGenerator = titles()
      titleGenerator.schedule(input.conversationId)
      await titleGenerator.shutdown()
      expect(calls).toHaveLength(1)
      expect(store.getConversation(input.conversationId)?.conversation.title).toBe("New conversation")
      expect(
        store.listConversationEvents(input.conversationId).some((event) => event.type === "conversation-renamed"),
      ).toBe(false)
      expect(store.claimTitleJob(input.conversationId)).toMatchObject({ status: "running" })
    },
  )

  test("can generate a title after an empty response when explicitly scheduled again", async () => {
    reply = "empty"
    const input = admit()
    const titleGenerator = titles()
    titleGenerator.schedule(input.conversationId)
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1)
      expect(titleGenerator.isActive()).toBe(false)
    })
    expect(store.getConversation(input.conversationId)?.conversation.title).toBe("New conversation")
    reply = "title"
    titleGenerator.schedule(input.conversationId)
    await titleGenerator.shutdown()
    expect(calls).toHaveLength(2)
    expect(store.getConversation(input.conversationId)?.conversation.title).toBe("한국 태양광 정책 조사")
  })

  test("does not retry failed title generation after another user message", async () => {
    reply = "empty"
    const input = admit()
    const titleGenerator = titles()
    titleGenerator.schedule(input.conversationId)
    await vi.waitFor(() => expect(titleGenerator.isActive()).toBe(false))
    store.finishRun(input.runId, { status: "cancelled" })
    store.admitPrompt("local", {
      ...input,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: createEntityId(),
      text: "다음 질문",
    })
    reply = "title"
    titleGenerator.schedule(input.conversationId)
    await titleGenerator.shutdown()
    expect(calls).toHaveLength(1)
    expect(store.getConversation(input.conversationId)?.conversation.title).toBe("New conversation")
  })
})
