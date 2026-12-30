import { afterEach, expect, test } from "vitest"
import { SqliteConversationStore } from "@magi/storage"
import { createEntityId, type PageReadActivitySnapshot } from "@magi/chat/contracts"
import { ConversationStreamHub } from "../src/conversation-stream"

const cleanup: (() => void)[] = []
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
)

function fixture() {
  const store = new SqliteConversationStore(":memory:")
  cleanup.push(() => store.close())
  const hub = new ConversationStreamHub(store)
  cleanup.push(() => hub.close())
  const created = store.createConversation({})
  const admission = store.admitPrompt("local", {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: { provider: "openai", model: "gpt-5" },
    text: "Read a page",
  })
  store.claimRun(admission.run.id)
  const activity = {
    runId: admission.run.id,
    toolCallId: "page",
    url: "https://public.example/page",
    state: "desktop-reading",
    fallback: false,
  } as const
  const frames = async (response: Response) => {
    const reader = response.body!.getReader()
    cleanup.push(() => {
      void reader.cancel()
    })
    const chunk = await reader.read()
    return new TextDecoder().decode(chunk.value)
  }
  return { store, hub, created, admission, activity, frames }
}

test("fresh and cursor connections authoritatively restore page activity without scheduling a run", async () => {
  const f = fixture()
  const id = f.created.conversation.id
  f.hub.publishPageReadActivity(id, f.admission.run.id, "page", f.activity)
  const fresh = await f.frames(f.hub.response(id, undefined))
  expect(fresh).toContain('"pageReads":')
  expect(fresh).toContain('"state":"desktop-reading"')
  const resumed = await f.frames(f.hub.response(id, f.store.getConversationStreamState(id)!.cursor))
  expect(resumed).toContain("event: page-read-snapshot")
  expect(resumed).toContain('"state":"desktop-reading"')
  const other = f.store.createConversation({})
  expect(await f.frames(f.hub.response(other.conversation.id, undefined))).not.toContain("public.example")
  expect(f.store.getConversation(id)!.runs).toHaveLength(1)
})

test("live activity revisions preserve model progress and clear on cancellation", async () => {
  const f = fixture()
  const id = f.created.conversation.id
  const reader = f.hub.response(id, undefined).body!.getReader()
  cleanup.push(() => {
    void reader.cancel()
  })
  await reader.read()
  f.hub.publishPageReadActivity(id, f.admission.run.id, "page", { ...f.activity, state: "desktop-requested" })
  const requested = new TextDecoder().decode((await reader.read()).value)
  f.hub.publishPageReadActivity(id, f.admission.run.id, "page", f.activity)
  const reading = new TextDecoder().decode((await reader.read()).value)
  const parse = (frame: string) => JSON.parse(frame.split("data: ")[1]) as PageReadActivitySnapshot
  expect(parse(reading).revision).toBeGreaterThan(parse(requested).revision)
  expect(f.hub.progressSnapshots(id)).toEqual([])
  f.store.finishRun(f.admission.run.id, { status: "cancelled" })
  expect(f.hub.pageReadSnapshot(id).activities).toEqual([])
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('"activities":[]')
})

test("a new stream hub replaces old activity with an empty snapshot after restart", async () => {
  const f = fixture()
  const id = f.created.conversation.id
  f.hub.publishPageReadActivity(id, f.admission.run.id, "page", f.activity)
  f.hub.close()
  const reopened = new ConversationStreamHub(f.store)
  cleanup.push(() => reopened.close())
  const frame = await f.frames(reopened.response(id, f.store.getConversationStreamState(id)!.cursor))
  expect(frame).toContain("event: page-read-snapshot")
  expect(frame).toContain('"activities":[]')
})

test("paused activity clears without removing a newer Continue invocation", async () => {
  const f = fixture()
  const id = f.created.conversation.id
  const pause = () =>
    f.store.pauseRun(f.admission.run.id, {
      expectedExecutionGeneration: f.store.getRun(f.admission.run.id)!.executionGeneration,
      expectedCheckpointRevision: f.store.getRun(f.admission.run.id)!.checkpointRevision,
      pauseReason: "user_requested",
      resumeKind: "continue",
      checkpoint: {
        phase: "tools",
        modelSteps: 1,
        toolCallCount: 1,
        synthesisRequested: false,
        inactivityRetryUsed: false,
        afterSequence: 0,
        partialMessageIds: [],
      },
    })
  f.hub.publishPageReadActivity(id, f.admission.run.id, "page", f.activity)
  const paused = pause()
  f.store.resumeRun("local", {
    runId: paused.run.id,
    idempotencyKey: createEntityId(),
    expectedCheckpointRevision: paused.run.checkpointRevision,
  })
  f.store.claimRun(paused.run.id)
  const continued = { ...f.activity, state: "cloud-reading" as const, fallback: true }
  f.hub.publishPageReadActivity(id, paused.run.id, "page", continued)
  await Promise.resolve()
  await Promise.resolve()
  expect(f.hub.pageReadSnapshot(id).activities).toEqual([continued])
  pause()
  await expect.poll(() => f.hub.pageReadSnapshot(id).activities).toEqual([])
})
