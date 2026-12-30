import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { createServer } from "node:net"
import { dirname, resolve, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const executableArgument = process.argv.slice(2).find((argument) => argument !== "--")
const executable = resolve(executableArgument ?? "release/mac-arm64/Magi.app/Contents/MacOS/Magi")
const resources = resolve(dirname(executable), process.platform === "darwin" ? "../Resources" : "resources")
for (const file of [
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "licenses/electron/LICENSE",
  "licenses/electron/LICENSES.chromium.html",
  "web/licenses/dependencies.txt",
]) {
  assert.ok(statSync(join(resources, file)).size > 0, `Missing notice: ${file}`)
}
const port = Number(process.env.MAGI_E2E_PORT ?? "4122")
const origin = `http://127.0.0.1:${port}`
// Never create test conversations on another Magi process sharing this port.
const probe = createServer().listen(port, "127.0.0.1")
await once(probe, "listening")
await new Promise<void>((done) => probe.close(() => done()))
const dataDirectory = mkdtempSync(join(tmpdir(), "magi-desktop-package-"))
const child = spawn(executable, [], {
  env: {
    ...process.env,
    MAGI_API_PORT: String(port),
    MAGI_DATA_DIR: dataDirectory,
    MAGI_DESKTOP_USER_DATA_DIR: join(dataDirectory, "electron"),
  },
  stdio: ["ignore", "pipe", "pipe"],
})
let spawnError: Error | undefined
child.on("error", (error) => {
  spawnError = error
})
child.stdout?.pipe(process.stdout)
child.stderr?.pipe(process.stderr)

const ready = async () => {
  let lastFailure = "no response"
  for (let attempt = 0; attempt < 300; attempt++) {
    if (spawnError) throw spawnError
    if (child.exitCode !== null || child.signalCode)
      throw new Error(`Packaged Magi exited: ${child.signalCode ?? child.exitCode}`)
    try {
      const response = await fetch(`${origin}/api/health`)
      if (response.ok) return
      lastFailure = `HTTP ${response.status}`
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error)
    }
    await delay(100)
  }
  throw new Error(`Packaged Magi did not become ready: ${lastFailure}`)
}

try {
  await ready()
  const page = await fetch(origin)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /<script[^>]+src="[^"]+\.js"/)
  assert.deepEqual(await (await fetch(`${origin}/api/mcp`)).json(), [])
  const created = await fetch(`${origin}/api/conversations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Packaged desktop smoke test" }),
  })
  assert.equal(created.status, 201)
  const snapshot = (await created.json()) as { readonly conversation: { readonly id: string } }
  const body = new FormData()
  body.set("file", new File(["packaged attachment text"], "smoke.txt", { type: "text/plain" }))
  const uploaded = await fetch(`${origin}/api/conversations/${snapshot.conversation.id}/attachments`, {
    method: "POST",
    body,
  })
  const uploadedText = await uploaded.text()
  assert.equal(uploaded.status, 201, uploadedText)
  const attachment = JSON.parse(uploadedText) as { readonly status: string }
  assert.equal(attachment.status, "ready")
  console.log(`Packaged desktop startup and attachment worker passed for ${executable}`)
} finally {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit")
    child.kill("SIGTERM")
    const stopped = await Promise.race([exited.then(() => true), delay(7_000).then(() => false)])
    if (!stopped) {
      child.kill("SIGKILL")
      await exited
    }
  }
  rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5 })
}
