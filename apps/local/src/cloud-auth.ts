import { createHash, randomBytes } from "node:crypto"
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { dirname } from "node:path"
import { oauthCallbackHeaders, oauthCallbackPage } from "@magi/api"
import type { CloudOAuthAuthorization, CloudOAuthStatus } from "@magi/chat/contracts"

const MAX_JSON_BYTES = 64 * 1024
const MAX_TOKEN_LENGTH = 16 * 1024
const MAX_LABEL_LENGTH = 256
const DEFAULT_TIMEOUT = 5 * 60 * 1_000
const DEFAULT_REQUEST_TIMEOUT = 10_000

class OAuthResponseError extends Error {
  constructor(readonly invalidGrant: boolean) {
    super("OAuth request failed")
  }
}

export interface CloudOAuthCredential {
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAt: number
  readonly accountLabel?: string
}

export interface CloudOAuthCredentialStore {
  get(serverOrigin: string): CloudOAuthCredential | undefined
  set(serverOrigin: string, credential: CloudOAuthCredential): void | Promise<void>
  remove(serverOrigin: string, expected?: CloudOAuthCredential): boolean | Promise<boolean>
}

export interface CloudOAuthServiceOptions {
  readonly callbackOrigin: () => string
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly requestTimeoutMs?: number
  readonly clientId?: string
}

type OAuthMetadata = {
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly revocationEndpoint: string
  readonly clientId: string
}

interface PendingAttempt {
  readonly id: string
  readonly serverOrigin: string
  readonly state: string
  readonly verifier: string
  readonly redirectUri: string
  readonly metadata: OAuthMetadata
  readonly timer: ReturnType<typeof setTimeout>
  readonly version: number
  claimed: boolean
}

/** A small, origin-keyed store for local cloud sessions. */
export class FileCloudOAuthCredentialStore implements CloudOAuthCredentialStore {
  #writes = Promise.resolve()

  constructor(readonly path: string) {}

  get(serverOrigin: string) {
    const origin = normalizeServerOrigin(serverOrigin)
    try {
      const value: unknown = JSON.parse(requireBounded(readFileSync(this.path, "utf8")))
      const record = isRecord(value) ? value[origin] : undefined
      return parseCredential(record)
    } catch {
      return undefined
    }
  }

  set(serverOrigin: string, credential: CloudOAuthCredential) {
    const origin = normalizeServerOrigin(serverOrigin)
    const value: unknown = credential
    assertCredential(value)
    return this.update((values) => void (values[origin] = credential))
  }

  remove(serverOrigin: string, expected?: CloudOAuthCredential) {
    const origin = normalizeServerOrigin(serverOrigin)
    return this.update((values) => {
      if (expected && !sameCredential(values[origin], expected)) return false
      if (!values[origin]) return false
      delete values[origin]
      return true
    })
  }

  private readAll(): Record<string, CloudOAuthCredential> {
    try {
      const value: unknown = JSON.parse(requireBounded(readFileSync(this.path, "utf8")))
      if (!isRecord(value)) return {}
      return Object.fromEntries(
        Object.entries(value).flatMap(([origin, value]) => {
          try {
            const credential = parseCredential(value)
            return credential ? [[normalizeServerOrigin(origin), credential]] : []
          } catch {
            return []
          }
        }),
      )
    } catch {
      return {}
    }
  }

  private async writeAll(values: Record<string, CloudOAuthCredential>) {
    await writePrivateFile(this.path, JSON.stringify(values, null, 2))
  }

  private update<Result>(change: (values: Record<string, CloudOAuthCredential>) => Result) {
    const write = this.#writes.then(async () => {
      const values = this.readAll()
      const result = change(values)
      await this.writeAll(values)
      return result
    })
    this.#writes = write.then(
      () => undefined,
      () => undefined,
    )
    return write
  }
}

export async function writePrivateFile(path: string, contents: string) {
  const directory = dirname(path)
  const temporaryPath = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await chmod(directory, 0o700)
    await writeFile(temporaryPath, `${contents}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" })
    await chmod(temporaryPath, 0o600)
    await rename(temporaryPath, path)
    await chmod(path, 0o600)
  } catch {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw new Error("Cloud credentials could not be stored")
  }
}

export class CloudOAuthService {
  readonly #store: CloudOAuthCredentialStore
  readonly #options: Required<Pick<CloudOAuthServiceOptions, "callbackOrigin" | "fetch" | "now">> &
    CloudOAuthServiceOptions
  #pending: PendingAttempt | undefined
  #authorizing: { readonly serverOrigin: string; readonly version: number } | undefined
  #disposed = false
  #statuses = new Map<string, CloudOAuthStatus>()
  #refreshes = new Map<string, Promise<CloudOAuthCredential>>()
  #versions = new Map<string, number>()
  #mutations = new Map<string, Promise<void>>()
  #disconnecting = new Set<string>()

  constructor(store: CloudOAuthCredentialStore, options: CloudOAuthServiceOptions) {
    this.#store = store
    this.#options = { ...options, fetch: options.fetch ?? fetch, now: options.now ?? Date.now }
  }

  async authorize(server: string): Promise<CloudOAuthAuthorization> {
    const serverOrigin = normalizeServerOrigin(server)
    if (this.#disposed) throw new Error("Cloud OAuth is unavailable")
    if (this.#pending || this.#authorizing) throw new Error("An OAuth authorization is already pending")
    const version = this.bump(serverOrigin)
    const authorizing = { serverOrigin, version }
    this.#authorizing = authorizing
    try {
      const redirectUri = validateCallbackOrigin(this.#options.callbackOrigin())
      const metadata = await this.discover(serverOrigin)
      if (this.#disposed || version !== this.version(serverOrigin))
        throw new Error("Cloud OAuth authorization was cancelled")
      const state = randomBytes(32).toString("base64url")
      const verifier = randomBytes(32).toString("base64url")
      const challenge = createHash("sha256").update(verifier).digest("base64url")
      const id = randomBytes(16).toString("hex")
      const url = new URL(metadata.authorizationEndpoint)
      url.searchParams.set("client_id", metadata.clientId)
      url.searchParams.set("redirect_uri", redirectUri)
      url.searchParams.set("response_type", "code")
      url.searchParams.set("state", state)
      url.searchParams.set("code_challenge", challenge)
      url.searchParams.set("code_challenge_method", "S256")
      const timer = setTimeout(() => {
        if (this.#pending?.id !== id) return
        this.bump(serverOrigin)
        this.#pending = undefined
        this.#statuses.set(serverOrigin, { status: "error", error: "OAuth authorization timed out" })
      }, this.#options.timeoutMs ?? DEFAULT_TIMEOUT)
      this.#pending = { id, serverOrigin, state, verifier, redirectUri, metadata, timer, version, claimed: false }
      this.#statuses.set(serverOrigin, { status: "pending", id })
      return { id, serverOrigin, url: url.toString() }
    } finally {
      if (this.#authorizing === authorizing) this.#authorizing = undefined
    }
  }

  async handleCallback(request: Request): Promise<Response> {
    const pending = this.#pending
    if (!pending) return callbackResponse(400, "No OAuth authorization is pending")
    const url = new URL(request.url)
    const expected = new URL(pending.redirectUri)
    const states = url.searchParams.getAll("state")
    const codes = url.searchParams.getAll("code")
    if (
      url.origin !== expected.origin ||
      url.pathname !== expected.pathname ||
      url.hash ||
      states.length !== 1 ||
      states[0] !== pending.state ||
      codes.length !== 1 ||
      !codes[0] ||
      codes[0].length > MAX_TOKEN_LENGTH ||
      [...url.searchParams.keys()].some((key) => key !== "state" && key !== "code") ||
      pending.claimed
    )
      return callbackResponse(400, "Invalid OAuth callback")
    pending.claimed = true
    try {
      const credential = await this.exchange(pending, codes[0])
      const committed = await this.mutate(pending.serverOrigin, async () => {
        if (!this.isCurrent(pending)) return false
        await this.#store.set(pending.serverOrigin, credential)
        if (this.isCurrent(pending)) return true
        await this.#store.remove(pending.serverOrigin, credential)
        return false
      })
      if (!committed) {
        await this.revoke(pending.metadata, credential.refreshToken).catch(() => undefined)
        return callbackResponse(400, "OAuth authorization was cancelled")
      }
      this.finish(pending, {
        status: "connected",
        expiresAt: credential.expiresAt,
        ...(credential.accountLabel ? { accountLabel: credential.accountLabel } : {}),
      })
      return callbackResponse(200, "Cloud account connected")
    } catch {
      if (this.isCurrent(pending)) this.finish(pending, { status: "error", error: "Cloud OAuth exchange failed" })
      return callbackResponse(400, "Cloud OAuth exchange failed")
    }
  }

  status(server: string): CloudOAuthStatus {
    const origin = normalizeServerOrigin(server)
    const transient = this.#statuses.get(origin)
    if (transient && transient.status !== "connected") return transient
    const credential = this.#store.get(origin)
    if (credential)
      return {
        status: "connected",
        expiresAt: credential.expiresAt,
        ...(credential.accountLabel ? { accountLabel: credential.accountLabel } : {}),
      }
    return this.#statuses.get(origin) ?? { status: "disconnected" }
  }

  async accessToken(server: string): Promise<string> {
    const origin = normalizeServerOrigin(server)
    if (
      this.#disconnecting.has(origin) ||
      this.#authorizing?.serverOrigin === origin ||
      this.#pending?.serverOrigin === origin
    )
      throw new Error("Cloud authorization is changing")
    const current = this.#store.get(origin)
    if (!current) throw new Error("Cloud account is not connected")
    if (current.expiresAt > this.#options.now() + 5_000) return current.accessToken
    let refresh = this.#refreshes.get(origin)
    if (!refresh) {
      refresh = this.refresh(origin, current).finally(() => this.#refreshes.delete(origin))
      this.#refreshes.set(origin, refresh)
    }
    return (await refresh).accessToken
  }

  async remove(server: string) {
    const origin = normalizeServerOrigin(server)
    if (this.#disconnecting.has(origin)) throw new Error("Cloud disconnect is already pending")
    this.#disconnecting.add(origin)
    const version = this.bump(origin)
    if (this.#pending?.serverOrigin === origin) this.finish(this.#pending, { status: "cancelled" })
    const credential = this.#store.get(origin)
    try {
      if (credential) {
        const metadata = await this.discover(origin)
        await this.revoke(metadata, credential.refreshToken)
      }
    } finally {
      try {
        if (credential) await this.mutate(origin, () => this.#store.remove(origin, credential))
        if (version === this.version(origin)) this.#statuses.delete(origin)
      } finally {
        this.#disconnecting.delete(origin)
      }
    }
  }

  cancel(id: string) {
    if (this.#pending?.id !== id) return false
    this.bump(this.#pending.serverOrigin)
    this.finish(this.#pending, { status: "cancelled" })
    return true
  }

  async dispose() {
    this.#disposed = true
    if (this.#authorizing) this.bump(this.#authorizing.serverOrigin)
    if (this.#pending) {
      this.bump(this.#pending.serverOrigin)
      this.finish(this.#pending, { status: "cancelled" })
    }
    await Promise.allSettled([...this.#refreshes.values(), ...this.#mutations.values()])
  }

  private async discover(origin: string): Promise<OAuthMetadata> {
    try {
      const response = await this.request(`${origin}/api/auth/config`)
      const value = await parseJson(response)
      const config = isRecord(value) && isRecord(value.oauth) ? value.oauth : undefined
      const authorizationEndpoint = stringField(config, "authorizationEndpoint")
      const tokenEndpoint = stringField(config, "tokenEndpoint")
      const revocationEndpoint = stringField(config, "revocationEndpoint")
      const clientId = this.#options.clientId ?? stringField(config, "clientId")
      if (!authorizationEndpoint || !tokenEndpoint || !revocationEndpoint || !clientId)
        throw new Error("invalid metadata")
      for (const endpoint of [authorizationEndpoint, tokenEndpoint, revocationEndpoint]) {
        if (validateHttpUrl(endpoint).origin !== origin) throw new Error("invalid metadata")
      }
      return { authorizationEndpoint, tokenEndpoint, revocationEndpoint, clientId }
    } catch {
      throw new Error("Cloud OAuth metadata is unavailable")
    }
  }

  private async exchange(attempt: PendingAttempt, code: string) {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: attempt.metadata.clientId,
      redirect_uri: attempt.redirectUri,
      code_verifier: attempt.verifier,
    })
    const response = await this.request(attempt.metadata.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    })
    return tokenCredential(await parseJson(response), this.#options.now())
  }

  private async refresh(origin: string, current: CloudOAuthCredential) {
    const version = this.version(origin)
    try {
      const metadata = await this.discover(origin)
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
        client_id: metadata.clientId,
      })
      const response = await this.request(metadata.tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      })
      const credential = tokenCredential(await parseJson(response), this.#options.now(), current)
      const committed = await this.mutate(origin, async () => {
        if (
          version !== this.version(origin) ||
          this.#disconnecting.has(origin) ||
          !sameCredential(this.#store.get(origin), current)
        )
          return false
        await this.#store.set(origin, credential)
        if (version === this.version(origin)) return true
        await this.#store.remove(origin, credential)
        return false
      })
      if (!committed) {
        await this.revoke(metadata, credential.refreshToken).catch(() => undefined)
        throw new Error("Cloud OAuth refresh was cancelled")
      }
      return credential
    } catch (error) {
      if (error instanceof OAuthResponseError && error.invalidGrant) {
        const removed = await this.mutate(origin, () => this.#store.remove(origin, current))
        if (removed && version === this.version(origin)) this.#statuses.set(origin, { status: "disconnected" })
      }
      throw new Error("Cloud OAuth refresh failed")
    }
  }

  private finish(attempt: PendingAttempt, status: CloudOAuthStatus) {
    clearTimeout(attempt.timer)
    if (this.#pending?.id === attempt.id) this.#pending = undefined
    this.#statuses.set(attempt.serverOrigin, status)
  }

  private isCurrent(attempt: PendingAttempt) {
    return this.#pending?.id === attempt.id && attempt.version === this.version(attempt.serverOrigin)
  }

  private version(origin: string) {
    return this.#versions.get(origin) ?? 0
  }

  private bump(origin: string) {
    const version = this.version(origin) + 1
    this.#versions.set(origin, version)
    return version
  }

  private async revoke(metadata: OAuthMetadata, refreshToken: string) {
    const response = await this.request(metadata.revocationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }),
    })
    if (!response.ok) throw new Error("Cloud OAuth revocation could not be confirmed")
  }

  private mutate<Result>(origin: string, mutation: () => Result | Promise<Result>) {
    const previous = this.#mutations.get(origin) ?? Promise.resolve()
    const result = previous.then(mutation, mutation)
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    this.#mutations.set(origin, settled)
    void settled.then(() => {
      if (this.#mutations.get(origin) === settled) this.#mutations.delete(origin)
    })
    return result
  }

  private request(input: string, init: RequestInit = {}) {
    return this.#options.fetch(input, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT),
    })
  }
}

const normalizeServerOrigin = (value: string) => {
  const url = new URL(value)
  const secure = url.protocol === "https:"
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if ((!secure && !loopback) || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new Error("Cloud server must be an exact HTTPS or loopback HTTP origin")
  return url.origin
}
const validateCallbackOrigin = (value: string) => {
  const url = validateHttpUrl(value)
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !url.port ||
    url.pathname !== "/api/auth/cloud/oauth/callback" ||
    url.search ||
    url.hash
  )
    throw new Error("OAuth callback is invalid")
  return url.href
}
const validateHttpUrl = (value: string) => {
  const url = new URL(value)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("OAuth endpoint is invalid")
  return url
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const stringField = (value: unknown, key: string) =>
  isRecord(value) && typeof value[key] === "string" && value[key].length > 0 && value[key].length <= MAX_TOKEN_LENGTH
    ? value[key]
    : undefined
const requireBounded = (value: string) => {
  if (value.length > MAX_JSON_BYTES) throw new Error("Cloud credentials are invalid")
  return value
}
const parseJson = async (response: Response) => {
  const declaredLength = Number(response.headers.get("content-length"))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BYTES) throw new Error("OAuth response is too large")
  const reader = response.body?.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let text = ""
  let bytes = 0
  while (reader) {
    const result = await reader.read()
    if (result.done) break
    bytes += result.value.byteLength
    if (bytes > MAX_JSON_BYTES) {
      await reader.cancel()
      throw new Error("OAuth response is too large")
    }
    text += decoder.decode(result.value, { stream: true })
  }
  try {
    const value = JSON.parse(text + decoder.decode()) as unknown
    if (!response.ok) throw new OAuthResponseError(isRecord(value) && value.error === "invalid_grant")
    return value
  } catch (error) {
    if (error instanceof OAuthResponseError) throw error
    if (!response.ok) throw new OAuthResponseError(false)
    throw new Error("OAuth response is invalid")
  }
}
function parseCredential(value: unknown): CloudOAuthCredential | undefined {
  try {
    assertCredential(value)
    return value
  } catch {
    return undefined
  }
}
const sameCredential = (left: CloudOAuthCredential | undefined, right: CloudOAuthCredential) =>
  left?.accessToken === right.accessToken &&
  left.refreshToken === right.refreshToken &&
  left.expiresAt === right.expiresAt &&
  left.accountLabel === right.accountLabel
function assertCredential(value: unknown): asserts value is CloudOAuthCredential {
  if (
    !isRecord(value) ||
    typeof value.accessToken !== "string" ||
    typeof value.refreshToken !== "string" ||
    value.accessToken.length > MAX_TOKEN_LENGTH ||
    value.refreshToken.length > MAX_TOKEN_LENGTH ||
    typeof value.expiresAt !== "number" ||
    !Number.isFinite(value.expiresAt) ||
    value.expiresAt < 0 ||
    (value.accountLabel !== undefined &&
      (typeof value.accountLabel !== "string" || value.accountLabel.length > MAX_LABEL_LENGTH))
  )
    throw new Error("Credential is invalid")
}
const tokenCredential = (value: unknown, now: number, prior?: CloudOAuthCredential) => {
  if (!isRecord(value)) throw new Error("Token response is invalid")
  const accessToken = stringField(value, "access_token")
  const refreshToken = stringField(value, "refresh_token") ?? prior?.refreshToken
  const expiresIn = value.expires_in
  if (
    !accessToken ||
    !refreshToken ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn < 1 ||
    expiresIn > 31_536_000
  )
    throw new Error("Token response is invalid")
  const label = stringField(value, "account_label") ?? prior?.accountLabel
  return { accessToken, refreshToken, expiresAt: now + expiresIn * 1_000, ...(label ? { accountLabel: label } : {}) }
}
const callbackResponse = (status: number, message: string) =>
  new Response(
    status < 400
      ? oauthCallbackPage.success("Magi is now connected to your cloud account.")
      : oauthCallbackPage.error(message, "Magi couldn't finish connecting to your cloud account."),
    { status, headers: oauthCallbackHeaders() },
  )
