import { readFileSync } from "node:fs"
import { expect, test } from "vitest"

const readJson = <Value>(path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as Value

test("backend development watches shared dependencies and restarts interruptible services", () => {
  const root = readJson<{ scripts: Record<string, string> }>("../../../package.json")
  const turbo = readJson<{
    tasks: {
      dev: { interruptible?: boolean; persistent?: boolean }
      "@magi/web#dev": { interruptible?: boolean; persistent?: boolean }
    }
  }>("../../../turbo.json")
  const local = readJson<{ scripts: Record<string, string> }>("../../local/package.json")
  const cloud = readJson<{ scripts: Record<string, string> }>("../../cloud/package.json")

  for (const name of ["dev:local", "dev:server", "dev:cloud", "dev:desktop", "dev:web", "dev:mobile"])
    expect(root.scripts[name], name).toContain("turbo watch dev")
  expect(local.scripts.dev).toBe("NODE_ENV=development tsx src/index.ts")
  expect(cloud.scripts.dev).toBe("NODE_ENV=development tsx src/index.ts")
  expect(turbo.tasks.dev).toMatchObject({ persistent: true, interruptible: true })
  expect(turbo.tasks["@magi/web#dev"]).toMatchObject({ persistent: true, interruptible: false })
})
