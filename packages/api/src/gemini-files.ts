import { LLMError, LLMRequest, Message, TransportReason, type MediaPart } from "@magi/llm"
import { Auth } from "@magi/llm/route"
import { Effect, Schema, Stream } from "effect"
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest } from "effect/unstable/http"
import type { HttpClientResponse } from "effect/unstable/http"
import type { AttachmentPreparationStage } from "@magi/chat/contracts"

const fileSchema = Schema.Struct({
  name: Schema.String,
  uri: Schema.String,
  mimeType: Schema.String,
  state: Schema.Literals(["PROCESSING", "ACTIVE", "FAILED"]),
})
const uploadSchema = Schema.Struct({ file: fileSchema })
const unknownJson = Schema.Unknown
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const failure = (message: string) =>
  new LLMError({
    module: "GeminiFiles",
    method: "prepare",
    reason: new TransportReason({ message, kind: "media-upload" }),
  })

const readJson = <A>(response: HttpClientResponse.HttpClientResponse, schema: Schema.Codec<A>) =>
  Effect.gen(function* () {
    const body = yield* response.stream.pipe(
      Stream.runFoldEffect(
        () => ({ bytes: new Uint8Array(1024 * 1024), size: 0 }),
        (state, chunk) =>
          state.size + chunk.byteLength > 1024 * 1024
            ? Effect.fail(failure("Gemini file response exceeded its size limit"))
            : Effect.sync(() => {
                state.bytes.set(chunk, state.size)
                return { bytes: state.bytes, size: state.size + chunk.byteLength }
              }),
      ),
    )
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
      new TextDecoder().decode(body.bytes.subarray(0, body.size)),
    )
  }).pipe(Effect.mapError(() => failure("Gemini returned an invalid file response")))

// Provider file handles are scoped to this turn, never durable messages or archives.
export const prepareGeminiMedia = (request: LLMRequest, prepare?: (stage: AttachmentPreparationStage) => void) =>
  Effect.gen(function* () {
    if (request.model.provider !== "google" || request.model.route.protocol !== "gemini") return request
    const inlineBytes = request.messages.reduce(
      (sum, message) =>
        sum +
        message.content.reduce(
          (size, part) =>
            size +
            (part.type === "media" && part.data instanceof Uint8Array ? Math.ceil(part.data.byteLength / 3) * 4 : 0),
          0,
        ),
      0,
    )
    const filesForImages = inlineBytes > 19_000_000
    const needsUpload = (part: MediaPart) =>
      part.mediaType.startsWith("video/") || (filesForImages && part.mediaType.startsWith("image/"))
    if (!request.messages.some((message) => message.content.some((part) => part.type === "media" && needsUpload(part))))
      return request
    const client = yield* HttpClient.HttpClient
    const base = new URL(request.model.route.endpoint.baseURL ?? "https://generativelanguage.googleapis.com/v1beta")
    const apiPath = base.pathname.replace(/\/$/, "")
    const uploadPath = `/upload${apiPath}/files`
    const filePath = `${apiPath}/files/`
    const uploadStart = new URL(uploadPath, base)
    const checked = (value: string, file = false) => {
      if (!URL.canParse(value)) return undefined
      const url = new URL(value)
      if (
        url.origin !== base.origin ||
        url.username ||
        url.password ||
        url.hash ||
        (file &&
          (url.search ||
            !url.pathname.startsWith(filePath) ||
            !/^[a-zA-Z0-9_-]+$/.test(url.pathname.slice(filePath.length))))
      )
        return undefined
      return url
    }
    const headers = yield* Auth.toEffect(request.model.route.auth)({
      request,
      method: "POST",
      url: uploadStart.href,
      body: "",
      headers: Headers.fromInput({}),
    })
    const execute = (input: HttpClientRequest.HttpClientRequest) =>
      client.execute(HttpClientRequest.setHeaders(input, headers)).pipe(
        Effect.flatMap((response) =>
          response.status >= 200 && response.status < 300
            ? Effect.succeed(response)
            : Effect.fail(failure(`Gemini file request failed with HTTP ${response.status}`)),
        ),
        Effect.timeout("30 seconds"),
        Effect.mapError(() => failure("Gemini file transfer failed or timed out")),
      )
    const executeJson = <A>(input: HttpClientRequest.HttpClientRequest, schema: Schema.Codec<A>) =>
      execute(input).pipe(
        Effect.flatMap((response) => readJson(response, schema)),
        Effect.timeout("30 seconds"),
        Effect.mapError((error) => (error instanceof LLMError ? error : failure("Gemini file response timed out"))),
      )
    const upload = (part: MediaPart) =>
      Effect.gen(function* () {
        if (!(part.data instanceof Uint8Array))
          return yield* Effect.fail(failure("Media upload requires original file bytes"))
        yield* Effect.sync(() => prepare?.("uploading"))
        const start = yield* execute(
          HttpClientRequest.post(uploadStart).pipe(
            HttpClientRequest.bodyJsonUnsafe({ file: { display_name: part.filename ?? "video" } }),
            HttpClientRequest.setHeaders({
              "x-goog-upload-protocol": "resumable",
              "x-goog-upload-command": "start",
              "x-goog-upload-header-content-length": String(part.data.byteLength),
              "x-goog-upload-header-content-type": part.mediaType,
            }),
          ),
        )
        const uploadUrl = checked(start.headers["x-goog-upload-url"] ?? "")
        if (!uploadUrl || (uploadUrl.pathname !== uploadPath && !uploadUrl.pathname.startsWith(`${uploadPath}/`)))
          return yield* Effect.fail(failure("Gemini returned an invalid upload destination"))
        const uploaded = yield* executeJson(
          HttpClientRequest.post(uploadUrl).pipe(
            HttpClientRequest.bodyUint8Array(part.data, part.mediaType),
            HttpClientRequest.setHeaders({ "x-goog-upload-offset": "0", "x-goog-upload-command": "upload, finalize" }),
          ),
          unknownJson,
        )
        const uploadedFile = isRecord(uploaded) && isRecord(uploaded.file) ? uploaded.file : undefined
        const uri = checked(typeof uploadedFile?.uri === "string" ? uploadedFile.uri : "", true)
        if (uri) {
          yield* Effect.addFinalizer(() =>
            execute(HttpClientRequest.delete(uri)).pipe(
              Effect.timeout("5 seconds"),
              Effect.catchCause(() => Effect.void),
            ),
          )
        }
        const file = yield* Schema.decodeUnknownEffect(uploadSchema)(uploaded).pipe(
          Effect.mapError(() => failure("Gemini returned an invalid media file")),
        )
        let processingFile = file.file
        if (
          !uri ||
          processingFile.name !== uri.pathname.slice(apiPath.length + 1) ||
          processingFile.mimeType !== part.mediaType
        )
          return yield* Effect.fail(failure("Gemini returned an invalid media file"))
        for (let attempt = 0; processingFile.state === "PROCESSING" && attempt < 120; attempt++) {
          yield* Effect.sync(() => prepare?.("processing"))
          yield* Effect.sleep("1 second")
          const polled = yield* executeJson(HttpClientRequest.get(uri), unknownJson)
          const decoded = yield* Schema.decodeUnknownEffect(fileSchema)(polled).pipe(
            Effect.mapError(() => failure("Gemini returned an invalid media processing response")),
          )
          processingFile = decoded
          if (processingFile.uri !== uri.href || processingFile.mimeType !== part.mediaType)
            return yield* Effect.fail(failure("Gemini returned an invalid media processing response"))
        }
        if (processingFile.state !== "ACTIVE")
          return yield* Effect.fail(failure("Gemini could not finish processing this attachment"))
        return { ...part, data: { type: "file" as const, uri: uri.href } }
      })
    const messages = yield* Effect.forEach(request.messages, (message) =>
      Effect.gen(function* () {
        const content = yield* Effect.forEach(message.content, (part) =>
          part.type === "media" && needsUpload(part) ? upload(part) : Effect.succeed(part),
        )
        return Message.make({ ...message, content })
      }),
    )
    yield* Effect.sync(() => prepare?.("ready"))
    return LLMRequest.update(request, { messages })
  }).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.timeout("180 seconds"),
    Effect.mapError((error) =>
      error instanceof LLMError ? error : failure("Gemini attachment preparation timed out"),
    ),
  )
