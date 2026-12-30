import { serve, type ServerType } from "@hono/node-server"
import { createServer as createHttpServer } from "node:http"
import { dirname, join } from "node:path"
import { existsSync, readFileSync, chmodSync } from "node:fs"
import {
  ConversationStreamHub,
  OpenAIOAuthService,
  McpService,
  OpenFolioOAuth,
  ProviderCatalog,
  ResearchService,
  RunDiagnosticsStore,
  createApp,
  createSafeHttpServer,
  createStaticHandler,
  logRunFailure,
  openAIAuthMethods,
} from "@magi/api"
import {
  ConversationRunner,
  ConversationTitleGenerator,
  READ_PAGE,
  SEARCH_WEB,
  TASK,
  WEBFETCH,
  createResearchDispatcher,
  createResearchTaskDispatcher,
  researchToolDefinitionsForSearch,
  taskToolDefinition,
  browserToolDefinitions,
  createBrowserDispatcher,
  isBrowserTool,
  type BrowserBackend,
} from "@magi/chat"
import {
  isLoopbackHostname,
  localServerOrigin,
  openLocalConversationStore,
  parseLocalAllowedOrigins,
  parseLocalAllowedHosts,
  parseLocalOrigin,
  resolveMagiAuthPath,
  resolveMagiCloudAuthPath,
  resolveMagiResearchAuthPath,
} from "./local-data"
import { CloudOAuthService, FileCloudOAuthCredentialStore, writePrivateFile } from "./cloud-auth"
import { LocalProviderAuthStore } from "./provider-auth"
import { generateProviderTurnWithDiagnostics } from "./provider-turn"
import { LocalResearchAuthStore } from "./research-auth"
import { FileRunDiagnostics } from "./run-diagnostics"
import { DesktopWebfetchClient } from "./desktop-webfetch"
import { startMediaCleanup } from "@magi/storage"

export interface LocalServerOptions {
  readonly environment?: Readonly<Record<string, string | undefined>>
  readonly hostname?: string
  readonly port?: number
  readonly webRoot?: string
  readonly serverName?: string
  readonly log?: (message: string) => void
  readonly runDiagnostics?: boolean
  readonly desktopWebfetch?: boolean
  readonly browser?: BrowserBackend
}

export interface LocalServer {
  readonly databasePath: string
  readonly origin: string
  readonly server: ServerType
  readonly shutdown: () => Promise<void>
}

export const startLocalServer = async (options: LocalServerOptions = {}): Promise<LocalServer> => {
  const environment = options.environment ?? process.env
  const hostname = options.hostname ?? environment.MAGI_API_HOST ?? "127.0.0.1"
  const port = parsePort(
    options.port === undefined ? (environment.MAGI_API_PORT ?? environment.PORT) : String(options.port),
    4121,
    "MAGI_API_PORT",
  )
  const webPort = parsePort(environment.MAGI_WEB_PORT, 3436, "MAGI_WEB_PORT")
  const previewPort = parsePort(environment.MAGI_WEB_PREVIEW_PORT, 3437, "MAGI_WEB_PREVIEW_PORT")
  const openaiOAuthPort = parsePort(environment.MAGI_OPENAI_OAUTH_PORT, 1455, "MAGI_OPENAI_OAUTH_PORT")
  const publicOrigin = environment.MAGI_LOCAL_ORIGIN ? parseLocalOrigin(environment.MAGI_LOCAL_ORIGIN) : undefined
  const wildcard = ["0.0.0.0", "::", "[::]"].includes(hostname)
  const localHostname = isLoopbackHostname(hostname) ? hostname : "127.0.0.1"
  const allowedHosts = [
    "127.0.0.1",
    "localhost",
    "[::1]",
    ...(!wildcard ? [new URL(localServerOrigin(hostname, port)).hostname] : []),
    ...(publicOrigin ? [new URL(publicOrigin).hostname] : []),
    ...parseLocalAllowedHosts(environment.MAGI_LOCAL_ALLOWED_HOSTS),
  ]
  const remoteAccess = !isLoopbackHostname(hostname) || allowedHosts.some((host) => !isLoopbackHostname(host))
  const staticHandler = options.webRoot ? await createStaticHandler(options.webRoot) : undefined
  const allowedOrigins = [webPort, previewPort].flatMap((allowedPort) => [
    `http://127.0.0.1:${allowedPort}`,
    `http://localhost:${allowedPort}`,
  ])
  allowedOrigins.push(...parseLocalAllowedOrigins(environment.MAGI_LOCAL_ALLOWED_ORIGINS))
  if (publicOrigin) allowedOrigins.push(publicOrigin)

  const { databasePath, store } = openLocalConversationStore({ environment })
  let openaiOAuth: OpenAIOAuthService | undefined
  let cloudOAuth: CloudOAuthService | undefined
  let desktopWebfetch: DesktopWebfetchClient | undefined
  let runner: ConversationRunner | undefined
  let researchRunner: ConversationRunner | undefined
  let titleGenerator: ConversationTitleGenerator | undefined
  let streams: ConversationStreamHub | undefined
  let server: ServerType | undefined
  let shuttingDown = false
  let shutdownPromise: Promise<void> | undefined
  let mediaCleanup: ReturnType<typeof startMediaCleanup> | undefined
  let removeMediaListener: (() => void) | undefined

  try {
    const runDiagnostics =
      (options.runDiagnostics ?? environment.NODE_ENV === "development")
        ? new RunDiagnosticsStore(
            undefined,
            undefined,
            undefined,
            new FileRunDiagnostics(join(dirname(databasePath), "diagnostics", "runs")),
          )
        : undefined
    const providerAuth = new LocalProviderAuthStore(resolveMagiAuthPath({ environment }))
    const openFolio = new OpenFolioOAuth(() => publicOrigin ?? localServerOrigin(localHostname, port))
    const mcpPath = join(dirname(databasePath), "mcp-auth.json")
    if (existsSync(mcpPath)) chmodSync(mcpPath, 0o600)
    const mcp = new McpService({
      owner: "local",
      oauth: openFolio,
      stored: existsSync(mcpPath) ? readFileSync(mcpPath, "utf8") : undefined,
      save: (value) => writePrivateFile(mcpPath, value),
    })
    const researchAuth = new LocalResearchAuthStore(resolveMagiResearchAuthPath({ environment }), { environment })
    cloudOAuth = new CloudOAuthService(new FileCloudOAuthCredentialStore(resolveMagiCloudAuthPath({ environment })), {
      callbackOrigin: () => `${localServerOrigin(localHostname, port)}/api/auth/cloud/oauth/callback`,
    })
    if (options.desktopWebfetch)
      desktopWebfetch = new DesktopWebfetchClient({ auth: cloudOAuth, browser: options.browser })
    const research = new ResearchService(researchAuth, undefined, { mode: "local", environment })
    const dispatchResearch = createResearchDispatcher(research)
    const dispatchBrowser = options.browser ? createBrowserDispatcher(options.browser) : undefined
    const researchTools = () => [
      ...researchToolDefinitionsForSearch(true),
      ...(options.browser ? browserToolDefinitions : []),
    ]
    const dispatch = (
      call: Parameters<typeof dispatchResearch>[0],
      signal: AbortSignal,
      context?: Parameters<typeof dispatchResearch>[2],
    ) =>
      isBrowserTool(call.name) && dispatchBrowser
        ? dispatchBrowser(call, signal, context)
        : dispatchResearch(call, signal, context)
    openaiOAuth = new OpenAIOAuthService(providerAuth, {
      callbackPort: openaiOAuthPort,
      methods: remoteAccess ? openAIAuthMethods.filter(({ id }) => id !== "chatgpt-browser") : openAIAuthMethods,
    })
    streams = new ConversationStreamHub(store)
    const providerCatalog = new ProviderCatalog({ openAIModels: (refresh) => providerAuth.openAIModels(refresh) })
    const conversationProviderTurn = (
      request: Parameters<typeof generateProviderTurnWithDiagnostics>[0],
      signal: AbortSignal,
      publish: Parameters<typeof generateProviderTurnWithDiagnostics>[2],
      prepare?: Parameters<typeof generateProviderTurnWithDiagnostics>[4],
    ) => generateProviderTurnWithDiagnostics(request, signal, publish, runDiagnostics, prepare)
    researchRunner = new ConversationRunner({
      onFailure: logRunFailure,
      persistence: store,
      providerConfigurations: () => providerAuth.configurations(),
      isModelAllowed: (selection) => providerAuth.isModelAllowed(selection),
      providerTurn: conversationProviderTurn,
      contextLimits: (selection) => providerCatalog.contextLimits(selection),
      supportsToolCalling: (selection) => providerCatalog.supportsToolCalling(selection),
      isAttachmentAllowed: (selection, mediaTypes) => providerCatalog.supportsAttachments(selection, mediaTypes),
      toolDefinitions: researchTools,
      dispatchTool: dispatch,
      parallelToolNames: new Set([SEARCH_WEB, WEBFETCH, READ_PAGE]),
      maxParallelToolCalls: 6,
      limits: {
        providerInactivityMs: 300_000,
        maxModelSteps: 12,
        maxToolCalls: 64,
        maxOutputCharacters: 100_000,
        maxToolOutputCharacters: 600_000,
      },
      publishProgress: (event) => streams!.publishProgress(event),
    })
    const executeResearchTask = createResearchTaskDispatcher({
      admit: (input) => store.admitResearchChild(input),
      snapshot: (id) => store.getConversation(id),
      runner: researchRunner,
      resume: (run) =>
        store.resumeRun("local", {
          runId: run.id,
          idempotencyKey: `research-child:${run.id}:${run.checkpointRevision}`,
          expectedCheckpointRevision: run.checkpointRevision,
        }).run,
    })
    runner = new ConversationRunner({
      mcp,
      onFailure: logRunFailure,
      persistence: store,
      providerConfigurations: () => providerAuth.configurations(),
      isModelAllowed: (selection) => providerAuth.isModelAllowed(selection),
      providerTurn: conversationProviderTurn,
      contextLimits: (selection) => providerCatalog.contextLimits(selection),
      supportsToolCalling: (selection) => providerCatalog.supportsToolCalling(selection),
      isAttachmentAllowed: (selection, mediaTypes) => providerCatalog.supportsAttachments(selection, mediaTypes),
      toolDefinitions: () => [taskToolDefinition, ...researchTools()],
      parallelToolNames: new Set([SEARCH_WEB, WEBFETCH, READ_PAGE]),
      maxParallelToolCalls: 6,
      limits: { providerInactivityMs: 300_000, maxModelSteps: 16, maxToolCalls: 128 },
      dispatchTool: async (call, signal, context) =>
        call.name === TASK ? executeResearchTask(call, signal, context) : dispatch(call, signal, context),
      publishProgress: (event) => streams!.publishProgress(event),
    })
    titleGenerator = new ConversationTitleGenerator({
      store,
      providerConfigurations: () => providerAuth.configurations(),
      providerTurn: (request, signal, publish) => generateProviderTurnWithDiagnostics(request, signal, publish),
    })
    await titleGenerator.recover()
    const pendingRuns = await (async () => {
      await store.interruptRunningRuns()
      return await store.listPendingRuns()
    })()
    await store.cleanupMedia()
    mediaCleanup = startMediaCleanup(
      () => store.cleanupMedia(),
      () => (options.log ?? console.error)("Magi media cleanup failed; it will retry"),
    )
    removeMediaListener = store.subscribeConversationEvents((event) => {
      if (event.type === "run-finished" || event.type === "run-paused") void mediaCleanup?.run()
    })
    const app = createApp(store, {
      mcp,
      openFolio,
      isClosing: () => shuttingDown,
      allowedHosts,
      allowedOrigins,
      localSessionPrompt: {
        get: (id) => store.getLocalSessionPrompt(id),
        update: (id, value) => store.updateLocalSessionPrompt(id, value),
      },
      providerAuth,
      providerCatalog,
      openaiOAuth,
      cloudOAuth: {
        authorize: (origin) => cloudOAuth!.authorize(origin),
        status: (origin) => cloudOAuth!.status(origin),
        accessToken: (origin) => cloudOAuth!.accessToken(origin),
        cancel: (id) => cloudOAuth!.cancel(id),
        handleCallback: (request) => cloudOAuth!.handleCallback(request),
        remove: async (origin) => {
          desktopWebfetch?.disconnect(origin)
          await cloudOAuth!.remove(origin)
        },
      },
      desktopWebfetchClient: desktopWebfetch,
      researchAuth,
      runner,
      scheduleRun: (conversationId, runId) => {
        const branchId = store.getRun(runId)?.branchId
        const branch = store.getConversation(conversationId)?.branches.find((candidate) => candidate.id === branchId)
        ;(branch?.kind === "research" ? researchRunner : runner)!.schedule(conversationId, runId)
      },
      scheduleTitle: (conversationId) => titleGenerator?.schedule(conversationId),
      pauseRun: async (runId, expectedExecutionGeneration) => {
        const run = store.getRun(runId)
        if (!run) throw new Error("Run not found")
        const conversation = store.getConversationForRun(runId)
        const branch = conversation?.branches.find((candidate) => candidate.id === run.branchId)
        const selected = branch?.kind === "research" ? researchRunner : runner
        if (branch?.kind !== "research") {
          const children =
            conversation?.branches.filter(
              (candidate) => candidate.kind === "research" && candidate.parentRunId === runId,
            ) ?? []
          for (const child of children) {
            const childRun = conversation?.runs.find((candidate) => candidate.branchId === child.id)
            if (!childRun || (childRun.status !== "pending" && childRun.status !== "running")) continue
            try {
              const childRequested = await researchRunner!.requestPause(childRun.id, childRun.executionGeneration)
              if (childRequested.status === "pending") {
                const current = store.getRun(childRun.id)!
                await store.pauseRun(childRun.id, {
                  expectedExecutionGeneration: current.executionGeneration,
                  expectedCheckpointRevision: current.checkpointRevision,
                  pauseReason: "user_requested",
                  resumeKind: "continue",
                  checkpoint: current.checkpoint ?? {
                    phase: "before-provider",
                    modelSteps: 0,
                    toolCallCount: 0,
                    synthesisRequested: false,
                    inactivityRetryUsed: false,
                    afterSequence: 0,
                    partialMessageIds: [],
                  },
                })
              }
            } catch {
              // A child can settle at its safe boundary while the parent pause is requested.
            }
          }
        }
        const requested = await selected!.requestPause(runId, expectedExecutionGeneration)
        if (requested.status === "pending") {
          const current = store.getRun(runId)!
          return store.pauseRun(runId, {
            expectedExecutionGeneration: current.executionGeneration,
            expectedCheckpointRevision: current.checkpointRevision,
            pauseReason: "user_requested",
            resumeKind: "continue",
            checkpoint: current.checkpoint ?? {
              phase: "before-provider",
              modelSteps: 0,
              toolCallCount: 0,
              synthesisRequested: false,
              inactivityRetryUsed: false,
              afterSequence: 0,
              partialMessageIds: [],
            },
          }).run
        }
        return requested
      },
      cancelRun: (id) => runner!.cancel(id) || researchRunner!.cancel(id),
      attachments: store,
      attachmentPolicy: store.attachmentPolicy,
      streams,
      staticHandler,
      serverName: options.serverName ?? environment.MAGI_SERVER_NAME,
      serverOrigin:
        publicOrigin ?? (staticHandler ? undefined : localServerOrigin(wildcard ? localHostname : hostname, webPort)),
      runDiagnostics,
    })

    const info = await new Promise<{ readonly address: string; readonly port: number }>((resolve, reject) => {
      server = serve(
        {
          fetch: app.fetch,
          hostname,
          port,
          createServer: createSafeHttpServer as typeof createHttpServer,
        },
        resolve,
      )
      server.once("error", reject)
    })
    const activeServer = server
    if (!activeServer) throw new Error("Magi server did not initialize")
    activeServer.removeAllListeners("error")
    activeServer.on("error", (error) => options.log?.(`Magi server error: ${error.message}`))
    pendingRuns.forEach(({ conversationId, run }) => {
      const branch = store.getConversation(conversationId)?.branches.find((candidate) => candidate.id === run.branchId)
      ;(branch?.kind === "research" ? researchRunner : runner)!.schedule(conversationId, run.id)
    })
    const listenOrigin = localServerOrigin(info.address, info.port)
    const origin = publicOrigin ?? localServerOrigin(wildcard ? localHostname : info.address, info.port)
    options.log?.(`Magi server listening on ${listenOrigin}`)
    if (publicOrigin) options.log?.(`Magi available at ${publicOrigin}`)
    options.log?.(`Magi data stored in ${databasePath}`)

    const shutdown = () => {
      if (shutdownPromise) return shutdownPromise
      shuttingDown = true
      streams!.close()
      const deadline = setTimeout(() => {
        if ("closeAllConnections" in activeServer) activeServer.closeAllConnections()
      }, 5_000)
      shutdownPromise = (async () => {
        removeMediaListener?.()
        await mediaCleanup?.close()
        const closed = new Promise<void>((resolve) => activeServer.close(() => resolve()))
        await Promise.all([
          desktopWebfetch?.close(),
          openaiOAuth!.dispose(),
          cloudOAuth!.dispose(),
          runner!.shutdown(),
          researchRunner?.shutdown(),
          titleGenerator?.shutdown(),
        ])
        await store.shutdown()
        await closed
        clearTimeout(deadline)
      })().catch((error) => {
        clearTimeout(deadline)
        throw error
      })
      return shutdownPromise
    }

    return { databasePath, origin, server: activeServer, shutdown }
  } catch (error) {
    shuttingDown = true
    streams?.close()
    removeMediaListener?.()
    await mediaCleanup?.close()
    await desktopWebfetch?.close()
    server?.removeAllListeners("error")
    if (server?.listening) await new Promise<void>((resolve) => server!.close(() => resolve()))
    await Promise.allSettled([
      openaiOAuth?.dispose(),
      cloudOAuth?.dispose(),
      runner?.shutdown(),
      researchRunner?.shutdown(),
      store.shutdown(),
    ])
    throw error
  }
}

const parsePort = (value: string | undefined, fallback: number, name: string) => {
  if (value === undefined) return fallback
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error(`${name} must be an integer from 1 to 65535`)
  return port
}
