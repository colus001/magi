import { mkdir } from "node:fs/promises"
import { createServer as createHttpServer } from "node:http"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { serve } from "@hono/node-server"
import { createSafeHttpServer, createStaticHandler, OpenFolioOAuth } from "@magi/api"
import { CloudRuntimeManager, createCloudApp } from "./cloud-app"
import { CapacityLimiter } from "./capacity"
import { readCloudConfiguration } from "./cloud-config"
import { createCloudUserRuntimeFactory } from "./cloud-runtime"
import { PostgresOAuthStore, createCloudOAuth } from "./cloud-oauth"
import { createCloudSessionAuth, createDefaultFirebaseAdminVerifier } from "./cloud-session"
import { attachmentPolicy, createPostgresMediaMaintenance, startMediaCleanup } from "@magi/storage"

const configuration = readCloudConfiguration()
const openFolio = new OpenFolioOAuth(() => configuration.origin)
const defaultWebRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist")
await mkdir(configuration.attachmentDirectory, { recursive: true, mode: 0o700 })
const staticHandler = process.argv.includes("--serve-web")
  ? await createStaticHandler(process.env.MAGI_WEB_ROOT ?? defaultWebRoot)
  : undefined
const runCapacity = new CapacityLimiter(configuration.maxConcurrentRuns)
const toolCapacity = new CapacityLimiter(configuration.maxConcurrentTools)
const storageCapacity = new CapacityLimiter(configuration.maxConcurrentStorage)
const runtimes = new CloudRuntimeManager({
  create: createCloudUserRuntimeFactory({
    openFolio,
    connectionString: configuration.connectionString,
    credentialKey: configuration.credentialKey,
    attachmentDirectory: configuration.attachmentDirectory,
    schema: configuration.schema,
    allowedHosts: configuration.allowedHosts,
    allowedOrigins: configuration.allowedOrigins,
    runCapacity,
    toolCapacity,
    storageCapacity,
    maxConcurrentRunsPerUser: configuration.maxConcurrentRunsPerUser,
    maxConcurrentToolsPerUser: configuration.maxConcurrentToolsPerUser,
    maxConcurrentStoragePerUser: configuration.maxConcurrentStoragePerUser,
    maxAttachmentBytesPerUser: configuration.maxAttachmentBytesPerUser,
    maxAttachmentsPerUser: configuration.maxAttachmentsPerUser,
    maxVideoBytes: configuration.maxVideoBytes,
    mediaRetentionSeconds: configuration.mediaRetentionSeconds,
    runDiagnostics: process.env.NODE_ENV === "development" && process.env.MAGI_RUN_DIAGNOSTICS === "1",
  }),
  maxRuntimes: configuration.maxRuntimes,
  idleMs: configuration.runtimeIdleMs,
})
const auth = createCloudSessionAuth({ verifier: createDefaultFirebaseAdminVerifier() })
const oauthStore = await PostgresOAuthStore.create({
  connectionString: configuration.connectionString,
  schema: configuration.schema,
  poolConfig: { max: 3, connectionTimeoutMillis: 5_000, options: "-c statement_timeout=10000" },
})
const oauth = createCloudOAuth({ store: oauthStore, allowedOrigins: configuration.allowedOrigins })
const mediaMaintenance = createPostgresMediaMaintenance({
  connectionString: configuration.connectionString,
  schema: configuration.schema,
  attachmentDirectory: configuration.attachmentDirectory,
  policy: attachmentPolicy(configuration.maxVideoBytes, configuration.mediaRetentionSeconds),
})
const mediaCleanup = startMediaCleanup(
  () => mediaMaintenance.cleanup(),
  () => console.error("Magi media cleanup failed; it will retry"),
)
let shuttingDown = false
const app = createCloudApp({
  openFolio,
  auth,
  oauth,
  runtimes,
  allowedHosts: configuration.allowedHosts,
  allowedOrigins: configuration.allowedOrigins,
  firebase: configuration.firebase,
  server: { name: configuration.serverName, origin: configuration.origin },
  maxConcurrentRequests: configuration.maxConcurrentRequests,
  maxConcurrentRequestsPerUser: configuration.maxConcurrentRequestsPerUser,
  staticHandler,
  isClosing: () => shuttingDown,
})
const server = serve(
  {
    fetch: app.fetch,
    hostname: configuration.hostname,
    port: configuration.port,
    createServer: createSafeHttpServer as typeof createHttpServer,
  },
  (info) => console.log(`Magi cloud server listening on http://${info.address}:${info.port}`),
)

const shutdown = () => {
  if (shuttingDown) return
  shuttingDown = true
  const deadline = setTimeout(() => {
    if ("closeAllConnections" in server) server.closeAllConnections()
  }, 5_000)
  void (async () => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    try {
      await mediaCleanup.close()
      await mediaMaintenance.close()
      await Promise.all([runtimes.shutdown(), oauth.close()])
    } finally {
      configuration.credentialKey.fill(0)
    }
    await closed
    clearTimeout(deadline)
  })().catch(() => {
    process.exitCode = 1
  })
}

server.once("error", shutdown)
process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)
