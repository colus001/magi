import { expect, test } from "vitest"
import { createSnapshotRefresh } from "./snapshot-refresh"

test("changes during an in-flight snapshot read are drained with another authoritative read", async () => {
  let settle!: (value: string) => void
  let reads = 0
  const values: string[] = []
  const refresh = createSnapshotRefresh(
    async () =>
      ++reads === 1
        ? new Promise<string>((resolve) => {
            settle = resolve
          })
        : "completed",
    (value) => values.push(value),
    () => expect.unreachable("snapshot load failed"),
  )
  const pending = refresh.refresh()
  await refresh.refresh()
  await refresh.refresh()
  settle("running")
  await pending
  expect(reads).toBe(2)
  expect(values).toEqual(["running", "completed"])
})

test("a stream snapshot or closed view cannot be overwritten by an older HTTP response", async () => {
  for (const action of ["invalidate", "close"] as const) {
    let settle!: (value: string) => void
    const values: string[] = []
    const refresh = createSnapshotRefresh(
      () =>
        new Promise<string>((resolve) => {
          settle = resolve
        }),
      (value) => values.push(value),
      () => undefined,
    )
    const pending = refresh.refresh()
    refresh[action]()
    settle("stale")
    await pending
    expect(values).toEqual([])
  }
})
