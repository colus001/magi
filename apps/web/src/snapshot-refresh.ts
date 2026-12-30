// A change received during a read must cause a fresh read after it settles.
// Joining that read can otherwise accept a stale snapshot as the final state.
export const createSnapshotRefresh = <Value>(
  load: () => Promise<Value>,
  accept: (value: Value) => void,
  failed: (reason: unknown) => void,
) => {
  let reading = false
  let dirty = false
  let closed = false
  let version = 0
  return {
    invalidate: () => {
      version++
    },
    close: () => {
      closed = true
    },
    refresh: async () => {
      dirty = true
      if (reading || closed) return
      reading = true
      try {
        while (dirty && !closed) {
          dirty = false
          const current = ++version
          try {
            const value = await load()
            if (!closed && current === version) accept(value)
          } catch (reason) {
            if (!closed && current === version) failed(reason)
          }
        }
      } finally {
        reading = false
      }
    },
  }
}
