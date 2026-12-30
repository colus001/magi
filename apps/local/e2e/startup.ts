import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { DatabaseSync } from "node:sqlite"
import { SqliteConversationStore } from "@magi/storage"
import { createEntityId } from "@magi/chat/contracts"
import { removePostV4Schema } from "../../../packages/storage/test/migration-fixture"

const directory = mkdtempSync(join(tmpdir(), "magi-startup-"))
const port = Number(process.env.MAGI_E2E_PORT ?? "4122")
const children: ReturnType<typeof spawn>[] = []
const start = (listenerPort: number) => {
  const child = spawn(process.execPath, ["dist/index.js", "--serve-web"], {
    env: { ...process.env, MAGI_DATA_DIR: directory, MAGI_API_PORT: String(listenerPort) },
    stdio: ["ignore", "pipe", "pipe"],
  })
  children.push(child)
  child.stdout?.resume()
  child.stderr?.resume()
  return child
}
const ready = async (child: ReturnType<typeof spawn>) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error("Production startup failed")
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return
    } catch {}
    await delay(50)
  }
  throw new Error("Startup deadline exceeded")
}
try {
  const fixture = new SqliteConversationStore(join(directory, "magi.db"))
  let legacyConversationId: string
  try {
    const { conversation, branch } = fixture.createConversation({ title: "Legacy startup recovery" })
    legacyConversationId = conversation.id
    const admission = fixture.admitPrompt("local", {
      conversationId: conversation.id,
      branchId: branch.id,
      messageId: createEntityId(),
      partId: createEntityId(),
      runId: createEntityId(),
      idempotencyKey: "legacy-startup",
      text: "Saved before attachments existed",
      model: { provider: "openai", model: "fixture" },
    })
    fixture.finishRun(admission.run.id, { status: "cancelled" })
  } finally {
    fixture.close()
  }
  const legacy = new DatabaseSync(join(directory, "magi.db"))
  try {
    removePostV4Schema(legacy)
    legacy.exec("PRAGMA user_version = 4")
  } finally {
    legacy.close()
  }
  const first = start(port)
  await ready(first)
  const base = `http://127.0.0.1:${port}`
  const recovered = await fetch(`${base}/api/conversations/${legacyConversationId}`)
  assert.equal(recovered.status, 200)
  assert.match(await recovered.text(), /Saved before attachments existed/)
  assert.equal((await fetch(base)).status, 200)
  assert.equal((await fetch(`${base}/s/example`)).status, 200)
  assert.equal((await fetch(`${base}/s/example/research/example`)).status, 200)
  assert.equal(
    (await fetch(`${base}/manifest.webmanifest`)).headers.get("content-type"),
    "application/manifest+json; charset=UTF-8",
  )
  assert.equal((await fetch(`${base}/sw.js`)).headers.get("content-type"), "text/javascript; charset=UTF-8")
  assert.equal((await fetch(`${base}/api/not-found`)).status, 404)
  assert.equal((await fetch(`${base}/%252e%252e/private`)).status, 404)
  const created = (await (
    await fetch(`${base}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Startup recovery" }),
    })
  ).json()) as { conversation: { id: string } }
  const second = start(Number(process.env.MAGI_E2E_FIXTURE_PORT ?? "4123"))
  const [exitCode] = await Promise.race([
    once(second, "exit"),
    delay(5000).then(() => {
      throw new Error("Second process did not reject ownership")
    }),
  ])
  assert.notEqual(exitCode, 0)
  const firstExit = once(first, "exit")
  first.kill("SIGKILL")
  await firstExit
  const restarted = start(port)
  await ready(restarted)
  assert.equal((await fetch(`${base}/api/conversations/${created.conversation.id}`)).status, 200)
  const stopped = once(restarted, "exit")
  restarted.kill("SIGTERM")
  await Promise.race([
    stopped,
    delay(7000).then(() => {
      throw new Error("Graceful shutdown deadline exceeded")
    }),
  ])
  console.log("Legacy migration, production startup, exclusive ownership, forced restart and graceful shutdown passed")
} finally {
  for (const child of children)
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit")
      child.kill("SIGKILL")
      await exited
    }
  rmSync(directory, { recursive: true, force: true })
}
