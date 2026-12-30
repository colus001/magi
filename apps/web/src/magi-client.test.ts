import { afterEach, expect, test, vi } from "vitest"
import { createApiClient } from "./api"
import { requireMagiServer } from "./magi-client"

afterEach(() => vi.unstubAllGlobals())

test("old backend discovery prevents review admission rather than guessing model-access failures", async () => {
  const calls: string[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input))
      return Response.json({ mode: "local", server: { name: "Local", origin: "http://127.0.0.1:4121", mode: "local" } })
    }),
  )
  const api = createApiClient({ origin: "http://127.0.0.1:4121" })
  await expect(requireMagiServer(api)).rejects.toThrow("Restart the local API")
  expect(calls).toEqual(["http://127.0.0.1:4121/api/auth/config"])
})

test("current protocol is checked afresh after the backend restarts", async () => {
  let current = false
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        mode: "local",
        server: { name: "Local", origin: "http://127.0.0.1:4121", mode: "local" },
        magi: { protocol: "approval-v1", ...(current ? { revisionFormat: "markdown-v1" } : {}) },
      }),
    ),
  )
  const api = createApiClient({ origin: "http://127.0.0.1:4121" })
  await expect(requireMagiServer(api)).rejects.toThrow("current build")
  current = true
  await expect(requireMagiServer(api)).resolves.toBeUndefined()
})
