import { mobileOAuthClientId, mobileOAuthRedirectUri } from "@magi/chat/contracts"

export interface AuthStorage {
  readonly get: (key: string) => Promise<string | null>
  readonly set: (key: string, value: string) => Promise<void>
  readonly remove: (key: string) => Promise<void>
}

export interface CloudAuthPlatform {
  readonly storage: AuthStorage
  readonly randomToken: () => string
  readonly sha256: (value: string) => Promise<string>
  readonly openBrowser: (url: string, callback: string) => Promise<string | undefined>
  readonly fetch: (
    url: string,
    init: {
      readonly method?: string
      readonly headers?: Record<string, string>
      readonly body?: string
      readonly credentials: "omit"
      readonly redirect: "error"
      readonly signal: AbortSignal
    },
  ) => Promise<{ readonly ok: boolean; readonly status: number; readonly json: () => Promise<unknown> }>
  readonly now?: () => number
}

export interface CloudAccount {
  readonly origin: string
  readonly label?: string
}

interface RefreshCredential {
  readonly token: string
  readonly pending: boolean
  readonly label?: string
}

export class CloudSignInError extends Error {
  constructor(
    readonly code:
      | "invalid_server"
      | "invalid_configuration"
      | "invalid_callback"
      | "reconnect_required"
      | "request_failed",
  ) {
    super(
      {
        invalid_server: "Enter a complete HTTPS Magi Cloud origin without a path, query, or fragment.",
        invalid_configuration: "The cloud returned an invalid OAuth configuration.",
        invalid_callback: "The sign-in callback was not accepted. Start sign-in again.",
        reconnect_required: "This session needs a fresh sign-in. Its refresh request will not be replayed.",
        request_failed: "Could not complete the cloud request. Check your connection and try again.",
      }[code],
    )
    this.name = "CloudSignInError"
  }
}

export const normalizeCloudOrigin = (value: string) => {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
      throw new Error()
    return url.origin
  } catch {
    throw new CloudSignInError("invalid_server")
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const tokenPattern = /^magi_(?:at|rt)_[A-Za-z0-9_-]{20,128}$/

export const parseMobileCallback = (value: string, state: string) => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new CloudSignInError("invalid_callback")
  }
  const expected = new URL(mobileOAuthRedirectUri)
  if (
    url.protocol !== expected.protocol ||
    url.host !== expected.host ||
    url.pathname !== expected.pathname ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.get("state") !== state ||
    url.searchParams.getAll("code").length !== 1 ||
    !/^[A-Za-z0-9_-]{20,128}$/.test(url.searchParams.get("code") ?? "") ||
    [...url.searchParams.keys()].some((key) => key !== "code" && key !== "state")
  )
    throw new CloudSignInError("invalid_callback")
  return url.searchParams.get("code")!
}

export const createCloudSession = (server: string, platform: CloudAuthPlatform) => {
  const origin = normalizeCloudOrigin(server)
  const now = platform.now ?? Date.now
  const key = async () => `magi.cloud.${await platform.sha256(origin)}`
  let access: { token: string; expiresAt: number; label?: string } | undefined
  let queue: Promise<unknown> = Promise.resolve()
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work)
    queue = result.catch(() => undefined)
    return result
  }
  const account = (): CloudAccount => ({ origin, label: access?.label })

  const request = async (
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) => {
    try {
      return await platform.fetch(new URL(path, origin).href, {
        ...init,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new CloudSignInError("request_failed")
    }
  }
  const json = async (response: Awaited<ReturnType<CloudAuthPlatform["fetch"]>>): Promise<unknown> => {
    try {
      return await response.json()
    } catch {
      throw new CloudSignInError("request_failed")
    }
  }
  const readCredential = async (): Promise<RefreshCredential | undefined> => {
    const raw = await platform.storage.get(await key())
    if (!raw) return
    try {
      const value: unknown = JSON.parse(raw)
      if (
        !record(value) ||
        typeof value.token !== "string" ||
        !tokenPattern.test(value.token) ||
        !value.token.startsWith("magi_rt_") ||
        typeof value.pending !== "boolean" ||
        (value.label !== undefined && typeof value.label !== "string")
      )
        throw new Error()
      return { token: value.token, pending: value.pending, label: value.label as string | undefined }
    } catch {
      throw new CloudSignInError("reconnect_required")
    }
  }
  const writeCredential = async (value: RefreshCredential) => platform.storage.set(await key(), JSON.stringify(value))
  const revoke = async (token: string) => {
    const response = await request("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    })
    if (!response.ok) throw new CloudSignInError("request_failed")
  }
  const exchange = async (fields: Record<string, string>) => {
    const response = await request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: mobileOAuthClientId, ...fields }).toString(),
    })
    if (!response.ok)
      throw new CloudSignInError(
        response.status === 400 || response.status === 401 ? "reconnect_required" : "request_failed",
      )
    const value = await json(response)
    if (
      !record(value) ||
      value.token_type !== "Bearer" ||
      typeof value.access_token !== "string" ||
      !value.access_token.startsWith("magi_at_") ||
      !tokenPattern.test(value.access_token) ||
      typeof value.refresh_token !== "string" ||
      !value.refresh_token.startsWith("magi_rt_") ||
      !tokenPattern.test(value.refresh_token) ||
      typeof value.expires_in !== "number" ||
      !Number.isSafeInteger(value.expires_in) ||
      value.expires_in < 1 ||
      value.expires_in > 3_600 ||
      (value.account_label !== undefined &&
        (typeof value.account_label !== "string" || value.account_label.length > 512))
    )
      throw new CloudSignInError("request_failed")
    const label = value.account_label as string | undefined
    try {
      await writeCredential({ token: value.refresh_token, pending: false, label })
    } catch {
      // Do not expose an access credential whose rotating refresh token was not saved.
      await revoke(value.refresh_token).catch(() => undefined)
      throw new CloudSignInError("request_failed")
    }
    access = { token: value.access_token, expiresAt: now() + value.expires_in * 1_000, label }
  }
  const refresh = async () => {
    if (access && access.expiresAt > now() + 30_000) return access.token
    access = undefined
    const saved = await readCredential()
    if (!saved) return
    if (saved.pending) throw new CloudSignInError("reconnect_required")
    // Persist intent before the request. A lost response or process death must not
    // replay a rotating token and revoke the entire server-side family.
    await writeCredential({ ...saved, pending: true })
    await exchange({ grant_type: "refresh_token", refresh_token: saved.token })
    return access!.token
  }

  return {
    origin,
    getAccessToken: () => serialize(refresh),
    restore: () => serialize(async () => ((await refresh()) ? account() : undefined)),
    signIn: () =>
      serialize(async () => {
        const configurationResponse = await request("/api/auth/config")
        if (!configurationResponse.ok) throw new CloudSignInError("request_failed")
        const configuration = await json(configurationResponse)
        if (
          !record(configuration) ||
          configuration.mode !== "cloud" ||
          !record(configuration.server) ||
          configuration.server.origin !== origin ||
          !record(configuration.oauth) ||
          configuration.oauth.authorizationEndpoint !== `${origin}/oauth/authorize` ||
          configuration.oauth.tokenEndpoint !== `${origin}/oauth/token` ||
          configuration.oauth.revocationEndpoint !== `${origin}/oauth/revoke`
        )
          throw new CloudSignInError("invalid_configuration")

        const verifier = platform.randomToken()
        const state = platform.randomToken()
        const challenge = await platform.sha256(verifier)
        const url = new URL(configuration.oauth.authorizationEndpoint)
        url.search = new URLSearchParams({
          response_type: "code",
          client_id: mobileOAuthClientId,
          redirect_uri: mobileOAuthRedirectUri,
          code_challenge_method: "S256",
          code_challenge: challenge,
          state,
        }).toString()
        const started = now()
        const callback = await platform.openBrowser(url.href, mobileOAuthRedirectUri)
        if (!callback) return
        if (now() - started > 10 * 60_000) throw new CloudSignInError("invalid_callback")
        const code = parseMobileCallback(callback, state)
        const previous = await readCredential().catch((error: unknown) => {
          if (error instanceof CloudSignInError && error.code === "reconnect_required") return undefined
          throw error
        })
        if (previous) await revoke(previous.token)
        access = undefined
        await platform.storage.remove(await key())
        await exchange({
          grant_type: "authorization_code",
          code,
          redirect_uri: mobileOAuthRedirectUri,
          code_verifier: verifier,
        })
        return account()
      }),
    signOut: () =>
      serialize(async () => {
        access = undefined
        const saved = await readCredential()
        if (saved) await revoke(saved.token)
        await platform.storage.remove(await key())
      }),
  }
}

export type CloudSession = ReturnType<typeof createCloudSession>
