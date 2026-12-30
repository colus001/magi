import { createServer, type Server } from "node:http"
import { AuthenticationReason, LLMError, TransportReason } from "@magi/llm"
import {
  type OAuthProviderCredential,
  type OpenAIAuthMethod,
  type OpenAIAuthorization,
  type OpenAIAuthorizationStatus,
  type OpenAIOAuthMethodID,
} from "@magi/chat/contracts"
import { oauthCallbackHeaders, oauthCallbackPage } from "./oauth-page"

const clientId = "app_EMoamEEZ73f0CkXaXp7hrann"
const defaultIssuer = "https://auth.openai.com"
const defaultCallbackPort = 1455
const pollingSafetyMargin = 3_000
const authorizationTimeout = 5 * 60 * 1_000
const networkTimeout = 30_000

export const openAIAuthMethods: ReadonlyArray<OpenAIAuthMethod> = [
  { id: "chatgpt-browser", type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
  { id: "chatgpt-headless", type: "oauth", label: "ChatGPT Pro/Plus (headless)" },
  { id: "api-key", type: "api", label: "API key" },
]

export interface OpenAITokenResponse {
  readonly id_token: string
  readonly access_token: string
  readonly refresh_token: string
  readonly expires_in?: number
}

export interface OpenAIClaims {
  readonly chatgpt_account_id?: string
  readonly organizations?: ReadonlyArray<{ readonly id: string }>
  readonly email?: string
  readonly "https://api.openai.com/auth"?: { readonly chatgpt_account_id?: string }
}

interface Pkce {
  readonly verifier: string
  readonly challenge: string
}

interface CredentialStore {
  set(provider: "openai", credential: OAuthProviderCredential): void | Promise<void>
}

interface Attempt {
  readonly id: string
  readonly method: OpenAIOAuthMethodID
  readonly controller: AbortController
  status: OpenAIAuthorizationStatus
  server?: Server
  closing?: Promise<void>
  settling?: Promise<void>
  timeout?: ReturnType<typeof setTimeout>
}

export interface OpenAIOAuthOptions {
  readonly fetch?: typeof fetch
  readonly issuer?: string
  readonly callbackPort?: number
  readonly callbackHostname?: string
  readonly now?: () => number
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>
  readonly timeoutMs?: number
  readonly userAgent?: string
  readonly methods?: ReadonlyArray<OpenAIAuthMethod>
}

export class OpenAIOAuthError extends Error {
  readonly code = "openai_oauth_failed"

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "OpenAIOAuthError"
  }
}

export class OpenAIOAuthService {
  readonly #attempts = new Map<string, Attempt>()
  readonly #fetch: typeof fetch
  readonly #issuer: string
  readonly #callbackPort: number
  readonly #callbackHostname: string
  readonly #now: () => number
  readonly #sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>
  readonly #timeoutMs: number
  readonly #userAgent: string
  readonly #methods: ReadonlyArray<OpenAIAuthMethod>

  constructor(
    readonly credentials: CredentialStore,
    options: OpenAIOAuthOptions = {},
  ) {
    this.#fetch = options.fetch ?? fetch
    this.#issuer = options.issuer ?? defaultIssuer
    this.#callbackPort = options.callbackPort ?? defaultCallbackPort
    this.#callbackHostname = options.callbackHostname ?? "localhost"
    this.#now = options.now ?? Date.now
    this.#sleep = options.sleep ?? abortableSleep
    this.#timeoutMs = options.timeoutMs ?? authorizationTimeout
    this.#userAgent = options.userAgent ?? "magi/local"
    this.#methods = options.methods ?? openAIAuthMethods
  }

  methods() {
    return this.#methods
  }

  isActive() {
    return Array.from(this.#attempts.values()).some((attempt) => attempt.status.status === "pending")
  }

  async authorize(method: OpenAIOAuthMethodID): Promise<OpenAIAuthorization> {
    if (!this.#methods.some((candidate) => candidate.id === method && candidate.type === "oauth"))
      throw new TypeError("OpenAI authorization method is unavailable")
    const previous = Array.from(this.#attempts.values())
    previous.forEach((attempt) => {
      if (attempt.status.status === "pending" && !attempt.settling)
        this.#fail(attempt, "Authorization replaced by a new attempt")
    })
    await Promise.all(previous.flatMap((attempt) => [attempt.closing, attempt.settling]))
    previous.forEach((attempt) => this.#attempts.delete(attempt.id))
    return method === "chatgpt-browser" ? this.#browser() : this.#headless()
  }

  status(id: string) {
    return this.#attempts.get(id)?.status
  }

  cancel(id: string) {
    const attempt = this.#attempts.get(id)
    if (!attempt || attempt.status.status !== "pending" || attempt.settling) return false
    this.#fail(attempt, "Authorization cancelled")
    return true
  }

  async dispose() {
    const closing: Array<Promise<void> | undefined> = []
    this.#attempts.forEach((attempt) => {
      attempt.controller.abort()
      if (attempt.timeout) clearTimeout(attempt.timeout)
      if (attempt.server) {
        attempt.closing = closeServer(attempt.server)
        attempt.server = undefined
      }
      closing.push(attempt.closing, attempt.settling)
    })
    this.#attempts.clear()
    await Promise.all(closing)
  }

  async #browser(): Promise<OpenAIAuthorization> {
    const id = randomId()
    const pkce = await generatePKCE()
    const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)).buffer)
    const attempt: Attempt = {
      id,
      method: "chatgpt-browser",
      controller: new AbortController(),
      status: { status: "pending" },
    }
    this.#attempts.set(id, attempt)

    try {
      const server = createServer((request, response) => {
        const port = callbackServerPort(server)
        const redirect = `http://localhost:${port}/auth/callback`
        const url = new URL(request.url ?? "/", redirect)
        if (url.pathname !== "/auth/callback") {
          response.writeHead(404).end("Not found")
          return
        }

        const providerError = url.searchParams.get("error_description") ?? url.searchParams.get("error")
        const code = url.searchParams.get("code")
        if (providerError) {
          this.#callbackError(response, attempt, providerError)
          return
        }
        if (!code || url.searchParams.get("state") !== state) {
          this.#callbackError(response, attempt, code ? "Invalid OAuth state" : "Missing authorization code")
          return
        }

        response.writeHead(200, oauthCallbackHeaders()).end(oauthCallbackPage.success())
        void exchangeCodeForTokens(code, redirect, pkce, {
          fetch: this.#fetch,
          issuer: this.#issuer,
          signal: attempt.controller.signal,
          userAgent: this.#userAgent,
        })
          .then((tokens) => this.#complete(attempt, credential("chatgpt-browser", tokens, this.#now())))
          .catch((cause) => this.#fail(attempt, errorMessage(cause)))
      })
      attempt.server = server
      await listen(server, this.#callbackPort, this.#callbackHostname)
      const redirect = `http://localhost:${callbackServerPort(server)}/auth/callback`
      this.#armTimeout(attempt)
      return {
        id,
        url: buildAuthorizeUrl(redirect, pkce, state, this.#issuer),
        instructions: "Complete authorization in your browser. This window will close automatically.",
      }
    } catch (cause) {
      this.#attempts.delete(id)
      if (attempt.server?.listening) await closeServer(attempt.server)
      throw new OpenAIOAuthError("Could not start the ChatGPT browser login", { cause })
    }
  }

  async #headless(): Promise<OpenAIAuthorization> {
    const response = await this.#fetch(`${this.#issuer}/api/accounts/deviceauth/usercode`, {
      method: "POST",
      headers: requestHeaders("application/json", this.#userAgent),
      body: JSON.stringify({ client_id: clientId }),
      signal: timeoutSignal(),
    })
    if (!response.ok) throw new OpenAIOAuthError(`Could not start ChatGPT device login (${response.status})`)
    const device = parseDeviceAuthorization(await response.json())
    const attempt: Attempt = {
      id: randomId(),
      method: "chatgpt-headless",
      controller: new AbortController(),
      status: { status: "pending" },
    }
    this.#attempts.set(attempt.id, attempt)
    this.#armTimeout(attempt)
    void this.#pollDevice(attempt, device)
    return {
      id: attempt.id,
      url: `${this.#issuer}/codex/device`,
      instructions: `Enter code: ${device.userCode}`,
    }
  }

  async #pollDevice(
    attempt: Attempt,
    device: { readonly deviceAuthId: string; readonly userCode: string; readonly interval: number },
  ) {
    try {
      while (!attempt.controller.signal.aborted) {
        const response = await this.#fetch(`${this.#issuer}/api/accounts/deviceauth/token`, {
          method: "POST",
          headers: requestHeaders("application/json", this.#userAgent),
          body: JSON.stringify({ device_auth_id: device.deviceAuthId, user_code: device.userCode }),
          signal: timeoutSignal(attempt.controller.signal),
        })
        if (response.ok) {
          const authorization = parseDeviceToken(await response.json())
          const tokens = await exchangeCodeForTokens(
            authorization.code,
            `${this.#issuer}/deviceauth/callback`,
            { verifier: authorization.verifier, challenge: "" },
            {
              fetch: this.#fetch,
              issuer: this.#issuer,
              signal: attempt.controller.signal,
              userAgent: this.#userAgent,
            },
          )
          await this.#complete(attempt, credential("chatgpt-headless", tokens, this.#now()))
          return
        }
        if (response.status !== 403 && response.status !== 404)
          throw new OpenAIOAuthError(`ChatGPT device login failed (${response.status})`)
        await this.#sleep(device.interval + pollingSafetyMargin, attempt.controller.signal)
      }
    } catch (cause) {
      if (!attempt.controller.signal.aborted) this.#fail(attempt, errorMessage(cause))
    }
  }

  #callbackError(response: import("node:http").ServerResponse, attempt: Attempt, message: string) {
    response
      .writeHead(400, oauthCallbackHeaders())
      .end(oauthCallbackPage.error(message), () => this.#fail(attempt, message))
  }

  async #complete(attempt: Attempt, value: OAuthProviderCredential) {
    if (attempt.status.status !== "pending") return
    if (!attempt.settling) {
      if (attempt.timeout) clearTimeout(attempt.timeout)
      attempt.timeout = undefined
      attempt.settling = (async () => {
        try {
          await this.credentials.set("openai", value)
          if (attempt.status.status !== "pending") return
          attempt.status = { status: "complete" }
          this.#cleanup(attempt)
        } catch (cause) {
          this.#fail(attempt, errorMessage(cause))
        }
      })()
    }
    await attempt.settling
  }

  #fail(attempt: Attempt, message: string) {
    if (attempt.status.status !== "pending") return
    attempt.status = { status: "error", error: message }
    this.#cleanup(attempt)
  }

  #cleanup(attempt: Attempt) {
    attempt.controller.abort()
    if (attempt.timeout) clearTimeout(attempt.timeout)
    attempt.timeout = undefined
    if (attempt.server) attempt.closing = closeServer(attempt.server)
    attempt.server = undefined
  }

  #armTimeout(attempt: Attempt) {
    attempt.timeout = setTimeout(() => this.#fail(attempt, "Authorization took too long"), this.#timeoutMs)
    attempt.timeout.unref?.()
  }
}

export const refreshOpenAICredential = async (
  value: OAuthProviderCredential,
  options: Pick<OpenAIOAuthOptions, "fetch" | "issuer" | "now" | "userAgent"> = {},
) => {
  const fetcher = options.fetch ?? fetch
  const issuer = options.issuer ?? defaultIssuer
  const response = await fetcher(`${issuer}/oauth/token`, {
    method: "POST",
    headers: requestHeaders("application/x-www-form-urlencoded", options.userAgent ?? "magi/local"),
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: value.refresh,
      client_id: clientId,
    }).toString(),
    signal: timeoutSignal(),
  }).catch((error: unknown) => {
    if (!(error instanceof TypeError) && !(error instanceof DOMException)) throw error
    throw new LLMError({
      module: "Auth",
      method: "refresh",
      reason: new TransportReason({
        message: "Could not reach the ChatGPT authentication server",
        kind: "credential-refresh",
      }),
    })
  })
  if (!response.ok)
    throw new LLMError({
      module: "Auth",
      method: "refresh",
      reason: [400, 401, 403].includes(response.status)
        ? new AuthenticationReason({ message: "ChatGPT token refresh was rejected", kind: "expired" })
        : new TransportReason({
            message: "ChatGPT authentication server is temporarily unavailable",
            kind: "credential-refresh",
          }),
    })
  const tokens = parseTokenResponse(await response.json())
  const next = credential(value.methodId, tokens, (options.now ?? Date.now)())
  return { ...next, accountId: next.accountId ?? value.accountId }
}

export const exchangeCodeForTokens = async (
  code: string,
  redirect: string,
  pkce: Pkce,
  options: Pick<OpenAIOAuthOptions, "fetch" | "issuer" | "userAgent"> & { readonly signal?: AbortSignal } = {},
) => {
  const fetcher = options.fetch ?? fetch
  const issuer = options.issuer ?? defaultIssuer
  const response = await fetcher(`${issuer}/oauth/token`, {
    method: "POST",
    headers: requestHeaders("application/x-www-form-urlencoded", options.userAgent ?? "magi/local"),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      client_id: clientId,
      code_verifier: pkce.verifier,
    }).toString(),
    signal: timeoutSignal(options.signal),
  })
  if (!response.ok) throw new OpenAIOAuthError(`ChatGPT token exchange failed (${response.status})`)
  return parseTokenResponse(await response.json())
}

export const generatePKCE = async (): Promise<Pkce> => {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(43)), (byte) => chars[byte % chars.length]).join("")
  const challenge = base64UrlEncode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  return { verifier, challenge }
}

export const buildAuthorizeUrl = (redirect: string, pkce: Pkce, state: string, issuer = defaultIssuer) =>
  `${issuer}/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    scope: "openid profile email offline_access",
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
    state,
    originator: "opencode",
  })}`

export const parseJwtClaims = (token: string): OpenAIClaims | undefined => {
  const parts = token.split(".")
  if (parts.length !== 3) return
  try {
    const value: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString())
    return isRecord(value) ? (value as OpenAIClaims) : undefined
  } catch {
    return
  }
}

export const extractAccountIdFromClaims = (claims: OpenAIClaims) =>
  claims.chatgpt_account_id ??
  claims["https://api.openai.com/auth"]?.chatgpt_account_id ??
  claims.organizations?.[0]?.id

export const extractAccountId = (tokens: OpenAITokenResponse) => {
  const idClaims = parseJwtClaims(tokens.id_token)
  const idAccount = idClaims ? extractAccountIdFromClaims(idClaims) : undefined
  if (idAccount) return idAccount
  const accessClaims = parseJwtClaims(tokens.access_token)
  return accessClaims ? extractAccountIdFromClaims(accessClaims) : undefined
}

const credential = (
  methodId: OpenAIOAuthMethodID,
  tokens: OpenAITokenResponse,
  now: number,
): OAuthProviderCredential => ({
  type: "oauth",
  methodId,
  refresh: tokens.refresh_token,
  access: tokens.access_token,
  expires: now + (tokens.expires_in ?? 3_600) * 1_000,
  ...accountId(tokens),
})

const accountId = (tokens: OpenAITokenResponse) => {
  const value = extractAccountId(tokens)
  return value ? { accountId: value } : {}
}

const parseTokenResponse = (value: unknown): OpenAITokenResponse => {
  if (
    !isRecord(value) ||
    typeof value.access_token !== "string" ||
    value.access_token.length === 0 ||
    typeof value.refresh_token !== "string" ||
    value.refresh_token.length === 0 ||
    (value.id_token !== undefined && typeof value.id_token !== "string") ||
    (value.expires_in !== undefined && (typeof value.expires_in !== "number" || !Number.isFinite(value.expires_in)))
  )
    throw new OpenAIOAuthError("ChatGPT returned an invalid token response")
  return {
    id_token: value.id_token ?? "",
    access_token: value.access_token,
    refresh_token: value.refresh_token,
    ...(value.expires_in === undefined ? {} : { expires_in: value.expires_in }),
  }
}

const parseDeviceAuthorization = (value: unknown) => {
  if (
    !isRecord(value) ||
    typeof value.device_auth_id !== "string" ||
    !value.device_auth_id ||
    typeof value.user_code !== "string" ||
    !value.user_code
  )
    throw new OpenAIOAuthError("ChatGPT returned an invalid device authorization")
  const parsedInterval =
    typeof value.interval === "string" ? Number.parseInt(value.interval, 10) : Number(value.interval)
  return {
    deviceAuthId: value.device_auth_id,
    userCode: value.user_code,
    interval: Math.max(Number.isFinite(parsedInterval) ? parsedInterval : 5, 1) * 1_000,
  }
}

const parseDeviceToken = (value: unknown) => {
  if (
    !isRecord(value) ||
    typeof value.authorization_code !== "string" ||
    !value.authorization_code ||
    typeof value.code_verifier !== "string" ||
    !value.code_verifier
  )
    throw new OpenAIOAuthError("ChatGPT returned an invalid device token")
  return { code: value.authorization_code, verifier: value.code_verifier }
}

const requestHeaders = (contentType: string, userAgent: string) => ({
  "Content-Type": contentType,
  "User-Agent": userAgent,
})

const callbackServerPort = (server: Server) => {
  const address = server.address()
  if (!address || typeof address === "string") throw new OpenAIOAuthError("OAuth callback server is unavailable")
  return address.port
}

const listen = (server: Server, port: number, hostname: string) =>
  new Promise<void>((resolve, reject) => {
    const onError = (cause: Error) => {
      server.off("listening", onListening)
      reject(cause)
    }
    const onListening = () => {
      server.off("error", onError)
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, hostname)
  })

const closeServer = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeIdleConnections()
  })

const timeoutSignal = (signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(networkTimeout)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

const abortableSleep = (milliseconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    }, milliseconds)
    const abort = () => {
      clearTimeout(timeout)
      reject(signal.reason)
    }
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
  })

const randomId = () => base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)).buffer)
const base64UrlEncode = (value: ArrayBuffer) => Buffer.from(value).toString("base64url")
const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : "ChatGPT authorization failed")
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
