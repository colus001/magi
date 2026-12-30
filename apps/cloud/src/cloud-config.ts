import { Buffer } from "node:buffer"
import { attachmentPolicy } from "@magi/storage"

export interface CloudConfiguration {
  readonly serverName: string
  readonly hostname: string
  readonly port: number
  readonly origin: string
  readonly allowedHosts: ReadonlyArray<string>
  readonly allowedOrigins: ReadonlyArray<string>
  readonly connectionString: string
  readonly credentialKey: Uint8Array
  readonly attachmentDirectory: string
  readonly schema: string
  readonly maxRuntimes: number
  readonly runtimeIdleMs: number
  readonly maxConcurrentRequests: number
  readonly maxConcurrentRequestsPerUser: number
  readonly maxConcurrentRuns: number
  readonly maxConcurrentRunsPerUser: number
  readonly maxConcurrentTools: number
  readonly maxConcurrentToolsPerUser: number
  readonly maxConcurrentStorage: number
  readonly maxConcurrentStoragePerUser: number
  readonly maxAttachmentBytesPerUser: number
  readonly maxAttachmentsPerUser: number
  readonly maxVideoBytes: number
  readonly mediaRetentionSeconds: number
  readonly firebase: {
    readonly apiKey: string
    readonly authDomain: string
    readonly projectId: string
    readonly appId: string
  }
}

export const readCloudConfiguration = (
  environment: Readonly<Record<string, string | undefined>> = process.env,
): CloudConfiguration => {
  const origin = required(environment, "MAGI_CLOUD_ORIGIN")
  const originUrl = parseHttpUrl(origin, "MAGI_CLOUD_ORIGIN")
  if (originUrl.pathname !== "/" || originUrl.search || originUrl.hash || originUrl.username || originUrl.password)
    throw new Error("MAGI_CLOUD_ORIGIN must contain only an HTTP(S) origin")
  if (originUrl.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(originUrl.hostname))
    throw new Error("MAGI_CLOUD_ORIGIN must use HTTPS unless it is loopback")
  const connectionString = required(environment, "MAGI_CLOUD_POSTGRES_URL")
  const databaseUrl = parseUrl(connectionString, "MAGI_CLOUD_POSTGRES_URL")
  if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol))
    throw new Error("MAGI_CLOUD_POSTGRES_URL must use PostgreSQL")
  const encodedKey = required(environment, "MAGI_CLOUD_CREDENTIAL_KEY")
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encodedKey))
    throw new Error("MAGI_CLOUD_CREDENTIAL_KEY must be a base64-encoded 32-byte key")
  const credentialKey = Buffer.from(encodedKey, "base64")
  if (credentialKey.byteLength !== 32 || credentialKey.toString("base64") !== encodedKey)
    throw new Error("MAGI_CLOUD_CREDENTIAL_KEY must be a base64-encoded 32-byte key")
  const attachmentDirectory = required(environment, "MAGI_CLOUD_ATTACHMENT_DIR")
  const schema = environment.MAGI_CLOUD_POSTGRES_SCHEMA?.trim() || "magi"
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema === "public" || schema.startsWith("pg_"))
    throw new Error("MAGI_CLOUD_POSTGRES_SCHEMA is invalid")

  const extraOrigins = list(environment.MAGI_CLOUD_ALLOWED_ORIGINS).map(
    (value) => parseHttpUrl(value, "MAGI_CLOUD_ALLOWED_ORIGINS").origin,
  )
  const extraHosts = list(environment.MAGI_CLOUD_ALLOWED_HOSTS)
  return {
    serverName: environment.MAGI_SERVER_NAME?.trim() || "Magi Cloud",
    hostname: environment.MAGI_CLOUD_HOST?.trim() || "0.0.0.0",
    port: positiveInteger(environment.MAGI_CLOUD_PORT ?? environment.PORT, 4124, "MAGI_CLOUD_PORT"),
    origin: originUrl.origin,
    allowedHosts: [...new Set([originUrl.hostname, "127.0.0.1", "localhost", "[::1]", ...extraHosts])],
    allowedOrigins: [...new Set([originUrl.origin, ...extraOrigins])],
    connectionString,
    credentialKey,
    attachmentDirectory,
    schema,
    maxRuntimes: positiveInteger(environment.MAGI_CLOUD_MAX_RUNTIMES, 16, "MAGI_CLOUD_MAX_RUNTIMES"),
    runtimeIdleMs:
      positiveInteger(environment.MAGI_CLOUD_RUNTIME_IDLE_SECONDS, 900, "MAGI_CLOUD_RUNTIME_IDLE_SECONDS") * 1_000,
    maxConcurrentRequests: positiveInteger(
      environment.MAGI_CLOUD_MAX_CONCURRENT_REQUESTS,
      128,
      "MAGI_CLOUD_MAX_CONCURRENT_REQUESTS",
    ),
    maxConcurrentRequestsPerUser: positiveInteger(
      environment.MAGI_CLOUD_MAX_CONCURRENT_REQUESTS_PER_USER,
      32,
      "MAGI_CLOUD_MAX_CONCURRENT_REQUESTS_PER_USER",
    ),
    maxConcurrentRuns: positiveInteger(environment.MAGI_CLOUD_MAX_CONCURRENT_RUNS, 8, "MAGI_CLOUD_MAX_CONCURRENT_RUNS"),
    maxConcurrentRunsPerUser: positiveInteger(
      environment.MAGI_CLOUD_MAX_CONCURRENT_RUNS_PER_USER,
      2,
      "MAGI_CLOUD_MAX_CONCURRENT_RUNS_PER_USER",
    ),
    maxConcurrentTools: positiveInteger(
      environment.MAGI_CLOUD_MAX_CONCURRENT_TOOLS,
      8,
      "MAGI_CLOUD_MAX_CONCURRENT_TOOLS",
    ),
    maxConcurrentToolsPerUser: positiveInteger(
      environment.MAGI_CLOUD_MAX_CONCURRENT_TOOLS_PER_USER,
      2,
      "MAGI_CLOUD_MAX_CONCURRENT_TOOLS_PER_USER",
    ),
    maxConcurrentStorage: positiveInteger(
      environment.MAGI_CLOUD_MAX_CONCURRENT_STORAGE,
      4,
      "MAGI_CLOUD_MAX_CONCURRENT_STORAGE",
    ),
    maxConcurrentStoragePerUser: positiveInteger(
      environment.MAGI_CLOUD_MAX_CONCURRENT_STORAGE_PER_USER,
      2,
      "MAGI_CLOUD_MAX_CONCURRENT_STORAGE_PER_USER",
    ),
    maxAttachmentBytesPerUser: positiveInteger(
      environment.MAGI_CLOUD_MAX_ATTACHMENT_BYTES_PER_USER,
      2 * 1024 * 1024 * 1024,
      "MAGI_CLOUD_MAX_ATTACHMENT_BYTES_PER_USER",
    ),
    maxAttachmentsPerUser: positiveInteger(
      environment.MAGI_CLOUD_MAX_ATTACHMENTS_PER_USER,
      512,
      "MAGI_CLOUD_MAX_ATTACHMENTS_PER_USER",
    ),
    maxVideoBytes: attachmentPolicy(
      environment.MAGI_MAX_VIDEO_BYTES === undefined ? undefined : Number(environment.MAGI_MAX_VIDEO_BYTES),
    ).maxVideoBytes,
    mediaRetentionSeconds: attachmentPolicy(
      undefined,
      environment.MAGI_MEDIA_RETENTION_SECONDS === undefined
        ? undefined
        : Number(environment.MAGI_MEDIA_RETENTION_SECONDS),
    ).mediaRetentionSeconds,
    firebase: {
      apiKey: required(environment, "MAGI_FIREBASE_API_KEY"),
      authDomain: required(environment, "MAGI_FIREBASE_AUTH_DOMAIN"),
      projectId: required(environment, "MAGI_FIREBASE_PROJECT_ID"),
      appId: required(environment, "MAGI_FIREBASE_APP_ID"),
    },
  }
}

const required = (environment: Readonly<Record<string, string | undefined>>, name: string) => {
  const value = environment[name]?.trim()
  if (!value) throw new Error(`${name} is required in cloud mode`)
  return value
}

const parseUrl = (value: string, name: string) => {
  try {
    return new URL(value)
  } catch {
    throw new Error(`${name} must be a valid URL`)
  }
}

const parseHttpUrl = (value: string, name: string) => {
  const url = parseUrl(value, name)
  if (!["http:", "https:"].includes(url.protocol)) throw new Error(`${name} must use HTTP(S)`)
  return url
}

const list = (value: string | undefined) =>
  value
    ?.split(",")
    .map((item) => item.trim())
    .filter(Boolean) ?? []

const positiveInteger = (value: string | undefined, fallback: number, name: string) => {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || (name.endsWith("_PORT") && parsed > 65_535))
    throw new Error(`${name} must be a positive integer`)
  return parsed
}
