import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import {
  isUtcTimestamp,
  isIanaTimeZone,
  type AdmitPromptRequest,
  type ModelSelection,
  type ProviderCatalogResponse,
} from "@magi/chat/contracts"
import { SqliteConversationStore } from "@magi/storage"
import { createMobileApi } from "../../../apps/mobile/src/mobile-api"
import { createChatWorkspace, routeDraftKey } from "../../../apps/mobile/src/chat-workspace"
import { navigationItems } from "../../../apps/mobile/src/navigation-items"
import { createApp } from "../src/app"
import { ConversationStreamHub } from "../src/conversation-stream"

const imageModel: ModelSelection = { provider: "anthropic", model: "fixture-images" }
const textModel: ModelSelection = { provider: "anthropic", model: "fixture-text" }
const catalog: ProviderCatalogResponse = {
  source: "built-in",
  fetchedAt: "2026-11-16T00:00:00Z",
  stale: false,
  providers: [
    {
      id: "anthropic",
      name: "Anthropic",
      environmentVariables: [],
      capabilities: { catalog: true, credentials: true, execution: true, protocols: ["messages"] },
      models: [imageModel, textModel].map((model) => ({
        id: model.model,
        name: model.model,
        inputModalities: model === imageModel ? ["text", "image"] : ["text"],
        outputModalities: ["text"],
        reasoning: model === imageModel,
        ...(model === imageModel ? { reasoningVariants: ["low", "high"] as const } : {}),
        toolCalling: true,
        attachment: model === imageModel,
      })),
    },
  ],
}
const png = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=", "base64"),
)

const pdf = () => {
  const text = "BT /F1 12 Tf 20 100 Td (Native PDF fixture ORCHID) Tj ET"
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ]
  let body = "%PDF-1.4\n"
  const offsets = objects.map((object, index) => {
    const offset = body.length
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const start = body.length
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
  return new TextEncoder().encode(body)
}

const fixture = (mode: "local" | "cloud" = "local") => {
  const directory = mkdtempSync(join(tmpdir(), "magi-mobile-attachments-"))
  const store = new SqliteConversationStore(join(directory, "magi.db"))
  const streams = new ConversationStreamHub(store)
  const origin = mode === "local" ? "http://127.0.0.1:4121" : "https://cloud.example"
  const app = createApp(store, {
    attachments: store,
    streams,
    scheduleRun: () => {},
    allowedHosts: [new URL(origin).hostname],
    providerCatalog: { get: async () => catalog },
    providerAuth: {
      statuses: () => [{ provider: "anthropic", configured: true, authentication: "api-key" }],
      set: () => {},
      remove: () => {},
      isModelAllowed: () => true,
    },
  })
  const admissions: AdmitPromptRequest[] = []
  const deleted: string[] = []
  let loseAdmission = false
  let failReads = false
  let rejectAdmission = false
  let failUploads = false
  let released = 0
  const target =
    mode === "local" ? { mode, origin } : { mode, origin, session: { getAccessToken: async () => "fixture-access" } }
  const api = createMobileApi(target, async (url, init) => {
    expect(new URL(url).origin).toBe(origin)
    expect(init.credentials).toBe("omit")
    expect(init.redirect).toBe("error")
    if (mode === "cloud") expect(init.headers.authorization).toBe("Bearer fixture-access")
    else expect(init.headers).not.toHaveProperty("authorization")
    const path = new URL(url).pathname
    if (path === "/api/attachments" && init.method === "POST") {
      expect(init.body).toBeInstanceOf(FormData)
      expect(init.headers).not.toHaveProperty("content-type")
      if (failUploads) return new Response(null, { status: 503 })
    }
    if (init.method === "DELETE") deleted.push(path)
    if (path.endsWith("/prompts")) {
      if (typeof init.body !== "string") throw new Error("Expected a prompt")
      admissions.push(JSON.parse(init.body) as AdmitPromptRequest)
      if (rejectAdmission) return new Response(null, { status: 400 })
    }
    if (failReads && path.startsWith("/api/conversations/") && !init.method) throw new TypeError("Offline")
    const response = await app.fetch(new Request(url, init))
    if (loseAdmission && path.endsWith("/prompts")) throw new TypeError("Acknowledgement lost")
    return response
  })
  const workspace = createChatWorkspace(api)
  onTestFinished(async () => {
    workspace.dispose()
    streams.close()
    await store.shutdown()
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return {
    api,
    workspace,
    store,
    admissions,
    deleted,
    photo: () => ({
      uri: "file:///cache/photo.png",
      name: "photo.png",
      mediaType: "image/png",
      file: new File([png], "photo.png", { type: "image/png" }),
      release: () => {
        released++
      },
    }),
    releases: () => released,
    loseAdmission: () => {
      loseAdmission = true
      failReads = true
    },
    reconnect: () => {
      loseAdmission = false
      failReads = false
    },
    rejectAdmission: (value: boolean) => {
      rejectAdmission = value
    },
    failUploads: (value: boolean) => {
      failUploads = value
    },
  }
}

const expectAttachmentsReady = (read: () => ReadonlyArray<string> | undefined, count: number) =>
  expect.poll(read, { timeout: 15_000, interval: 50 }).toEqual(Array.from({ length: count }, () => "ready"))

test.each(["local", "cloud"] as const)(
  "native %s photo-only admission claims a draft upload and downloads authenticated original bytes",
  async (mode) => {
    const f = fixture(mode)
    await f.workspace.load()
    const key = routeDraftKey(f.workspace.getSnapshot().route)!
    f.workspace.addAttachments(key, [f.photo()])
    await expectAttachmentsReady(
      () => f.workspace.getSnapshot().drafts[key]?.attachments?.map(({ status }) => status),
      1,
    )
    const record = f.workspace.getSnapshot().drafts[key]!.attachments![0]!.record!
    expect(record.name).toBe("photo.png")
    expect(record.conversationId).toBeUndefined()
    expect(f.store.listConversations()).toHaveLength(0)
    expect(await f.api.getAttachmentImage(record.id, new AbortController().signal)).toEqual(png)
    const rows = navigationItems([], [], f.workspace.getSnapshot().drafts, new Set(), "photo")
    expect(rows.some((row) => row.kind === "draft" && row.key === key)).toBe(true)
    f.workspace.newChat()
    f.workspace.openDraft(key)
    expect(await f.workspace.send(key, textModel)).toBe(false)
    expect(f.store.listConversations()).toHaveLength(0)
    expect(await f.workspace.send(key, imageModel)).toBe(true)
    expect(f.admissions).toHaveLength(1)
    expect(isUtcTimestamp(f.admissions[0]?.sentAt)).toBe(true)
    expect(isIanaTimeZone(f.admissions[0]?.timeZone)).toBe(true)
    expect(f.admissions[0]).toMatchObject({ text: "", attachmentIds: [record.id] })
    const id = f.admissions[0]!.conversationId
    expect(f.store.getAttachment(record.id)?.conversationId).toBe(id)
    expect(f.store.getConversation(id)?.messages[0]?.parts[0]?.content).toMatchObject({
      type: "attachment",
      attachmentId: record.id,
    })
    expect(f.workspace.getSnapshot().drafts[id]?.attachments).toEqual([])
    expect(f.releases()).toBe(1)
    expect(f.deleted).toEqual([])
  },
)

test("lost photo admission preserves its draft and exact attachment IDs until authoritative stream recovery", async () => {
  const f = fixture()
  await f.workspace.load()
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  f.workspace.setDraft(key, { text: "Describe this photo" })
  f.workspace.addAttachments(key, [f.photo()])
  await expectAttachmentsReady(() => f.workspace.getSnapshot().drafts[key]?.attachments?.map(({ status }) => status), 1)
  f.loseAdmission()
  expect(await f.workspace.send(key, imageModel, "high")).toBe(true)
  const id = f.admissions[0]!.conversationId
  expect(f.admissions[0]?.variant).toBe("high")
  expect(f.workspace.getSnapshot().drafts[id]?.attachments).toHaveLength(1)
  expect(f.workspace.getSnapshot().drafts[id]?.text).toBe("Describe this photo")
  expect(await f.workspace.send(id, imageModel)).toBe(false)
  f.reconnect()
  const view = f.workspace.getView(id)
  view.start()
  await expect.poll(() => view.getSnapshot().pending).toBeUndefined()
  expect(f.workspace.getSnapshot().drafts[id]?.attachments).toEqual([])
  expect(f.workspace.getSnapshot().drafts[id]?.text).toBe("")
  expect(f.admissions).toHaveLength(1)
  expect(f.store.getConversation(id)?.messages).toHaveLength(1)
  expect(f.deleted).toEqual([])
})

test.each(["local", "cloud"] as const)(
  "native %s mixed PDF/photo prompts retain durable attachments and the selected variant",
  async (mode) => {
    const f = fixture(mode)
    await f.workspace.load()
    const key = routeDraftKey(f.workspace.getSnapshot().route)!
    const bytes = pdf()
    f.workspace.addAttachments(key, [
      f.photo(),
      {
        uri: "file:///cache/notes.pdf",
        name: "notes.pdf",
        mediaType: "application/pdf",
        file: new File([bytes], "notes.pdf", { type: "application/pdf" }),
        release: () => {},
      },
    ])
    await expectAttachmentsReady(
      () => f.workspace.getSnapshot().drafts[key]?.attachments?.map(({ status }) => status),
      2,
    )
    const records = f.workspace.getSnapshot().drafts[key]!.attachments!.map(({ record }) => record!)
    expect(records[1]).toMatchObject({ name: "notes.pdf", mediaType: "application/pdf", pageCount: 1 })
    expect(await f.api.getAttachment(records[1]!.id, 25 * 1024 * 1024, new AbortController().signal)).toEqual(bytes)
    expect(await f.workspace.send(key, imageModel, "high")).toBe(true)
    const request = f.admissions[0]!
    expect(request).toMatchObject({ text: "", variant: "high", attachmentIds: records.map(({ id }) => id) })
    expect(f.store.getConversation(request.conversationId)?.runs[0]?.variant).toBe("high")
    expect(
      f.store.getConversation(request.conversationId)?.messages[0]?.parts.map(({ content }) => content.type),
    ).toEqual(["attachment", "attachment"])
    expect(f.deleted).toEqual([])
  },
)

test("a PDF alone is admitted with a text-only model, while its unsupported variant is rejected before creation", async () => {
  const f = fixture()
  await f.workspace.load()
  const key = routeDraftKey(f.workspace.getSnapshot().route)!
  const bytes = pdf()
  f.workspace.addAttachments(key, [
    {
      uri: "file:///cache/file.pdf",
      name: "file.pdf",
      mediaType: "application/pdf",
      file: new File([bytes], "file.pdf", { type: "application/pdf" }),
      release: () => {},
    },
  ])
  await expectAttachmentsReady(() => f.workspace.getSnapshot().drafts[key]?.attachments?.map(({ status }) => status), 1)
  expect(await f.workspace.send(key, textModel, "high")).toBe(false)
  expect(f.store.listConversations()).toHaveLength(0)
  expect(await f.workspace.send(key, textModel)).toBe(true)
  expect(f.admissions[0]).not.toHaveProperty("variant")
  expect(f.admissions[0]?.attachmentIds).toHaveLength(1)
})

test("upload and admission failures retain images for explicit retry in an existing conversation", async () => {
  const f = fixture()
  const created = await f.api.createConversation({})
  const id = created.conversation.id
  await f.workspace.load()
  f.workspace.selectConversation(id)
  f.workspace.getView(id, { conversation: created.conversation, branches: [created.branch], messages: [], runs: [] })
  f.failUploads(true)
  f.workspace.addAttachments(id, [f.photo()])
  await expect.poll(() => f.workspace.getSnapshot().drafts[id]?.attachments?.[0]?.status).toBe("failed")
  expect(await f.workspace.send(id, imageModel)).toBe(false)
  f.failUploads(false)
  const key = f.workspace.getSnapshot().drafts[id]!.attachments![0]!.key
  f.workspace.retryAttachment(key)
  await expectAttachmentsReady(() => f.workspace.getSnapshot().drafts[id]?.attachments?.map(({ status }) => status), 1)
  const record = f.workspace.getSnapshot().drafts[id]!.attachments![0]!.record!
  f.rejectAdmission(true)
  expect(await f.workspace.send(id, imageModel)).toBe(false)
  expect(f.workspace.getSnapshot().drafts[id]?.attachments?.[0]?.record?.id).toBe(record.id)
  f.rejectAdmission(false)
  expect(await f.workspace.send(id, imageModel)).toBe(true)
  expect(f.store.getConversation(id)?.messages).toHaveLength(1)
  expect(f.admissions.map((request) => request.attachmentIds)).toEqual([[record.id], [record.id]])
  expect(f.deleted).toEqual([])
})
