import { fork } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { SqliteConversationStore } from "../src/sqlite"

test("OS ownership survives aliases and is released after a killed process", async () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-owner-"))
  const child = fork(new URL("./ownership-child.ts", import.meta.url), [directory], { execArgv: [], silent: true })
  try {
    await once(child, "message")
    expect(() => new SqliteConversationStore(join(directory, "magi.db"))).toThrow("already open")
    const alias = `${directory}-alias`
    symlinkSync(directory, alias, "dir")
    try {
      expect(() => new SqliteConversationStore(join(alias, "different.db"))).toThrow("already open")
    } finally {
      rmSync(alias)
    }
    const exited = once(child, "exit")
    child.kill("SIGKILL")
    await exited
    const reopened = new SqliteConversationStore(join(directory, "magi.db"))
    expect(reopened.createConversation({}).conversation.syncMode).toBe("local")
    reopened.close()
    const again = new SqliteConversationStore(join(directory, "magi.db"))
    again.close()
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit")
      child.kill("SIGKILL")
      await exited
    }
    rmSync(directory, { recursive: true, force: true })
  }
})
