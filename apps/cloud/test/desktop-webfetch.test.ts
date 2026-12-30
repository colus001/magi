import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { DesktopWebfetchBroker, createApp } from "@magi/api"
import { SqliteConversationStore } from "@magi/storage"
import { CloudRuntimeManager, createCloudApp } from "../src/cloud-app"
import { createCloudOAuth } from "../src/cloud-oauth"
import { createCloudSessionAuth } from "../src/cloud-session"

test("Desktop delivery routes authenticate at Cloud ingress and isolate jobs by OAuth owner", async () => {
  const oauth = createCloudOAuth()
  const tokens = async (uid: string) => {
    const verifier = "v".repeat(43)
    const redirectUri = "http://127.0.0.1:4121/api/auth/cloud/oauth/callback"
    const code = await oauth.createAuthorizationCode({
      clientId: "magi",
      redirectUri,
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
      account: { uid },
    })
    return oauth.exchangeCode({ clientId: "magi", code: code.code, redirectUri, codeVerifier: verifier })
  }
  const a = await tokens("owner-a")
  const b = await tokens("owner-b")
  const brokers = new Map<string, DesktopWebfetchBroker>()
  const runtimes = new CloudRuntimeManager({
    create: async (ownerId) => {
      const store = new SqliteConversationStore(":memory:")
      const broker = new DesktopWebfetchBroker({ pollMs: 10, claimMs: 1000, executionMs: 1000 })
      brokers.set(ownerId, broker)
      const app = createApp(store, {
        principal: ownerId,
        allowedHosts: ["localhost"],
        allowedOrigins: [],
        desktopWebfetch: broker,
      })
      return {
        fetch: (request) => app.fetch(request),
        isBusy: () => broker.connected(),
        close: async () => {
          broker.close()
          await store.shutdown()
        },
      }
    },
  })
  const app = createCloudApp({
    oauth,
    runtimes,
    allowedHosts: ["localhost"],
    allowedOrigins: [],
    auth: createCloudSessionAuth({
      verifier: {
        verifyIdToken: async () => {
          throw new Error("Invalid fixture token")
        },
        verifySessionCookie: async (cookie) => ({ uid: cookie }),
        createCustomToken: async (uid) => uid,
        createSessionCookie: async (token) => token,
      },
    }),
    firebase: { apiKey: "fixture", authDomain: "localhost", projectId: "fixture", appId: "fixture" },
    server: { name: "Fixture Cloud", origin: "http://localhost" },
  })
  const request = (token: string, path: string, body: unknown = {}) =>
    app.request(`/api/desktop/webfetch${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  try {
    expect((await app.request("/api/desktop/webfetch/connect", { method: "POST" })).status).toBe(401)
    expect(
      (await app.request("/api/desktop/webfetch/connect", { method: "POST", headers: { cookie: "__session=owner-a" } }))
        .status,
    ).toBe(403)
    const { workerId } = (await (await request(a.accessToken, "/connect", { browser: true })).json()) as {
      workerId: string
    }
    const input = { url: "https://public.example/page" }
    const pending = brokers.get("owner-a")!.read(input, new AbortController().signal)
    expect((await request(b.accessToken, "/poll", { workerId })).status).toBe(400)
    const { jobs } = (await (await request(a.accessToken, "/poll", { workerId })).json()) as { jobs: { id: string }[] }
    const result = {
      url: input.url,
      finalUrl: input.url,
      contentType: "text/plain",
      format: "markdown",
      content: "Evidence",
      start: 0,
      end: 8,
      totalCharacters: 8,
      hasMore: false,
      sourceTruncated: false,
    }
    expect(await (await request(b.accessToken, "/result", { workerId, jobId: jobs[0].id, result })).json()).toEqual({
      accepted: false,
    })
    expect(await (await request(a.accessToken, "/result", { workerId, jobId: jobs[0].id, result })).json()).toEqual({
      accepted: true,
    })
    await expect(pending).resolves.toMatchObject({ content: "Evidence", execution: "desktop" })
    const opening = brokers
      .get("owner-a")!
      .execute({ name: "browser_open", input, scope: "conversation:branch" }, new AbortController().signal)
    const browserJobs = (await (await request(a.accessToken, "/poll", { workerId })).json()) as {
      jobs: { id: string }[]
    }
    const browserResult = { pageId: browserJobs.jobs[0].id, text: "Browser evidence" }
    expect(
      await (
        await request(b.accessToken, "/result", { workerId, jobId: browserJobs.jobs[0].id, result: browserResult })
      ).json(),
    ).toEqual({ accepted: false })
    expect(
      await (
        await request(a.accessToken, "/result", { workerId, jobId: browserJobs.jobs[0].id, result: browserResult })
      ).json(),
    ).toEqual({ accepted: true })
    await expect(opening).resolves.toMatchObject(browserResult)
    await oauth.revoke({ token: a.refreshToken })
    expect((await request(a.accessToken, "/poll", { workerId })).status).toBe(401)
  } finally {
    await runtimes.shutdown()
  }
})
