import {
  type AuthenticationConfiguration,
  type AttachmentID,
  type AttachmentRecord,
  type AttachmentPolicy,
  type ConversationID,
  type CloudOAuthAuthorization,
  type CloudOAuthAuthorizationRequest,
  type CloudOAuthStatus,
  type ConversationRecord,
  type ConversationSnapshot,
  type ChatSettings,
  type CreateTopicRequest,
  type RenameConversationRequest,
  type RunID,
  type RetryRunRequest,
  type RetryRunResponse,
  type RevertRequest,
  type RevertResponse,
  type RunRecord,
  type RunDiagnosticsResponse,
  type RequestPauseRunRequest,
  type TopicID,
  type TopicRecord,
  type UpdateChatSettingsRequest,
  type UpdateConversationRequest,
  type UpdateTopicRequest,
} from "@magi/chat/contracts"

import { createConnectionRecovery } from "./connection-recovery"
import { createConversationApi } from "@magi/client/conversation-api"
import { readEventStream, type ConversationStreamEvent } from "@magi/client/stream"
export {
  readEventStream,
  parseConversationStreamSnapshot,
  parseConversationEvent,
  parseRunProgressEvent,
  parseRunProgressSnapshot,
  parsePageReadActivitySnapshot,
  type ConversationStreamEvent,
} from "@magi/client/stream"
export { isTransientNetworkError } from "./connection-recovery"

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

export interface Account {
  readonly uid: string
  readonly email?: string
  readonly displayName?: string
}

export interface LocalSessionInstructions {
  readonly sessionPrompt: string | null
}

export interface ApiClientOptions {
  readonly origin?: string
  readonly getAccessToken?: () => Promise<string | undefined>
  readonly providerManagement?: boolean
  readonly onUnauthorized?: () => void
}

export interface AttachmentUploadOptions {
  readonly signal?: AbortSignal
  readonly onProgress?: (loaded: number, total: number) => void
  readonly onProcessing?: () => void
}

export const createApiClient = (options: ApiClientOptions = {}) => {
  const readResponseError = async (response: Response) => {
    const error = await responseError(response)
    if (
      error.status === 401 &&
      ["auth_session_invalid", "auth_invalid_credentials", "auth_required", "invalid_token"].includes(error.code)
    )
      options.onUnauthorized?.()
    return error
  }
  const recovery = createConnectionRecovery()
  const pendingReads = new Map<string, Promise<unknown>>()
  const origin = options.origin ? new URL(options.origin).origin : undefined
  const requestUrl = (path: string) => {
    const target = options.providerManagement ? path.replace(/^\/api\//, "/api/provider-management/") : path
    return origin ? new URL(target, `${origin}/`).href : target
  }
  const requestHeaders = (init: RequestInit) =>
    withRequestHeaders(
      init,
      origin,
      options.getAccessToken,
      options.providerManagement ? "magi_management_csrf" : "magi_csrf",
    )
  const readJson = async <Result>(path: string, init: RequestInit = {}): Promise<Result> => {
    const request = async () => {
      const response = await fetch(requestUrl(path), await requestHeaders(init))
      if (!response.ok) throw await readResponseError(response)
      if (response.status === 204) return undefined as Result
      return (await response.json()) as Result
    }
    return (!init.method || init.method === "GET") && !path.startsWith("/api/auth/")
      ? await recovery.read(request, init.signal ?? undefined)
      : await request()
  }
  const requestJson = <Result>(path: string, init: RequestInit = {}): Promise<Result> => {
    // Polling must join an outstanding recovery instead of accumulating retry loops.
    if (init.signal || init.headers || (init.method && init.method !== "GET") || path.startsWith("/api/auth/"))
      return readJson<Result>(path, init)
    const existing = pendingReads.get(path)
    if (existing) return existing as Promise<Result>
    const pending = readJson<Result>(path, init).finally(() => pendingReads.delete(path))
    pendingReads.set(path, pending)
    return pending
  }
  const requestEmpty = async (path: string, init: RequestInit) => {
    const response = await fetch(requestUrl(path), await requestHeaders(init))
    if (!response.ok) throw await readResponseError(response)
  }

  const uploadFile = async (
    path: string,
    file: File,
    upload: AttachmentUploadOptions = {},
  ): Promise<AttachmentRecord> => {
    const body = new FormData()
    body.append("file", file)
    const init = await requestHeaders({ method: "POST", body, signal: upload.signal })
    if (upload.signal?.aborted) throw new DOMException("Upload cancelled", "AbortError")
    const url = requestUrl(path)
    // XHR cannot omit same-origin cookies for bearer requests. Preserve the fetch authentication boundary there.
    if (
      typeof XMLHttpRequest === "undefined" ||
      (init.credentials === "omit" &&
        typeof window !== "undefined" &&
        new URL(url, window.location.href).origin === window.location.origin)
    ) {
      const response = await fetch(url, init)
      if (!response.ok) throw await readResponseError(response)
      return (await response.json()) as AttachmentRecord
    }
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const abort = () => xhr.abort()
      const settle = (value?: AttachmentRecord, error?: unknown) => {
        upload.signal?.removeEventListener("abort", abort)
        if (error) reject(error)
        else resolve(value!)
      }
      xhr.open("POST", url)
      xhr.withCredentials = false
      xhr.timeout = 70_000
      new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value))
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) upload.onProgress?.(event.loaded, event.total)
      }
      xhr.upload.onload = () => upload.onProcessing?.()
      xhr.onerror = () => settle(undefined, new TypeError("Attachment upload connection failed"))
      xhr.ontimeout = () => settle(undefined, new TypeError("Attachment upload timed out"))
      xhr.onabort = () => settle(undefined, new DOMException("Upload cancelled", "AbortError"))
      xhr.onload = () => {
        void (async () => {
          const expected = new URL(url, window.location.href)
          if (new URL(xhr.responseURL).origin !== expected.origin)
            throw new TypeError("Upload response came from another server")
          const response = new Response(xhr.responseText, {
            status: xhr.status,
            headers: { "content-type": xhr.getResponseHeader("content-type") ?? "" },
          })
          if (!response.ok) throw await readResponseError(response)
          return (await response.json()) as AttachmentRecord
        })().then(
          (value) => settle(value),
          (error: unknown) => settle(undefined, error),
        )
      }
      upload.signal?.addEventListener("abort", abort, { once: true })
      if (upload.signal?.aborted) {
        settle(undefined, new DOMException("Upload cancelled", "AbortError"))
        return
      }
      xhr.send(body)
    })
  }

  return {
    ...createConversationApi(requestJson),
    origin,
    subscribeConnectionRecovery: recovery.subscribe,
    retryConnection: recovery.retry,
    getAttachmentPolicy: (signal?: AbortSignal) => requestJson<AttachmentPolicy>("/api/attachments/policy", { signal }),
    getAuthenticationConfiguration: async (signal?: AbortSignal) =>
      parseAuthenticationConfiguration(await requestJson<unknown>("/api/auth/config", { signal })),
    getAccount: async () => (await requestJson<{ readonly account: Account | null }>("/api/auth/account")).account,
    exchangeFirebaseSession: async (idToken: string) =>
      (
        await requestJson<{ readonly account: Account }>("/api/auth/session", {
          method: "POST",
          body: JSON.stringify({ idToken }),
        })
      ).account,
    createCloudConnection: async (returnOrigin: string) =>
      parseCloudConnectionGrant(
        await requestJson<unknown>("/api/auth/connect", {
          method: "POST",
          body: JSON.stringify({ returnOrigin }),
        }),
      ),
    exchangeCloudConnection: async (grant: string) =>
      parseFirebaseConnection(
        await requestJson<unknown>("/api/auth/connect/exchange", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: grant,
        }),
      ),
    startCloudOAuth: (serverOrigin: string) =>
      requestJson<unknown>("/api/auth/cloud/oauth", {
        method: "POST",
        body: JSON.stringify({ serverOrigin }),
      }).then((value) => parseCloudOAuthAuthorization(value, serverOrigin)),
    getCloudOAuthStatus: (serverOrigin: string) =>
      requestJson<unknown>(`/api/auth/cloud/oauth/status?serverOrigin=${encodeURIComponent(serverOrigin)}`).then(
        parseCloudOAuthStatus,
      ),
    getCloudOAuthAccessToken: (serverOrigin: string) =>
      requestJson<unknown>("/api/auth/cloud/oauth/token", {
        method: "POST",
        body: JSON.stringify({ serverOrigin }),
      }).then(parseToken),
    cancelCloudOAuth: (id: string) =>
      requestJson<{ readonly cancelled: boolean }>("/api/auth/cloud/oauth/cancel", {
        method: "POST",
        body: JSON.stringify({ id }),
      }),
    removeCloudOAuth: (serverOrigin: string) =>
      requestEmpty(`/api/auth/cloud/oauth?serverOrigin=${encodeURIComponent(serverOrigin)}`, { method: "DELETE" }),
    selectDesktopWebfetchCloud: (serverOrigin: string | null, signal?: AbortSignal) =>
      requestEmpty("/api/local/desktop/webfetch", { method: "PUT", body: JSON.stringify({ serverOrigin }), signal }),
    authorizeCloudOAuth: (request: CloudOAuthAuthorizationRequest) =>
      requestJson<unknown>("/oauth/authorize", {
        method: "POST",
        body: JSON.stringify(request),
      }).then(parseCloudOAuthRedirect),
    logout: () => requestEmpty("/api/auth/session", { method: "DELETE" }),
    restoreConversation: (file: File) =>
      requestJson<ConversationSnapshot>("/api/conversations/restore", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: file,
      }),
    exportConversation: async (id: ConversationID, format: "archive" | "json" | "markdown") => {
      const response = await fetch(
        requestUrl(`/api/conversations/${id}/export?format=${format}`),
        await requestHeaders({}),
      )
      if (!response.ok) throw await readResponseError(response)
      return response.blob()
    },
    exportTopic: async (id: TopicID) => {
      const response = await fetch(requestUrl(`/api/topics/${encodeURIComponent(id)}/export`), await requestHeaders({}))
      if (!response.ok) throw await readResponseError(response)
      return response.blob()
    },
    restoreTopic: (file: File) =>
      requestJson<{ readonly topic: TopicRecord; readonly conversations: ReadonlyArray<ConversationSnapshot> }>(
        "/api/topics/restore",
        {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: file,
        },
      ),
    renameConversation: (id: ConversationID, input: RenameConversationRequest) =>
      requestJson<ConversationRecord>(`/api/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    updateConversation: (id: ConversationID, input: UpdateConversationRequest) =>
      requestJson<ConversationRecord>(`/api/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    listTopics: async () => (await requestJson<{ readonly topics: ReadonlyArray<TopicRecord> }>("/api/topics")).topics,
    createTopic: (input: CreateTopicRequest) =>
      requestJson<TopicRecord>("/api/topics", { method: "POST", body: JSON.stringify(input) }),
    updateTopic: (id: TopicID, input: UpdateTopicRequest) =>
      requestJson<TopicRecord>(`/api/topics/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    deleteTopic: (id: TopicID) => requestEmpty(`/api/topics/${encodeURIComponent(id)}`, { method: "DELETE" }),
    updateChatSettings: (input: UpdateChatSettingsRequest) =>
      requestJson<ChatSettings>("/api/chat/settings", { method: "PATCH", body: JSON.stringify(input) }),
    getLocalSessionInstructions: (id: ConversationID) =>
      requestJson<LocalSessionInstructions>(`/api/local/conversations/${encodeURIComponent(id)}/instructions`),
    updateLocalSessionInstructions: (id: ConversationID, sessionPrompt: string | null) =>
      requestJson<LocalSessionInstructions>(`/api/local/conversations/${encodeURIComponent(id)}/instructions`, {
        method: "PATCH",
        body: JSON.stringify({ sessionPrompt }),
      }),
    deleteConversation: (id: ConversationID) =>
      requestEmpty(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    getRunDiagnostics: (conversationId: ConversationID, runId: RunID, signal?: AbortSignal) =>
      requestJson<RunDiagnosticsResponse>(
        `/api/conversations/${encodeURIComponent(conversationId)}/runs/${encodeURIComponent(runId)}/diagnostics`,
        { signal },
      ),
    uploadAttachment: (conversationId: ConversationID, file: File, upload?: AttachmentUploadOptions) =>
      uploadFile(`/api/conversations/${conversationId}/attachments`, file, upload),
    uploadDraftAttachment: (file: File, upload?: AttachmentUploadOptions) =>
      uploadFile("/api/attachments", file, upload),
    getAttachment: async (id: AttachmentID, signal?: AbortSignal) => {
      const response = await fetch(
        requestUrl(`/api/attachments/${encodeURIComponent(id)}`),
        await requestHeaders({ signal }),
      )
      if (!response.ok) throw await readResponseError(response)
      return response.blob()
    },
    getAttachmentMetadata: (id: AttachmentID, signal?: AbortSignal) =>
      requestJson<AttachmentRecord>(`/api/attachments/${encodeURIComponent(id)}/metadata`, { signal }),
    deleteAttachment: (id: AttachmentID) =>
      requestEmpty(`/api/attachments/${encodeURIComponent(id)}`, { method: "DELETE" }),
    pauseRun: (input: RequestPauseRunRequest) =>
      requestJson<{ readonly run: RunRecord }>(`/api/runs/${input.runId}/pause`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    retryRun: (input: RetryRunRequest) =>
      requestJson<RetryRunResponse>(`/api/runs/${input.sourceRunId}/retry`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    undo: (input: RevertRequest) => revert(requestJson, "undo", input),
    redo: (input: RevertRequest) => revert(requestJson, "redo", input),
    revert: (input: RevertRequest) => revert(requestJson, "revert", input),
    streamConversation: async (
      conversationId: ConversationID,
      afterCursor: number | undefined,
      signal: AbortSignal,
      onOpen: () => void,
      onEvent: (event: ConversationStreamEvent) => void,
      target?: string,
    ) => {
      const query = `?history=recent${afterCursor === undefined ? "" : `&cursor=${afterCursor}`}${target ? `&target=${encodeURIComponent(target)}` : ""}`
      const response = await fetch(
        requestUrl(`/api/conversations/${conversationId}/events${query}`),
        await requestHeaders({ signal, headers: { accept: "text/event-stream" } }),
      )
      if (!response.ok) throw await readResponseError(response)
      if (!response.body) throw new TypeError("Conversation stream response has no body")
      onOpen()
      await readEventStream(response.body, onEvent, signal)
    },
  }
}

export type ApiClient = ReturnType<typeof createApiClient>

export const api = createApiClient()

const revert = (
  requestJson: <Result>(path: string, init?: RequestInit) => Promise<Result>,
  operation: "undo" | "redo" | "revert",
  input: RevertRequest,
) =>
  requestJson<RevertResponse>(`/api/conversations/${input.conversationId}/branches/${input.branchId}/${operation}`, {
    method: "POST",
    body: JSON.stringify(input),
  })

const parseCloudConnectionGrant = (value: unknown) => {
  if (!isRecord(value) || typeof value.grant !== "string" || !value.grant)
    throw new TypeError("Invalid cloud connection response")
  return value.grant
}

const parseFirebaseConnection = (value: unknown) => {
  if (!isRecord(value) || typeof value.token !== "string" || !value.token)
    throw new TypeError("Invalid Firebase connection response")
  return value.token
}

const parseToken = (value: unknown) => {
  if (!isRecord(value) || typeof value.token !== "string" || !value.token)
    throw new TypeError("Invalid cloud OAuth token response")
  return value.token
}

const parseCloudOAuthAuthorization = (authorization: unknown, expectedOrigin: string): CloudOAuthAuthorization => {
  if (
    !isRecord(authorization) ||
    typeof authorization.id !== "string" ||
    !authorization.id ||
    typeof authorization.serverOrigin !== "string" ||
    typeof authorization.url !== "string"
  )
    throw new TypeError("Invalid cloud OAuth authorization response")
  const url = new URL(authorization.url)
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    authorization.serverOrigin !== new URL(expectedOrigin).origin ||
    url.origin !== authorization.serverOrigin
  )
    throw new TypeError("Invalid cloud OAuth authorization response")
  return authorization as unknown as CloudOAuthAuthorization
}

const parseCloudOAuthStatus = (value: unknown): CloudOAuthStatus => {
  if (!isRecord(value) || typeof value.status !== "string") throw new TypeError("Invalid cloud OAuth status")
  if (value.status === "disconnected" || value.status === "cancelled") return value as unknown as CloudOAuthStatus
  if (value.status === "pending" && typeof value.id === "string" && value.id)
    return value as unknown as CloudOAuthStatus
  if (
    value.status === "connected" &&
    typeof value.expiresAt === "number" &&
    Number.isFinite(value.expiresAt) &&
    (value.accountLabel === undefined || typeof value.accountLabel === "string")
  )
    return value as unknown as CloudOAuthStatus
  if (value.status === "error" && typeof value.error === "string") return value as unknown as CloudOAuthStatus
  throw new TypeError("Invalid cloud OAuth status")
}

const parseCloudOAuthRedirect = (value: unknown) => {
  if (!isRecord(value) || typeof value.redirect !== "string")
    throw new TypeError("Invalid cloud OAuth authorization response")
  return value.redirect
}

const withRequestHeaders = async (
  init: RequestInit,
  origin: string | undefined,
  getAccessToken: ApiClientOptions["getAccessToken"],
  csrfCookieName = "magi_csrf",
): Promise<RequestInit> => {
  const headers = new Headers(init.headers)
  if (
    init.body !== undefined &&
    !(typeof FormData !== "undefined" && init.body instanceof FormData) &&
    !headers.has("content-type")
  )
    headers.set("content-type", "application/json")
  const token = await getAccessToken?.()
  if (token) headers.set("authorization", `Bearer ${token}`)
  const sameOrigin = !origin || typeof window === "undefined" || origin === window.location.origin
  if (!token && sameOrigin && init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const csrf = readCookie(csrfCookieName)
    if (csrf) headers.set("x-csrf-token", csrf)
  }
  return { ...init, credentials: sameOrigin && !token ? "same-origin" : "omit", headers }
}

const readCookie = (name: string) => {
  if (typeof document === "undefined") return undefined
  const value = document.cookie
    .split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`))
    ?.slice(name.length + 1)
  if (!value) return undefined
  try {
    return decodeURIComponent(value)
  } catch {
    return undefined
  }
}

const responseError = async (response: Response) => {
  let code = "request_failed"
  let message = `Request failed with status ${response.status}`
  try {
    const body: unknown = await response.json()
    if (isRecord(body) && isRecord(body.error)) {
      if (typeof body.error.code === "string") code = body.error.code
      if (typeof body.error.message === "string") message = body.error.message
    } else if (isRecord(body) && body.error === "invalid_token") {
      code = "invalid_token"
      message = "Authentication is required"
    }
  } catch {
    // Keep the status-based error when the response is not JSON.
  }
  return new ApiError(response.status, code, message)
}

const parseAuthenticationConfiguration = (value: unknown): AuthenticationConfiguration => {
  if (!isRecord(value) || (value.mode !== "local" && value.mode !== "cloud"))
    throw new TypeError("Server did not return a valid Magi authentication configuration")
  const server = value.server
  if (
    value.magi !== undefined &&
    (!isRecord(value.magi) ||
      typeof value.magi.protocol !== "string" ||
      value.magi.protocol.length > 80 ||
      (value.magi.revisionFormat !== undefined &&
        (typeof value.magi.revisionFormat !== "string" || value.magi.revisionFormat.length > 80)))
  )
    throw new TypeError("Server did not return valid MAGI capabilities")
  if (
    !isRecord(server) ||
    typeof server.name !== "string" ||
    !server.name.trim() ||
    typeof server.origin !== "string" ||
    server.mode !== value.mode
  )
    throw new TypeError("Server did not return a valid Magi identity")
  if (value.mode === "local") return value as unknown as AuthenticationConfiguration
  const firebase = value.firebase
  const oauth = value.oauth
  if (
    !isRecord(firebase) ||
    ![firebase.apiKey, firebase.authDomain, firebase.projectId, firebase.appId].every(
      (item) => typeof item === "string" && item.length > 0,
    ) ||
    !isRecord(oauth) ||
    oauth.clientId !== "magi" ||
    ![oauth.authorizationEndpoint, oauth.tokenEndpoint, oauth.revocationEndpoint].every(
      (item) => typeof item === "string" && isHttpUrlForOrigin(item, server.origin),
    )
  )
    throw new TypeError("Server did not return a valid Firebase configuration")
  return value as unknown as AuthenticationConfiguration
}

const isHttpUrlForOrigin = (value: string, origin: unknown) => {
  if (typeof origin !== "string") return false
  try {
    const url = new URL(value)
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.origin === origin
  } catch {
    return false
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
