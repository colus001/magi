import { afterEach, expect, test, vi } from "vitest"
import { ApiError, createApiClient } from "./api"
import { createConnectionRecovery } from "./connection-recovery"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test("quiet retries back off, report only after three retries, and clear on recovery", async () => {
  vi.useFakeTimers()
  const recovery = createConnectionRecovery()
  const states: boolean[] = []
  recovery.subscribe((failed) => states.push(failed))
  let calls = 0
  let available = false
  const pending = recovery.read(async () => {
    calls++
    if (!available) throw new TypeError("Failed to fetch")
    return "restored"
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toBe(1)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(calls).toBe(2)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(calls).toBe(3)
  expect(states).toEqual([false])
  await vi.advanceTimersByTimeAsync(8_000)
  expect(calls).toBe(4)
  expect(states).toEqual([false, true])
  available = true
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await pending).toBe("restored")
  expect(states).toEqual([false, true, false])
})

test("manual retry wakes pending reads and each failing read must recover", async () => {
  vi.useFakeTimers()
  const recovery = createConnectionRecovery()
  const states: boolean[] = []
  recovery.subscribe((failed) => states.push(failed))
  let available = false
  const request = async () => {
    if (!available) throw new TypeError("offline")
    return true
  }
  const first = recovery.read(request)
  const second = recovery.read(request)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(states.at(-1)).toBe(true)
  available = true
  recovery.retry()
  await Promise.all([first, second])
  expect(states.slice(-2)).toEqual([true, false])
  expect(vi.getTimerCount()).toBe(0)
})

test("abort cancels pending retries and removes their connection error", async () => {
  vi.useFakeTimers()
  const recovery = createConnectionRecovery()
  const states: boolean[] = []
  recovery.subscribe((failed) => states.push(failed))
  const controller = new AbortController()
  const pending = recovery.read(async () => {
    throw new TypeError("offline")
  }, controller.signal)
  const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" })
  await vi.advanceTimersByTimeAsync(12_000)
  controller.abort()
  await rejected
  expect(states.at(-1)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

test("network and focus recovery wake retries without waiting for the timer", async () => {
  vi.useFakeTimers()
  const events = new EventTarget()
  vi.stubGlobal("window", events)
  const recovery = createConnectionRecovery()
  let calls = 0
  const pending = recovery.read(async () => {
    if (++calls < 3) throw new TypeError("offline")
    return "ready"
  })
  await vi.advanceTimersByTimeAsync(0)
  events.dispatchEvent(new Event("online"))
  await vi.advanceTimersByTimeAsync(0)
  expect(calls).toBe(2)
  events.dispatchEvent(new Event("focus"))
  expect(await pending).toBe("ready")
  expect(vi.getTimerCount()).toBe(0)
})

test("API retries reads but never mutations or authorization failures", async () => {
  vi.useFakeTimers()
  let calls = 0
  vi.stubGlobal("fetch", async () => {
    calls++
    if (calls === 1) throw new TypeError("offline")
    return Response.json({ conversations: [] })
  })
  const api = createApiClient()
  const pending = api.listConversations()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await pending).toEqual([])
  expect(calls).toBe(2)

  vi.stubGlobal("fetch", async () => {
    throw new TypeError("offline")
  })
  await expect(api.createConversation({})).rejects.toThrow("offline")
  vi.stubGlobal("fetch", async () => Response.json({ error: "Unauthorized" }, { status: 401 }))
  await expect(api.listConversations()).rejects.toBeInstanceOf(ApiError)
  expect(vi.getTimerCount()).toBe(0)
})

test("polling joins recovery even when the response body connection fails", async () => {
  vi.useFakeTimers()
  let calls = 0
  vi.stubGlobal("fetch", async () => {
    if (++calls === 1)
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError("Connection lost while reading body"))
          },
        }),
      )
    return Response.json({ conversations: [] })
  })
  const api = createApiClient()
  const first = api.listConversations()
  await vi.advanceTimersByTimeAsync(0)
  const poll = api.listConversations()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await first).toEqual([])
  expect(await poll).toEqual([])
  expect(calls).toBe(2)
})
