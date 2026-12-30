import { afterEach, describe, expect, test, vi } from "vitest"
import { createEntityId, type ConversationEventRecord } from "@magi/chat/contracts"
import { ApiError, api, createApiClient, isTransientNetworkError, parseConversationEvent, readEventStream } from "./api"

describe("network error classification", () => {
  test("recognizes browser transport failures without hiding API errors", () => {
    expect(isTransientNetworkError(new TypeError("Failed to fetch"))).toBe(true)
    expect(isTransientNetworkError(new DOMException("Load failed", "NetworkError"))).toBe(true)
    expect(isTransientNetworkError(new DOMException("Aborted", "AbortError"))).toBe(true)
    expect(isTransientNetworkError(new ApiError(503, "unavailable", "Try again"))).toBe(false)
    expect(isTransientNetworkError(new Error("Invalid conversation event"))).toBe(false)
  })
})

describe("browser API authentication", () => {
  afterEach(() => vi.unstubAllGlobals())
  test("session rejection notifies the owning client without replaying the request", async () => {
    const onUnauthorized = vi.fn()
    const fetch = vi.fn(async () =>
      Response.json(
        { error: { code: "auth_session_invalid", message: "Authentication is required" } },
        { status: 401 },
      ),
    )
    vi.stubGlobal("fetch", fetch)
    const client = createApiClient({ onUnauthorized })
    await expect(client.listConversations()).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
    fetch.mockImplementation(async () =>
      Response.json({ error: "invalid_token", error_description: "Authentication is required" }, { status: 401 }),
    )
    await expect(client.listConversations()).rejects.toMatchObject({ code: "invalid_token" })
    expect(onUnauthorized).toHaveBeenCalledTimes(2)
    fetch.mockImplementation(async () =>
      Response.json(
        { error: { code: "provider_authentication_failed", message: "Provider rejected credentials" } },
        { status: 401 },
      ),
    )
    await expect(client.listConversations()).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).toHaveBeenCalledTimes(2)
  })
  test("provider management uses its isolated cookie/CSRF namespace without native bearer tokens", async () => {
    const requests: Array<{ path: string; init: RequestInit }> = []
    vi.stubGlobal("window", { location: { origin: "https://selected.example" } })
    vi.stubGlobal("document", { cookie: "magi_csrf=ordinary; magi_management_csrf=management" })
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      requests.push({ path, init })
      return new Response(null, { status: 204 })
    })
    const client = createApiClient({ origin: "https://selected.example", providerManagement: true })
    await client.setProviderKey("opencode-go", { type: "api", key: "fixture" })
    expect(requests[0]?.path).toBe("https://selected.example/api/provider-management/auth/opencode-go")
    expect(requests[0]?.init.credentials).toBe("same-origin")
    expect(new Headers(requests[0]?.init.headers).get("x-csrf-token")).toBe("management")
    expect(new Headers(requests[0]?.init.headers).has("authorization")).toBe(false)
  })

  test("adds the double-submit CSRF token to unsafe requests only", async () => {
    const requests: Array<{ readonly path: string; readonly init: RequestInit }> = []
    vi.stubGlobal("document", { cookie: "other=value; magi_csrf=csrf%20token" })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit = {}) => {
        requests.push({ path, init })
        return path === "/api/conversations"
          ? Response.json({ conversations: [] })
          : new Response(null, { status: 204 })
      }),
    )

    await api.listConversations()
    await api.setResearchKey("secret")
    expect(new Headers(requests[0]!.init.headers).has("x-csrf-token")).toBe(false)
    expect(new Headers(requests[1]!.init.headers).get("x-csrf-token")).toBe("csrf token")
    expect(requests[1]!.init.credentials).toBe("same-origin")
  })

  test("sends pause and resume controls with their concurrency guards", async () => {
    const requests: Array<{ readonly url: string; readonly init: RequestInit }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        requests.push({ url, init })
        return Response.json({ run: { id: "run" }, outcome: "applied" })
      }),
    )
    await api.pauseRun({ runId: "run" as never, expectedExecutionGeneration: 4 })
    await api.resumeRun({ runId: "run" as never, idempotencyKey: "key", expectedCheckpointRevision: 7 })
    expect(requests.map(({ url }) => url)).toEqual(["/api/runs/run/pause", "/api/runs/run/resume"])
    expect(JSON.parse(requests[0]!.init.body as string)).toEqual({ runId: "run", expectedExecutionGeneration: 4 })
    expect(JSON.parse(requests[1]!.init.body as string)).toEqual({
      runId: "run",
      idempotencyKey: "key",
      expectedCheckpointRevision: 7,
    })
  })

  test("binds every request to one server origin and supplies refreshed bearer credentials", async () => {
    const requests: Array<{ readonly url: string; readonly init: RequestInit }> = []
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:4121" } })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        requests.push({ url, init })
        return Response.json({ conversations: [] })
      }),
    )
    let tokens = 0
    const remote = createApiClient({
      origin: "https://cloud.example",
      getAccessToken: async () => `token-${++tokens}`,
    })

    await remote.listConversations()
    await remote.listConversations()

    expect(requests.map(({ url }) => url)).toEqual([
      "https://cloud.example/api/conversations",
      "https://cloud.example/api/conversations",
    ])
    expect(requests.map(({ init }) => new Headers(init.headers).get("authorization"))).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ])
    expect(requests.every(({ init }) => init.credentials === "omit")).toBe(true)
  })

  test("requests an origin-bound cloud connection grant with bearer authentication", async () => {
    let request: { readonly url: string; readonly init: RequestInit } | undefined
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:4121" } })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        request = { url, init }
        return Response.json({ grant: "one-time-connection-grant" })
      }),
    )
    const cloud = createApiClient({
      origin: "https://cloud.example",
      getAccessToken: async () => "firebase-id-token",
    })

    await expect(cloud.createCloudConnection("http://127.0.0.1:4121")).resolves.toBe("one-time-connection-grant")
    expect(request?.url).toBe("https://cloud.example/api/auth/connect")
    expect(new Headers(request?.init.headers).get("authorization")).toBe("Bearer firebase-id-token")
    expect(request?.init.credentials).toBe("omit")
    expect(request?.init.body).toBe(JSON.stringify({ returnOrigin: "http://127.0.0.1:4121" }))
  })

  test("exchanges a cloud connection grant without ambient credentials", async () => {
    let request: { readonly url: string; readonly init: RequestInit } | undefined
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:4121" } })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        request = { url, init }
        return Response.json({ token: "firebase-custom-token" })
      }),
    )
    const cloud = createApiClient({ origin: "https://cloud.example" })

    await expect(cloud.exchangeCloudConnection("one-time-connection-grant")).resolves.toBe("firebase-custom-token")
    expect(request?.url).toBe("https://cloud.example/api/auth/connect/exchange")
    expect(new Headers(request?.init.headers).get("authorization")).toBeNull()
    expect(new Headers(request?.init.headers).get("content-type")).toBe("text/plain")
    expect(request?.init.credentials).toBe("omit")
    expect(request?.init.body).toBe("one-time-connection-grant")
  })

  test("uses the local broker for cloud OAuth without putting credentials in request URLs", async () => {
    const requests: Array<{ readonly url: string; readonly init: RequestInit }> = []
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:4121" } })
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        requests.push({ url, init })
        if (url.endsWith("/api/auth/cloud/oauth")) {
          if (init.method === "DELETE") return new Response(null, { status: 204 })
          return Response.json({
            id: "attempt-1",
            serverOrigin: "https://cloud.example",
            url: "https://cloud.example/oauth/authorize?state=state",
          })
        }
        if (url.includes("/status")) return Response.json({ status: "pending", id: "attempt-1" })
        if (url.endsWith("/token")) return Response.json({ token: "short-lived-access-token" })
        return Response.json({ cancelled: true })
      }),
    )
    const local = createApiClient({ origin: "http://127.0.0.1:4121" })

    await expect(local.startCloudOAuth("https://cloud.example")).resolves.toMatchObject({ id: "attempt-1" })
    await expect(local.getCloudOAuthStatus("https://cloud.example")).resolves.toEqual({
      status: "pending",
      id: "attempt-1",
    })
    await expect(local.getCloudOAuthAccessToken("https://cloud.example")).resolves.toBe("short-lived-access-token")
    await expect(local.cancelCloudOAuth("attempt-1")).resolves.toEqual({ cancelled: true })
    await local.removeCloudOAuth("https://cloud.example")

    expect(requests.map(({ url }) => url)).toEqual([
      "http://127.0.0.1:4121/api/auth/cloud/oauth",
      "http://127.0.0.1:4121/api/auth/cloud/oauth/status?serverOrigin=https%3A%2F%2Fcloud.example",
      "http://127.0.0.1:4121/api/auth/cloud/oauth/token",
      "http://127.0.0.1:4121/api/auth/cloud/oauth/cancel",
      "http://127.0.0.1:4121/api/auth/cloud/oauth?serverOrigin=https%3A%2F%2Fcloud.example",
    ])
    expect(requests.some(({ url }) => url.includes("short-lived-access-token"))).toBe(false)
  })

  test("validates cloud OAuth endpoints against the advertised server origin", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          mode: "cloud",
          server: { name: "Cloud", origin: "https://cloud.example", mode: "cloud" },
          oauth: {
            clientId: "magi",
            authorizationEndpoint: "https://login.evil.example/oauth/authorize",
            tokenEndpoint: "https://cloud.example/oauth/token",
            revocationEndpoint: "https://cloud.example/oauth/revoke",
          },
          firebase: { apiKey: "key", authDomain: "cloud.example", projectId: "project", appId: "app" },
        }),
      ),
    )

    await expect(createApiClient({ origin: "https://cloud.example" }).getAuthenticationConfiguration()).rejects.toThrow(
      "valid Firebase configuration",
    )
  })

  test("parses chunked SSE frames with durable cursor IDs", async () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('id: 4\nevent: change\ndata: {"part":'))
        controller.enqueue(encoder.encode("1}\n\nevent: heartbeat\ndata: {}\n\n"))
        controller.close()
      },
    })
    const events: Array<{ readonly event: string; readonly data: string; readonly id?: number }> = []

    await readEventStream(stream, (event) => events.push(event))

    expect(events).toEqual([
      { event: "change", data: '{"part":1}', id: 4 },
      { event: "heartbeat", data: "{}" },
    ])
  })

  test.each(["run-pause-requested", "run-paused", "run-resumed"] as const)(
    "parses %s changes after assistant progress on the same event stream",
    async (type) => {
      const conversationId = createEntityId<ConversationEventRecord["conversationId"]>()
      const runId = createEntityId()
      const change: ConversationEventRecord = {
        id: createEntityId(),
        cursor: 4,
        conversationId,
        type,
        data: { runId, checkpointRevision: 1, reason: "provider_inactivity_timeout" },
        createdAt: "2026-01-01T00:00:00.000Z",
      }
      const progress = {
        conversationId,
        runId,
        sequence: 1,
        type: "text-delta",
        partId: "text-1",
        text: "Assistant response",
      }
      const body = new Response(
        `event: progress\ndata: ${JSON.stringify(progress)}\n\nid: ${change.cursor}\nevent: change\ndata: ${JSON.stringify(change)}\n\n`,
      ).body!
      const parsed: ConversationEventRecord[] = []
      await readEventStream(body, (event) => {
        if (event.event === "change") parsed.push(parseConversationEvent(event.data))
      })
      expect(parsed).toEqual([change])
    },
  )

  test("parses research child admission and later settlement on the same event stream", async () => {
    const conversationId = createEntityId<ConversationEventRecord["conversationId"]>()
    const parentRunId = createEntityId()
    const childRunId = createEntityId()
    const changes: ConversationEventRecord[] = [
      {
        id: createEntityId(),
        cursor: 1,
        conversationId,
        type: "research-child-admitted",
        data: { branchId: createEntityId(), runId: childRunId, parentRunId, parentToolCallId: "task-1" },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: createEntityId(),
        cursor: 2,
        conversationId,
        type: "tool-result-settled",
        data: { runId: parentRunId, toolCallId: "task-1", messageId: createEntityId() },
        createdAt: "2026-01-01T00:00:01.000Z",
      },
    ]
    const body = new Response(
      changes.map((change) => `id: ${change.cursor}\nevent: change\ndata: ${JSON.stringify(change)}\n\n`).join(""),
    ).body!
    const parsed: ConversationEventRecord[] = []
    await readEventStream(body, (event) => parsed.push(parseConversationEvent(event.data)))
    expect(parsed).toEqual(changes)
    expect(() => parseConversationEvent(JSON.stringify({ ...changes[0], type: "unknown-event" }))).toThrow(
      "Invalid conversation event",
    )
  })
})
