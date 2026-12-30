import { MagiReviewConflictError, QuestionResponseError, type ConversationRunner, type WorkCapacity } from "@magi/chat"
import {
  assertAdmitPromptRequest,
  assertApiProviderCredential,
  assertCreateConversationRequest,
  assertCreateTopicRequest,
  assertRenameConversationRequest,
  assertUpdateChatSettingsRequest,
  assertUpdateConversationRequest,
  assertUpdateTopicRequest,
  assertRetryRunRequest,
  assertRequestPauseRunRequest,
  assertResumeRunRequest,
  assertRevertRequest,
  assertStartOpenAIAuthorizationRequest,
  isEntityId,
  isValidSystemPrompt,
  isCredentialProviderId,
  supportedModelVariants,
  magiPersonas,
  magiApprovalProtocol,
  magiSourceUrl,
  modelSupportsAttachment,
  defaultAttachmentPolicy,
  type AttachmentPolicy,
  type ConversationID,
  type CloudOAuthAuthorization,
  type CloudOAuthStatus,
  type ModelSelection,
  type ModelVariant,
  type OpenAIAuthMethod,
  type RunID,
  type RunDiagnosticsResponse,
  type RunRecord,
  type ResumeRunRequest,
  type TopicID,
} from "@magi/chat/contracts"
import {
  ActiveRunError,
  BranchNotFoundError,
  ConversationNotFoundError,
  EntityIdConflictError,
  IdempotencyConflictError,
  MessageNotFoundError,
  RunNotFoundError,
  RunStateError,
  StorageQuotaError,
  TopicNotEmptyError,
  TopicNotFoundError,
  AttachmentError,
  ArchiveError,
  type ConversationStore,
} from "@magi/storage"
import { Hono, type Context } from "hono"
import { cors } from "hono/cors"
import type { ConversationStreamHub } from "./conversation-stream"
import { ProviderAuthWriteError, type ProviderAuthStore } from "./provider-auth"
import type { ProviderCatalog } from "./provider-catalog"
import { OpenAIModelCatalogError } from "./openai-model-catalog"
import { OpenAIOAuthError, type OpenAIOAuthService } from "./openai-oauth"
import type { ResearchAuthStore } from "./research"
import { AttachmentUploadError, readAttachmentUpload } from "./attachment-upload"
import { readArchiveUpload } from "./archive-upload"
import { logRequestFailure } from "./error-diagnostics"
import type { RunDiagnosticsStore } from "./run-diagnostics"
import type { McpService } from "./mcp"
import type { OpenFolioOAuth } from "./openfolio"
import { bodyLimit } from "hono/body-limit"
import { createDesktopWebfetchRoutes, readDesktopWebfetchJson, type DesktopWebfetchBroker } from "./desktop-webfetch"

export interface AppOptions {
  readonly mcp?: McpService
  readonly openFolio?: OpenFolioOAuth
  readonly localSessionPrompt?: {
    readonly get: (id: ConversationID) => string | null
    readonly update: (id: ConversationID, value: string | null) => string | null
  }
  readonly allowedHosts?: ReadonlyArray<string>
  readonly allowedOrigins?: ReadonlyArray<string>
  readonly providerAuth?: ProviderAuthStore
  readonly providerCatalog?: Pick<ProviderCatalog, "get">
  readonly openaiOAuth?: Pick<OpenAIOAuthService, "authorize" | "cancel" | "methods" | "status">
  readonly openaiMethods?: ReadonlyArray<OpenAIAuthMethod>
  readonly cloudOAuth?: {
    readonly authorize: (serverOrigin: string) => Promise<CloudOAuthAuthorization>
    readonly status: (serverOrigin: string) => CloudOAuthStatus
    readonly accessToken: (serverOrigin: string) => Promise<string>
    readonly remove: (serverOrigin: string) => Promise<void>
    readonly cancel: (id: string) => boolean
    readonly handleCallback: (request: Request) => Promise<Response>
  }
  readonly researchAuth?: Omit<ResearchAuthStore, "key">
  readonly desktopWebfetch?: DesktopWebfetchBroker
  readonly desktopWebfetchClient?: { readonly selectCloud: (origin: string | null) => void }
  readonly runner?: Pick<ConversationRunner, "cancel" | "schedule">
  readonly scheduleRun?: (conversationId: ConversationID, runId: RunID) => void
  readonly scheduleTitle?: (conversationId: ConversationID) => void
  readonly pauseRun?: (runId: RunID, expectedExecutionGeneration: number) => Promise<RunRecord>
  readonly cancelRun?: (runId: RunID) => boolean
  readonly streams?: Pick<ConversationStreamHub, "response">
  readonly attachments?: Pick<
    ConversationStore,
    "uploadAttachment" | "getAttachment" | "getAttachmentMaterial" | "deleteAttachment"
  >
  readonly attachmentPolicy?: AttachmentPolicy
  readonly staticHandler?: (request: Request) => Promise<Response | null>
  readonly isClosing?: () => boolean
  readonly principal?: string
  readonly serverName?: string
  readonly serverOrigin?: string
  readonly storageCapacity?: WorkCapacity
  readonly runDiagnostics?: Pick<RunDiagnosticsStore, "get">
}

const defaultAllowedHosts = ["127.0.0.1", "localhost", "[::1]"]
const defaultAllowedOrigins = [
  "http://127.0.0.1:3436",
  "http://localhost:3436",
  "http://127.0.0.1:3437",
  "http://localhost:3437",
]

export const createApp = (store: ConversationStore, options: AppOptions = {}) => {
  const app = new Hono()
  let activeUploads = 0
  let archiveActive = false
  const principal = options.principal ?? "local"
  const attachmentPolicy = options.attachmentPolicy ?? defaultAttachmentPolicy
  const scheduleRun =
    options.scheduleRun ?? ((conversationId, runId) => options.runner?.schedule(conversationId, runId))
  const allowedHosts = new Set(options.allowedHosts ?? defaultAllowedHosts)
  const allowedOrigins = new Set(options.allowedOrigins ?? defaultAllowedOrigins)
  const supportsRequestedVariant = async (model: ModelSelection, variant: ModelVariant | undefined) => {
    if (!variant) return true
    const catalog = await options.providerCatalog?.get()
    const catalogModel = catalog?.providers
      .find(({ id }) => id === model.provider)
      ?.models.find(({ id }) => id === model.model)
    return supportedModelVariants(model, catalogModel).includes(variant)
  }

  app.use("/api/*", async (context, next) => {
    if (options.isClosing?.())
      return context.json({ error: { code: "server_closing", message: "Magi is shutting down" } }, 503)
    const requestUrl = new URL(context.req.url)
    if (!allowedHosts.has(requestUrl.hostname)) return forbidden(context)

    const origin = context.req.header("origin")
    if (origin && origin !== requestUrl.origin && !allowedOrigins.has(origin)) return forbidden(context)
    await next()
  })
  app.use(
    "/api/*",
    cors({
      origin: (origin, context) =>
        origin === new URL(context.req.url).origin || allowedOrigins.has(origin) ? origin : undefined,
      allowHeaders: ["Content-Type", "Last-Event-ID", "X-CSRF-Token"],
      allowMethods: ["DELETE", "GET", "PATCH", "POST", "PUT", "OPTIONS"],
      maxAge: 600,
    }),
  )

  if (options.openFolio)
    app.get("/api/mcp/openfolio/callback", (context) => options.openFolio!.callback(context.req.raw))
  if (options.mcp) {
    const mcp = options.mcp
    app.get("/api/mcp", (context) => {
      context.header("cache-control", "no-store")
      return context.json(mcp.list())
    })
    app.post("/api/mcp", bodyLimit({ maxSize: 16384 }), async (context) => {
      context.header("cache-control", "no-store")
      try {
        if (!context.req.header("content-type")?.startsWith("application/json")) throw new Error("Invalid request")
        return context.json(await mcp.manage(await context.req.json(), context.req.raw.signal))
      } catch {
        return context.json({ error: { code: "mcp_failed", message: "Could not update MCP connection" } }, 400)
      }
    })
  }
  if (options.storageCapacity) {
    const storageCapacity = options.storageCapacity
    const limitStorage = async (context: Context, next: () => Promise<void>) => {
      const release = await storageCapacity.acquire(context.req.raw.signal)
      try {
        await next()
      } finally {
        release()
      }
    }
    app.use("/api/conversations/:id/export", limitStorage)
    app.use("/api/conversations/restore", limitStorage)
    app.use("/api/topics/:id/export", limitStorage)
    app.use("/api/topics/restore", limitStorage)
    app.use("/api/conversations/:conversationId/attachments", limitStorage)
    app.use("/api/attachments", limitStorage)
    app.use("/api/attachments/:id", limitStorage)
  }

  app.get("/api/health", (context) => {
    context.header("Link", `<${magiSourceUrl}>; rel="describedby"; title="AGPL-3.0 source"`)
    return context.json({ status: "ok" })
  })
  app.post("/api/provider-management", (context) => {
    const origin = new URL(context.req.url).origin
    const page = new URL("/connect/providers", options.serverOrigin ?? origin)
    if (page.origin !== origin) page.searchParams.set("api-origin", origin)
    return noStore(context.json({ mode: "local", url: page.href }))
  })
  app.get("/api/auth/config", (context) =>
    context.json({
      mode: "local",
      magi: { protocol: magiApprovalProtocol, revisionFormat: "markdown-v1" },
      ...(options.desktopWebfetchClient ? { desktopWebfetch: true } : {}),
      server: {
        name: options.serverName?.trim() || "Local Magi",
        origin: options.serverOrigin ?? new URL(context.req.url).origin,
        mode: "local",
      },
    }),
  )

  app.put("/api/local/desktop/webfetch", async (context) => {
    if (!options.desktopWebfetchClient)
      return context.json({ error: { code: "desktop_unavailable", message: "Desktop webfetch is unavailable" } }, 404)
    try {
      const body = await readDesktopWebfetchJson(context.req.raw)
      if (
        body.serverOrigin !== null &&
        (typeof body.serverOrigin !== "string" || !isExactHttpOrigin(body.serverOrigin))
      )
        throw new TypeError("Invalid Cloud origin")
      options.desktopWebfetchClient.selectCloud(body.serverOrigin as string | null)
      return noStore(context.body(null, 204))
    } catch (error) {
      if (error instanceof TypeError)
        return context.json({ error: { code: "invalid_request", message: "Invalid Cloud origin" } }, 400)
      throw error
    }
  })

  if (options.desktopWebfetch) app.route("/api/desktop/webfetch", createDesktopWebfetchRoutes(options.desktopWebfetch))

  app.post("/api/auth/cloud/oauth", async (context) => {
    if (!options.cloudOAuth)
      return context.json({ error: { code: "cloud_oauth_unavailable", message: "Cloud OAuth is unavailable" } }, 503)
    const serverOrigin = await readStringBodyField(context, "serverOrigin")
    if (!serverOrigin) return invalidCloudOAuthRequest(context)
    try {
      return noStore(context.json(await options.cloudOAuth.authorize(serverOrigin), 201))
    } catch {
      return noStore(
        context.json({ error: { code: "cloud_oauth_failed", message: "Cloud authorization could not start" } }, 502),
      )
    }
  })

  app.get("/api/auth/cloud/oauth/status", (context) => {
    if (!options.cloudOAuth)
      return context.json({ error: { code: "cloud_oauth_unavailable", message: "Cloud OAuth is unavailable" } }, 503)
    const serverOrigin = context.req.query("serverOrigin")
    if (!serverOrigin || serverOrigin.length > 2_048) return invalidCloudOAuthRequest(context)
    try {
      return noStore(context.json(options.cloudOAuth.status(serverOrigin)))
    } catch {
      return invalidCloudOAuthRequest(context)
    }
  })

  app.post("/api/auth/cloud/oauth/token", async (context) => {
    if (!options.cloudOAuth)
      return context.json({ error: { code: "cloud_oauth_unavailable", message: "Cloud OAuth is unavailable" } }, 503)
    const serverOrigin = await readStringBodyField(context, "serverOrigin")
    if (!serverOrigin) return invalidCloudOAuthRequest(context)
    try {
      return noStore(context.json({ token: await options.cloudOAuth.accessToken(serverOrigin) }))
    } catch {
      if (options.cloudOAuth.status(serverOrigin).status !== "disconnected")
        return noStore(
          context.json({ error: { code: "cloud_oauth_failed", message: "Cloud authorization is unavailable" } }, 502),
        )
      return noStore(
        context.json({ error: { code: "cloud_oauth_disconnected", message: "Cloud account is not connected" } }, 401),
      )
    }
  })

  app.post("/api/auth/cloud/oauth/cancel", async (context) => {
    if (!options.cloudOAuth)
      return context.json({ error: { code: "cloud_oauth_unavailable", message: "Cloud OAuth is unavailable" } }, 503)
    const id = await readStringBodyField(context, "id")
    if (!id || id.length > 128) return invalidCloudOAuthRequest(context)
    return noStore(context.json({ cancelled: options.cloudOAuth.cancel(id) }))
  })

  app.delete("/api/auth/cloud/oauth", async (context) => {
    if (!options.cloudOAuth)
      return context.json({ error: { code: "cloud_oauth_unavailable", message: "Cloud OAuth is unavailable" } }, 503)
    const serverOrigin = context.req.query("serverOrigin")
    if (!serverOrigin || serverOrigin.length > 2_048 || !isExactHttpOrigin(serverOrigin))
      return invalidCloudOAuthRequest(context)
    try {
      await options.cloudOAuth.remove(serverOrigin)
      return noStore(context.body(null, 204))
    } catch {
      return noStore(
        context.json(
          {
            error: {
              code: "cloud_oauth_revoke_failed",
              message: "Disconnected locally, but remote revocation could not be confirmed",
            },
          },
          502,
        ),
      )
    }
  })

  app.get("/api/auth/cloud/oauth/callback", (context) => {
    if (!options.cloudOAuth) return context.text("Cloud OAuth is unavailable", 503, { "cache-control": "no-store" })
    return options.cloudOAuth.handleCallback(context.req.raw)
  })

  app.get("/api/conversations/:id/export", async (context) => {
    const id = context.req.param("id")
    const format = context.req.query("format") ?? "archive"
    if (!isEntityId(id) || !["archive", "json", "markdown"].includes(format))
      return context.json({ error: { code: "invalid_request", message: "Invalid export request" } }, 400)
    try {
      const bytes = await store.exportConversation(id as ConversationID, format as "archive" | "json" | "markdown")
      return new Response(Buffer.from(bytes), {
        headers: {
          "content-type":
            format === "archive"
              ? "application/gzip"
              : format === "json"
                ? "application/json"
                : "text/markdown; charset=utf-8",
          "content-disposition": `attachment; filename="conversation-${id}.${format === "archive" ? "magi" : format === "json" ? "json" : "md"}"`,
          "cache-control": "no-store",
        },
      })
    } catch (error) {
      if (error instanceof ArchiveError)
        return context.json({ error: { code: "archive_failed", message: error.message } }, 400)
      throw error
    }
  })
  app.post("/api/conversations/restore", async (context) => {
    if (archiveActive)
      return context.json({ error: { code: "archive_busy", message: "An archive is already being restored" } }, 429)
    archiveActive = true
    try {
      const bytes = await readArchiveUpload(context.req.raw)
      const snapshot = await store.restoreConversation(bytes)
      return context.json(snapshot, 201)
    } catch (error) {
      if (error instanceof ArchiveError)
        return context.json({ error: { code: "archive_invalid", message: error.message } }, 400)
      throw error
    } finally {
      archiveActive = false
    }
  })

  app.get("/api/topics/:id/export", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid topic ID" } }, 400)
    try {
      const bytes = await store.exportTopic(id as TopicID)
      return new Response(Buffer.from(bytes), {
        headers: {
          "content-type": "application/gzip",
          "content-disposition": `attachment; filename="topic-${id}.magi"`,
          "cache-control": "no-store",
        },
      })
    } catch (error) {
      if (error instanceof ArchiveError)
        return context.json({ error: { code: "archive_failed", message: error.message } }, 400)
      throw error
    }
  })

  app.post("/api/topics/restore", async (context) => {
    if (archiveActive)
      return context.json({ error: { code: "archive_busy", message: "An archive is already being restored" } }, 429)
    archiveActive = true
    try {
      const bytes = await readArchiveUpload(context.req.raw)
      return context.json(await store.restoreTopic(bytes), 201)
    } catch (error) {
      if (error instanceof ArchiveError)
        return context.json({ error: { code: "archive_invalid", message: error.message } }, 400)
      throw error
    } finally {
      archiveActive = false
    }
  })

  app.get("/api/attachments/policy", (context) => context.json(attachmentPolicy))

  const uploadAttachment = async (context: Context, conversationId?: ConversationID) => {
    if (activeUploads >= 2)
      return context.json(
        { error: { code: "upload_busy", message: "Two attachments are already processing; retry shortly" } },
        429,
      )
    if (!options.attachments)
      return context.json({ error: { code: "attachments_unavailable", message: "Attachments are unavailable" } }, 503)
    activeUploads++
    try {
      if (conversationId && !(await store.hasConversation(conversationId)))
        throw new ConversationNotFoundError(conversationId)
      const file = await readAttachmentUpload(context.req.raw, attachmentPolicy)
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (context.req.raw.signal.aborted)
        throw new AttachmentUploadError(400, "Upload was interrupted", "upload_interrupted")
      const record = await options.attachments.uploadAttachment({
        ...(conversationId ? { conversationId } : {}),
        name: file.name,
        bytes,
        signal: context.req.raw.signal,
      })
      return context.json(record, 201)
    } catch (error) {
      if (error instanceof AttachmentUploadError)
        return context.json({ error: { code: error.code, message: error.message } }, error.status)
      if (error instanceof AttachmentError) {
        const body = { error: { code: error.code, message: error.message } }
        switch (error.code) {
          case "attachment_too_large":
            return context.json(body, 413)
          case "attachment_unsupported":
            return context.json(body, 415)
          case "upload_busy":
            return context.json(body, 429)
          case "upload_interrupted":
            return context.json(body, 400)
          case "attachment_in_use":
            return context.json(body, 409)
          case "store_closing":
            return context.json(body, 503)
          case "attachment_write_failed":
            return context.json({ error: { code: error.code, message: "Attachment could not be stored" } }, 500)
          default:
            return context.json(body, 422)
        }
      }
      throw error
    } finally {
      activeUploads--
    }
  }
  app.post("/api/attachments", (context) => uploadAttachment(context))
  app.post("/api/conversations/:conversationId/attachments", (context) => {
    const id = context.req.param("conversationId")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid conversation ID" } }, 400)
    return uploadAttachment(context, id as ConversationID)
  })

  app.get("/api/attachments/:id/metadata", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid attachment ID" } }, 400)
    const record = await options.attachments?.getAttachment(id as never)
    if (!record) return context.json({ error: { code: "attachment_not_found", message: "Attachment not found" } }, 404)
    context.header("cache-control", "private, no-store")
    return context.json(record)
  })

  app.get("/api/attachments/:id", async (context) => {
    if (!options.attachments)
      return context.json({ error: { code: "attachments_unavailable", message: "Attachments are unavailable" } }, 503)
    const id = context.req.param("id")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid attachment ID" } }, 400)
    try {
      const material = await options.attachments.getAttachmentMaterial(id as never)
      if (material.metadata.expiredAt)
        return context.json(
          {
            error: {
              code: "attachment_expired",
              message: "Original media expired. Upload it again to view or analyze it.",
            },
          },
          410,
        )
      if (!material.bytes) return context.json(material.metadata)
      return new Response(Buffer.from(material.bytes), {
        headers: {
          "content-type": material.metadata.mediaType,
          "cache-control": "private, no-store",
          "content-disposition": `inline; filename="${material.metadata.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
        },
      })
    } catch (error) {
      if (error instanceof AttachmentError)
        return context.json({ error: { code: error.code, message: error.message } }, 404)
      throw error
    }
  })
  app.delete("/api/attachments/:id", async (context) => {
    if (!options.attachments)
      return context.json({ error: { code: "attachments_unavailable", message: "Attachments are unavailable" } }, 503)
    const id = context.req.param("id")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid attachment ID" } }, 400)
    await options.attachments.deleteAttachment(id as never)
    return context.body(null, 204)
  })

  app.get("/api/providers", (context) => {
    if (!options.providerAuth)
      return context.json(
        { error: { code: "provider_auth_unavailable", message: "Provider setup is unavailable" } },
        503,
      )
    return noStore(context.json({ providers: options.providerAuth.statuses() }))
  })

  app.get("/api/catalog", async (context) => {
    if (!options.providerCatalog)
      return context.json(
        { error: { code: "provider_catalog_unavailable", message: "Provider catalog is unavailable" } },
        503,
      )
    return noStore(context.json(await options.providerCatalog.get(context.req.query("refresh") === "1")))
  })

  app.get("/api/research", (context) => {
    if (!options.researchAuth)
      return context.json({ error: { code: "research_unavailable", message: "Research setup is unavailable" } }, 503)
    return noStore(
      context.json({
        search: options.researchAuth.status(),
        ...(options.desktopWebfetch ? { pageReader: { desktopConnected: options.desktopWebfetch.connected() } } : {}),
      }),
    )
  })

  app.put("/api/research", async (context) => {
    if (!options.researchAuth)
      return context.json({ error: { code: "research_unavailable", message: "Research setup is unavailable" } }, 503)
    try {
      const input: unknown = await context.req.json()
      if (!isRecord(input) || typeof input.exaApiKey !== "string" || input.exaApiKey.trim().length === 0)
        throw new TypeError()
      await options.researchAuth.set(input.exaApiKey)
      return context.body(null, 204)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid Exa credential" } }, 400)
      throw error
    }
  })

  app.delete("/api/research", async (context) => {
    if (!options.researchAuth)
      return context.json({ error: { code: "research_unavailable", message: "Research setup is unavailable" } }, 503)
    await options.researchAuth.remove()
    return context.body(null, 204)
  })

  app.get("/api/auth/openai/methods", (context) => {
    const methods = options.openaiOAuth?.methods() ?? options.openaiMethods
    if (!methods)
      return context.json(
        { error: { code: "provider_auth_unavailable", message: "Provider setup is unavailable" } },
        503,
      )
    return context.json({ methods })
  })

  app.post("/api/auth/openai/oauth", async (context) => {
    if (!options.openaiOAuth)
      return context.json(
        { error: { code: "provider_auth_unavailable", message: "Provider setup is unavailable" } },
        503,
      )
    try {
      const input: unknown = await context.req.json()
      assertStartOpenAIAuthorizationRequest(input)
      return context.json(await options.openaiOAuth.authorize(input.method), 201)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json(
          { error: { code: "invalid_request", message: "Invalid OpenAI authorization request" } },
          400,
        )
      throw error
    }
  })

  app.get("/api/auth/openai/oauth/:id", (context) => {
    if (!options.openaiOAuth)
      return context.json(
        { error: { code: "provider_auth_unavailable", message: "Provider setup is unavailable" } },
        503,
      )
    const status = options.openaiOAuth.status(context.req.param("id"))
    if (!status)
      return context.json({ error: { code: "authorization_not_found", message: "Authorization not found" } }, 404)
    return context.json(status)
  })

  app.delete("/api/auth/openai/oauth/:id", (context) => {
    if (!options.openaiOAuth)
      return context.json(
        { error: { code: "provider_auth_unavailable", message: "Provider setup is unavailable" } },
        503,
      )
    return context.json({ cancelled: options.openaiOAuth.cancel(context.req.param("id")) })
  })

  app.put("/api/auth/:provider", async (context) => {
    if (!options.providerAuth)
      return context.json(
        { error: { code: "provider_auth_unavailable", message: "Provider setup is unavailable" } },
        503,
      )
    const provider = context.req.param("provider")
    if (!isCredentialProviderId(provider))
      return context.json({ error: { code: "invalid_request", message: "Unsupported provider" } }, 400)

    try {
      const credential: unknown = await context.req.json()
      assertApiProviderCredential(credential)
      await options.providerAuth.set(provider, credential)
      return context.body(null, 204)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid provider credential" } }, 400)
      throw error
    }
  })

  app.delete("/api/auth/:provider", async (context) => {
    if (!options.providerAuth)
      return context.json(
        { error: { code: "provider_auth_unavailable", message: "Provider setup is unavailable" } },
        503,
      )
    const provider = context.req.param("provider")
    if (!isCredentialProviderId(provider))
      return context.json({ error: { code: "invalid_request", message: "Unsupported provider" } }, 400)
    await options.providerAuth.remove(provider)
    return context.body(null, 204)
  })

  app.post("/api/conversations", async (context) => {
    let input: unknown
    try {
      input = await context.req.json()
    } catch {
      return context.json({ error: { code: "invalid_request", message: "Expected a JSON request body" } }, 400)
    }

    try {
      assertCreateConversationRequest(input)
      return context.json(await store.createConversation(input), 201)
    } catch (error) {
      if (error instanceof TypeError)
        return context.json({ error: { code: "invalid_request", message: "Invalid conversation request" } }, 400)
      if (error instanceof EntityIdConflictError)
        return context.json({ error: { code: error.code, message: error.message } }, 409)
      throw error
    }
  })

  app.get("/api/conversations", async (context) => context.json({ conversations: await store.listConversations() }))

  app.get("/api/topics", async (context) => context.json({ topics: await store.listTopics() }))

  app.post("/api/topics", async (context) => {
    try {
      const input: unknown = await context.req.json()
      assertCreateTopicRequest(input)
      return context.json(await store.createTopic(input), 201)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid topic request" } }, 400)
      throw error
    }
  })

  app.patch("/api/topics/:id", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid topic ID" } }, 400)
    try {
      const input: unknown = await context.req.json()
      assertUpdateTopicRequest(input)
      return context.json(await store.updateTopic(id as TopicID, input))
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid topic request" } }, 400)
      throw error
    }
  })

  app.delete("/api/topics/:id", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid topic ID" } }, 400)
    await store.deleteTopic(id as TopicID)
    return context.body(null, 204)
  })

  app.get("/api/chat/settings", async (context) => context.json(await store.getChatSettings()))

  if (options.localSessionPrompt) {
    const localSessionPrompt = options.localSessionPrompt
    app.get("/api/local/conversations/:id/instructions", (context) => {
      const id = context.req.param("id")
      if (!isEntityId(id))
        return context.json({ error: { code: "invalid_request", message: "Invalid conversation ID" } }, 400)
      return context.json({ sessionPrompt: localSessionPrompt.get(id as ConversationID) })
    })
    app.patch("/api/local/conversations/:id/instructions", async (context) => {
      const id = context.req.param("id")
      if (!isEntityId(id))
        return context.json({ error: { code: "invalid_request", message: "Invalid conversation ID" } }, 400)
      let input: unknown
      try {
        input = await context.req.json()
      } catch {
        return context.json({ error: { code: "invalid_request", message: "Invalid conversation instructions" } }, 400)
      }
      if (
        typeof input !== "object" ||
        input === null ||
        !("sessionPrompt" in input) ||
        (input.sessionPrompt !== null && (!isValidSystemPrompt(input.sessionPrompt) || !input.sessionPrompt.trim()))
      )
        return context.json({ error: { code: "invalid_request", message: "Invalid conversation instructions" } }, 400)
      return context.json({
        sessionPrompt: localSessionPrompt.update(id as ConversationID, input.sessionPrompt),
      })
    })
  }

  app.patch("/api/chat/settings", async (context) => {
    try {
      const input: unknown = await context.req.json()
      assertUpdateChatSettingsRequest(input)
      if (input.magi) {
        for (const persona of magiPersonas) {
          const member = input.magi[persona]
          if (!(await supportsRequestedVariant(member.model, member.variant)))
            return context.json(
              {
                error: {
                  code: "variant_unsupported",
                  message: `The reasoning level for ${persona.toUpperCase()} is unavailable for its model`,
                },
              },
              400,
            )
        }
      }
      return context.json(await store.updateChatSettings(input))
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid chat settings" } }, 400)
      throw error
    }
  })

  app.get("/api/conversations/:id", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid conversation ID" } }, 400)

    const before = parseCursor(context.req.query("before"))
    if (before === null)
      return context.json({ error: { code: "invalid_request", message: "Invalid prompt sequence" } }, 400)
    const history = context.req.query("history")
    const conversation =
      history === "recent" || history === "latest"
        ? (await store.getConversationStreamState(id as ConversationID, { before, latestOnly: history === "latest" }))
            ?.snapshot
        : await store.getConversation(id as ConversationID)
    if (!conversation)
      return context.json({ error: { code: "conversation_not_found", message: "Conversation not found" } }, 404)
    return context.json(conversation)
  })

  const runDiagnostics = options.runDiagnostics
  if (runDiagnostics)
    app.get("/api/conversations/:conversationId/runs/:runId/diagnostics", async (context) => {
      const conversationId = context.req.param("conversationId")
      const runId = context.req.param("runId")
      if (!isEntityId(conversationId) || !isEntityId(runId))
        return context.json({ error: { code: "invalid_request", message: "Invalid conversation or run ID" } }, 400)

      const snapshot = await store.getConversationForRun(runId as RunID)
      if (!snapshot || snapshot.conversation.id !== conversationId)
        return context.json({ error: { code: "run_not_found", message: "Run not found" } }, 404)
      const run = snapshot.runs.find(({ id }) => id === runId)
      const branch = run && snapshot.branches.find(({ id }) => id === run.branchId)
      if (!run || !branch) return context.json({ error: { code: "run_not_found", message: "Run not found" } }, 404)

      const providerRequests: RunDiagnosticsResponse["providerRequests"] = runDiagnostics
        .get(run.id)
        .map((request) => ({
          sequence: request.sequence,
          sentAt: request.sentAt,
          provider: request.provider,
          model: request.model,
          protocol: request.protocol,
          transport: request.transport,
          payloadStatus: request.payloadStatus,
          payloadBytes: request.payloadBytes,
          ...(request.payload === undefined ? {} : { payload: request.payload }),
        }))
      const runMessages = snapshot.messages.filter(({ message }) => message.runId === run.id)
      const assistant = runMessages
        .map(({ message }) => message)
        .filter(({ role }) => role === "assistant")
        .at(-1)
      const metadata = recordValue(assistant?.providerMetadata)
      const contextSelection = diagnosticsContextSelection(recordValue(metadata?.contextSelection))
      const tools = [
        ...new Set(
          runMessages.flatMap(({ parts }) =>
            parts.flatMap(({ content }) =>
              content.type === "tool-call" || content.type === "tool-result" ? [content.name] : [],
            ),
          ),
        ),
      ]
      const response: RunDiagnosticsResponse = {
        run: {
          id: run.id,
          status: run.status,
          model: run.model,
          ...(run.variant ? { variant: run.variant } : {}),
          attempt: run.attempt,
          ...(run.retryOfRunId ? { retryOfRunId: run.retryOfRunId } : {}),
          createdAt: run.createdAt,
          ...(run.startedAt ? { startedAt: run.startedAt } : {}),
          ...(run.completedAt ? { completedAt: run.completedAt } : {}),
          ...(run.errorCode ? { errorCode: run.errorCode } : {}),
          branchKind: branch.kind,
          ...(branch.parentRunId ? { parentRunId: branch.parentRunId } : {}),
        },
        providerRequests,
        ...(assistant
          ? {
              execution: {
                ...(assistant.finishReason ? { finishReason: assistant.finishReason } : {}),
                ...(assistant.usage ? { usage: assistant.usage } : {}),
                ...(contextSelection ? { contextSelection } : {}),
              },
            }
          : {}),
        tools,
      }
      return noStore(context.json(response))
    })

  app.patch("/api/conversations/:id", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid conversation ID" } }, 400)
    try {
      const input: unknown = await context.req.json()
      assertUpdateConversationRequest(input)
      if (input.title !== undefined && input.topicId === undefined) {
        assertRenameConversationRequest(input)
        return context.json(await store.renameConversation(id as ConversationID, input))
      }
      return context.json(await store.updateConversationMetadata(id as ConversationID, input))
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid conversation settings" } }, 400)
      throw error
    }
  })

  app.delete("/api/conversations/:id", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid conversation ID" } }, 400)
    await store.deleteConversation(id as ConversationID)
    return context.body(null, 204)
  })

  app.get("/api/conversations/:id/events", async (context) => {
    if (!options.streams)
      return context.json(
        { error: { code: "stream_unavailable", message: "Conversation streaming is unavailable" } },
        503,
      )
    const id = context.req.param("id")
    if (!isEntityId(id))
      return context.json({ error: { code: "invalid_request", message: "Invalid conversation ID" } }, 400)
    const conversationId = id as ConversationID
    if (!(await store.hasConversation(conversationId)))
      return context.json({ error: { code: "conversation_not_found", message: "Conversation not found" } }, 404)

    const cursor = parseCursor(context.req.query("cursor") ?? context.req.header("last-event-id"))
    if (cursor === null)
      return context.json({ error: { code: "invalid_request", message: "Invalid conversation event cursor" } }, 400)
    const target = context.req.query("target")
    if (target !== undefined && !isEntityId(target))
      return context.json({ error: { code: "invalid_request", message: "Invalid conversation detail ID" } }, 400)
    return await options.streams.response(
      conversationId,
      cursor,
      context.req.raw.signal,
      context.req.query("history") === "recent" ? { target } : undefined,
    )
  })

  app.post("/api/conversations/:conversationId/branches/:branchId/prompts", async (context) => {
    if (!scheduleRun)
      return context.json({ error: { code: "runner_unavailable", message: "Conversation runner is unavailable" } }, 503)

    let input: unknown
    try {
      input = await context.req.json()
      assertAdmitPromptRequest(input)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid prompt request" } }, 400)
      throw error
    }
    if (
      input.conversationId !== context.req.param("conversationId") ||
      input.branchId !== context.req.param("branchId")
    )
      return context.json(
        { error: { code: "invalid_request", message: "Prompt route IDs do not match its body" } },
        400,
      )

    if (!(await supportsRequestedVariant(input.model, input.variant)))
      return context.json(
        { error: { code: "variant_unsupported", message: "The selected reasoning level is unavailable" } },
        400,
      )

    if (options.providerAuth && !(await options.providerAuth.isModelAllowed(input.model)))
      return context.json(
        {
          error: {
            code: "model_unsupported",
            message:
              "The selected model is unavailable for this provider or account. Select a supported model or check model access.",
          },
        },
        400,
      )

    if (input.attachmentIds?.length && options.attachments) {
      const attachments = await Promise.all(input.attachmentIds.map((id) => options.attachments!.getAttachment(id)))
      const catalog = await options.providerCatalog?.get()
      const model = catalog?.providers
        .find(({ id }) => id === input.model.provider)
        ?.models.find(({ id }) => id === input.model.model)
      // Admission checks readiness transactionally, after resolving exact retries.
      if (
        options.providerCatalog &&
        attachments.some(
          (attachment) => attachment && !modelSupportsAttachment(input.model, model, attachment.mediaType),
        )
      )
        return context.json(
          {
            error: {
              code: "attachment_unsupported",
              message: "The selected model cannot process one or more attachments",
            },
          },
          400,
        )
    }

    if (
      (await store.getConversation(input.conversationId))?.branches.some(
        (branch) => branch.id === input.branchId && branch.kind === "research",
      )
    )
      return context.json(
        {
          error: { code: "research_branch_read_only", message: "Research branches cannot accept independent prompts" },
        },
        400,
      )
    const admission = await store.admitPrompt(principal, input)
    if (admission.outcome === "applied") {
      scheduleRun?.(input.conversationId, admission.run.id)
      options.scheduleTitle?.(input.conversationId)
    }
    return context.json(admission, 202)
  })

  app.get("/api/runs/:id", async (context) => {
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid run ID" } }, 400)
    const run = await store.getRun(id as RunID)
    if (!run) return context.json({ error: { code: "run_not_found", message: "Run not found" } }, 404)
    return context.json(run)
  })

  app.post("/api/runs/:id/pause", async (context) => {
    if (!options.pauseRun)
      return context.json({ error: { code: "runner_unavailable", message: "Run control is unavailable" } }, 503)
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid run ID" } }, 400)
    let input: unknown
    try {
      input = await context.req.json()
      assertRequestPauseRunRequest(input)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid pause request" } }, 400)
      throw error
    }
    if (input.runId !== id)
      return context.json(
        { error: { code: "invalid_request", message: "Pause route ID does not match its body" } },
        400,
      )
    const existingRun = await store.getRun(input.runId)
    if (!existingRun) return context.json({ error: { code: "run_not_found", message: "Run not found" } }, 404)
    if (existingRun.status !== "pending" && existingRun.status !== "running" && existingRun.status !== "paused")
      return context.json(
        {
          error: {
            code: "invalid_run_state",
            message: `Run ${input.runId} cannot be paused from ${existingRun.status}`,
          },
        },
        409,
      )
    try {
      return context.json({ run: await options.pauseRun(input.runId, input.expectedExecutionGeneration) }, 202)
    } catch (error) {
      if (error instanceof RunNotFoundError)
        return context.json({ error: { code: error.code, message: error.message } }, 404)
      if (error instanceof RunStateError)
        return context.json({ error: { code: error.code, message: error.message } }, 409)
      throw error
    }
  })

  app.post("/api/runs/:id/resume", async (context) => {
    if (!scheduleRun)
      return context.json({ error: { code: "runner_unavailable", message: "Conversation runner is unavailable" } }, 503)
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid run ID" } }, 400)
    let input: unknown
    try {
      input = await context.req.json()
      assertResumeRunRequest(input)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid run resume request" } }, 400)
      throw error
    }
    if (input.runId !== id)
      return context.json(
        { error: { code: "invalid_request", message: "Resume route ID does not match its body" } },
        400,
      )
    try {
      const resumed = await store.resumeRun(principal, input as ResumeRunRequest)
      const conversation = await store.getConversationForRun(resumed.run.id)
      const branch = conversation?.branches.find((candidate) => candidate.id === resumed.run.branchId)
      if (!conversation || !branch)
        return context.json({ error: { code: "conversation_not_found", message: "Conversation not found" } }, 404)
      if (resumed.outcome === "applied") {
        scheduleRun(conversation.conversation.id, resumed.run.id)
        if (branch.kind !== "research") options.scheduleTitle?.(conversation.conversation.id)
      }
      return context.json(resumed, 202)
    } catch (error) {
      if (error instanceof QuestionResponseError)
        return context.json({ error: { code: "invalid_request", message: "Invalid question response" } }, 400)
      if (error instanceof RunNotFoundError)
        return context.json({ error: { code: error.code, message: error.message } }, 404)
      if (
        error instanceof RunStateError ||
        error instanceof ActiveRunError ||
        error instanceof IdempotencyConflictError
      )
        return context.json({ error: { code: error.code, message: error.message } }, 409)
      throw error
    }
  })

  app.post("/api/runs/:id/cancel", async (context) => {
    if (!options.runner && !options.cancelRun)
      return context.json({ error: { code: "runner_unavailable", message: "Conversation runner is unavailable" } }, 503)
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid run ID" } }, 400)
    const runId = id as RunID
    const run = await store.getRun(runId)
    if (!run) return context.json({ error: { code: "run_not_found", message: "Run not found" } }, 404)
    const cancelled = options.cancelRun ? options.cancelRun(runId) : options.runner!.cancel(runId)
    if (cancelled) return context.json({ accepted: true, run }, 202)
    if (
      run.status === "pending" ||
      run.status === "running" ||
      (run.status === "paused" && (run.checkpoint?.magi || run.pauseReason === "question"))
    ) {
      try {
        return context.json({ accepted: true, run: await store.finishRun(runId, { status: "cancelled" }) })
      } catch (error) {
        if (!(error instanceof RunStateError)) throw error
        const settled = await store.getRun(runId)
        if (!settled) throw error
        return context.json({ accepted: false, run: settled })
      }
    }
    return context.json({ accepted: false, run })
  })

  app.post("/api/runs/:id/retry", async (context) => {
    if (!scheduleRun)
      return context.json({ error: { code: "runner_unavailable", message: "Conversation runner is unavailable" } }, 503)
    const id = context.req.param("id")
    if (!isEntityId(id)) return context.json({ error: { code: "invalid_request", message: "Invalid run ID" } }, 400)
    let input: unknown
    try {
      input = await context.req.json()
      assertRetryRunRequest(input)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid retry request" } }, 400)
      throw error
    }
    if (input.sourceRunId !== id)
      return context.json(
        { error: { code: "invalid_request", message: "Retry route ID does not match its body" } },
        400,
      )
    if (!(await supportsRequestedVariant(input.model, input.variant)))
      return context.json(
        { error: { code: "variant_unsupported", message: "The selected reasoning level is unavailable" } },
        400,
      )
    if (options.providerAuth && !(await options.providerAuth.isModelAllowed(input.model)))
      return context.json({ error: { code: "model_unsupported", message: "The selected model is unavailable" } }, 400)
    if (
      (await store.getConversation(input.conversationId))?.branches.some(
        (branch) => branch.id === input.branchId && branch.kind === "research",
      )
    )
      return context.json(
        { error: { code: "research_branch_read_only", message: "Research branches cannot be retried independently" } },
        400,
      )
    const retry = await store.retryRun(principal, input)
    if (retry.outcome === "applied") {
      scheduleRun?.(input.conversationId, retry.run.id)
      if (!input.magi) options.scheduleTitle?.(input.conversationId)
    }
    return context.json(retry, 202)
  })

  const revertRoute = (operation: "undo" | "redo" | "revert") => async (context: Context) => {
    let input: unknown
    try {
      input = await context.req.json()
      assertRevertRequest(input)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        return context.json({ error: { code: "invalid_request", message: "Invalid revert request" } }, 400)
      throw error
    }
    if (
      input.conversationId !== context.req.param("conversationId") ||
      input.branchId !== context.req.param("branchId")
    )
      return context.json(
        { error: { code: "invalid_request", message: "Revert route IDs do not match its body" } },
        400,
      )
    return context.json(await store[operation](input))
  }
  app.post("/api/conversations/:conversationId/branches/:branchId/undo", revertRoute("undo"))
  app.post("/api/conversations/:conversationId/branches/:branchId/redo", revertRoute("redo"))
  app.post("/api/conversations/:conversationId/branches/:branchId/revert", revertRoute("revert"))

  if (options.staticHandler)
    app.all("*", async (context) => (await options.staticHandler?.(context.req.raw)) ?? context.notFound())

  app.onError((error, context) => {
    logRequestFailure("api-request-failure", error, context.req.method, context.req.routePath)
    if (error instanceof OpenAIModelCatalogError)
      return context.json({ error: { code: error.code, message: error.message } }, 503)
    if (
      error instanceof ActiveRunError ||
      error instanceof IdempotencyConflictError ||
      error instanceof RunStateError ||
      error instanceof MagiReviewConflictError ||
      error instanceof EntityIdConflictError ||
      error instanceof TopicNotEmptyError
    )
      return context.json({ error: { code: error.code, message: error.message } }, 409)
    if (
      error instanceof ConversationNotFoundError ||
      error instanceof BranchNotFoundError ||
      error instanceof MessageNotFoundError ||
      error instanceof RunNotFoundError ||
      error instanceof TopicNotFoundError
    )
      return context.json({ error: { code: error.code, message: error.message } }, 404)
    if (error instanceof AttachmentError)
      return context.json({ error: { code: error.code, message: error.message } }, 409)
    if (error instanceof StorageQuotaError)
      return context.json({ error: { code: error.code, message: error.message } }, 413)
    if (error instanceof ProviderAuthWriteError)
      return context.json({ error: { code: error.code, message: "Failed to update provider setup" } }, 500)
    if (error instanceof OpenAIOAuthError)
      return context.json({ error: { code: error.code, message: error.message } }, 502)
    return context.json({ error: { code: "internal_error", message: "Internal server error" } }, 500)
  })

  return app
}

const forbidden = (context: Context) =>
  context.json({ error: { code: "forbidden_origin", message: "Request origin is not allowed" } }, 403)

const invalidCloudOAuthRequest = (context: Context) =>
  context.json({ error: { code: "invalid_request", message: "Invalid cloud OAuth request" } }, 400)

const noStore = <ResponseType extends Response>(response: ResponseType) => {
  response.headers.set("cache-control", "no-store")
  return response
}

const recordValue = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined)

const diagnosticsContextSelection = (value: Record<string, unknown> | undefined) => {
  if (
    !value ||
    typeof value.inputTokens !== "number" ||
    (value.maxOutputTokens !== undefined && typeof value.maxOutputTokens !== "number") ||
    typeof value.omittedMessages !== "number" ||
    typeof value.compactedMessages !== "number" ||
    typeof value.compactedSources !== "number" ||
    typeof value.usedFallback !== "boolean"
  )
    return undefined
  return {
    inputTokens: value.inputTokens,
    ...(typeof value.maxOutputTokens === "number" ? { maxOutputTokens: value.maxOutputTokens } : {}),
    omittedMessages: value.omittedMessages,
    compactedMessages: value.compactedMessages,
    compactedSources: value.compactedSources,
    usedFallback: value.usedFallback,
  }
}

const isExactHttpOrigin = (value: string) => {
  try {
    const url = new URL(value)
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.href === `${url.origin}/`
  } catch {
    return false
  }
}

const readStringBodyField = async (context: Context, field: string) => {
  try {
    if (!context.req.header("content-type")?.toLowerCase().startsWith("application/json")) return undefined
    const value: unknown = JSON.parse(await readBoundedRequestText(context.req.raw, 2_048))
    if (!isRecord(value) || typeof value[field] !== "string" || value[field].length > 2_048) return undefined
    return value[field]
  } catch {
    return undefined
  }
}

const readBoundedRequestText = async (request: Request, maximumBytes: number) => {
  const declaredLength = Number(request.headers.get("content-length"))
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) throw new Error("Request body is too large")
  const reader = request.body?.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let text = ""
  let bytes = 0
  while (reader) {
    const result = await reader.read()
    if (result.done) break
    bytes += result.value.byteLength
    if (bytes > maximumBytes) {
      await reader.cancel()
      throw new Error("Request body is too large")
    }
    text += decoder.decode(result.value, { stream: true })
  }
  return text + decoder.decode()
}

const parseCursor = (value: string | undefined) => {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) return null
  const cursor = Number(value)
  return Number.isSafeInteger(cursor) ? cursor : null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
