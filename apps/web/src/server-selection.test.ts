import { afterEach, describe, expect, test, vi } from "vitest"
import { previousCloudOrigin, publicCloudOrigin } from "@magi/client/server-presets"
import { loadServerSelection, normalizeServerOrigin, persistServerSelection, upsertServer } from "./server-selection"

describe("server selection", () => {
  afterEach(() => vi.unstubAllGlobals())

  test.each([
    ["https://magi.example", "https://magi.example"],
    [" https://magi.example/ ", "https://magi.example"],
    ["http://127.0.0.1:4121", "http://127.0.0.1:4121"],
  ])("normalizes %s", (input, expected) => {
    expect(normalizeServerOrigin(input)).toBe(expected)
  })

  test.each([
    "magi.example",
    "javascript:alert(1)",
    "https://user:secret@magi.example",
    "https://magi.example/path",
    "https://magi.example?token=secret",
    "https://magi.example#section",
  ])("rejects unsafe or non-origin address %s", (input) => {
    expect(() => normalizeServerOrigin(input)).toThrow()
  })

  test.each(["https://cloud.example", previousCloudOrigin, publicCloudOrigin])(
    "restores the exact selected origin %s without navigation data",
    (origin) => {
      const values = new Map<string, string>()
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      })
      const cloud = { name: "Cloud Magi", origin, mode: "cloud" as const }
      const servers = upsertServer([], cloud)
      persistServerSelection(servers, cloud.origin)

      expect(loadServerSelection("http://127.0.0.1:4121")).toEqual({
        servers: [{ name: "This Magi", origin: "http://127.0.0.1:4121", mode: "local" }, cloud],
        selectedOrigin: cloud.origin,
      })
      expect(JSON.stringify([...values.values()])).not.toContain("/s/")
    },
  )
})
