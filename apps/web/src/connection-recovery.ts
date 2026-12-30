export const isTransientNetworkError = (reason: unknown) =>
  reason instanceof TypeError ||
  (reason instanceof DOMException && (reason.name === "AbortError" || reason.name === "NetworkError"))

const delays = [1_000, 3_000, 8_000]

export function createConnectionRecovery() {
  const failures = new Set<symbol>()
  const listeners = new Set<(failed: boolean) => void>()
  const wakeups = new Set<() => void>()
  const notify = () => listeners.forEach((listener) => listener(failures.size > 0))
  const retry = () => wakeups.forEach((wake) => wake())

  const read = async <T>(request: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const id = Symbol()
    let attempts = 0
    try {
      while (true) {
        signal?.throwIfAborted()
        try {
          return await request()
        } catch (reason) {
          if (signal?.aborted || !isTransientNetworkError(reason)) throw reason
          if (attempts >= delays.length) {
            failures.add(id)
            notify()
          }
          const delay = delays[attempts++] ?? 30_000
          await new Promise<void>((resolve) => {
            const wake = () => {
              clearTimeout(timer)
              wakeups.delete(wake)
              signal?.removeEventListener("abort", wake)
              if (typeof window !== "undefined") {
                window.removeEventListener("online", wake)
                window.removeEventListener("focus", wake)
              }
              resolve()
            }
            const timer = setTimeout(wake, delay)
            wakeups.add(wake)
            signal?.addEventListener("abort", wake, { once: true })
            if (typeof window !== "undefined") {
              window.addEventListener("online", wake, { once: true })
              window.addEventListener("focus", wake, { once: true })
            }
            if (signal?.aborted) wake()
          })
        }
      }
    } finally {
      if (failures.delete(id)) notify()
    }
  }

  return {
    read,
    retry,
    subscribe: (listener: (failed: boolean) => void) => {
      listeners.add(listener)
      listener(failures.size > 0)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
