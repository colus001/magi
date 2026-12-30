import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { Schema } from "effect"
import type { CapturedProviderRequest, RunDiagnosticsPersistence } from "@magi/api"
import { isEntityId, type RunID } from "@magi/chat/contracts"
import { ProviderRequestDiagnostics } from "@magi/llm/route"

const decode = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      sequence: Schema.Number,
      sentAt: Schema.String,
      provider: Schema.String,
      model: Schema.String,
      protocol: Schema.String,
      transport: Schema.Literals(["http-json", "websocket-json"]),
      payloadStatus: Schema.Literals(["complete", "omitted-too-large", "unavailable"]),
      payloadBytes: Schema.Number,
      payload: Schema.optional(Schema.String),
    }),
  ),
)

// Separate from conversation storage and archives; files contain private exact wire payloads.
export class FileRunDiagnostics implements RunDiagnosticsPersistence {
  constructor(
    private readonly directory: string,
    private readonly maxRuns = 128,
    private readonly maxBytesPerRun = 2 * 1024 * 1024,
  ) {}

  #prepare() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const stat = lstatSync(this.directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid diagnostics directory")
    chmodSync(this.directory, 0o700)
  }

  get(runId: RunID): ReadonlyArray<CapturedProviderRequest> {
    if (!isEntityId(runId)) return []
    try {
      this.#prepare()
      const fd = openSync(join(this.directory, `${runId}.json`), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > this.maxBytesPerRun) return []
        fchmodSync(fd, 0o600)
        const records = decode(JSON.parse(readFileSync(fd, "utf8")))
        if (
          records.length > 32 ||
          records.some(
            (record, index) =>
              !Number.isSafeInteger(record.sequence) ||
              record.sequence <= (records[index - 1]?.sequence ?? 0) ||
              !Number.isFinite(Date.parse(record.sentAt)) ||
              !Number.isSafeInteger(record.payloadBytes) ||
              record.payloadBytes < 0 ||
              (record.payloadStatus === "complete") !== (record.payload !== undefined) ||
              (record.payloadStatus === "complete" &&
                record.payloadBytes > ProviderRequestDiagnostics.MAX_PAYLOAD_BYTES) ||
              (record.payloadStatus === "omitted-too-large" &&
                record.payloadBytes <= ProviderRequestDiagnostics.MAX_PAYLOAD_BYTES) ||
              (record.payloadStatus === "unavailable" && record.payloadBytes !== 0) ||
              (record.payload !== undefined && Buffer.byteLength(record.payload) !== record.payloadBytes),
          )
        )
          return []
        return records
      } finally {
        closeSync(fd)
      }
    } catch {
      // Missing, corrupt, or inaccessible diagnostics never prevent viewing a conversation.
      return []
    }
  }

  set(runId: RunID, requests: ReadonlyArray<CapturedProviderRequest>) {
    if (!isEntityId(runId)) return
    const temporary = join(this.directory, `${runId}.tmp`)
    try {
      this.#prepare()
      const records = requests.slice(-32)
      let json = JSON.stringify(records)
      while (Buffer.byteLength(json) > this.maxBytesPerRun && records.length > 0) {
        records.shift()
        json = JSON.stringify(records)
      }
      if (records.length === 0) return
      const fd = openSync(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o600,
      )
      try {
        writeFileSync(fd, json)
      } finally {
        closeSync(fd)
      }
      renameSync(temporary, join(this.directory, `${runId}.json`))
      const files = readdirSync(this.directory)
        .filter((name) => name !== `${runId}.json` && name.endsWith(".json") && isEntityId(name.slice(0, -5)))
        .map((name) => ({ name, modified: lstatSync(join(this.directory, name)).mtimeMs }))
        .sort((a, b) => b.modified - a.modified)
      files.slice(this.maxRuns - 1).forEach(({ name }) => rmSync(join(this.directory, name)))
    } catch {
      // Disk failures must not fail or retry a provider call; the in-memory record remains available.
    } finally {
      try {
        rmSync(temporary, { force: true })
      } catch {
        /* Best-effort temporary cleanup. */
      }
    }
  }
}
