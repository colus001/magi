import type { WorkCapacity } from "@magi/chat"

type Waiter = {
  readonly signal: AbortSignal
  readonly resolve: (release: () => void) => void
  readonly reject: (reason: unknown) => void
  readonly abort: () => void
}

export class CapacityLimiter implements WorkCapacity {
  readonly #limit: number
  readonly #waiters: Waiter[] = []
  #active = 0

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Capacity limit must be a positive integer")
    this.#limit = limit
  }

  acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted()
    if (this.#active < this.#limit) {
      this.#active++
      return Promise.resolve(this.#release())
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        signal,
        resolve,
        reject,
        abort: () => {
          const index = this.#waiters.indexOf(waiter)
          if (index >= 0) this.#waiters.splice(index, 1)
          reject(signal.reason)
        },
      }
      signal.addEventListener("abort", waiter.abort, { once: true })
      this.#waiters.push(waiter)
    })
  }

  #release() {
    let released = false
    return () => {
      if (released) return
      released = true
      while (this.#waiters.length) {
        const waiter = this.#waiters.shift()!
        waiter.signal.removeEventListener("abort", waiter.abort)
        if (waiter.signal.aborted) continue
        waiter.resolve(this.#release())
        return
      }
      this.#active--
    }
  }
}

export const combineCapacity = (...capacities: ReadonlyArray<WorkCapacity>): WorkCapacity => ({
  acquire: async (signal) => {
    const releases: Array<() => void> = []
    try {
      for (const capacity of capacities) releases.push(await capacity.acquire(signal))
    } catch (error) {
      releases.reverse().forEach((release) => release())
      throw error
    }
    let released = false
    return () => {
      if (released) return
      released = true
      releases.reverse().forEach((release) => release())
    }
  },
})
