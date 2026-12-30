import { Hono, type Context } from "hono"
import { cors } from "hono/cors"
import { logRequestFailure, type OpenFolioOAuth } from "@magi/api"
import {
  magiApprovalProtocol,
  magiSourceUrl,
  mobileOAuthClientId,
  type CloudOAuthConfiguration,
  type ServerIdentity,
} from "@magi/chat/contracts"
import { CloudOAuthError, validateOAuthRedirectUri, type CloudOAuth } from "./cloud-oauth"
import { CloudAuthError, type Account } from "./cloud-session"
import { createProviderManagement, providerManagementPath } from "./provider-management"

export interface CloudSessionAuth {
  readonly exchange: (request: Request) => Promise<Response>
  readonly authenticate: (request: Request) => Promise<Account>
  readonly createConnectionGrant: (uid: string, origin: string) => string
  readonly exchangeConnectionGrant: (grant: string, origin: string) => Promise<string>
  readonly requireCsrf: (request: Request) => void
  readonly logout: () => Response
}

export interface CloudOAuthAuth {
  readonly createAuthorizationCode: CloudOAuth["createAuthorizationCode"]
  readonly exchangeCode: CloudOAuth["exchangeCode"]
  readonly refresh: CloudOAuth["refresh"]
  readonly revoke: CloudOAuth["revoke"]
  readonly authenticateAccessToken: CloudOAuth["authenticateAccessToken"]
}

export interface CloudUserRuntime {
  readonly fetch: (request: Request) => Response | Promise<Response>
  readonly isBusy?: () => boolean
  readonly close: () => void | Promise<void>
}

export interface CloudRuntimeManagerOptions {
  readonly create: (ownerId: string, signal: AbortSignal) => Promise<CloudUserRuntime>
  readonly maxRuntimes?: number
  readonly idleMs?: number
  readonly shutdownMs?: number
  readonly now?: () => number
}

interface RuntimeEntry {
  readonly ownerId: string
  created: Promise<CloudUserRuntime>
  runtime?: CloudUserRuntime
  removing?: Promise<void>
  readonly controller: AbortController
  readonly drained: Set<() => void>
  requests: number
  lastUsed: number
}

export class CloudRuntimeCapacityError extends Error {
  readonly code = "cloud_capacity_exceeded"

  constructor() {
    super("Cloud capacity is temporarily unavailable")
    this.name = "CloudRuntimeCapacityError"
  }
}

export class CloudRequestCapacityError extends Error {
  readonly code = "cloud_request_limit"

  constructor() {
    super("Too many concurrent requests")
    this.name = "CloudRequestCapacityError"
  }
}

export class CloudRuntimeManager {
  readonly #create: CloudRuntimeManagerOptions["create"]
  readonly #entries = new Map<string, RuntimeEntry>()
  readonly #maxRuntimes: number
  readonly #idleMs: number
  readonly #shutdownMs: number
  readonly #now: () => number
  readonly #sweepTimer: ReturnType<typeof setInterval>
  #closing = false
  #sweeping?: Promise<void>

  constructor(options: CloudRuntimeManagerOptions) {
    this.#create = options.create
    this.#maxRuntimes = options.maxRuntimes ?? 16
    this.#idleMs = options.idleMs ?? 15 * 60_000
    this.#shutdownMs = options.shutdownMs ?? 5_000
    this.#now = options.now ?? Date.now
    if (!Number.isInteger(this.#maxRuntimes) || this.#maxRuntimes < 1)
      throw new RangeError("maxRuntimes must be a positive integer")
    if (!Number.isFinite(this.#idleMs) || this.#idleMs < 1) throw new RangeError("idleMs must be positive")
    if (!Number.isFinite(this.#shutdownMs) || this.#shutdownMs < 1) throw new RangeError("shutdownMs must be positive")
    this.#sweepTimer = setInterval(() => void this.#sweep(), Math.min(this.#idleMs, 60_000))
    this.#sweepTimer.unref()
  }

  async withRuntime<T>(ownerId: string, use: (runtime: CloudUserRuntime) => T | Promise<T>): Promise<T> {
    if (this.#closing) throw new CloudRuntimeCapacityError()
    let entry: RuntimeEntry | undefined
    while (!entry) {
      const existing = this.#entries.get(ownerId)
      if (existing?.removing) {
        await existing.removing
        if (this.#closing) throw new CloudRuntimeCapacityError()
        continue
      }
      if (existing) {
        entry = existing
        break
      }
      await this.#makeCapacity()
      entry = this.#entries.get(ownerId)
      if (entry?.removing) {
        await entry.removing
        entry = undefined
        continue
      }
      if (!entry) {
        if (this.#closing || this.#entries.size >= this.#maxRuntimes) throw new CloudRuntimeCapacityError()
        entry = this.#start(ownerId)
      }
    }
    entry.requests++
    entry.lastUsed = this.#now()
    try {
      const runtime = await entry.created
      if (this.#closing) throw new CloudRuntimeCapacityError()
      return await use(runtime)
    } finally {
      entry.requests--
      entry.lastUsed = this.#now()
      if (entry.requests === 0) {
        entry.drained.forEach((resolve) => resolve())
        entry.drained.clear()
      }
    }
  }

  async shutdown(): Promise<void> {
    if (this.#closing) return
    this.#closing = true
    clearInterval(this.#sweepTimer)
    const entries = [...this.#entries.values()]
    await Promise.race([
      Promise.all(
        entries.map((entry) => entry.requests === 0 || new Promise<void>((resolve) => entry.drained.add(resolve))),
      ),
      delay(this.#shutdownMs),
    ])
    entries.forEach((entry) => entry.controller.abort(new DOMException("Server stopped", "AbortError")))
    const results = await Promise.allSettled(
      entries.map((entry) => Promise.race([this.#remove(entry), delay(this.#shutdownMs)])),
    )
    const failures = results.flatMap((result) =>
      result.status === "rejected" && !(result.reason instanceof DOMException && result.reason.name === "AbortError")
        ? [result.reason]
        : [],
    )
    if (failures.length) throw new AggregateError(failures, "One or more cloud runtimes failed to close")
  }

  #start(ownerId: string) {
    const entry: RuntimeEntry = {
      ownerId,
      created: undefined as never,
      controller: new AbortController(),
      drained: new Set(),
      requests: 0,
      lastUsed: this.#now(),
    }
    entry.created = this.#create(ownerId, entry.controller.signal).then(
      async (runtime) => {
        if (entry.controller.signal.aborted) {
          await runtime.close()
          throw entry.controller.signal.reason
        }
        entry.runtime = runtime
        return runtime
      },
      (error) => {
        if (this.#entries.get(ownerId) === entry) this.#entries.delete(ownerId)
        throw error
      },
    )
    this.#entries.set(ownerId, entry)
    return entry
  }

  async #makeCapacity() {
    if (this.#entries.size < this.#maxRuntimes) return
    const candidate = [...this.#entries.values()]
      .filter((entry) => entry.runtime && entry.requests === 0 && !entry.runtime.isBusy?.())
      .sort((left, right) => left.lastUsed - right.lastUsed)[0]
    if (candidate) await this.#remove(candidate)
  }

  async #sweep() {
    if (this.#sweeping || this.#closing) return this.#sweeping
    this.#sweeping = (async () => {
      const expired = [...this.#entries.values()].filter(
        (entry) =>
          entry.runtime &&
          entry.requests === 0 &&
          !entry.runtime.isBusy?.() &&
          this.#now() - entry.lastUsed >= this.#idleMs,
      )
      await Promise.all(expired.map((entry) => this.#remove(entry)))
    })().finally(() => {
      this.#sweeping = undefined
    })
    return this.#sweeping
  }

  async #remove(entry: RuntimeEntry) {
    if (this.#entries.get(entry.ownerId) !== entry) return
    if (entry.removing) return entry.removing
    entry.removing = (async () => {
      entry.controller.abort(new DOMException("Runtime evicted", "AbortError"))
      try {
        await (await entry.created).close()
      } finally {
        if (this.#entries.get(entry.ownerId) === entry) this.#entries.delete(entry.ownerId)
      }
    })()
    return entry.removing
  }
}

const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, milliseconds)
    timer.unref()
  })

export interface CloudAppOptions {
  readonly openFolio?: OpenFolioOAuth
  readonly auth: CloudSessionAuth
  readonly oauth: CloudOAuthAuth
  readonly runtimes: Pick<CloudRuntimeManager, "withRuntime">
  readonly allowedHosts: ReadonlyArray<string>
  readonly allowedOrigins: ReadonlyArray<string>
  readonly firebase: {
    readonly apiKey: string
    readonly authDomain: string
    readonly projectId: string
    readonly appId: string
  }
  readonly server: Omit<ServerIdentity, "mode">
  readonly maxConcurrentRequests?: number
  readonly maxConcurrentRequestsPerUser?: number
  readonly oauthBodyTimeoutMs?: number
  readonly staticHandler?: (request: Request) => Promise<Response | null>
  readonly isClosing?: () => boolean
}

export const createCloudApp = (options: CloudAppOptions) => {
  const app = new Hono()
  const allowedHosts = new Set(options.allowedHosts)
  const allowedOrigins = new Set(options.allowedOrigins)
  const connectionOrigins = new Set([...allowedOrigins, options.server.origin, ...defaultLocalAppOrigins])
  const oauthConfiguration: CloudOAuthConfiguration = {
    clientId: "magi",
    authorizationEndpoint: new URL("/oauth/authorize", options.server.origin).href,
    tokenEndpoint: new URL("/oauth/token", options.server.origin).href,
    revocationEndpoint: new URL("/oauth/revoke", options.server.origin).href,
  }
  const maxConcurrentRequests = options.maxConcurrentRequests ?? 128
  const maxConcurrentRequestsPerUser = options.maxConcurrentRequestsPerUser ?? 32
  const oauthBodyTimeoutMs = options.oauthBodyTimeoutMs ?? 10_000
  if (!Number.isSafeInteger(maxConcurrentRequests) || maxConcurrentRequests < 1)
    throw new RangeError("maxConcurrentRequests must be a positive integer")
  if (!Number.isSafeInteger(maxConcurrentRequestsPerUser) || maxConcurrentRequestsPerUser < 1)
    throw new RangeError("maxConcurrentRequestsPerUser must be a positive integer")
  if (!Number.isSafeInteger(oauthBodyTimeoutMs) || oauthBodyTimeoutMs < 1)
    throw new RangeError("oauthBodyTimeoutMs must be a positive integer")
  const ownerRequests = new Map<string, number>()
  const management = createProviderManagement({ secure: new URL(options.server.origin).protocol === "https:" })
  let activeRequests = 0
  const acquireGlobalRequest = () => {
    if (activeRequests >= maxConcurrentRequests) throw new CloudRequestCapacityError()
    activeRequests++
    return once(() => activeRequests--)
  }
  const acquireOwnerRequest = (ownerId: string) => {
    const current = ownerRequests.get(ownerId) ?? 0
    if (current >= maxConcurrentRequestsPerUser) throw new CloudRequestCapacityError()
    ownerRequests.set(ownerId, current + 1)
    return once(() => {
      const remaining = (ownerRequests.get(ownerId) ?? 1) - 1
      if (remaining) ownerRequests.set(ownerId, remaining)
      else ownerRequests.delete(ownerId)
    })
  }
  const authenticate = async (request: Request): Promise<Account> => {
    const token = bearerToken(request)
    if (token?.startsWith("magi_at_")) return options.oauth.authenticateAccessToken(token)
    return options.auth.authenticate(request)
  }

  app.use("/.well-known/oauth-authorization-server", async (context, next) => {
    if (!allowedHosts.has(new URL(context.req.url).hostname)) return forbidden(context)
    await next()
  })
  app.use("/oauth/*", async (context, next) => {
    if (options.isClosing?.())
      return context.json({ error: { code: "server_closing", message: "Magi is shutting down" } }, 503)
    if (!allowedHosts.has(new URL(context.req.url).hostname)) return forbidden(context)
    await next()
  })
  app.use(
    "/oauth/*",
    cors({
      origin: (origin) => (connectionOrigins.has(origin) ? origin : undefined),
      allowHeaders: ["Authorization", "Content-Type", "X-CSRF-Token"],
      allowMethods: ["GET", "POST", "OPTIONS"],
      credentials: true,
      maxAge: 600,
    }),
  )
  app.use("/oauth/*", async (context, next) => {
    const release = acquireGlobalRequest()
    try {
      await next()
    } finally {
      release()
    }
  })

  app.use("/api/*", async (context, next) => {
    if (options.isClosing?.())
      return context.json({ error: { code: "server_closing", message: "Magi is shutting down" } }, 503)
    const requestUrl = new URL(context.req.url)
    if (!allowedHosts.has(requestUrl.hostname)) return forbidden(context)
    const origin = context.req.header("origin")
    if (
      origin &&
      origin !== requestUrl.origin &&
      !allowedOrigins.has(origin) &&
      !permitsPublicOrBearerCors(context.req.raw)
    )
      return forbidden(context)
    await next()
  })
  app.use(
    "/api/*",
    cors({
      origin: (origin, context) =>
        origin === new URL(context.req.url).origin ||
        allowedOrigins.has(origin) ||
        permitsPublicOrBearerCors(context.req.raw)
          ? origin
          : undefined,
      allowHeaders: ["Authorization", "Content-Type", "Last-Event-ID", "X-CSRF-Token"],
      allowMethods: ["DELETE", "GET", "PATCH", "POST", "PUT", "OPTIONS"],
      credentials: true,
      maxAge: 600,
    }),
  )
  app.use("/api/*", async (context, next) => {
    if (context.req.path === "/api/health") return next()
    const release = acquireGlobalRequest()
    try {
      await next()
    } catch (error) {
      release()
      throw error
    }
    const response = context.res
    if (isEventStream(response)) context.res = releaseWithBody(response, release)
    else release()
  })

  app.get("/api/health", (context) => {
    context.header("Link", `<${magiSourceUrl}>; rel="describedby"; title="AGPL-3.0 source"`)
    return context.json({ status: "ok" })
  })
  if (options.openFolio)
    app.get("/api/mcp/openfolio/callback", (context) => options.openFolio!.callback(context.req.raw))
  app.get("/api/auth/config", (context) =>
    context.json({
      mode: "cloud",
      magi: { protocol: magiApprovalProtocol, revisionFormat: "markdown-v1" },
      server: { ...options.server, mode: "cloud" },
      oauth: oauthConfiguration,
      firebase: options.firebase,
    }),
  )
  app.post("/api/auth/session", (context) => options.auth.exchange(context.req.raw))
  app.post("/api/provider-management", async (context) => {
    const account = await authenticate(context.req.raw)
    options.auth.requireCsrf(context.req.raw)
    const origin = options.server.origin
    return noStore(
      context.json({
        mode: "cloud",
        url: new URL("/api/provider-management/session", origin).href,
        ticket: management.issue(account, origin),
      }),
    )
  })
  app.post("/api/provider-management/session", async (context) => {
    const origin = options.server.origin
    // Native submits this initial form with its exact owning origin. Cross-site browser forms are rejected.
    if (context.req.header("origin") !== origin || context.req.header("sec-fetch-site") === "cross-site")
      return forbidden(context)
    const form = await readOAuthForm(context.req.raw, oauthBodyTimeoutMs)
    return noStore(management.exchange(requiredOAuthField(form, "ticket"), origin, form.get("ui_locales") ?? undefined))
  })
  app.all("/api/provider-management/*", async (context) => {
    const target = providerManagementPath(context.req.path, context.req.method)
    if (!target) return noStore(context.json({ error: { code: "forbidden", message: "Provider setup only" } }, 403))
    const account = management.authenticate(context.req.raw, options.server.origin)
    const release = acquireOwnerRequest(account.uid)
    try {
      const url = new URL(context.req.url)
      url.pathname = target
      return noStore(
        await options.runtimes.withRuntime(account.uid, (runtime) =>
          runtime.fetch(stripCloudBoundaryHeaders(new Request(url, context.req.raw))),
        ),
      )
    } finally {
      release()
    }
  })
  app.post("/api/auth/connect", async (context) => {
    const account = await options.auth.authenticate(context.req.raw)
    options.auth.requireCsrf(context.req.raw)
    const returnOrigin = await readConnectionOrigin(context.req.raw)
    if (!connectionOrigins.has(returnOrigin)) return forbidden(context)
    context.header("cache-control", "no-store")
    return context.json({ grant: options.auth.createConnectionGrant(account.uid, returnOrigin) })
  })
  app.post("/api/auth/connect/exchange", async (context) => {
    const origin = context.req.header("origin")
    if (!origin || !connectionOrigins.has(origin)) return forbidden(context)
    const grant = await readConnectionGrant(context.req.raw)
    context.header("cache-control", "no-store")
    return context.json({ token: await options.auth.exchangeConnectionGrant(grant, origin) })
  })
  app.get("/api/auth/account", async (context) => {
    try {
      return context.json({ account: await authenticate(context.req.raw) })
    } catch (error) {
      if (error instanceof CloudAuthError && error.code === "auth_session_invalid")
        return context.json({ account: null })
      throw error
    }
  })
  app.delete("/api/auth/session", async (context) => {
    await authenticate(context.req.raw)
    options.auth.requireCsrf(context.req.raw)
    return options.auth.logout()
  })

  app.all("/api/*", async (context) => {
    const account = await authenticate(context.req.raw)
    options.auth.requireCsrf(context.req.raw)
    const release = acquireOwnerRequest(account.uid)
    let response: Response
    try {
      response = await options.runtimes.withRuntime(account.uid, (runtime) =>
        runtime.fetch(stripCloudBoundaryHeaders(context.req.raw)),
      )
    } catch (error) {
      release()
      throw error
    }
    if (isEventStream(response)) return releaseWithBody(response, release)
    release()
    return response
  })

  app.get("/.well-known/oauth-authorization-server", (context) =>
    noStore(
      context.json({
        issuer: options.server.origin,
        authorization_endpoint: oauthConfiguration.authorizationEndpoint,
        token_endpoint: oauthConfiguration.tokenEndpoint,
        revocation_endpoint: oauthConfiguration.revocationEndpoint,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      }),
    ),
  )

  app.get("/oauth/authorize", (context) => {
    const request = readOAuthAuthorizationRequest(new URL(context.req.url).searchParams, connectionOrigins)
    const page = new URL("/", options.server.origin)
    page.searchParams.set("magi-oauth", "1")
    copyOAuthAuthorizationRequest(page.searchParams, request)
    return noStore(context.redirect(page.href, 302))
  })

  app.post("/oauth/authorize", async (context) => {
    const account = await options.auth.authenticate(context.req.raw)
    options.auth.requireCsrf(context.req.raw)
    const request = await readOAuthAuthorizationBody(context.req.raw, connectionOrigins, oauthBodyTimeoutMs)
    const authorization = await options.oauth.createAuthorizationCode({
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      account,
    })
    const redirect = new URL(request.redirectUri)
    redirect.searchParams.set("code", authorization.code)
    redirect.searchParams.set("state", request.state)
    return noStore(context.json({ redirect: redirect.href }))
  })

  app.post("/oauth/token", async (context) => {
    const body = await readOAuthForm(context.req.raw, oauthBodyTimeoutMs)
    const clientId = requiredOAuthField(body, "client_id")
    const tokens =
      body.get("grant_type") === "authorization_code"
        ? await options.oauth.exchangeCode({
            clientId,
            code: requiredOAuthField(body, "code"),
            redirectUri: requiredOAuthField(body, "redirect_uri"),
            codeVerifier: requiredOAuthField(body, "code_verifier"),
          })
        : body.get("grant_type") === "refresh_token"
          ? await options.oauth.refresh({ clientId, refreshToken: requiredOAuthField(body, "refresh_token") })
          : (() => {
              throw new CloudOAuthError("invalid_request", "The OAuth grant type is invalid")
            })()
    return noStore(
      context.json({
        access_token: tokens.accessToken,
        token_type: tokens.tokenType,
        expires_in: tokens.expiresIn,
        refresh_token: tokens.refreshToken,
        account_label: tokens.account.displayName ?? tokens.account.email,
      }),
    )
  })

  app.post("/oauth/revoke", async (context) => {
    const body = await readOAuthForm(context.req.raw, oauthBodyTimeoutMs)
    await options.oauth.revoke({ token: requiredOAuthField(body, "token") })
    return noStore(context.body(null, 204))
  })

  if (options.staticHandler)
    app.all("*", async (context) => (await options.staticHandler?.(context.req.raw)) ?? context.notFound())

  app.onError((error, context) => {
    if (error instanceof CloudAuthError && error.status === 401)
      return context.json({ error: { code: error.code, message: error.message } }, error.status)
    if (error instanceof CloudOAuthError && error.code === "invalid_token")
      return noStore(context.json({ error: error.code, error_description: error.message }, error.status))
    logRequestFailure("cloud-request-failure", error, context.req.method, context.req.routePath)
    if (error instanceof CloudOAuthError)
      return noStore(context.json({ error: error.code, error_description: error.message }, error.status))
    if (error instanceof CloudAuthError)
      return context.json({ error: { code: error.code, message: error.message } }, error.status)
    if (error instanceof CloudRuntimeCapacityError)
      return context.json({ error: { code: error.code, message: error.message } }, 503)
    if (error instanceof CloudRequestCapacityError)
      return context.json({ error: { code: error.code, message: error.message } }, 429)
    return context.json({ error: { code: "internal_error", message: "Internal server error" } }, 500)
  })

  return app
}

const forbidden = (context: Context) =>
  context.json({ error: { code: "forbidden_origin", message: "Request origin is not allowed" } }, 403)

interface OAuthAuthorizationRequest {
  readonly clientId: string
  readonly redirectUri: string
  readonly codeChallenge: string
  readonly state: string
}

const readOAuthAuthorizationRequest = (
  parameters: URLSearchParams,
  allowedOrigins: ReadonlySet<string>,
): OAuthAuthorizationRequest => {
  const clientId = parameters.get("client_id") ?? ""
  const redirectUri = parameters.get("redirect_uri") ?? ""
  const codeChallenge = parameters.get("code_challenge") ?? ""
  const state = parameters.get("state") ?? ""
  if (
    parameters.get("response_type") !== "code" ||
    (clientId !== "magi" && clientId !== mobileOAuthClientId) ||
    parameters.get("code_challenge_method") !== "S256" ||
    !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
    !/^[A-Za-z0-9_-]{20,128}$/.test(state)
  )
    throw new CloudOAuthError("invalid_request", "The authorization request is invalid")
  validateOAuthRedirectUri(redirectUri, [...allowedOrigins], clientId)
  return { clientId, redirectUri, codeChallenge, state }
}

const readOAuthAuthorizationBody = async (request: Request, allowedOrigins: ReadonlySet<string>, timeoutMs: number) => {
  try {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error()
    const value: unknown = JSON.parse(await readBoundedText(request, 2_048, timeoutMs))
    if (!value || typeof value !== "object") throw new Error()
    const record = value as Record<string, unknown>
    const parameters = new URLSearchParams({
      response_type: String(record.responseType ?? ""),
      client_id: String(record.clientId ?? ""),
      redirect_uri: String(record.redirectUri ?? ""),
      code_challenge: String(record.codeChallenge ?? ""),
      code_challenge_method: String(record.codeChallengeMethod ?? ""),
      state: String(record.state ?? ""),
    })
    return readOAuthAuthorizationRequest(parameters, allowedOrigins)
  } catch (error) {
    if (error instanceof CloudOAuthError) throw error
    throw new CloudOAuthError("invalid_request", "The authorization request is invalid")
  }
}

const copyOAuthAuthorizationRequest = (parameters: URLSearchParams, request: OAuthAuthorizationRequest) => {
  parameters.set("response_type", "code")
  parameters.set("client_id", request.clientId)
  parameters.set("redirect_uri", request.redirectUri)
  parameters.set("code_challenge", request.codeChallenge)
  parameters.set("code_challenge_method", "S256")
  parameters.set("state", request.state)
}

const readOAuthForm = async (request: Request, timeoutMs: number) => {
  try {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded"))
      throw new Error()
    return new URLSearchParams(await readBoundedText(request, 4_096, timeoutMs))
  } catch {
    throw new CloudOAuthError("invalid_request", "The OAuth request is invalid")
  }
}

const requiredOAuthField = (parameters: URLSearchParams, name: string) => {
  const value = parameters.get(name)
  if (!value || value.length > 1_024) throw new CloudOAuthError("invalid_request", "The OAuth request is invalid")
  return value
}

const bearerToken = (request: Request) => request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1]

const noStore = <ResponseType extends Response>(response: ResponseType) => {
  response.headers.set("cache-control", "no-store")
  response.headers.set("referrer-policy", "no-referrer")
  return response
}

const stripCloudBoundaryHeaders = (request: Request) => {
  const headers = new Headers(request.headers)
  headers.delete("authorization")
  headers.delete("cookie")
  headers.delete("origin")
  headers.delete("x-csrf-token")
  return new Request(request, { headers })
}

const permitsPublicOrBearerCors = (request: Request) => {
  const path = new URL(request.url).pathname
  if (path === "/api/health" || path === "/api/auth/config" || path === "/api/auth/connect/exchange") return true
  if (request.headers.get("authorization")?.match(/^Bearer [^\s]+$/i)) return true
  return (
    request.method === "OPTIONS" &&
    request.headers
      .get("access-control-request-headers")
      ?.split(",")
      .some((header) => header.trim().toLowerCase() === "authorization") === true
  )
}

const readConnectionOrigin = async (request: Request) => {
  try {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error()
    const body: unknown = JSON.parse(await readBoundedText(request, 512))
    if (!body || typeof body !== "object" || !("returnOrigin" in body) || typeof body.returnOrigin !== "string")
      throw new Error()
    const url = new URL(body.returnOrigin)
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== body.returnOrigin ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error()
    return url.origin
  } catch {
    throw new CloudAuthError("auth_invalid_request", "A valid return origin is required", 400)
  }
}

const readConnectionGrant = async (request: Request) => {
  try {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("text/plain")) throw new Error()
    const grant = await readBoundedText(request, 128)
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(grant)) throw new Error()
    return grant
  } catch {
    throw new CloudAuthError("auth_invalid_request", "A valid cloud connection grant is required", 400)
  }
}

const readBoundedText = async (request: Request, maximumBytes: number, timeoutMs = 10_000) => {
  const declaredLength = Number(request.headers.get("content-length"))
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) throw new Error()
  const reader = request.body?.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let text = ""
  let bytes = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Request body timed out")), timeoutMs)
    timer.unref()
  })
  try {
    while (reader) {
      const result = await Promise.race([reader.read(), deadline])
      if (result.done) break
      bytes += result.value.byteLength
      if (bytes > maximumBytes) {
        await reader.cancel()
        throw new Error()
      }
      text += decoder.decode(result.value, { stream: true })
    }
    return text + decoder.decode()
  } catch (error) {
    await reader?.cancel().catch(() => undefined)
    throw error
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const defaultLocalAppOrigins = [3436, 3437, 4121].flatMap((port) => [
  `http://127.0.0.1:${port}`,
  `http://localhost:${port}`,
])

const once = (action: () => void) => {
  let called = false
  return () => {
    if (called) return
    called = true
    action()
  }
}

const isEventStream = (response: Response) =>
  response.body !== null && response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")

const releaseWithBody = (response: Response, release: () => void) => {
  const reader = response.body!.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read()
        if (result.done) {
          release()
          controller.close()
        } else controller.enqueue(result.value)
      } catch (error) {
        release()
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } finally {
        release()
      }
    },
  })
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}
