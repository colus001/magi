import { Effect, Stream } from "effect"
import { FetchHttpClient } from "effect/unstable/http"
import { LLM, Message } from "@magi/llm"
import { Google } from "@magi/llm/providers"
import { describe, expect, test } from "vitest"
import { streamProviderTurn } from "../src/provider-turn"
import { videoMp4 } from "../../storage/test/video-fixture"

const origin = "https://generativelanguage.googleapis.com"
const request = (count = 1, mediaType = "video/mp4", bytes: Uint8Array = videoMp4) =>
  LLM.request({
    model: Google.configure({ apiKey: "fixture-key" }).model("gemini-2.5-flash"),
    messages: [
      Message.user([
        { type: "text", text: "Compare these clips" },
        ...Array.from({ length: count }, (_, index) => ({
          type: "media" as const,
          mediaType,
          data: bytes,
          filename: `clip-${index}`,
        })),
      ]),
    ],
  })
const fixture = (
  options: {
    foreignUpload?: boolean
    failed?: boolean
    processing?: boolean
    invalidMetadata?: "malformed" | "oversized"
  } = {},
) => {
  const calls: Request[] = []
  const bodies: Array<string | Uint8Array> = []
  let files = 0
  const mediaTypes = new Map<number, string>()
  const transport: typeof fetch = async (input, init) => {
    const req = new Request(input, init)
    calls.push(req)
    const url = new URL(req.url)
    if (url.pathname === "/upload/v1beta/files" && req.headers.get("x-goog-upload-command") === "start") {
      bodies.push(await req.text())
      files++
      mediaTypes.set(files, req.headers.get("x-goog-upload-header-content-type") ?? "")
      return new Response(null, {
        headers: {
          "x-goog-upload-url": `${options.foreignUpload ? "https://foreign.example" : origin}/upload/v1beta/files?upload_id=${files}`,
        },
      })
    }
    if (url.pathname.startsWith("/upload/")) {
      bodies.push(new Uint8Array(await req.arrayBuffer()))
      if (options.failed) return new Response("private provider response", { status: 400 })
      if (options.invalidMetadata)
        return new Response(
          options.invalidMetadata === "oversized"
            ? "x".repeat(1024 * 1024 + 1)
            : '{"private":"provider-private-response"}',
        )
      const name = `files/video-${url.searchParams.get("upload_id")}`
      return Response.json({
        file: {
          name,
          uri: `${origin}/v1beta/${name}`,
          mimeType: mediaTypes.get(Number(url.searchParams.get("upload_id"))),
          state: options.processing ? "PROCESSING" : "ACTIVE",
        },
      })
    }
    if (url.pathname.startsWith("/v1beta/files/")) {
      if (req.method === "DELETE") return new Response(null)
      return Response.json({
        name: url.pathname.slice("/v1beta/".length),
        uri: req.url,
        mimeType: mediaTypes.get(Number(url.pathname.split("-").at(-1))),
        state: "ACTIVE",
      })
    }
    bodies.push(await req.text())
    return new Response(
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Video compared"}]},"finishReason":"STOP"}]}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    )
  }
  const stages: string[] = []
  const execute = (count = 1, signal?: AbortSignal, mediaType = "video/mp4", bytes: Uint8Array = videoMp4) =>
    Effect.runPromise(
      streamProviderTurn(request(count, mediaType, bytes), undefined, (stage) => stages.push(stage)).pipe(
        Stream.runCollect,
        Effect.provideService(FetchHttpClient.Fetch, transport),
      ),
      { signal },
    )
  return { calls, bodies, execute, stages }
}

describe("Gemini video file preparation", () => {
  test.each(["malformed", "oversized"] as const)(
    "rejects %s file metadata without exposing it or starting generation",
    async (invalidMetadata) => {
      const server = fixture({ invalidMetadata })
      await expect(server.execute()).rejects.toThrow("invalid")
      expect(server.calls).toHaveLength(2)
      expect(server.calls.filter((call) => call.url.includes(":streamGenerateContent"))).toHaveLength(0)
    },
  )
  test("Files API videos can exceed the low-level inline media ceiling", async () => {
    const server = fixture()
    await server.execute(1, undefined, "video/mp4", new Uint8Array(26 * 1024 * 1024))
    expect((server.bodies.find((body) => body instanceof Uint8Array) as Uint8Array).byteLength).toBe(26 * 1024 * 1024)
    expect(server.calls.filter((call) => call.url.includes(":streamGenerateContent"))).toHaveLength(1)
  })

  test("large combined image payloads also use Files API references", async () => {
    const server = fixture()
    await server.execute(2, undefined, "image/png", new Uint8Array(8 * 1024 * 1024))
    const body = server.bodies.find((body) => typeof body === "string" && body.includes("contents")) as string
    expect(body).not.toContain("inlineData")
    expect(
      JSON.parse(body).contents[0].parts.filter(
        (part: { fileData?: { mimeType: string } }) => part.fileData?.mimeType === "image/png",
      ),
    ).toHaveLength(2)
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(2)
  })
  test("uploads multiple originals, sends one model request with fileData, then deletes temporary handles", async () => {
    const server = fixture({ processing: true })
    const events = await server.execute(2)
    expect(server.stages).toEqual(["uploading", "processing", "uploading", "processing", "ready"])
    expect(events.some((event) => event.type === "text-delta")).toBe(true)
    expect(server.calls.filter((call) => call.url.includes(":streamGenerateContent"))).toHaveLength(1)
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(2)
    expect(server.bodies.filter((body) => body instanceof Uint8Array)).toEqual([
      new Uint8Array(videoMp4),
      new Uint8Array(videoMp4),
    ])
    const modelBody = server.bodies.find((body) => typeof body === "string" && body.includes("contents")) as string
    expect(JSON.parse(modelBody).contents[0].parts).toEqual([
      { text: "Compare these clips" },
      { fileData: { mimeType: "video/mp4", fileUri: `${origin}/v1beta/files/video-1` } },
      { fileData: { mimeType: "video/mp4", fileUri: `${origin}/v1beta/files/video-2` } },
    ])
    expect(modelBody).not.toContain(videoMp4.toString("base64"))
    expect(server.calls.every((call) => call.headers.get("x-goog-api-key") === "fixture-key")).toBe(true)
    expect(server.calls.every((call) => !new URL(call.url).searchParams.has("key"))).toBe(true)
    expect(
      server.calls
        .filter((call) => !call.url.includes(":streamGenerateContent"))
        .every((call) => call.redirect === "error"),
    ).toBe(true)
  })

  test("rejects foreign upload destinations before sending bytes or credentials", async () => {
    const server = fixture({ foreignUpload: true })
    await expect(server.execute()).rejects.toThrow("invalid upload destination")
    expect(server.calls).toHaveLength(1)
    expect(server.calls[0]?.url).toBe(`${origin}/upload/v1beta/files`)
  })

  test("a failed upload is not retried and does not start a model call", async () => {
    const server = fixture({ failed: true })
    await expect(server.execute()).rejects.toThrow("file transfer failed")
    expect(server.calls).toHaveLength(2)
    expect(server.calls.filter((call) => call.url.includes(":streamGenerateContent"))).toHaveLength(0)
  })

  test("cancellation while a video is processing cleans up without a model call", async () => {
    const server = fixture({ processing: true })
    const controller = new AbortController()
    const running = server.execute(1, controller.signal)
    const settled = running.catch(() => undefined)
    await expect.poll(() => server.calls.length).toBe(2)
    controller.abort()
    await settled
    expect(server.calls.filter((call) => call.method === "DELETE")).toHaveLength(1)
    expect(server.calls.filter((call) => call.url.includes(":streamGenerateContent"))).toHaveLength(0)
  })
})
