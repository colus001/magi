import { afterEach, expect, test } from "vitest"
import { DesktopWebfetchBroker, createDesktopWebfetchRoutes } from "../src/desktop-webfetch"

const brokers: DesktopWebfetchBroker[] = []
afterEach(() => brokers.splice(0).forEach((broker) => broker.close()))
const fixture = () => {
  const broker = new DesktopWebfetchBroker({ claimMs: 500, executionMs: 1000, pollMs: 10, liveMs: 5000 })
  brokers.push(broker)
  return broker
}
const input = { url: "https://public.example/page", start: 0, maxCharacters: 20 }
const output = {
  url: input.url,
  finalUrl: input.url,
  contentType: "text/plain",
  format: "markdown",
  content: "Desktop evidence",
  start: 0,
  end: 16,
  totalCharacters: 16,
  hasMore: false,
  sourceTruncated: false,
}

test("browser jobs pin a page to its worker and branch and never replay on disconnect", async () => {
  const broker = fixture()
  const workerId = broker.connect(true).workerId
  const otherWorker = broker.connect(true).workerId
  const signal = new AbortController().signal
  const opening = broker.execute(
    { name: "browser_open", input: { url: input.url }, scope: "conversation:branch" },
    signal,
  )
  const job = (await broker.poll(workerId, signal)).jobs[0]
  expect("browser" in job && job.browser.input.pageId).toBe(job.id)
  expect(broker.settle(otherWorker, job.id, { pageId: job.id })).toBe(false)
  broker.settle(workerId, job.id, { pageId: job.id, title: "Evidence" })
  await expect(opening).resolves.toMatchObject({ pageId: job.id })
  await expect(
    broker.execute({ name: "browser_snapshot", input: { pageId: job.id }, scope: "conversation:other-branch" }, signal),
  ).resolves.toMatchObject({ error: "browser_unavailable" })
  const clicking = broker.execute(
    { name: "browser_click", input: { pageId: job.id, ref: "ref" }, scope: "conversation:branch" },
    signal,
  )
  const click = (await broker.poll(workerId, signal)).jobs[0]
  broker.disconnect(workerId)
  await expect(clicking).resolves.toMatchObject({ error: "browser_interrupted" })
  expect(broker.settle(workerId, click.id, { title: "late" })).toBe(false)
  await expect(
    broker.execute({ name: "browser_snapshot", input: { pageId: job.id }, scope: "conversation:branch" }, signal),
  ).resolves.toMatchObject({ error: "browser_unavailable" })
  expect((await broker.poll(otherWorker, signal)).jobs).toEqual([])
})

test("HTTP-only workers never receive browser jobs and public URL policy precedes delivery", async () => {
  const broker = fixture()
  broker.connect()
  const signal = new AbortController().signal
  expect(broker.browserConnected()).toBe(false)
  await expect(
    broker.execute({ name: "browser_open", input: { url: input.url }, scope: "branch" }, signal),
  ).resolves.toMatchObject({ error: "browser_unavailable" })
  expect(() =>
    broker.execute({ name: "browser_open", input: { url: "http://127.0.0.1/private" }, scope: "branch" }, signal),
  ).toThrow()
})

test("delivers bounded input once and normalizes results without device-supplied metadata", async () => {
  const broker = fixture()
  const { workerId } = broker.connect()
  const reading = broker.read(input, new AbortController().signal)
  const poll = await broker.poll(workerId, new AbortController().signal)
  expect(poll.jobs).toHaveLength(1)
  expect("input" in poll.jobs[0] ? poll.jobs[0].input : undefined).toEqual(input)
  expect(Object.keys(poll.jobs[0])).toEqual(["id", "input"])
  expect((await broker.poll(workerId, new AbortController().signal)).jobs).toEqual([])
  expect(
    broker.settle(workerId, poll.jobs[0].id, { ...output, headers: { authorization: "secret" }, execution: "cloud" }),
  ).toBe(true)
  expect(broker.settle(workerId, poll.jobs[0].id, output)).toBe(false)
  await expect(reading).resolves.toEqual({ ...output, execution: "desktop" })
})

test("unavailable and saturated Desktops return control to Cloud without enqueueing unbounded work", async () => {
  const broker = fixture()
  await expect(broker.read(input, new AbortController().signal)).resolves.toBeUndefined()
  const { workerId } = broker.connect()
  const first = broker.read(input, new AbortController().signal)
  const second = broker.read(input, new AbortController().signal)
  await expect(broker.read(input, new AbortController().signal)).resolves.toBeUndefined()
  expect((await broker.poll(workerId, new AbortController().signal)).jobs).toHaveLength(2)
  broker.disconnect(workerId)
  await expect(first).resolves.toBeUndefined()
  await expect(second).resolves.toBeUndefined()
})

test.each(["claim", "execution"])("%s timeout rejects late results and allows fallback", async (phase) => {
  const broker = fixture()
  const { workerId } = broker.connect()
  const reading = broker.read(input, new AbortController().signal)
  const job = phase === "execution" ? (await broker.poll(workerId, new AbortController().signal)).jobs[0] : undefined
  await expect(reading).resolves.toBeUndefined()
  if (job) expect(broker.settle(workerId, job.id, output)).toBe(false)
  expect((await broker.poll(workerId, new AbortController().signal)).activeJobIds).toEqual([])
})

test("cancellation invalidates a claimed job and wakes the worker to cancel its read", async () => {
  const broker = fixture()
  const { workerId } = broker.connect()
  const controller = new AbortController()
  const reading = broker.read(input, controller.signal)
  const job = (await broker.poll(workerId, new AbortController().signal)).jobs[0]
  const rejection = expect(reading).rejects.toMatchObject({ name: "AbortError" })
  controller.abort()
  await rejection
  expect(broker.settle(workerId, job.id, output)).toBe(false)
  expect((await broker.poll(workerId, new AbortController().signal)).activeJobIds).toEqual([])
})

test("another worker or owner broker cannot settle or poll a job", async () => {
  const broker = fixture()
  const otherOwner = fixture()
  const a = broker.connect().workerId
  const b = broker.connect().workerId
  const reading = broker.read(input, new AbortController().signal)
  const job = (await broker.poll(a, new AbortController().signal)).jobs[0]
  expect(broker.settle(b, job.id, output)).toBe(false)
  expect(otherOwner.settle(a, job.id, output)).toBe(false)
  await expect(otherOwner.poll(a, new AbortController().signal)).rejects.toThrow("unavailable")
  expect(broker.settle(a, job.id, output)).toBe(true)
  await expect(reading).resolves.toMatchObject({ execution: "desktop" })
})

test.each([
  { ...output, end: 999 },
  { ...output, totalCharacters: 500_001 },
  { ...output, finalUrl: "http://127.0.0.1/private" },
  { ...output, url: "https://different.example/" },
  { ...output, content: "x".repeat(21), end: 21, totalCharacters: 21 },
])("invalid device result fails delivery and cannot settle afterward", async (result) => {
  const broker = fixture()
  const { workerId } = broker.connect()
  const reading = broker.read(input, new AbortController().signal)
  const job = (await broker.poll(workerId, new AbortController().signal)).jobs[0]
  expect(() => broker.settle(workerId, job.id, result)).toThrow("Invalid page result")
  expect(broker.settle(workerId, job.id, output)).toBe(false)
  await expect(reading).resolves.toBeUndefined()
})

test("page failures use allowlisted domain prose instead of arbitrary device error messages", async () => {
  const broker = fixture()
  const { workerId } = broker.connect()
  const reading = broker.read(input, new AbortController().signal)
  const job = (await broker.poll(workerId, new AbortController().signal)).jobs[0]
  broker.settle(workerId, job.id, { type: "error", code: "private_address", value: "authorization: secret" })
  await expect(reading).resolves.toEqual({
    type: "error",
    code: "private_address",
    value: "Destination resolves to a private address",
    execution: "desktop",
  })
})

test("HTTP routes bound request bodies and keep stale result submission harmless", async () => {
  const broker = fixture()
  const app = createDesktopWebfetchRoutes(broker)
  const { workerId } = (await (await app.request("/connect", { method: "POST" })).json()) as { workerId: string }
  const reading = broker.read(input, new AbortController().signal)
  const response = await app.request("/poll", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workerId }),
  })
  expect(response.headers.get("cache-control")).toBe("no-store")
  const { jobs } = (await response.json()) as { jobs: { id: string }[] }
  const submit = (result: unknown) =>
    app.request("/result", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workerId, jobId: jobs[0].id, result }),
    })
  expect((await submit({ ...output, end: -1 })).status).toBe(400)
  await expect(reading).resolves.toBeUndefined()
  expect(await (await submit(output)).json()).toEqual({ accepted: false })
  expect(
    (
      await app.request("/poll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workerId, excess: "x".repeat(100_000) }),
      })
    ).status,
  ).toBe(400)
})

test("closing a broker invalidates its workers and every pending job", async () => {
  const broker = fixture()
  const { workerId } = broker.connect()
  const reading = broker.read(input, new AbortController().signal)
  const job = (await broker.poll(workerId, new AbortController().signal)).jobs[0]
  broker.close()
  await expect(reading).resolves.toBeUndefined()
  expect(broker.connected()).toBe(false)
  expect(broker.settle(workerId, job.id, output)).toBe(false)
})

test("only the assigned Desktop start acknowledgment marks a page as reading", async () => {
  const broker = fixture()
  const { workerId } = broker.connect()
  const other = broker.connect().workerId
  const states: string[] = []
  const reading = broker.read(input, new AbortController().signal, (state) => states.push(state))
  const job = (await broker.poll(workerId, new AbortController().signal)).jobs[0]
  expect(states).toEqual(["desktop-requested"])
  expect(broker.start(other, job.id)).toBe(false)
  expect(broker.start(workerId, job.id)).toBe(true)
  expect(broker.start(workerId, job.id)).toBe(true)
  expect(states).toEqual(["desktop-requested", "desktop-reading"])
  broker.settle(workerId, job.id, output)
  await reading
  expect(broker.start(workerId, job.id)).toBe(false)
})
