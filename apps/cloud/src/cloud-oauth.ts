import { createHash, randomBytes } from "node:crypto"
import { Pool, type PoolClient, type PoolConfig } from "pg"
import { mobileOAuthClientId, mobileOAuthRedirectUri } from "@magi/chat/contracts"

export interface OAuthAccount {
  readonly uid: string
  readonly email?: string
  readonly displayName?: string
}

export interface AuthorizationCodeRequest {
  readonly clientId: string
  readonly redirectUri: string
  readonly codeChallenge: string
  readonly account: OAuthAccount
}

export interface OAuthTokenResponse {
  readonly tokenType: "Bearer"
  readonly accessToken: string
  readonly expiresIn: number
  readonly refreshToken: string
  readonly account: OAuthAccount
}

export class CloudOAuthError extends Error {
  override readonly name = "CloudOAuthError"

  constructor(
    readonly code: "invalid_request" | "invalid_grant" | "invalid_client" | "invalid_token",
    message = "The OAuth request could not be completed",
    readonly status: 400 | 401 = code === "invalid_token" ? 401 : 400,
  ) {
    super(message)
  }
}

export interface StoredAuthorizationCode {
  readonly hash: string
  readonly clientId: string
  readonly redirectUri: string
  readonly codeChallenge: string
  readonly account: OAuthAccount
  readonly expiresAt: number
}

export interface StoredAccessToken {
  readonly hash: string
  readonly familyId: string
  readonly clientId: string
  readonly account: OAuthAccount
  readonly expiresAt: number
}

export interface StoredRefreshToken {
  readonly hash: string
  readonly familyId: string
  readonly clientId: string
  readonly account: OAuthAccount
  readonly expiresAt: number
}

interface MutableTokenState {
  used?: boolean
  revoked?: boolean
}

export interface OAuthStore {
  createCode(record: StoredAuthorizationCode): Promise<void>
  consumeCode(hash: string): Promise<StoredAuthorizationCode | undefined>
  createTokenPair(access: StoredAccessToken, refresh: StoredRefreshToken): Promise<void>
  rotateRefresh(
    oldHash: string,
    access: Omit<StoredAccessToken, "account" | "clientId" | "familyId">,
    refresh: Omit<StoredRefreshToken, "account" | "clientId" | "familyId">,
    now: number,
    clientId: string,
  ): Promise<{ readonly account?: OAuthAccount; readonly reused: boolean }>
  revokeToken(hash: string): Promise<void>
  authenticateAccess(hash: string, now: number): Promise<OAuthAccount | undefined>
  close(): Promise<void>
}

export const ACCESS_TOKEN_SECONDS = 10 * 60
export const AUTHORIZATION_CODE_SECONDS = 60
export const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60
export const MAGI_OAUTH_CLIENT_ID = "magi"

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
const tokenValue = (prefix: "magi_ac_" | "magi_at_" | "magi_rt_", bytes = 32) =>
  `${prefix}${randomBytes(bytes).toString("base64url")}`
const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const validToken = (value: string) => /^[A-Za-z0-9_-]{20,128}$/.test(value)

export const validateOAuthRedirectUri = (
  value: string,
  allowedOrigins: ReadonlyArray<string> = [],
  clientId = MAGI_OAUTH_CLIENT_ID,
) => {
  if (clientId === mobileOAuthClientId) {
    if (value !== mobileOAuthRedirectUri)
      throw new CloudOAuthError("invalid_request", "The redirect URI is not allowed")
    return value
  }
  if (clientId !== MAGI_OAUTH_CLIENT_ID) throw new CloudOAuthError("invalid_client", "The OAuth client is invalid", 401)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new CloudOAuthError("invalid_request", "The redirect URI is invalid")
  }
  if (url.username || url.password || url.search || url.hash || !["http:", "https:"].includes(url.protocol))
    throw new CloudOAuthError("invalid_request", "The redirect URI is invalid")

  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    const port = Number(url.port)
    if (
      !url.port ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65_535 ||
      url.pathname !== "/api/auth/cloud/oauth/callback"
    )
      throw new CloudOAuthError("invalid_request", "The redirect URI is not allowed")
    return url.href
  }

  if (!allowedOrigins.includes(url.origin) || url.pathname !== "/oauth/callback")
    throw new CloudOAuthError("invalid_request", "The redirect URI is not allowed")
  return url.href
}

const normalizedAccount = (account: OAuthAccount): OAuthAccount => {
  if (!account || typeof account.uid !== "string" || !account.uid.trim())
    throw new CloudOAuthError("invalid_request", "The account is invalid")
  return {
    uid: account.uid,
    ...(typeof account.email === "string" ? { email: account.email } : {}),
    ...(typeof account.displayName === "string" ? { displayName: account.displayName } : {}),
  }
}

export class InMemoryOAuthStore implements OAuthStore {
  readonly #codes = new Map<string, StoredAuthorizationCode>()
  readonly #refresh = new Map<string, StoredRefreshToken & MutableTokenState>()
  readonly #access = new Map<string, StoredAccessToken & MutableTokenState>()

  async createCode(record: StoredAuthorizationCode) {
    this.#codes.set(record.hash, record)
  }

  async consumeCode(hash: string) {
    const record = this.#codes.get(hash)
    this.#codes.delete(hash)
    return record
  }

  async createTokenPair(access: StoredAccessToken, refresh: StoredRefreshToken) {
    this.#access.set(access.hash, access)
    this.#refresh.set(refresh.hash, refresh)
  }

  async rotateRefresh(
    oldHash: string,
    access: Omit<StoredAccessToken, "account" | "clientId" | "familyId">,
    refresh: Omit<StoredRefreshToken, "account" | "clientId" | "familyId">,
    now: number,
    clientId: string,
  ) {
    const current = this.#refresh.get(oldHash)
    if (!current || current.expiresAt <= now || current.clientId !== clientId) return { reused: false }
    if (current.used || current.revoked) {
      this.#revokeFamily(current.familyId)
      return { reused: true }
    }
    current.used = true
    this.#access.set(access.hash, { ...access, familyId: current.familyId, clientId, account: current.account })
    this.#refresh.set(refresh.hash, { ...refresh, familyId: current.familyId, clientId, account: current.account })
    return { account: current.account, reused: false }
  }

  async revokeToken(hash: string) {
    const refresh = this.#refresh.get(hash)
    if (refresh) {
      this.#revokeFamily(refresh.familyId)
      return
    }
    const access = this.#access.get(hash)
    if (access) access.revoked = true
  }

  async authenticateAccess(hash: string, now: number) {
    const record = this.#access.get(hash)
    return record && !record.revoked && record.expiresAt > now ? record.account : undefined
  }

  async close() {}

  #revokeFamily(familyId: string) {
    for (const token of [...this.#refresh.values(), ...this.#access.values()])
      if (token.familyId === familyId) token.revoked = true
  }
}

export interface PostgresOAuthStoreOptions {
  readonly connectionString?: string
  readonly poolConfig?: PoolConfig
  readonly schema?: string
}

export class PostgresOAuthStore implements OAuthStore {
  static async create(options: PostgresOAuthStoreOptions = {}) {
    const schema = validateSchema(options.schema ?? "magi")
    const bootstrap = new Pool({ connectionString: options.connectionString, ...options.poolConfig })
    try {
      const client = await bootstrap.connect()
      try {
        await client.query("BEGIN")
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`magi:oauth:${schema}`])
        await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
        await client.query(`CREATE TABLE IF NOT EXISTS "${schema}".magi_oauth_tokens (
          token_hash text PRIMARY KEY,
          kind text NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
          client_id text NOT NULL,
          redirect_uri text,
          code_challenge text,
          family_id text,
          account jsonb NOT NULL,
          expires_at timestamptz NOT NULL,
          used_at timestamptz,
          revoked_at timestamptz
        )`)
        await client.query("COMMIT")
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined)
        throw error
      } finally {
        client.release()
      }
    } finally {
      await bootstrap.end()
    }
    return new PostgresOAuthStore(options, schema)
  }

  readonly #pool: Pool
  readonly #schema: string
  #closed = false

  private constructor(options: PostgresOAuthStoreOptions, schema: string) {
    this.#pool = new Pool({ connectionString: options.connectionString, ...options.poolConfig })
    this.#pool.on("error", () => undefined)
    this.#schema = schema
  }

  async createCode(record: StoredAuthorizationCode) {
    await this.#pool.query(
      `INSERT INTO "${this.#schema}".magi_oauth_tokens
       (token_hash, kind, client_id, redirect_uri, code_challenge, account, expires_at)
       VALUES ($1, 'code', $2, $3, $4, $5, $6)`,
      [
        record.hash,
        record.clientId,
        record.redirectUri,
        record.codeChallenge,
        record.account,
        new Date(record.expiresAt),
      ],
    )
  }

  async consumeCode(hash: string) {
    const result = await this.#pool.query<OAuthTokenRow>(
      `DELETE FROM "${this.#schema}".magi_oauth_tokens
       WHERE token_hash = $1 AND kind = 'code'
       RETURNING *`,
      [hash],
    )
    const row = result.rows[0]
    if (!row?.redirect_uri || !row.code_challenge) return undefined
    return {
      hash: row.token_hash,
      clientId: row.client_id,
      redirectUri: row.redirect_uri,
      codeChallenge: row.code_challenge,
      account: row.account,
      expiresAt: time(row.expires_at),
    }
  }

  async createTokenPair(access: StoredAccessToken, refresh: StoredRefreshToken) {
    const client = await this.#pool.connect()
    try {
      await client.query("BEGIN")
      await insertAccess(client, this.#schema, access)
      await insertRefresh(client, this.#schema, refresh)
      await client.query("COMMIT")
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  async rotateRefresh(
    oldHash: string,
    access: Omit<StoredAccessToken, "account" | "clientId" | "familyId">,
    refresh: Omit<StoredRefreshToken, "account" | "clientId" | "familyId">,
    now: number,
    clientId: string,
  ) {
    const client = await this.#pool.connect()
    try {
      await client.query("BEGIN")
      let found = await client.query<OAuthTokenRow>(
        `SELECT * FROM "${this.#schema}".magi_oauth_tokens
         WHERE token_hash = $1 AND kind = 'refresh'`,
        [oldHash],
      )
      let current = found.rows[0]
      if (!current || time(current.expires_at) <= now || current.client_id !== clientId) {
        await client.query("COMMIT")
        return { reused: false }
      }
      await lockTokenFamily(client, current.family_id)
      found = await client.query<OAuthTokenRow>(
        `SELECT * FROM "${this.#schema}".magi_oauth_tokens
         WHERE token_hash = $1 AND kind = 'refresh' FOR UPDATE`,
        [oldHash],
      )
      current = found.rows[0]
      if (!current || time(current.expires_at) <= now || current.client_id !== clientId) {
        await client.query("COMMIT")
        return { reused: false }
      }
      if (current.used_at || current.revoked_at) {
        await revokeFamily(client, this.#schema, current.family_id)
        await client.query("COMMIT")
        return { reused: true }
      }

      await client.query(`UPDATE "${this.#schema}".magi_oauth_tokens SET used_at = now() WHERE token_hash = $1`, [
        oldHash,
      ])
      const nextAccess = {
        ...access,
        familyId: current.family_id,
        clientId,
        account: current.account,
      }
      const nextRefresh = {
        ...refresh,
        familyId: current.family_id,
        clientId,
        account: current.account,
      }
      await insertAccess(client, this.#schema, nextAccess)
      await insertRefresh(client, this.#schema, nextRefresh)
      await client.query("COMMIT")
      return { account: current.account, reused: false }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  async revokeToken(hash: string) {
    const client = await this.#pool.connect()
    try {
      await client.query("BEGIN")
      let found = await client.query<Pick<OAuthTokenRow, "family_id" | "kind">>(
        `SELECT family_id, kind FROM "${this.#schema}".magi_oauth_tokens WHERE token_hash = $1`,
        [hash],
      )
      let token = found.rows[0]
      if (token?.kind === "refresh") {
        await lockTokenFamily(client, token.family_id)
        found = await client.query<Pick<OAuthTokenRow, "family_id" | "kind">>(
          `SELECT family_id, kind FROM "${this.#schema}".magi_oauth_tokens WHERE token_hash = $1 FOR UPDATE`,
          [hash],
        )
        token = found.rows[0]
        if (token?.kind === "refresh") await revokeFamily(client, this.#schema, token.family_id)
      } else if (token?.kind === "access")
        await client.query(`UPDATE "${this.#schema}".magi_oauth_tokens SET revoked_at = now() WHERE token_hash = $1`, [
          hash,
        ])
      await client.query("COMMIT")
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  async authenticateAccess(hash: string, now: number) {
    const result = await this.#pool.query<Pick<OAuthTokenRow, "account">>(
      `SELECT account FROM "${this.#schema}".magi_oauth_tokens
       WHERE token_hash = $1 AND kind = 'access' AND expires_at > $2 AND revoked_at IS NULL`,
      [hash, new Date(now)],
    )
    return result.rows[0]?.account
  }

  async close() {
    if (this.#closed) return
    this.#closed = true
    await this.#pool.end()
  }
}

interface OAuthTokenRow {
  readonly token_hash: string
  readonly kind: "code" | "access" | "refresh"
  readonly client_id: string
  readonly redirect_uri: string | null
  readonly code_challenge: string | null
  readonly family_id: string
  readonly account: OAuthAccount
  readonly expires_at: Date | string
  readonly used_at: Date | string | null
  readonly revoked_at: Date | string | null
}

const insertAccess = (client: PoolClient, schema: string, record: StoredAccessToken) =>
  client.query(
    `INSERT INTO "${schema}".magi_oauth_tokens
     (token_hash, kind, client_id, family_id, account, expires_at)
     VALUES ($1, 'access', $2, $3, $4, $5)`,
    [record.hash, record.clientId, record.familyId, record.account, new Date(record.expiresAt)],
  )

const insertRefresh = (client: PoolClient, schema: string, record: StoredRefreshToken) =>
  client.query(
    `INSERT INTO "${schema}".magi_oauth_tokens
     (token_hash, kind, client_id, family_id, account, expires_at)
     VALUES ($1, 'refresh', $2, $3, $4, $5)`,
    [record.hash, record.clientId, record.familyId, record.account, new Date(record.expiresAt)],
  )

const revokeFamily = (client: PoolClient, schema: string, familyId: string) =>
  client.query(
    `UPDATE "${schema}".magi_oauth_tokens SET revoked_at = now()
     WHERE kind IN ('access', 'refresh') AND family_id = $1`,
    [familyId],
  )

const lockTokenFamily = (client: PoolClient, familyId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`magi:oauth-family:${familyId}`])

const validateSchema = (schema: string) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema === "public" || schema.startsWith("pg_"))
    throw new TypeError("Invalid PostgreSQL schema name")
  return schema
}

const time = (value: Date | string) => (value instanceof Date ? value.getTime() : new Date(value).getTime())

export interface CloudOAuthOptions {
  readonly store?: OAuthStore
  readonly now?: () => number
  readonly allowedOrigins?: ReadonlyArray<string>
}

export const createCloudOAuth = (options: CloudOAuthOptions = {}) => {
  const store = options.store ?? new InMemoryOAuthStore()
  const now = options.now ?? Date.now

  const newTokenPair = (account: OAuthAccount, clientId: string, familyId = randomBytes(16).toString("base64url")) => {
    const current = now()
    const accessToken = tokenValue("magi_at_")
    const refreshToken = tokenValue("magi_rt_")
    return {
      accessToken,
      refreshToken,
      access: {
        hash: digest(accessToken),
        familyId,
        clientId,
        account,
        expiresAt: current + ACCESS_TOKEN_SECONDS * 1_000,
      },
      refresh: {
        hash: digest(refreshToken),
        familyId,
        clientId,
        account,
        expiresAt: current + REFRESH_TOKEN_SECONDS * 1_000,
      },
    }
  }

  return {
    async createAuthorizationCode(request: AuthorizationCodeRequest) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(request.codeChallenge))
        throw new CloudOAuthError("invalid_request", "The authorization request is invalid")
      const redirectUri = validateOAuthRedirectUri(request.redirectUri, options.allowedOrigins, request.clientId)
      const code = tokenValue("magi_ac_")
      const expiresAt = now() + AUTHORIZATION_CODE_SECONDS * 1_000
      await store.createCode({
        hash: digest(code),
        clientId: request.clientId,
        redirectUri,
        codeChallenge: request.codeChallenge,
        account: normalizedAccount(request.account),
        expiresAt,
      })
      return { code, expiresAt }
    },

    async exchangeCode(input: {
      readonly code: string
      readonly clientId: string
      readonly redirectUri: string
      readonly codeVerifier: string
    }): Promise<OAuthTokenResponse> {
      if (!validToken(input.code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier))
        throw new CloudOAuthError("invalid_grant", "The authorization grant is invalid")
      if (input.clientId !== MAGI_OAUTH_CLIENT_ID && input.clientId !== mobileOAuthClientId)
        throw new CloudOAuthError("invalid_client", "The OAuth client is invalid", 401)
      const redirectUri = validateOAuthRedirectUri(input.redirectUri, options.allowedOrigins, input.clientId)
      const record = await store.consumeCode(digest(input.code))
      const challenge = createHash("sha256").update(input.codeVerifier).digest("base64url")
      if (
        !record ||
        record.expiresAt <= now() ||
        record.clientId !== input.clientId ||
        record.redirectUri !== redirectUri ||
        record.codeChallenge !== challenge
      )
        throw new CloudOAuthError("invalid_grant", "The authorization grant is invalid")

      const pair = newTokenPair(record.account, record.clientId)
      await store.createTokenPair(pair.access, pair.refresh)
      return {
        tokenType: "Bearer",
        accessToken: pair.accessToken,
        expiresIn: ACCESS_TOKEN_SECONDS,
        refreshToken: pair.refreshToken,
        account: record.account,
      }
    },

    async refresh(input: { readonly refreshToken: string; readonly clientId: string }): Promise<OAuthTokenResponse> {
      if (!validToken(input.refreshToken)) throw new CloudOAuthError("invalid_grant", "The refresh grant is invalid")
      if (input.clientId !== MAGI_OAUTH_CLIENT_ID && input.clientId !== mobileOAuthClientId)
        throw new CloudOAuthError("invalid_client", "The OAuth client is invalid", 401)
      const current = now()
      const accessToken = tokenValue("magi_at_")
      const refreshToken = tokenValue("magi_rt_")
      const result = await store.rotateRefresh(
        digest(input.refreshToken),
        { hash: digest(accessToken), expiresAt: current + ACCESS_TOKEN_SECONDS * 1_000 },
        { hash: digest(refreshToken), expiresAt: current + REFRESH_TOKEN_SECONDS * 1_000 },
        current,
        input.clientId,
      )
      if (result.reused || !result.account) throw new CloudOAuthError("invalid_grant", "The refresh grant is invalid")
      return {
        tokenType: "Bearer",
        accessToken,
        expiresIn: ACCESS_TOKEN_SECONDS,
        refreshToken,
        account: result.account,
      }
    },

    async revoke(input: { readonly token: string }) {
      if (validToken(input.token)) await store.revokeToken(digest(input.token))
    },

    async authenticateAccessToken(token: string) {
      if (!validToken(token)) throw new CloudOAuthError("invalid_token", "Authentication is required")
      const account = await store.authenticateAccess(digest(token), now())
      if (!account) throw new CloudOAuthError("invalid_token", "Authentication is required")
      return account
    },

    close: () => store.close(),
  }
}

export type CloudOAuth = ReturnType<typeof createCloudOAuth>
