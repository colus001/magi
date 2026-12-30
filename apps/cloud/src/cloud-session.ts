import { randomBytes, timingSafeEqual } from "node:crypto"
import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app"
import { getAuth } from "firebase-admin/auth"

const SESSION_COOKIE = "__session"
const CSRF_COOKIE = "magi_csrf"
const CSRF_HEADER = "x-csrf-token"
const AUTH_MAX_AGE_SECONDS = 5 * 60
const MIN_SESSION_SECONDS = 5 * 60
const MAX_SESSION_SECONDS = 14 * 24 * 60 * 60
const DEFAULT_SESSION_SECONDS = 5 * 24 * 60 * 60
const CONNECTION_GRANT_MILLISECONDS = 2 * 60 * 1000
const MAX_CONNECTION_GRANTS = 1024

export interface FirebaseToken {
  readonly uid: string
  readonly email?: string
  readonly name?: string
  readonly auth_time?: number
}

export interface FirebaseSessionVerifier {
  verifyIdToken(idToken: string, checkRevoked: true): Promise<FirebaseToken>
  createCustomToken(uid: string): Promise<string>
  createSessionCookie(idToken: string, options: { readonly expiresIn: number }): Promise<string>
  verifySessionCookie(sessionCookie: string, checkRevoked: true): Promise<FirebaseToken>
}

export interface CloudSessionOptions {
  readonly verifier: FirebaseSessionVerifier
  readonly now?: () => number
  readonly random?: () => string
  readonly sessionSeconds?: number
  readonly secureCookies?: boolean
}

export interface Account {
  readonly uid: string
  readonly email?: string
  readonly displayName?: string
}

export type AuthErrorCode =
  | "auth_invalid_request"
  | "auth_invalid_credentials"
  | "auth_session_invalid"
  | "auth_csrf_invalid"

export class CloudAuthError extends Error {
  override readonly name = "CloudAuthError"

  constructor(
    readonly code: AuthErrorCode,
    message: string,
    readonly status: 400 | 401 | 403 = 401,
  ) {
    super(message)
  }
}

export const createDefaultFirebaseAdminVerifier = (
  environment: Readonly<Record<string, string | undefined>> = process.env,
): FirebaseSessionVerifier => {
  const serviceAccount = environment.MAGI_FIREBASE_SERVICE_ACCOUNT_JSON?.trim()
  const credential = serviceAccount ? cert(parseFirebaseServiceAccount(serviceAccount)) : applicationDefault()
  const app = getApps()[0] ?? initializeApp({ credential })
  const auth = getAuth(app)
  return {
    verifyIdToken: (token, checkRevoked) => auth.verifyIdToken(token, checkRevoked),
    createCustomToken: (uid) => auth.createCustomToken(uid),
    createSessionCookie: (token, options) => auth.createSessionCookie(token, options),
    verifySessionCookie: (cookie, checkRevoked) => auth.verifySessionCookie(cookie, checkRevoked),
  }
}

export const parseFirebaseServiceAccount = (value: string) => {
  try {
    const parsed: unknown = JSON.parse(value)
    if (
      !isRecord(parsed) ||
      typeof parsed.project_id !== "string" ||
      !parsed.project_id.trim() ||
      typeof parsed.client_email !== "string" ||
      !parsed.client_email.trim() ||
      typeof parsed.private_key !== "string" ||
      !parsed.private_key.trim()
    )
      throw new Error()
    return {
      projectId: parsed.project_id,
      clientEmail: parsed.client_email,
      privateKey: parsed.private_key,
    }
  } catch {
    throw new Error("MAGI_FIREBASE_SERVICE_ACCOUNT_JSON is invalid")
  }
}

export const createCloudSessionAuth = (options: CloudSessionOptions) => {
  const now = options.now ?? Date.now
  const random = options.random ?? (() => randomBytes(32).toString("base64url"))
  const connectionGrants = new Map<
    string,
    { readonly uid: string; readonly origin: string; readonly expiresAt: number }
  >()
  const sessionSeconds = options.sessionSeconds ?? DEFAULT_SESSION_SECONDS
  if (!Number.isInteger(sessionSeconds) || sessionSeconds < MIN_SESSION_SECONDS || sessionSeconds > MAX_SESSION_SECONDS)
    throw new RangeError("sessionSeconds must be between 5 minutes and 14 days")

  const serialize = (name: string, value: string, maxAge: number, httpOnly: boolean) =>
    `${name}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; SameSite=Lax${
      httpOnly ? "; HttpOnly" : ""
    }${options.secureCookies === false ? "" : "; Secure"}`

  const account = (token: FirebaseToken): Account => ({
    uid: token.uid,
    ...(token.email ? { email: token.email } : {}),
    ...(token.name ? { displayName: token.name } : {}),
  })

  const exchange = async (request: Request): Promise<Response> => {
    if (request.method !== "POST")
      throw new CloudAuthError("auth_invalid_request", "Authentication exchange requires POST", 400)
    let body: unknown
    try {
      if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error()
      body = await request.json()
    } catch {
      throw new CloudAuthError("auth_invalid_request", "A JSON Firebase ID token is required", 400)
    }
    const idToken = isRecord(body) && typeof body.idToken === "string" ? body.idToken : undefined
    if (!idToken?.trim()) throw new CloudAuthError("auth_invalid_request", "A Firebase ID token is required", 400)

    let verified: FirebaseToken
    try {
      verified = await options.verifier.verifyIdToken(idToken, true)
    } catch {
      throw new CloudAuthError("auth_invalid_credentials", "The Firebase ID token is invalid", 401)
    }
    const currentSeconds = now() / 1000
    if (
      typeof verified.auth_time !== "number" ||
      currentSeconds - verified.auth_time > AUTH_MAX_AGE_SECONDS ||
      verified.auth_time > currentSeconds + 30
    )
      throw new CloudAuthError("auth_invalid_credentials", "Recent authentication is required", 401)

    let sessionCookie: string
    try {
      sessionCookie = await options.verifier.createSessionCookie(idToken, { expiresIn: sessionSeconds * 1000 })
    } catch {
      throw new CloudAuthError("auth_invalid_credentials", "The Firebase session could not be created", 401)
    }
    const csrf = random()
    const response = Response.json({ account: account(verified) })
    response.headers.append("Set-Cookie", serialize(SESSION_COOKIE, sessionCookie, sessionSeconds, true))
    response.headers.append("Set-Cookie", serialize(CSRF_COOKIE, csrf, sessionSeconds, false))
    return response
  }

  const authenticate = async (request: Request): Promise<Account> => {
    const authorization = request.headers.get("authorization")
    if (authorization) {
      const match = authorization.match(/^Bearer ([^\s]+)$/i)
      if (!match) throw new CloudAuthError("auth_invalid_credentials", "Authentication is required", 401)
      try {
        return account(await options.verifier.verifyIdToken(match[1]!, true))
      } catch {
        throw new CloudAuthError("auth_invalid_credentials", "Authentication is required", 401)
      }
    }
    const cookie = readCookie(request.headers.get("cookie"), SESSION_COOKIE)
    if (!cookie) throw new CloudAuthError("auth_session_invalid", "Authentication is required", 401)
    try {
      return account(await options.verifier.verifySessionCookie(cookie, true))
    } catch {
      throw new CloudAuthError("auth_session_invalid", "Authentication is required", 401)
    }
  }

  const requireCsrf = (request: Request) => {
    if (request.headers.get("authorization")?.match(/^Bearer [^\s]+$/i)) return
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return
    const cookie = readCookie(request.headers.get("cookie"), CSRF_COOKIE)
    const header = request.headers.get(CSRF_HEADER)
    if (!cookie || !header || !constantTimeEqual(cookie, header))
      throw new CloudAuthError("auth_csrf_invalid", "CSRF validation failed", 403)
  }

  const logout = (): Response => {
    const response = new Response(null, { status: 204 })
    response.headers.append("Set-Cookie", serialize(SESSION_COOKIE, "", 0, true))
    response.headers.append("Set-Cookie", serialize(CSRF_COOKIE, "", 0, false))
    return response
  }

  const createConnectionGrant = (uid: string, origin: string) => {
    const current = now()
    for (const [grant, connection] of connectionGrants)
      if (connection.expiresAt <= current) connectionGrants.delete(grant)
    if (connectionGrants.size >= MAX_CONNECTION_GRANTS) connectionGrants.delete(connectionGrants.keys().next().value!)
    const grant = random()
    connectionGrants.set(grant, { uid, origin, expiresAt: current + CONNECTION_GRANT_MILLISECONDS })
    return grant
  }

  const exchangeConnectionGrant = async (grant: string, origin: string) => {
    const connection = connectionGrants.get(grant)
    connectionGrants.delete(grant)
    if (!connection || connection.origin !== origin || connection.expiresAt <= now())
      throw new CloudAuthError("auth_invalid_credentials", "The cloud connection has expired", 401)
    return options.verifier.createCustomToken(connection.uid)
  }

  return {
    exchange,
    authenticate,
    createConnectionGrant,
    exchangeConnectionGrant,
    requireCsrf,
    logout,
  }
}

const readCookie = (header: string | null, name: string) => {
  const part = header
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${name}=`))
  const value = part?.slice(name.length + 1)
  return value
    ?.replace(/\+/g, " ")
    .replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
}

const constantTimeEqual = (left: string, right: string) => {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
