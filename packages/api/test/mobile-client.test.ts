import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { ConversationRunner, type ProviderTurn } from "@magi/chat"
import type { AdmitPromptRequest } from "@magi/chat/contracts"
import { LLMEvent, LLMResponse, Message, Usage } from "@magi/llm"
import { SqliteConversationStore } from "@magi/storage"
import { createMobileApi } from "../../../apps/mobile/src/mobile-api"
import { createConversationView } from "../../../apps/mobile/src/conversation-view"
import { connectServer } from "../../../apps/mobile/src/server-connection"
import { createApp } from "../src/app"
import { ConversationStreamHub } from "../src/conversation-stream"

test.each(["local", "cloud"] as const)(
  "native %s client recovers a real durable run without duplicate provider execution and switches models",
  async (mode) => {
    const origin = mode === "local" ? "http://127.0.0.1:4121" : "https://cloud.example"
    const directory = mkdtempSync(join(tmpdir(), "magi-native-client-"))
    const store = new SqliteConversationStore(join(directory, "magi.db"))
    const streams = new ConversationStreamHub(store)
    const calls: Array<Parameters<ProviderTurn>[0]> = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const runner = new ConversationRunner({
      persistence: store,
      publishProgress: (event) => streams.publishProgress(event),
      providerTurn: async (request, _signal, onEvent) => {
        calls.push(request)
        onEvent?.(LLMEvent.textDelta({ id: "native-text", text: "Live fixture response" }))
        await gate
        return new LLMResponse({
          message: Message.assistant("Fixture final answer"),
          events: [],
          finishReason: "stop",
          usage: new Usage({ inputTokens: 3, outputTokens: 2, totalTokens: 5 }),
        })
      },
    })
    const app = createApp(store, {
      streams,
      runner,
      allowedHosts: [new URL(origin).hostname],
      ...(mode === "local" ? { serverOrigin: "http://127.0.0.1:3436" } : {}),
    })
    const admissions: AdmitPromptRequest[] = []
    let loseAcknowledgement = true
    const target =
      mode === "local"
        ? await connectServer(origin, {
            fetch: async (url, init) => {
              expect(init.headers).toBeUndefined()
              return app.fetch(new Request(url, init))
            },
            cloudSession: () => {
              throw new Error("Local connection must not initialize Cloud authentication")
            },
          })
        : { mode: "cloud" as const, origin, session: { getAccessToken: async () => "fixture-native-access" } }
    if (!target) throw new Error("Expected a server connection")
    const api = createMobileApi(target, async (url, init) => {
      expect(new URL(url).origin).toBe(origin)
      if (mode === "cloud") expect(init.headers.authorization).toBe("Bearer fixture-native-access")
      else expect(init.headers).not.toHaveProperty("authorization")
      const response = await app.fetch(new Request(url, init))
      if (new URL(url).pathname.endsWith("/prompts")) {
        if (typeof init.body !== "string") throw new Error("Expected a JSON prompt body")
        admissions.push(JSON.parse(init.body!) as AdmitPromptRequest)
        if (loseAcknowledgement) {
          loseAcknowledgement = false
          throw new TypeError("Acknowledgement lost after durable admission")
        }
      }
      return response
    })
    const created = await api.createConversation({})
    const view = createConversationView(created.conversation.id, api)
    onTestFinished(async () => {
      release()
      view.suspend()
      streams.close()
      await runner.shutdown()
      store.close()
      rmSync(directory, { recursive: true, force: true })
    })
    view.start()
    await expect.poll(() => view.getSnapshot().snapshot?.conversation.id).toBe(created.conversation.id)
    await view.send("First native question", { provider: "openai", model: "fixture-openai" })
    await expect.poll(() => calls.length).toBe(1)
    await expect.poll(() => view.getSnapshot().pending).toBeUndefined()
    await api.admitPrompt(admissions[0]!)
    expect(calls).toHaveLength(1)
    expect(
      store.getConversation(created.conversation.id)?.messages.filter((item) => item.message.role === "user"),
    ).toHaveLength(1)

    view.suspend()
    expect(store.getRun(admissions[0]!.runId)?.status).toBe("running")
    release()
    await expect.poll(() => store.getRun(admissions[0]!.runId)?.status).toBe("completed")
    view.start()
    await expect.poll(() => view.getSnapshot().snapshot?.runs[0]?.status).toBe("completed")
    expect(
      view
        .getSnapshot()
        .snapshot?.messages.some((item) =>
          item.parts.some((part) => part.content.type === "text" && part.content.text === "Fixture final answer"),
        ),
    ).toBe(true)

    await view.send("Continue with another model", { provider: "anthropic", model: "fixture-claude" })
    await expect.poll(() => calls.length).toBe(2)
    await expect.poll(() => store.getRun(admissions.at(-1)!.runId)?.status).toBe("completed")
    expect(JSON.stringify(calls[1]!.messages)).toContain("First native question")
    expect(JSON.stringify(calls[1]!.messages)).toContain("Fixture final answer")
    expect(store.getConversation(created.conversation.id)?.runs.map((run) => run.model.provider)).toEqual([
      "openai",
      "anthropic",
    ])
  },
)
