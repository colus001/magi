import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { RequestDiagnostics } from "@magi/llm/route"
import { resolveMagiDataDirectory } from "./local-data"

const BODY_LIMIT = 16_384
const FILE_LIMIT = 5 * 1024 * 1024
const RETAINED_FILES = 3
const ROW_LIMIT = 64 * 1024

const rotate = (file: string) => {
  try {
    if (lstatSync(file).size < FILE_LIMIT - ROW_LIMIT) return
    for (let index = RETAINED_FILES - 1; index >= 1; index--) {
      try {
        renameSync(`${file}.${index}`, `${file}.${index + 1}`)
      } catch (error) {
        // Missing older rotations are harmless.
        if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error
      }
    }
    renameSync(file, `${file}.1`)
  } catch (error) {
    // Refuse appends when rotation fails, rather than growing an unbounded file.
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error
  }
}

export const providerDiagnosticsLayer = (context: RequestDiagnostics.ContextInfo, diagnosticSecrets: string[] = []) =>
  Layer.succeed(
    RequestDiagnostics.Service,
    RequestDiagnostics.Service.of({
      captureBodies: process.env.MAGI_LLM_LOG_BODIES === "1",
      record: (input) =>
        Effect.sync(() => {
          try {
            diagnosticSecrets.push(...RequestDiagnostics.requestSecrets(input.request))
            const directory =
              process.env.MAGI_LLM_DIAGNOSTICS_DIR?.trim() || join(resolveMagiDataDirectory(), "diagnostics")
            mkdirSync(directory, { recursive: true, mode: 0o700 })
            if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) return
            chmodSync(directory, 0o700)
            const file = join(directory, "llm-http.jsonl")
            try {
              const stat = lstatSync(file)
              if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return
              // Secure existing files before rotation, not only newly opened files.
              const descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
              try {
                const opened = fstatSync(descriptor)
                if (!opened.isFile() || opened.nlink !== 1) return
                fchmodSync(descriptor, 0o600)
              } finally {
                closeSync(descriptor)
              }
            } catch (error) {
              if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) return
            }
            rotate(file)
            const bodyEnabled = process.env.MAGI_LLM_LOG_BODIES === "1"
            const requestBody =
              bodyEnabled && input.requestBody !== undefined && Buffer.byteLength(input.requestBody) <= BODY_LIMIT
                ? input.requestBody
                : undefined
            const responseBody =
              bodyEnabled && input.body !== undefined && Buffer.byteLength(input.body) <= BODY_LIMIT
                ? input.body
                : undefined
            const requestBodySecrets = RequestDiagnostics.requestSecrets(input.request).concat(
              RequestDiagnostics.requestBodySecrets(RequestDiagnostics.requestBody(input.request)),
              RequestDiagnostics.requestBodySecrets(requestBody),
            )
            let metadataTruncated = false
            const text = (value: string) => {
              const safe = RequestDiagnostics.redactText(value, requestBodySecrets)
              if (safe.length > 1024) metadataTruncated = true
              return safe.slice(0, 1024)
            }
            const safeRequestBody =
              requestBody === undefined ? undefined : RequestDiagnostics.redactBody(requestBody, requestBodySecrets)
            const safeResponseBody =
              responseBody === undefined ? undefined : RequestDiagnostics.redactBody(responseBody, requestBodySecrets)
            const bodyStatus = (raw: string | undefined, safe: string | undefined) => {
              if (!bodyEnabled) return "disabled"
              if (raw === undefined) return "unavailable"
              if (Buffer.byteLength(raw) > BODY_LIMIT || (safe !== undefined && Buffer.byteLength(safe) > BODY_LIMIT))
                return "omitted-too-large"
              return safe === undefined ? "omitted-unsafe" : "complete"
            }
            const requestBodyStatus = bodyStatus(input.requestBody, safeRequestBody)
            const responseBodyStatus =
              input.bodyStatus === "incomplete" || input.bodyStatus === "omitted-too-large"
                ? input.bodyStatus
                : bodyStatus(input.body, safeResponseBody)
            const headers = (values: Parameters<typeof RequestDiagnostics.redactHeaders>[0]) => {
              const safe = RequestDiagnostics.redactHeaders(values, requestBodySecrets)
              if (
                Object.keys(safe).some(
                  (key) => RequestDiagnostics.redactText(values[key] ?? "", requestBodySecrets).length > 1024,
                )
              )
                metadataTruncated = true
              return safe
            }
            const record = {
              event: input.event,
              time: new Date().toISOString(),
              runId: text(context.runId),
              provider: text(context.provider),
              model: text(context.model),
              protocol: text(context.protocol),
              method: input.request.method,
              url: text(RequestDiagnostics.redactUrl(input.request.url)),
              requestHeaders: headers(input.request.headers),
              status: input.response?.status,
              requestId: input.response
                ? (RequestDiagnostics.redactHeaders(input.response.headers, requestBodySecrets)["x-request-id"] ??
                  RequestDiagnostics.redactHeaders(input.response.headers, requestBodySecrets)["request-id"])
                : undefined,
              responseHeaders: input.response ? headers(input.response.headers) : undefined,
              errorClass: input.errorClass === undefined ? undefined : text(input.errorClass),
              bodyStatus: input.bodyStatus,
              requestBodyStatus,
              responseBodyStatus,
              requestBody: requestBodyStatus === "complete" ? safeRequestBody : undefined,
              responseBody: responseBodyStatus === "complete" ? safeResponseBody : undefined,
              metadataTruncated: metadataTruncated || undefined,
            }
            let row = JSON.stringify(record)
            if (Buffer.byteLength(row) >= ROW_LIMIT)
              row = JSON.stringify({
                ...record,
                requestBody: undefined,
                responseBody: undefined,
                requestBodyStatus: "omitted-too-large",
                responseBodyStatus: "omitted-too-large",
              })
            if (Buffer.byteLength(row) >= ROW_LIMIT)
              row = JSON.stringify({
                ...record,
                requestBody: undefined,
                responseBody: undefined,
                requestHeaders: undefined,
                responseHeaders: undefined,
                requestId: undefined,
                requestBodyStatus: "omitted-too-large",
                responseBodyStatus: "omitted-too-large",
                metadataTruncated: true,
              })
            const descriptor = openSync(
              file,
              constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
              0o600,
            )
            try {
              const stat = fstatSync(descriptor)
              if (!stat.isFile() || stat.nlink !== 1) return
              fchmodSync(descriptor, 0o600)
              writeSync(descriptor, `${row}\n`, undefined, "utf8")
            } finally {
              closeSync(descriptor)
            }
          } catch {
            // A read-only or full diagnostics directory must not fail the model call.
          }
        }),
    }),
  )
