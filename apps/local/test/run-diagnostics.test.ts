import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RunDiagnosticsStore } from "@magi/api"
import { createEntityId, type RunID } from "@magi/chat/contracts"
import { ProviderRequestDiagnostics } from "@magi/llm/route"
import { afterEach, expect, test } from "vitest"
import { FileRunDiagnostics } from "../src/run-diagnostics"

const directories: string[] = []
const directory = () => {
  const path = mkdtempSync(join(tmpdir(), "magi-run-captures-"))
  directories.push(path)
  return path
}
const request = (runId: RunID, payload = '{"input":"Captured request"}') =>
  ProviderRequestDiagnostics.capture({
    runId,
    provider: "openai",
    model: "gpt-5",
    protocol: "openai-responses",
    transport: "http-json",
    payload,
  })

afterEach(() => directories.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })))

test("retains exact captures and continues sequence numbers across store recreation", () => {
  const path = directory()
  const runId = createEntityId<RunID>()
  const first = new RunDiagnosticsStore(undefined, undefined, undefined, new FileRunDiagnostics(path))
  first.record(request(runId, "First request"))
  const captured = first.get(runId)
  const restarted = new RunDiagnosticsStore(undefined, undefined, undefined, new FileRunDiagnostics(path))
  expect(restarted.get(runId)).toEqual(captured)
  restarted.record(request(runId, "Continuation"))
  expect(new FileRunDiagnostics(path).get(runId)).toMatchObject([
    { sequence: 1, payload: "First request" },
    { sequence: 2, payload: "Continuation" },
  ])
  expect(statSync(join(path, `${runId}.json`)).mode & 0o777).toBe(0o600)
  expect(statSync(path).mode & 0o777).toBe(0o700)
})

test("bounds retained runs, requests and bytes without truncating a payload", () => {
  const path = directory()
  const file = new FileRunDiagnostics(path, 1, 1024)
  const store = new RunDiagnosticsStore(undefined, undefined, undefined, file)
  const first = createEntityId<RunID>()
  const second = createEntityId<RunID>()
  store.record(request(first))
  for (let i = 0; i < 40; i++) store.record(request(second, `${i}: ${"x".repeat(120)}`))
  expect(file.get(first)).toEqual([])
  expect(file.get(second).at(-1)).toMatchObject({ sequence: 40, payload: `39: ${"x".repeat(120)}` })
  expect(statSync(join(path, `${second}.json`)).size).toBeLessThanOrEqual(1024)
  expect(readdirSync(path)).toEqual([`${second}.json`])
})

test("corrupt, oversized, missing and symlinked captures do not get exposed", () => {
  const path = directory()
  const file = new FileRunDiagnostics(path)
  const runId = createEntityId<RunID>()
  const target = join(path, `${runId}.json`)
  expect(file.get(runId)).toEqual([])
  writeFileSync(target, "{broken")
  expect(file.get(runId)).toEqual([])
  writeFileSync(
    target,
    JSON.stringify([
      {
        sequence: 1,
        sentAt: new Date().toISOString(),
        provider: "openai",
        model: "gpt-5",
        protocol: "openai-responses",
        system: ["Old inferred projection"],
      },
    ]),
  )
  expect(file.get(runId)).toEqual([])
  writeFileSync(
    target,
    JSON.stringify([
      {
        sequence: 1,
        sentAt: new Date().toISOString(),
        provider: "openai",
        model: "gpt-5",
        protocol: "openai-responses",
        transport: "http-json",
        payloadStatus: "omitted-too-large",
        payloadBytes: 1,
      },
    ]),
  )
  expect(file.get(runId)).toEqual([])
  writeFileSync(target, "x".repeat(2 * 1024 * 1024 + 1))
  expect(file.get(runId)).toEqual([])
  rmSync(target)
  const other = join(path, "other")
  writeFileSync(other, "private fixture")
  symlinkSync(other, target)
  expect(file.get(runId)).toEqual([])
  expect(readFileSync(other, "utf8")).toBe("private fixture")
})

test("unwritable capture storage preserves in-memory diagnostics", () => {
  const path = join(directory(), "not-a-directory")
  writeFileSync(path, "fixture")
  const store = new RunDiagnosticsStore(undefined, undefined, undefined, new FileRunDiagnostics(path))
  const runId = createEntityId<RunID>()
  expect(() => store.record(request(runId))).not.toThrow()
  expect(store.get(runId)).toMatchObject([{ payload: '{"input":"Captured request"}' }])
})
