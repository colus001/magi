import { describe, expect, test } from "vitest"
import { CapacityLimiter, combineCapacity } from "../src/capacity"

describe("cloud capacity", () => {
  test("queues work and transfers a released slot once", async () => {
    const capacity = new CapacityLimiter(1)
    const first = await capacity.acquire(new AbortController().signal)
    let acquired = false
    const second = capacity.acquire(new AbortController().signal).then((release) => {
      acquired = true
      return release
    })
    await Promise.resolve()
    expect(acquired).toBe(false)
    first()
    const release = await second
    expect(acquired).toBe(true)
    release()
    release()
    const third = await capacity.acquire(new AbortController().signal)
    third()
  })

  test("removes an aborted waiter without consuming capacity", async () => {
    const capacity = new CapacityLimiter(1)
    const first = await capacity.acquire(new AbortController().signal)
    const controller = new AbortController()
    const waiting = capacity.acquire(controller.signal)
    controller.abort(new DOMException("Cancelled", "AbortError"))
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" })
    first()
    const release = await capacity.acquire(new AbortController().signal)
    release()
  })

  test("releases earlier capacities when a combined acquisition is aborted", async () => {
    const first = new CapacityLimiter(1)
    const second = new CapacityLimiter(1)
    const held = await second.acquire(new AbortController().signal)
    const controller = new AbortController()
    const waiting = combineCapacity(first, second).acquire(controller.signal)
    controller.abort(new DOMException("Cancelled", "AbortError"))
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" })
    held()
    const release = await first.acquire(new AbortController().signal)
    release()
  })
})
