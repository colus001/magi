import {
  ConversationRunner,
  ConversationTitleGenerator,
  READ_PAGE,
  SEARCH_WEB,
  TASK,
  WEBFETCH,
  createResearchTaskDispatcher,
  researchToolDefinitionsForSearch,
  taskToolDefinition,
  browserToolDefinitions,
  type ProviderTurn,
  type WorkCapacity,
} from "@magi/chat"
import {
  ConversationStreamHub,
  DesktopWebfetchBroker,
  OpenAIOAuthService,
  McpService,
  type OpenFolioOAuth,
  ProviderCatalog,
  ResearchService,
  RunDiagnosticsStore,
  createApp,
  generateServerProviderTurn,
  openAIAuthMethods,
  logRunFailure,
} from "@magi/api"
import type { OpenAIAuthMethod } from "@magi/chat/contracts"
import { createPostgresConversationStore } from "@magi/storage"
import { CloudCredentialDatabase } from "./cloud-credentials"
import type { CloudUserRuntime } from "./cloud-app"
import { createCloudProviderAuth } from "./provider-auth"
import { createCloudResearchAuth } from "./research-auth"
import { CapacityLimiter, combineCapacity } from "./capacity"
import { createCloudResearchDispatcher } from "./desktop-webfetch"

export interface CloudUserRuntimeFactoryOptions {
  readonly openFolio?: OpenFolioOAuth
  readonly connectionString: string
  readonly credentialKey: Uint8Array
  readonly attachmentDirectory: string
  readonly schema?: string
  readonly allowedHosts: ReadonlyArray<string>
  readonly allowedOrigins: ReadonlyArray<string>
  readonly providerCatalog?: ProviderCatalog
  readonly runCapacity: WorkCapacity
  readonly toolCapacity: WorkCapacity
  readonly storageCapacity: WorkCapacity
  readonly maxConcurrentRunsPerUser: number
  readonly maxConcurrentToolsPerUser: number
  readonly maxConcurrentStoragePerUser: number
  readonly maxAttachmentBytesPerUser: number
  readonly maxAttachmentsPerUser: number
  readonly maxVideoBytes?: number
  readonly mediaRetentionSeconds?: number
  readonly runDiagnostics?: boolean
}

export const cloudOpenAIAuthMethods: ReadonlyArray<OpenAIAuthMethod> = openAIAuthMethods.filter(
  (method) => method.id !== "chatgpt-browser",
)

export const createCloudUserRuntimeFactory = (options: CloudUserRuntimeFactoryOptions) => {
  const publicProviderCatalog = options.providerCatalog ?? new ProviderCatalog()
  return async (ownerId: string, signal: AbortSignal): Promise<CloudUserRuntime> => {
    signal.throwIfAborted()
    const store = await createPostgresConversationStore({
      connectionString: options.connectionString,
      schema: options.schema,
      ownerId,
      attachmentDirectory: options.attachmentDirectory,
      maxAttachmentBytesPerOwner: options.maxAttachmentBytesPerUser,
      maxAttachmentsPerOwner: options.maxAttachmentsPerUser,
      maxVideoBytes: options.maxVideoBytes,
      mediaRetentionSeconds: options.mediaRetentionSeconds,
      garbageCollectAttachments: true,
      poolConfig: { max: 3, connectionTimeoutMillis: 5_000, options: "-c statement_timeout=10000" },
    })
    let credentials: CloudCredentialDatabase | undefined
    let openaiOAuth: OpenAIOAuthService | undefined
    let desktopWebfetch: DesktopWebfetchBroker | undefined
    try {
      await store.interruptRunningRuns()
      const pendingRuns = await store.listPendingRuns()
      signal.throwIfAborted()
      credentials = await CloudCredentialDatabase.create({
        connectionString: options.connectionString,
        schema: options.schema,
        ownerId,
        masterKey: options.credentialKey,
        poolConfig: { max: 1, connectionTimeoutMillis: 5_000, options: "-c statement_timeout=10000" },
      })
      const [providerAuth, researchAuth] = await Promise.all([
        createCloudProviderAuth(credentials),
        createCloudResearchAuth(credentials),
      ])
      const providerCatalog = new ProviderCatalog({
        openAIModels: (refresh) => providerAuth.openAIModels(refresh),
        // Public metadata can be shared; authenticated model choices stay owner-scoped.
        publicCatalog: (refresh) => publicProviderCatalog.get(refresh),
      })
      const providerOAuth = new OpenAIOAuthService(providerAuth, {
        methods: cloudOpenAIAuthMethods,
        userAgent: "magi/cloud",
      })
      openaiOAuth = providerOAuth
      signal.throwIfAborted()
      const research = new ResearchService(researchAuth, undefined, { mode: "cloud" })
      const desktop = new DesktopWebfetchBroker()
      desktopWebfetch = desktop
      const streams = new ConversationStreamHub(store)
      const runDiagnostics = options.runDiagnostics ? new RunDiagnosticsStore() : undefined
      const conversationProviderTurn: ProviderTurn = (request, providerSignal, publish, prepare) =>
        generateServerProviderTurn(request, providerSignal, publish, runDiagnostics, prepare)
      const runCapacity = combineCapacity(new CapacityLimiter(options.maxConcurrentRunsPerUser), options.runCapacity)
      const toolCapacity = combineCapacity(new CapacityLimiter(options.maxConcurrentToolsPerUser), options.toolCapacity)
      const mcp = options.openFolio
        ? new McpService({
            owner: ownerId,
            oauth: options.openFolio,
            stored: (await credentials.load()).get("mcp"),
            save: (value) => credentials!.set("mcp", value),
            capacity: toolCapacity,
          })
        : undefined
      const storageCapacity = combineCapacity(
        new CapacityLimiter(options.maxConcurrentStoragePerUser),
        options.storageCapacity,
      )
      const dispatchResearch = createCloudResearchDispatcher(
        research,
        desktop,
        (conversationId, runId, toolCallId, activity) =>
          streams.publishPageReadActivity(conversationId, runId, toolCallId, activity),
      )
      const researchRunner = new ConversationRunner({
        onFailure: logRunFailure,
        persistence: store,
        providerConfigurations: () => providerAuth.configurations(),
        isModelAllowed: (selection) => providerAuth.isModelAllowed(selection),
        providerTurn: conversationProviderTurn,
        contextLimits: (selection) => providerCatalog.contextLimits(selection),
        supportsToolCalling: (selection) => providerCatalog.supportsToolCalling(selection),
        isAttachmentAllowed: (selection, mediaTypes) => providerCatalog.supportsAttachments(selection, mediaTypes),
        toolDefinitions: () => [
          ...researchToolDefinitionsForSearch(researchAuth.status().configured),
          ...(desktop.browserConnected() ? browserToolDefinitions : []),
        ],
        parallelToolNames: new Set([SEARCH_WEB, WEBFETCH, READ_PAGE]),
        maxParallelToolCalls: 4,
        dispatchTool: async (call, dispatchSignal, context) => {
          const release = await toolCapacity.acquire(dispatchSignal)
          try {
            return await dispatchResearch(call, dispatchSignal, context)
          } finally {
            release()
          }
        },
        limits: {
          providerInactivityMs: 300_000,
          maxModelSteps: 6,
          maxToolCalls: 16,
          maxOutputCharacters: 100_000,
          maxToolOutputCharacters: 600_000,
        },
        publishProgress: (event) => streams.publishProgress(event),
      })
      const executeResearchTask = createResearchTaskDispatcher({
        admit: (input) => store.admitResearchChild(input),
        snapshot: (id) => store.getConversation(id),
        runner: researchRunner,
        resume: (run) =>
          store
            .resumeRun(ownerId, {
              runId: run.id,
              idempotencyKey: `research-child:${run.id}:${run.checkpointRevision}`,
              expectedCheckpointRevision: run.checkpointRevision,
            })
            .then((result) => result.run),
      })
      const runner = new ConversationRunner({
        mcp,
        onFailure: logRunFailure,
        persistence: store,
        providerConfigurations: () => providerAuth.configurations(),
        isModelAllowed: (selection) => providerAuth.isModelAllowed(selection),
        providerTurn: conversationProviderTurn,
        contextLimits: (selection) => providerCatalog.contextLimits(selection),
        supportsToolCalling: (selection) => providerCatalog.supportsToolCalling(selection),
        isAttachmentAllowed: (selection, mediaTypes) => providerCatalog.supportsAttachments(selection, mediaTypes),
        toolDefinitions: () => [
          taskToolDefinition,
          ...researchToolDefinitionsForSearch(researchAuth.status().configured),
          ...(desktop.browserConnected() ? browserToolDefinitions : []),
        ],
        parallelToolNames: new Set([SEARCH_WEB, WEBFETCH, READ_PAGE]),
        maxParallelToolCalls: 4,
        limits: { providerInactivityMs: 300_000, maxModelSteps: 8, maxToolCalls: 32 },
        dispatchTool: async (call, dispatchSignal, context) => {
          if (call.name === TASK) return executeResearchTask(call, dispatchSignal, context)
          const release = await toolCapacity.acquire(dispatchSignal)
          try {
            return await dispatchResearch(call, dispatchSignal, context)
          } finally {
            release()
          }
        },
        capacity: runCapacity,
        publishProgress: (event) => streams.publishProgress(event),
      })
      const titleGenerator = new ConversationTitleGenerator({
        store,
        providerConfigurations: () => providerAuth.configurations(),
        providerTurn: (request, providerSignal, publish, prepare) =>
          generateServerProviderTurn(request, providerSignal, publish, undefined, prepare),
      })
      await titleGenerator.recover()
      const app = createApp(store, {
        mcp,
        principal: ownerId,
        allowedHosts: options.allowedHosts,
        allowedOrigins: options.allowedOrigins,
        providerAuth,
        openaiOAuth: providerOAuth,
        providerCatalog,
        researchAuth,
        desktopWebfetch: desktop,
        runner,
        scheduleRun: (conversationId, runId) => {
          void Promise.all([store.getConversation(conversationId), store.getRun(runId)]).then(([conversation, run]) => {
            const branch = conversation?.branches.find((candidate) => candidate.id === run?.branchId)
            ;(branch?.kind === "research" ? researchRunner : runner).schedule(conversationId, runId)
          })
        },
        scheduleTitle: (conversationId) => titleGenerator.schedule(conversationId),
        pauseRun: async (runId, expectedExecutionGeneration) => {
          const run = await store.getRun(runId)
          if (!run) throw new Error("Run not found")
          const conversation = await store.getConversationForRun(runId)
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
                const childRequested = await researchRunner.requestPause(childRun.id, childRun.executionGeneration)
                if (childRequested.status === "pending") {
                  const current = (await store.getRun(childRun.id))!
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
                // Child terminal races do not invalidate the parent pause request.
              }
            }
          }
          const requested = await selected.requestPause(runId, expectedExecutionGeneration)
          if (requested.status === "pending") {
            const current = (await store.getRun(runId))!
            return (
              await store.pauseRun(runId, {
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
            ).run
          }
          return requested
        },
        cancelRun: (id) => runner.cancel(id) || researchRunner.cancel(id),
        attachments: store,
        attachmentPolicy: store.attachmentPolicy,
        streams,
        storageCapacity,
        runDiagnostics,
      })
      pendingRuns.forEach(({ conversationId, run }) => {
        void (async () => {
          const branch = (await store.getConversation(conversationId))?.branches.find(
            (candidate) => candidate.id === run.branchId,
          )
          const pendingRunner = branch?.kind === "research" ? researchRunner : runner
          pendingRunner.schedule(conversationId, run.id)
        })()
      })
      let closed = false
      return {
        fetch: (request) => app.fetch(request),
        isBusy: () =>
          runner.isActive() ||
          researchRunner.isActive() ||
          titleGenerator.isActive() ||
          streams.isActive() ||
          desktop.connected() ||
          providerOAuth.isActive(),
        close: async () => {
          if (closed) return
          closed = true
          streams.close()
          await Promise.all([
            desktop.close(),
            providerOAuth.dispose(),
            runner.shutdown(),
            researchRunner?.shutdown(),
            titleGenerator.shutdown(),
          ])
          providerAuth.clear()
          researchAuth.clear()
          await Promise.all([store.shutdown(), credentials!.close()])
        },
      }
    } catch (error) {
      desktopWebfetch?.close()
      await Promise.allSettled([openaiOAuth?.dispose(), store.shutdown(), credentials?.close()])
      throw error
    }
  }
}
