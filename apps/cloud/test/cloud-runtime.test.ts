import { createHash, randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SqliteConversationStore } from "@magi/storage"
import { OpenFolioOAuth } from "@magi/api"
import { CloudCredentialDatabase } from "../src/cloud-credentials"
import {
  ConversationRunner,
  createResearchTaskDispatcher,
  researchToolDefinitionsForSearch,
  taskToolDefinition,
  type ProviderTurn,
} from "@magi/chat"
import { createEntityId } from "@magi/chat/contracts"
import { Pool } from "pg"
import { afterEach, describe, expect, test } from "vitest"
import { createMobileApi } from "../../mobile/src/mobile-api"
import { CloudRuntimeManager, createCloudApp } from "../src/cloud-app"
import { CapacityLimiter } from "../src/capacity"
import { cloudOpenAIAuthMethods, createCloudUserRuntimeFactory } from "../src/cloud-runtime"
import { createCloudSessionAuth, type FirebaseSessionVerifier } from "../src/cloud-session"
import { createCloudOAuth } from "../src/cloud-oauth"

const url = process.env.MAGI_TEST_POSTGRES_URL
const suite = describe.skipIf(!url)("cloud runtime", () => {
  const schemas: string[] = []
  const directories: string[] = []
  const managers: CloudRuntimeManager[] = []

  afterEach(async () => {
    await Promise.all(managers.splice(0).map((manager) => manager.shutdown()))
    if (url) {
      const pool = new Pool({ connectionString: url })
      try {
        for (const schema of schemas.splice(0)) await pool.query(`DROP SCHEMA "${schema}" CASCADE`)
      } finally {
        await pool.end()
      }
    }
    directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }))
  })

  test("isolates conversations and encrypted provider settings by verified Firebase uid", async () => {
    const schema = `magi_test_${randomBytes(8).toString("hex")}`
    const attachmentDirectory = mkdtempSync(join(tmpdir(), "magi-cloud-runtime-"))
    schemas.push(schema)
    directories.push(attachmentDirectory)
    const credentialKey = randomBytes(32)
    const openFolio = new OpenFolioOAuth(
      () => "http://localhost",
      async () => ({ status: 201, headers: {}, body: JSON.stringify({ client_id: "sample-client" }) }),
    )
    const database = await CloudCredentialDatabase.create({
      connectionString: url!,
      schema,
      ownerId: "user-a",
      masterKey: credentialKey,
    })
    await database.set(
      "mcp",
      JSON.stringify([
        {
          id: "sample",
          endpoint: "https://reports.example/mcp",
          token: "test-private-value",
          tools: [],
          trustReads: false,
        },
      ]),
    )
    await database.close()
    const manager = new CloudRuntimeManager({
      create: createCloudUserRuntimeFactory({
        openFolio,
        connectionString: url!,
        credentialKey,
        attachmentDirectory,
        schema,
        allowedHosts: ["localhost"],
        allowedOrigins: [],
        runCapacity: new CapacityLimiter(2),
        toolCapacity: new CapacityLimiter(2),
        storageCapacity: new CapacityLimiter(2),
        maxConcurrentRunsPerUser: 1,
        maxConcurrentToolsPerUser: 1,
        maxConcurrentStoragePerUser: 1,
        maxAttachmentBytesPerUser: 1024 * 1024,
        maxAttachmentsPerUser: 10,
      }),
    })
    managers.push(manager)
    const oauth = createCloudOAuth()
    const app = createCloudApp({
      openFolio,
      auth: createCloudSessionAuth({ verifier, secureCookies: false }),
      oauth,
      runtimes: manager,
      allowedHosts: ["localhost"],
      allowedOrigins: [],
      firebase: {
        apiKey: "firebase-api-key",
        authDomain: "localhost",
        projectId: "magi-test",
        appId: "firebase-app-id",
      },
      server: { name: "Test Magi", origin: "http://localhost" },
    })
    const request = (ownerId: string, path: string, init: RequestInit = {}) =>
      app.request(path, {
        ...init,
        headers: {
          cookie: `__session=${ownerId}; magi_csrf=token`,
          "x-csrf-token": "token",
          ...init.headers,
        },
      })

    const created = await request("user-a", "/api/conversations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Private conversation" }),
    })
    expect(created.status).toBe(201)
    const createdBody = (await created.json()) as { conversation: { id: string } }
    expect(await (await request("user-a", "/api/conversations")).json()).toMatchObject({
      conversations: [expect.objectContaining({ title: "Private conversation" })],
    })
    expect(await (await request("user-b", "/api/conversations")).json()).toEqual({ conversations: [] })

    expect(await (await request("user-a", "/api/auth/openai/methods")).json()).toEqual({
      methods: cloudOpenAIAuthMethods,
    })

    expect(
      (
        await request("user-a", "/api/auth/anthropic", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "api", key: "owner-a-secret" }),
        })
      ).status,
    ).toBe(204)
    const firstProviders = await (await request("user-a", "/api/providers")).text()
    const secondProviders = await (await request("user-b", "/api/providers")).text()
    expect(firstProviders).toContain('"provider":"anthropic","configured":true')
    expect(secondProviders).toContain('"provider":"anthropic","configured":false')
    expect(firstProviders).not.toContain("owner-a-secret")

    const form = new FormData()
    form.append("file", new File(["cloud attachment"], "cloud.txt", { type: "text/plain" }))
    const uploaded = await request("user-a", `/api/conversations/${createdBody.conversation.id}/attachments`, {
      method: "POST",
      body: form,
    })
    expect(uploaded.status).toBe(201)
    const uploadedBody = (await uploaded.json()) as { id: string }
    const archive = await request("user-a", `/api/conversations/${createdBody.conversation.id}/export?format=archive`)
    expect(archive.status).toBe(200)
    expect(archive.headers.get("cache-control")).toBe("no-store")
    const archiveBytes = await archive.arrayBuffer()
    expect(archiveBytes.byteLength).toBeGreaterThan(0)
    expect(
      (
        await request("user-a", `/api/conversations/${createdBody.conversation.id}`, {
          method: "DELETE",
        })
      ).status,
    ).toBe(204)
    expect((await request("user-a", `/api/attachments/${uploadedBody.id}`)).status).toBe(404)
    expect((await request("user-b", `/api/attachments/${uploadedBody.id}`)).status).toBe(404)

    const codeVerifier = randomBytes(32).toString("base64url")
    const client = { clientId: "magi-mobile", redirectUri: "magi-mobile://oauth/callback" }
    const { code } = await oauth.createAuthorizationCode({
      ...client,
      codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
      account: { uid: "user-a" },
    })
    const { accessToken } = await oauth.exchangeCode({ ...client, code, codeVerifier })
    const mobile = createMobileApi(
      { mode: "cloud", origin: "http://localhost", session: { getAccessToken: async () => accessToken } },
      (url, init) => Promise.resolve(app.fetch(new Request(url, init))),
    )
    expect(await mobile.listMcp()).toEqual([{ id: "sample", endpoint: "https://reports.example/mcp", tools: [] }])
    expect(await (await request("user-b", "/api/mcp")).json()).toEqual([])
    const attempt = await mobile.authorizeOpenFolio()
    const receipt = await app.request(`/api/mcp/openfolio/callback?state=${attempt.state}&code=sample`)
    expect(receipt.status).toBe(200)
    expect(receipt.headers.get("cache-control")).toBe("no-store")
    expect(await mobile.updateMcp({ action: "disconnect", id: "sample" })).toEqual([])
    const photo = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=",
      "base64",
    )
    const record = await mobile.uploadAttachment(
      new Blob([photo], { type: "image/png" }),
      "photo.png",
      new AbortController().signal,
    )
    expect(record).toMatchObject({ name: "photo.png", mediaType: "image/png", status: "ready" })
    expect(await mobile.getAttachmentImage(record.id, new AbortController().signal)).toEqual(new Uint8Array(photo))
    expect((await request("user-b", `/api/attachments/${record.id}`)).status).toBe(404)

    const localDirectory = mkdtempSync(join(tmpdir(), "magi-local-archive-"))
    directories.push(localDirectory)
    const local = new SqliteConversationStore(join(localDirectory, "magi.db"))
    try {
      const localCreated = local.createConversation({ title: "Portable conversation" })
      const localAttachment = await local.uploadAttachment({
        conversationId: localCreated.conversation.id,
        name: "portable.txt",
        bytes: Buffer.from("portable attachment"),
      })
      const portableArchive = Uint8Array.from(
        await local.exportConversation(localCreated.conversation.id, "archive"),
      ).buffer
      const restored = await request("user-b", "/api/conversations/restore", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: portableArchive,
      })
      expect(restored.status).toBe(201)
      expect(await restored.json()).toMatchObject({ conversation: { id: localCreated.conversation.id } })
      expect((await request("user-b", `/api/attachments/${localAttachment.id}`)).status).toBe(200)
      expect((await request("user-a", `/api/attachments/${localAttachment.id}`)).status).toBe(404)
      expect(
        (
          await request("user-b", `/api/conversations/${localCreated.conversation.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(204)
    } finally {
      await local.shutdown()
    }
  }, 30_000)
})

void suite

test("foreground research completes with one root permit and one tool permit", async () => {
  const store = new SqliteConversationStore(":memory:")
  const runCapacity = new CapacityLimiter(1)
  const toolCapacity = new CapacityLimiter(1)
  const created = store.createConversation({})
  const admitted = store.admitPrompt("local", {
    conversationId: created.conversation.id,
    branchId: created.branch.id,
    messageId: createEntityId(),
    partId: createEntityId(),
    runId: createEntityId(),
    idempotencyKey: createEntityId(),
    model: { provider: "openai", model: "gpt-5" },
    text: "Research",
  })
  const response = (
    content: Awaited<ReturnType<ProviderTurn>>["message"]["content"],
    finishReason: "stop" | "tool-calls",
  ): Awaited<ReturnType<ProviderTurn>> => ({
    message: { role: "assistant", content },
    events: [],
    finishReason,
    text: content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
    reasoning: "",
    toolCalls: content.filter((part) => part.type === "tool-call"),
  })
  const answer = () => response([{ type: "text", text: "Done" }], "stop")
  let childCalls = 0
  let rootCalls = 0
  const child = new ConversationRunner({
    persistence: store,
    limits: { providerInactivityMs: 500 },
    toolDefinitions: () => researchToolDefinitionsForSearch(false),
    providerTurn: async (request) => {
      expect(request.tools?.map(({ name }) => name)).toEqual(["webfetch"])
      return ++childCalls === 1
        ? response(
            [{ type: "tool-call", id: "fetch", name: "webfetch", input: { url: "https://example.com" } }],
            "tool-calls",
          )
        : answer()
    },
    dispatchTool: async (_call, signal) => {
      const release = await toolCapacity.acquire(signal)
      try {
        return { result: { url: "https://example.com", content: "Source" } }
      } finally {
        release()
      }
    },
  })
  const dispatch = createResearchTaskDispatcher({
    runner: child,
    admit: (input) => store.admitResearchChild(input),
    snapshot: (id) => store.getConversation(id),
  })
  const root = new ConversationRunner({
    persistence: store,
    capacity: runCapacity,
    limits: { providerInactivityMs: 1_000 },
    tools: [taskToolDefinition],
    providerTurn: async () =>
      ++rootCalls === 1
        ? response(
            [
              {
                type: "tool-call",
                id: "task",
                name: "task",
                input: { description: "Research", prompt: "Find sources" },
              },
            ],
            "tool-calls",
          )
        : answer(),
    dispatchTool: dispatch,
  })
  try {
    await expect(root.execute(created.conversation.id, admitted.run.id)).resolves.toMatchObject({ status: "completed" })
    expect(rootCalls).toBe(2)
    expect(childCalls).toBe(2)
    expect(child.isActive()).toBe(false)
  } finally {
    await Promise.all([root.shutdown(), child.shutdown()])
    store.close()
  }
})

test("offers headless ChatGPT login without a loopback browser callback", () => {
  expect(cloudOpenAIAuthMethods).toEqual([
    { id: "chatgpt-headless", type: "oauth", label: "ChatGPT Pro/Plus (headless)" },
    { id: "api-key", type: "api", label: "API key" },
  ])
})

const verifier: FirebaseSessionVerifier = {
  verifyIdToken: async (token) => ({ uid: token, auth_time: Date.now() / 1_000 }),
  createCustomToken: async (uid) => `custom:${uid}`,
  createSessionCookie: async (token) => token,
  verifySessionCookie: async (cookie) => ({ uid: cookie }),
}
