import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createEntityId,
  type AdmitPromptRequest,
  type MessageID,
  type PartID,
  type RunDiagnosticsResponse,
  type RunID,
} from "@magi/chat/contracts"
import { SqliteConversationStore } from "@magi/storage"
import * as OpenAIChat from "@magi/llm/protocols/openai-chat"
import { ProviderRequestDiagnostics } from "@magi/llm/route"
import { Effect } from "effect"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { createApp } from "../src/app"
import { RunDiagnosticsStore } from "../src/run-diagnostics"

describe("run diagnostics API", () => {
  let directory: string
  let store: SqliteConversationStore

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "magi-run-diagnostics-"))
    store = new SqliteConversationStore(join(directory, "magi.db"))
  })

  afterEach(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  test("returns the exact run-scoped wire payload only when enabled", async () => {
    const created = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(created.conversation.id, created.branch.id))
    const path = `/api/conversations/${created.conversation.id}/runs/${admitted.run.id}/diagnostics`
    const diagnostics = new RunDiagnosticsStore(() => new Date("2026-09-20T00:00:00.000Z"))

    expect((await createApp(store).request(path)).status).toBe(404)

    const payload = JSON.stringify({
      model: "gpt-5",
      input: [
        { role: "system", content: "Answer concisely" },
        { role: "user", content: "Hello" },
      ],
    })
    diagnostics.record(
      ProviderRequestDiagnostics.capture({
        runId: admitted.run.id,
        provider: "openai",
        model: "gpt-5",
        protocol: OpenAIChat.route.id,
        transport: "http-json",
        payload,
      }),
    )
    const response = await createApp(store, { runDiagnostics: diagnostics }).request(path)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as RunDiagnosticsResponse
    expect(body.run).toMatchObject({ id: admitted.run.id, status: "pending", attempt: 1 })
    expect(body.providerRequests).toMatchObject([
      {
        sequence: 1,
        sentAt: "2026-09-20T00:00:00.000Z",
        provider: "openai",
        model: "gpt-5",
        transport: "http-json",
        payloadStatus: "complete",
        payloadBytes: new TextEncoder().encode(payload).byteLength,
        payload,
      },
    ])
    expect(body.tools).toEqual([])
  })

  test("does not reveal a run through another conversation", async () => {
    const first = store.createConversation({})
    const second = store.createConversation({})
    const admitted = store.admitPrompt("local", prompt(first.conversation.id, first.branch.id))
    const response = await createApp(store, { runDiagnostics: new RunDiagnosticsStore() }).request(
      `/api/conversations/${second.conversation.id}/runs/${admitted.run.id}/diagnostics`,
    )
    expect(response.status).toBe(404)
  })

  test("captures each request only when the transport records it", async () => {
    const runId = createEntityId<RunID>()
    const diagnostics = new RunDiagnosticsStore(() => new Date("2026-09-20T00:00:00.000Z"))
    const request = (payload: string): ProviderRequestDiagnostics.ProviderRequestInput => ({
      runId,
      provider: "openai",
      model: "gpt-5",
      protocol: OpenAIChat.route.id,
      transport: "http-json",
      payload,
    })

    expect(diagnostics.get(runId)).toEqual([])
    await Effect.runPromise(
      ProviderRequestDiagnostics.record(request('{"input":"First actual request"}')).pipe(
        Effect.provide(diagnostics.layer()),
      ),
    )
    await Effect.runPromise(
      ProviderRequestDiagnostics.record(request('{"input":"Second actual request"}')).pipe(
        Effect.provide(diagnostics.layer()),
      ),
    )

    expect(diagnostics.get(runId)).toMatchObject([
      { sequence: 1, payload: '{"input":"First actual request"}' },
      { sequence: 2, payload: '{"input":"Second actual request"}' },
    ])
  })

  test("keeps request sequence monotonic after bounded records are evicted", () => {
    const runId = createEntityId<RunID>()
    const diagnostics = new RunDiagnosticsStore(() => new Date("2026-09-20T00:00:00.000Z"), 1, 2)
    const record = (payload: string) =>
      diagnostics.record(
        ProviderRequestDiagnostics.capture({
          runId,
          provider: "openai",
          model: "gpt-5",
          protocol: OpenAIChat.route.id,
          transport: "http-json",
          payload,
        }),
      )

    record("First")
    record("Second")
    record("Third")

    expect(diagnostics.get(runId)).toMatchObject([
      { sequence: 2, payload: "Second" },
      { sequence: 3, payload: "Third" },
    ])
  })

  test("omits an oversized wire payload without storing a truncated substitute", () => {
    const runId = createEntityId<RunID>()
    const payload = "x".repeat(ProviderRequestDiagnostics.MAX_PAYLOAD_BYTES + 1)
    const captured = ProviderRequestDiagnostics.capture({
      runId,
      provider: "openai",
      model: "gpt-5",
      protocol: OpenAIChat.route.id,
      transport: "http-json",
      payload,
    })

    expect(captured).toMatchObject({
      payloadStatus: "omitted-too-large",
      payloadBytes: ProviderRequestDiagnostics.MAX_PAYLOAD_BYTES + 1,
    })
    expect(captured).not.toHaveProperty("payload")
  })
})

const prompt = (
  conversationId: AdmitPromptRequest["conversationId"],
  branchId: AdmitPromptRequest["branchId"],
): AdmitPromptRequest => ({
  conversationId,
  branchId,
  messageId: createEntityId<MessageID>(),
  partId: createEntityId<PartID>(),
  runId: createEntityId<RunID>(),
  idempotencyKey: "run-diagnostics",
  model: { provider: "openai", model: "gpt-5", protocol: "responses" },
  text: "Hello",
})
