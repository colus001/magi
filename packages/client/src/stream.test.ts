import { describe, expect, test } from "vitest"
import { readEventStream, type ConversationStreamEvent } from "./stream"

describe("shared event stream", () => {
  test("preserves multibyte text and CRLF frames across individual byte chunks", async () => {
    const bytes = new TextEncoder().encode(
      ': heartbeat\r\nid: 7\r\nevent: progress\r\ndata: {"text":"안녕 👋"}\r\n\r\nevent: message\r\ndata: first\r\ndata: second\r\n\r\n',
    )
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    })
    const events: ConversationStreamEvent[] = []
    await readEventStream(stream, (event) => events.push(event))
    expect(events).toEqual([
      { event: "progress", data: '{"text":"안녕 👋"}', id: 7 },
      { event: "message", data: "first\nsecond" },
    ])
    expect(stream.locked).toBe(false)
  })

  test("aborting an idle reader cancels its underlying connection and releases the lock", async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true
      },
    })
    const controller = new AbortController()
    const reading = readEventStream(
      stream,
      () => {
        throw new Error("Unexpected event")
      },
      controller.signal,
    )
    controller.abort()
    await expect(reading).rejects.toMatchObject({ name: "AbortError" })
    expect(cancelled).toBe(true)
    expect(stream.locked).toBe(false)
  })

  test("a consumer error closes the source rather than leaving an unobserved stream", async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: snapshot\ndata: invalid\n\n"))
      },
      cancel() {
        cancelled = true
      },
    })
    await expect(
      readEventStream(stream, () => {
        throw new TypeError("Invalid snapshot")
      }),
    ).rejects.toThrow("Invalid snapshot")
    expect(cancelled).toBe(true)
    expect(stream.locked).toBe(false)
  })
})
