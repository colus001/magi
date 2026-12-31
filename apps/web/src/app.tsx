import {
  createEntityId,
  canStartMagiReview,
  magiQuestion,
  magiRequiresRestart,
  magiPersonas,
  magiApprovalStrictnessLevels,
  type MagiApprovalStrictness,
  type MagiSettings,
  type MagiPersona,
  type MagiReview,
  type MagiCheckpoint,
  type RetryRunRequest,
  isEntityId,
  supportedModelVariants,
  type AdmitPromptRequest,
  type ResumeRunRequest,
  type BranchID,
  type ConversationID,
  type ConversationRecord,
  type ConversationListItem,
  type ConversationSnapshot,
  type MessageID,
  type ModelSelection,
  type OpenAIAuthMethod,
  type OpenAIAuthorization,
  type OpenAIAuthorizationStatus,
  type OpenAIOAuthMethodID,
  type PartContent,
  type PartID,
  type ApiProviderCredential,
  type AttachmentRecord,
  type ProviderCatalogEntry,
  type ProviderCatalogResponse,
  type ProviderCredentialStatus,
  type ProviderID,
  type RunID,
  type RunDiagnosticsResponse,
  type RunRecord,
  type ModelVariant,
  type ResearchStatus,
  type PageReadActivity,
  type PageReadActivitySnapshot,
  type ServerIdentity,
  type TopicID,
  type TopicRecord,
  type ChatSettings,
  MAX_SYSTEM_PROMPT_BYTES,
} from "@magi/chat/contracts"
import { previousCloudOrigin, publicCloudOrigin } from "@magi/client/server-presets"
import { ConversationFiles } from "./conversation-files"
import { requireMagiServer } from "./magi-client"
import { magiFollowUpDraft } from "./magi-follow-up"
import { BrandLockup, BrandSymbol } from "./brand"
import { downloadFile } from "./download"
import { AnswerWindow, ConversationScrollAnchor, EarlierTurns } from "./conversation-scroll"
import { AssistantReasoning, AssistantText, UserText } from "./response-content"
import { useStickToBottomContext } from "use-stick-to-bottom"
import {
  ArrowLeft,
  ArrowRightLeft,
  ArrowUp,
  Check,
  CircleCheck,
  CircleHelp,
  CircleAlert,
  Clock3,
  Pause,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Cloud,
  CloudOff,
  Copy,
  Download,
  ExternalLink,
  Plug,
  EllipsisVertical,
  FilePlus2,
  FileText,
  Folder,
  KeyRound,
  LogOut,
  Menu,
  Pencil,
  Plus,
  Search,
  ScanSearch,
  Server as ServerIcon,
  Settings,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import {
  startTransition,
  Fragment,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react"
import { Popover as PopoverPrimitive } from "radix-ui"
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import {
  ApiError,
  isTransientNetworkError,
  type Account,
  type LocalSessionInstructions,
  parseConversationEvent,
  parseConversationStreamSnapshot,
  parseRunProgressEvent,
  parseRunProgressSnapshot,
  parsePageReadActivitySnapshot,
} from "./api"
import { useApi } from "./api-context"
import { captureMessageTime } from "./message-time"
import { createSnapshotRefresh } from "./snapshot-refresh"
import { ChatQuestionForm } from "./chat-question"
import { MemorySettings } from "./memory-settings"
import { McpSettings } from "./mcp-settings"
import {
  mergeProgress,
  mergeHistory,
  prependHistory,
  groupTranscript,
  optimisticPrompt,
  projectTranscript,
  contextNotice,
  isCurrentConversationSnapshot,
  removeProgress,
  replaceProgress,
  removeConversation,
  activeMainRun,
  assistantMarkdownForClipboard,
  latestPausedMainRun,
  latestSuggestions,
  pendingQuestion,
  type OptimisticPrompt,
  type ProgressByRun,
  type TranscriptMessage,
} from "@magi/client/conversation-state"
import { catalogModels, sameModel, selectedModelOption, type ModelOption } from "@magi/client/model-options"
import { credentialMetadataFields, credentialMetadataReady } from "@magi/client/provider-settings"
import { pathForRoute, routeForPath, routeFromLocation, shouldHandleAnchorClick, type AppRoute } from "./navigation"
import { choiceFromLatestRun, migrateSessionChoice, sessionKey, type SessionChoice } from "@magi/client/session-state"
import {
  researchCardFromParts,
  researchTaskCardFromParts,
  researchTaskDetails,
  researchTrailFromEntries,
  safeExternalUrl,
  type ResearchCard,
  type ResearchTaskCard,
} from "./research-view"
import { normalizeServerOrigin } from "./server-selection"
import {
  acceptedAttachmentTypes,
  attachmentProgressLabel,
  attachmentSelectionError,
  clipboardImages,
  formatMediaRetention,
  validateAttachmentFiles,
} from "./attachments"
import { AttachmentPreview } from "./attachment-preview"
import { pauseCopy } from "@magi/client/pause-copy"
import { useI18n } from "@magi/i18n/react"
import type { Translate } from "@magi/i18n"
import { LanguageSettings } from "./language"
import { ConversationUsage } from "./usage-indicator"
import { LoaderCircle } from "lucide-react"
import { createAttachmentUploads, type PendingAttachment } from "./attachment-uploads"
import { defaultAttachmentPolicy, magiSourceUrl, type AttachmentPolicy } from "@magi/chat/contracts"
import { formatWireValue, parseWirePrompt } from "./run-diagnostics"
import { isSystemPromptWithinLimit, promptByteLength } from "./instruction-limits"
import { PageReaderIndicator, mergePageReads, pageReadingLabel, visiblePageReads } from "./page-reader"

const fallbackModels: ReadonlyArray<ModelOption> = [
  { label: "GPT-5", providerLabel: "OpenAI", selection: { provider: "openai", model: "gpt-5" } },
  {
    label: "Claude Sonnet 4",
    providerLabel: "Anthropic",
    selection: { provider: "anthropic", model: "claude-sonnet-4-20250514" },
  },
  {
    label: "Gemini 2.5 Flash",
    providerLabel: "Google",
    selection: { provider: "google", model: "gemini-2.5-flash" },
  },
]

type ProviderDraft = { readonly key: string; readonly metadata: Readonly<Record<string, string>> }
type SettingsSection = "general" | "providers" | "servers" | "files" | "instructions" | "magi" | "mcp"

const suggestions = [
  "Help me think through a difficult decision",
  "Turn my rough notes into a clear outline",
  "Explain a complex topic step by step",
] as const

const slashCommands = [
  { name: "/undo", label: "Revert the latest message" },
  { name: "/redo", label: "Restore the latest reverted message" },
] as const

const variantLabels = {
  default: "Default",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
} as const satisfies Record<"default" | ModelVariant, string>

const magiVerdictLabels = { approve: "Approved", revise: "Revision requested", withhold: "Judgment withheld" } as const
const magiOutcomeLabel = (run: RunRecord) => {
  const state = run.checkpoint?.magi
  const result = state?.protocol === "approval-v1" ? state.approval?.result : undefined
  if (!result) return "Review completed"
  return result.status === "approved"
    ? "Review completed · No changes"
    : result.status === "approved-after-revision"
      ? "Review completed · Answer revised"
      : "Review completed · Differences remain"
}

export function App({
  account,
  connectionPrompt,
  homeOrigin,
  onRemoveServer,
  onSelectServer,
  onSignOut,
  server,
  servers,
}: {
  readonly account?: Account
  readonly connectionPrompt?: ReactNode
  readonly homeOrigin: string
  readonly onRemoveServer: (origin: string) => void
  readonly onSelectServer: (origin: string) => Promise<void>
  readonly onSignOut?: () => Promise<void>
  readonly server: ServerIdentity
  readonly servers: ReadonlyArray<ServerIdentity>
}) {
  const api = useApi()
  const cloud = server.mode === "cloud"
  const [conversations, setConversations] = useState<ReadonlyArray<ConversationListItem>>([])
  const [topics, setTopics] = useState<ReadonlyArray<TopicRecord>>([])
  const [chatSettings, setChatSettings] = useState<ChatSettings>()
  const { t, statusText } = useI18n()
  const [chatSettingsLoadFailed, setChatSettingsLoadFailed] = useState(false)
  const [magiIntroductionOpen, setMagiIntroductionOpen] = useState(false)
  const magiIntroductionReturnFocus = useRef<HTMLElement | null>(null)
  const [selectedId, setSelectedId] = useState<ConversationID | undefined>(() => {
    const route = routeForPath(window.location.pathname)
    return route?.kind === "conversation"
      ? route.id
      : route?.kind === "research" || route?.kind === "magi"
        ? route.conversationId
        : undefined
  })
  const [selectedResearchBranchId, setSelectedResearchBranchId] = useState<BranchID | undefined>(() => {
    const route = routeForPath(window.location.pathname)
    return route?.kind === "research" ? route.branchId : undefined
  })
  const [selectedMagi, setSelectedMagi] = useState<Extract<AppRoute, { kind: "magi" }> | undefined>(() => {
    const route = routeForPath(window.location.pathname)
    return route?.kind === "magi" ? route : undefined
  })
  const detailReturnPosition = useRef<{ conversationId: ConversationID; top: number; focusId: string }>(undefined)
  const [selectedTopicId, setSelectedTopicId] = useState<TopicID | undefined>(() => {
    const route = routeForPath(window.location.pathname)
    return route?.kind === "topic" ? route.id : undefined
  })
  const [snapshot, setSnapshot] = useState<ConversationSnapshot>()
  const [progress, setProgress] = useState<ProgressByRun>({})
  const [pageReads, setPageReads] = useState<PageReadActivitySnapshot>()
  const pageReadActivities = visiblePageReads(
    snapshot?.conversation.id === selectedId ? snapshot : undefined,
    pageReads,
  )
  const [optimistic, setOptimistic] = useState<OptimisticPrompt>()
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [attachmentDrafts, setAttachmentDrafts] = useState<Record<string, ReadonlyArray<PendingAttachment>>>({})
  const [attachmentPolicy, setAttachmentPolicy] = useState<AttachmentPolicy>()
  const [sessionChoices, setSessionChoices] = useState<Readonly<Record<string, SessionChoice>>>({})
  const [catalog, setCatalog] = useState<ProviderCatalogResponse>()
  const [providers, setProviders] = useState<ReadonlyArray<ProviderCredentialStatus>>([])
  const [providerDrafts, setProviderDrafts] = useState<Partial<Record<ProviderID, ProviderDraft>>>({})
  const [providerSaving, setProviderSaving] = useState<ProviderID>()
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [modelsRefreshing, setModelsRefreshing] = useState(false)
  const [modelsRefreshFailed, setModelsRefreshFailed] = useState(false)
  const [research, setResearch] = useState<ResearchStatus>()
  const [researchDraft, setResearchDraft] = useState("")
  const [researchSaving, setResearchSaving] = useState(false)
  const [connection, setConnection] = useState<"idle" | "connecting" | "connected" | "reconnecting">("idle")
  const [submitting, setSubmitting] = useState(false)
  const [submissionPhase, setSubmissionPhase] = useState<"waiting" | "creating" | "admitting">()
  const uploadsRef = useRef<ReturnType<typeof createAttachmentUploads>>(undefined)
  const submissionRef = useRef<{ controller: AbortController; phase: "waiting" | "creating" | "admitting" }>(undefined)
  const receiptsRef = useRef(
    new Map<
      MessageID,
      { input: AdmitPromptRequest; keys: ReadonlyArray<string>; draftKey: string; used: ReadonlySet<string> }
    >(),
  )
  const settleReceipt = (id: MessageID) => {
    const receipt = receiptsRef.current.get(id)
    if (!receipt) return
    receiptsRef.current.delete(id)
    uploadsRef.current?.consume(receipt.keys, receipt.used)
    setDrafts((current) => {
      const next = { ...current }
      for (const key of new Set([receipt.input.conversationId, receipt.draftKey]))
        if ((next[key] ?? "").trim() === receipt.input.text) next[key] = ""
      return next
    })
  }
  useEffect(() => {
    const uploads = createAttachmentUploads({
      upload: api.uploadDraftAttachment,
      remove: (record) => api.deleteAttachment(record.id),
      changed: setAttachmentDrafts,
    })
    uploadsRef.current = uploads
    return () => {
      uploads.dispose()
      if (uploadsRef.current === uploads) uploadsRef.current = undefined
      submissionRef.current?.controller.abort()
    }
  }, [api])
  const [pendingRunId, setPendingRunId] = useState<RunID>()
  const [resumeBusy, setResumeBusy] = useState(false)
  const [clock, setClock] = useState(() => Date.now())
  const [loadingList, setLoadingList] = useState(!connectionPrompt)
  const [mobileIndexOpen, setMobileIndexOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("providers")
  const magiAdmissionsRef = useRef(new Map<RunID, RetryRunRequest>())
  const [magiActionError, setMagiActionError] = useState<{ runId: RunID; message: string }>()
  const [filesDialog, setFilesDialog] = useState<{
    mode: "import" | "export"
    conversationId?: ConversationID
    title?: string
    generation: number
    navigationVersion: number
  }>()
  const [error, setError] = useState<string>()
  const [connectionFailed, setConnectionFailed] = useState(false)
  useEffect(() => api.subscribeConnectionRecovery(setConnectionFailed), [api])
  const connectionError = connectionFailed ? "Unable to connect to the server. Retrying automatically." : undefined
  const [missingConversation, setMissingConversation] = useState(false)
  const [renameId, setRenameId] = useState<ConversationID>()
  const [renameTitle, setRenameTitle] = useState("")
  const [renameSaving, setRenameSaving] = useState(false)
  const [deleteId, setDeleteId] = useState<ConversationID>()
  const [deleteSaving, setDeleteSaving] = useState(false)
  const [topicDialog, setTopicDialog] = useState<{ mode: "create" | "edit"; id?: TopicID }>()
  const [topicTitle, setTopicTitle] = useState("")
  const [topicPrompt, setTopicPrompt] = useState("")
  const [topicSaving, setTopicSaving] = useState(false)
  const [deleteTopicId, setDeleteTopicId] = useState<TopicID>()
  const [deleteTopicSaving, setDeleteTopicSaving] = useState(false)
  const [conversationTopicId, setConversationTopicId] = useState<TopicID | "">("")
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [diagnosticsRunId, setDiagnosticsRunId] = useState<RunID>()
  const [diagnostics, setDiagnostics] = useState<RunDiagnosticsResponse>()
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false)
  const [diagnosticsError, setDiagnosticsError] = useState<string>()
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashOpen, setSlashOpen] = useState(false)
  const mobileMenuRef = useRef<HTMLButtonElement>(null)
  const mobileIndexRef = useRef<HTMLElement>(null)
  const settingsReturnFocus = useRef<HTMLElement | null>(null)
  const filesReturnFocus = useRef<HTMLElement | null>(null)
  const filesGenerationRef = useRef(0)
  const conversationDialogReturnFocus = useRef<HTMLButtonElement | null>(null)
  const attachmentInputRef = useRef<HTMLInputElement>(null)
  const navigationVersionRef = useRef(0)
  const listRefreshRef = useRef({ inFlight: false, version: 0 })
  const modelsRefreshRef = useRef<{ version: number; pending?: Promise<void> }>({ version: 0 })
  const resumeKeysRef = useRef(
    new Map<string, Pick<ResumeRunRequest, "idempotencyKey" | "magiResponse" | "questionResponse">>(),
  )
  const deferredSnapshot = useDeferredValue(snapshot)
  const draftKey = selectedId ?? (selectedTopicId ? `topic:${selectedTopicId}` : "new")
  const draft = drafts[draftKey] ?? ""
  const pendingAttachments = attachmentDrafts[draftKey] ?? []
  const attachmentsUploading = pendingAttachments.some(({ status }) =>
    ["queued", "uploading", "processing"].includes(status),
  )
  const availableModels = catalogModels(catalog, providers)
  const key = sessionKey(selectedId)
  const storedChoice = sessionChoices[key]

  useEffect(() => {
    if (!diagnosticsOpen || !selectedId || !diagnosticsRunId) return
    const controller = new AbortController()
    let refresh: ReturnType<typeof setTimeout> | undefined
    setDiagnostics(undefined)
    setDiagnosticsError(undefined)
    setDiagnosticsLoading(true)
    const load = () =>
      api
        .getRunDiagnostics(selectedId, diagnosticsRunId, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return
          setDiagnostics(result)
          if (result.run.status === "pending" || result.run.status === "running")
            refresh = setTimeout(() => void load(), 1000)
        })
        .catch((reason: unknown) => {
          if (controller.signal.aborted) return
          setDiagnosticsError(reason instanceof Error ? reason.message : "Run diagnostics could not be loaded")
        })
        .finally(() => {
          if (!controller.signal.aborted) setDiagnosticsLoading(false)
        })
    void load()
    return () => {
      controller.abort()
      clearTimeout(refresh)
    }
  }, [api, diagnosticsOpen, diagnosticsRunId, selectedId])
  const snapshotChoice =
    snapshot && snapshot.conversation.id === selectedId ? choiceFromLatestRun(snapshot.runs) : undefined
  const choice = storedChoice ?? snapshotChoice
  const selectedModel = selectedModelOption(availableModels, choice?.model, chatSettings?.defaultModel)
  const requestedVariant = choice?.variant
  const selectedCatalogModel = selectedModel
    ? catalog?.providers
        .find((provider) => provider.id === selectedModel.selection.provider)
        ?.models.find((model) => model.id === selectedModel.selection.model)
    : undefined
  const availableVariants = selectedModel
    ? supportedModelVariants(selectedModel.selection, selectedCatalogModel)
    : (["default"] as const)
  const attachmentOptions = {
    policy: attachmentPolicy,
    selection: selectedModel?.selection,
    model: selectedCatalogModel,
  }
  const acceptedTypes = acceptedAttachmentTypes(attachmentOptions)
  const incompatibleAttachments = pendingAttachments.some((attachment) =>
    attachmentSelectionError(
      {
        name: attachment.file.name,
        size: attachment.file.size,
        type: attachment.record?.mediaType ?? attachment.file.type,
      },
      attachmentOptions,
    ),
  )
  const selectedVariant =
    requestedVariant &&
    choice &&
    selectedModel &&
    sameModel(selectedModel.selection, choice.model) &&
    availableVariants.includes(requestedVariant)
      ? requestedVariant
      : undefined
  const activeRun = activeMainRun(snapshot)
  const pausedRun = latestPausedMainRun(snapshot)
  const question = pendingQuestion(pausedRun)
  const researchRun = snapshot?.runs.find(
    (run) =>
      snapshot.branches.find((branch) => branch.id === run.branchId)?.kind === "research" &&
      (run.status === "pending" || run.status === "running"),
  )
  const conversationLoading = Boolean(selectedId && snapshot?.conversation.id !== selectedId)
  const promptBlocked = Boolean(
    connectionPrompt ||
      submitting ||
      resumeBusy ||
      pendingRunId ||
      activeRun ||
      pausedRun ||
      conversationLoading ||
      !providersLoaded ||
      (!chatSettings && !chatSettingsLoadFailed) ||
      !selectedModel ||
      incompatibleAttachments ||
      (pendingAttachments.length > 0 && !attachmentPolicy),
  )
  const transcriptSnapshot =
    deferredSnapshot?.conversation.id === selectedId
      ? deferredSnapshot
      : snapshot?.conversation.id === selectedId
        ? snapshot
        : undefined
  const conversationTopic = snapshot?.conversation.topicId
    ? topics.find(({ id }) => id === snapshot.conversation.topicId)
    : undefined
  const selectedTopic = selectedTopicId ? topics.find(({ id }) => id === selectedTopicId) : undefined
  const selectedTopicConversations = selectedTopic
    ? conversations.filter(({ topicId }) => topicId === selectedTopic.id)
    : []
  const missingTopic = Boolean(selectedTopicId && !loadingList && !selectedTopic)
  const mainTranscript = transcriptSnapshot ? projectTranscript(transcriptSnapshot, progress, optimistic) : []
  const researchBranch = selectedResearchBranchId
    ? transcriptSnapshot?.branches.find(
        (branch) => branch.id === selectedResearchBranchId && branch.kind === "research",
      )
    : undefined
  const researchBranchMissing = Boolean(selectedResearchBranchId && transcriptSnapshot && !researchBranch)
  const magiDetailRun = selectedMagi
    ? transcriptSnapshot?.runs.find((run) => run.id === selectedMagi.runId && run.checkpoint?.magi)
    : undefined
  const transcript =
    transcriptSnapshot && researchBranch
      ? projectTranscript(transcriptSnapshot, progress, undefined, researchBranch.id)
      : selectedResearchBranchId
        ? []
        : mainTranscript
  const followUps =
    !selectedResearchBranchId &&
    !promptBlocked &&
    !draft &&
    !pendingAttachments.length &&
    transcriptSnapshot === snapshot
      ? latestSuggestions(transcript)
      : []
  const revertedMessageCount =
    snapshot?.history?.reverted ??
    snapshot?.revertBoundaries?.reduce(
      (count, boundary) =>
        count +
        snapshot.messages.filter(
          ({ message }) => message.branchId === boundary.branchId && message.sequence >= boundary.sequence,
        ).length,
      0,
    )

  const refreshConversationList = async (initialize = false) => {
    if (listRefreshRef.current.inFlight) return
    listRefreshRef.current.inFlight = true
    const version = ++listRefreshRef.current.version
    try {
      const next = await api.listConversations()
      if (version !== listRefreshRef.current.version) return
      setConversations(next)
      if (initialize) {
        const resolved = routeFromLocation(window.location, next)
        if (resolved.malformed) window.history.replaceState(null, "", "/")
        setMissingConversation(resolved.missing)
        setSelectedId(
          !resolved.missing
            ? resolved.route.kind === "conversation"
              ? resolved.route.id
              : resolved.route.kind === "research" || resolved.route.kind === "magi"
                ? resolved.route.conversationId
                : undefined
            : undefined,
        )
        setSelectedTopicId(!resolved.missing && resolved.route.kind === "topic" ? resolved.route.id : undefined)
        setSelectedResearchBranchId(
          resolved.route.kind === "research" && !resolved.missing ? resolved.route.branchId : undefined,
        )
        setSelectedMagi(resolved.route.kind === "magi" && !resolved.missing ? resolved.route : undefined)
      }
    } catch (reason) {
      if (initialize) setError(errorMessage(reason))
    } finally {
      listRefreshRef.current.inFlight = false
    }
  }

  const refreshTopics = async () => {
    try {
      setTopics(await api.listTopics())
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const refreshModels = (force = false, replacePending = false) => {
    if (connectionPrompt) return Promise.resolve()
    if (modelsRefreshRef.current.pending && !replacePending) return modelsRefreshRef.current.pending
    const version = ++modelsRefreshRef.current.version
    setModelsRefreshing(true)
    const pending = Promise.all([api.listProviders(), api.getCatalog(force)])
      .then(([status, catalog]) => {
        if (version !== modelsRefreshRef.current.version) return
        setProviders(status.providers)
        setCatalog(catalog)
        setModelsRefreshFailed(false)
      })
      .catch((reason: unknown) => {
        if (version === modelsRefreshRef.current.version) setModelsRefreshFailed(true)
        throw reason
      })
      .finally(() => {
        if (version !== modelsRefreshRef.current.version) return
        modelsRefreshRef.current.pending = undefined
        setModelsRefreshing(false)
        setProvidersLoaded(true)
      })
    modelsRefreshRef.current.pending = pending
    return pending
  }

  useEffect(() => {
    if (connectionPrompt) return
    let controller: AbortController | undefined
    const load = () => {
      controller?.abort()
      controller = new AbortController()
      const current = controller
      void api.getAttachmentPolicy(current.signal).then(
        (policy) => !current.signal.aborted && setAttachmentPolicy(policy),
        () => !current.signal.aborted && setAttachmentPolicy(undefined),
      )
    }
    load()
    window.addEventListener("focus", load)
    return () => {
      controller?.abort()
      window.removeEventListener("focus", load)
    }
  }, [api, connectionPrompt])

  useEffect(() => {
    if (connectionPrompt) return
    let cancelled = false
    void Promise.allSettled([
      refreshConversationList(true),
      refreshTopics(),
      api.getChatSettings().then(
        (settings) => {
          if (cancelled) return
          setChatSettings(settings)
          setChatSettingsLoadFailed(false)
        },
        () => {
          if (!cancelled) setChatSettingsLoadFailed(true)
        },
      ),
      refreshModels(),
      api.getResearchStatus(),
    ])
      .then((results) => {
        if (cancelled) return
        const [conversationResult, , , providerResult, researchResult] = results
        if (researchResult.status === "fulfilled") setResearch(researchResult.value)
        const failed = results.find((result) => result.status === "rejected")
        if (
          failed?.status === "rejected" &&
          conversationResult.status === "rejected" &&
          providerResult.status === "rejected"
        )
          setError(errorMessage(failed.reason))
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingList(false)
          setProvidersLoaded(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [api, connectionPrompt])

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshModels().catch(() => undefined)
    }
    const interval = window.setInterval(refresh, 5 * 60_000)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
      modelsRefreshRef.current.version++
      modelsRefreshRef.current.pending = undefined
    }
  }, [api, connectionPrompt])

  useEffect(() => {
    if (connectionPrompt) return
    const refresh = () => {
      if (document.visibilityState === "visible") void refreshConversationList()
      if (document.visibilityState === "visible") void refreshTopics()
      if (document.visibilityState === "visible" && server.mode === "cloud" && !connectionPrompt)
        void api
          .getResearchStatus()
          .then(setResearch)
          .catch(() => undefined)
    }
    let interval: number | undefined
    const startPolling = () => {
      if (interval !== undefined) window.clearInterval(interval)
      interval = document.visibilityState === "visible" ? window.setInterval(refresh, 5_000) : undefined
      refresh()
    }
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", startPolling)
    startPolling()
    return () => {
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", startPolling)
      if (interval !== undefined) window.clearInterval(interval)
    }
  }, [api, connectionPrompt])

  useEffect(() => {
    const onPopState = () => {
      const route = routeForPath(window.location.pathname)
      if (!route) {
        window.history.replaceState(null, "", "/")
        newConversation()
        return
      }
      const resolved = routeFromLocation(window.location, conversations, topics)
      const missingConversationRoute =
        resolved.missing && (route.kind === "conversation" || route.kind === "research" || route.kind === "magi")
      setMissingConversation(missingConversationRoute)
      if (route.kind === "new") newConversation(false)
      else if (route.kind === "topic") {
        if (resolved.missing) {
          clearConversationView()
          setSelectedTopicId(route.id)
        } else selectTopic(route.id, false)
      } else if (route.kind === "conversation" && !resolved.missing) selectConversation(route.id, false)
      else if (route.kind === "research" && !resolved.missing)
        selectResearchBranch(route.conversationId, route.branchId, false)
      else if (route.kind === "magi" && !resolved.missing) selectMagiReview(route.conversationId, route.runId, false)
      else clearConversationView()
    }
    window.addEventListener("popstate", onPopState)
    return () => window.removeEventListener("popstate", onPopState)
  }, [conversations, topics, selectedId, selectedResearchBranchId, selectedMagi])

  useEffect(() => {
    if (!selectedId || loadingList || missingConversation) {
      setConnection("idle")
      return
    }
    const conversationId = selectedId
    const detail = routeForPath(window.location.pathname)
    let closed = false
    setConnection("connecting")

    const acceptSnapshot = (next: ConversationSnapshot, nextProgress?: ProgressByRun) => {
      if (closed || !isCurrentConversationSnapshot(selectedId, next)) return
      // A list request started before this snapshot must not restore stale execution status.
      listRefreshRef.current.version += 1
      for (const { message } of next.messages) settleReceipt(message.id)
      startTransition(() => {
        setSnapshot((current) => mergeHistory(current, next))
        // Keep the visible stream until its authoritative replacement is committed.
        setProgress(
          (current) =>
            nextProgress ??
            next.runs.reduce(
              (remaining, run) =>
                run.status === "pending" || run.status === "running" ? remaining : removeProgress(remaining, run.id),
              current,
            ),
        )
        setOptimistic((current) =>
          current && next.messages.some(({ message }) => message.id === current.message.id) ? undefined : current,
        )
        setPendingRunId((current) => (current && next.runs.some(({ id }) => id === current) ? undefined : current))
        setConversations((current) => upsertConversation(current, listItemForSnapshot(next)))
      })
    }
    const controller = new AbortController()
    let recent = true
    const snapshots = createSnapshotRefresh(
      () => {
        const page = recent ? "recent" : "latest"
        recent = false
        return api.getConversation(conversationId, controller.signal, page)
      },
      (next) => acceptSnapshot(next),
      (reason) => setError(errorMessage(reason)),
    )
    let cursor: number | undefined
    const reconnect = async () => {
      while (!closed) {
        try {
          await api.streamConversation(
            conversationId,
            cursor,
            controller.signal,
            () => !closed && setConnection("connected"),
            (event) => {
              if (closed) return
              if (event.id !== undefined) cursor = event.id
              try {
                if (event.event === "snapshot") {
                  const next = parseConversationStreamSnapshot(event.data)
                  snapshots.invalidate()
                  acceptSnapshot(next.conversation, replaceProgress(next.progress))
                  setPageReads(next.pageReads)
                  setConnection("connected")
                } else if (event.event === "change") {
                  const change = parseConversationEvent(event.data)
                  if (
                    change.type === "run-finished" &&
                    change.data &&
                    typeof change.data === "object" &&
                    !Array.isArray(change.data) &&
                    "runId" in change.data
                  ) {
                    const runId = change.data.runId
                    setPageReads(
                      (current) =>
                        current && {
                          ...current,
                          activities: current.activities.filter((activity) => activity.runId !== runId),
                        },
                    )
                  }
                  if (change.type === "conversation-deleted") {
                    void refreshConversationList()
                    return
                  }
                  if (
                    change.type === "prompt-admitted" ||
                    change.type === "retry-admitted" ||
                    change.type === "revert-staged"
                  )
                    recent = true
                  void snapshots.refresh()
                } else if (event.event === "progress") {
                  const next = parseRunProgressEvent(event.data)
                  setProgress((current) => mergeProgress(current, next))
                } else if (event.event === "progress-snapshot") {
                  const next = parseRunProgressSnapshot(event.data)
                  setProgress((current) =>
                    (current[next.runId]?.sequence ?? -1) > next.sequence
                      ? current
                      : { ...current, [next.runId]: next },
                  )
                } else if (event.event === "page-read-snapshot" || event.event === "page-read-activity") {
                  const next = parsePageReadActivitySnapshot(event.data)
                  if (next.conversationId !== conversationId) return
                  setPageReads((current) =>
                    event.event === "page-read-snapshot" ? next : mergePageReads(current, next),
                  )
                }
              } catch (reason) {
                setError(errorMessage(reason))
              }
            },
            detail?.kind === "research" ? detail.branchId : detail?.kind === "magi" ? detail.runId : undefined,
          )
        } catch (reason) {
          if (controller.signal.aborted) return
          if (!isTransientNetworkError(reason)) setError(errorMessage(reason))
        }
        if (closed) return
        setConnection("reconnecting")
        await new Promise((resolve) => setTimeout(resolve, 1_000))
      }
    }
    void reconnect()

    return () => {
      closed = true
      snapshots.close()
      controller.abort()
    }
  }, [api, loadingList, missingConversation, selectedId])

  useEffect(() => {
    if (!activeRun) return
    setClock(Date.now())
    const interval = window.setInterval(() => setClock(Date.now()), 1_000)
    return () => window.clearInterval(interval)
  }, [activeRun?.id])

  useEffect(() => {
    if (!mobileIndexOpen) return
    let focusFrame = 0
    const visibilityFrame = requestAnimationFrame(() => {
      focusFrame = requestAnimationFrame(() =>
        mobileIndexRef.current?.querySelector<HTMLElement>(".mobile-close")?.focus(),
      )
    })
    const handleDialogKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === "Escape") {
        setMobileIndexOpen(false)
        requestAnimationFrame(() => mobileMenuRef.current?.focus())
        return
      }
      if (event.key !== "Tab") return
      const focusable = mobileIndexRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )
      if (!focusable?.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener("keydown", handleDialogKey)
    return () => {
      cancelAnimationFrame(visibilityFrame)
      cancelAnimationFrame(focusFrame)
      window.removeEventListener("keydown", handleDialogKey)
    }
  }, [mobileIndexOpen])

  useEffect(() => {
    const handleSettingsShortcut = (event: globalThis.KeyboardEvent) => {
      if (
        (!event.metaKey && !event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        (event.key !== "," && event.code !== "Comma")
      )
        return
      event.preventDefault()
      if (settingsOpen || document.querySelector('[data-slot="dialog-content"]')) return
      settingsReturnFocus.current = mobileIndexOpen
        ? mobileMenuRef.current
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
      setMobileIndexOpen(false)
      setSettingsOpen(true)
    }
    window.addEventListener("keydown", handleSettingsShortcut, true)
    return () => window.removeEventListener("keydown", handleSettingsShortcut, true)
  }, [mobileIndexOpen, settingsOpen])

  const closeMobileIndex = () => {
    setMobileIndexOpen(false)
    requestAnimationFrame(() => mobileMenuRef.current?.focus())
  }

  const openSettings = () => {
    settingsReturnFocus.current = mobileIndexOpen
      ? mobileMenuRef.current
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setMobileIndexOpen(false)
    setSettingsOpen(true)
  }

  const startConversationSettings = (conversation: ConversationRecord) => {
    setRenameId(conversation.id)
    setRenameTitle(conversation.title)
    setConversationTopicId(conversation.topicId ?? "")
  }

  const openConversationFiles = (mode: "import" | "export", conversation?: ConversationListItem) => {
    filesReturnFocus.current = mobileIndexOpen
      ? mobileMenuRef.current
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setMobileIndexOpen(false)
    setFilesDialog({
      mode,
      conversationId: conversation?.id ?? selectedId,
      title: conversation?.title ?? snapshot?.conversation.title,
      generation: ++filesGenerationRef.current,
      navigationVersion: navigationVersionRef.current,
    })
  }

  const prepareConversationAction = (triggerId: string) => {
    const trigger = document.getElementById(triggerId)
    conversationDialogReturnFocus.current = mobileIndexOpen
      ? mobileMenuRef.current
      : trigger instanceof HTMLButtonElement
        ? trigger
        : null
    setMobileIndexOpen(false)
  }

  const restoreConversationDialogFocus = (event: Event) => {
    event.preventDefault()
    const target = conversationDialogReturnFocus.current
    if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true })
    else document.getElementById("message-input")?.focus({ preventScroll: true })
  }

  const saveRename = async (event: FormEvent) => {
    event.preventDefault()
    const id = renameId
    const title = renameTitle.trim()
    if (!id || !title || title.length > 200) return
    setRenameSaving(true)
    setError(undefined)
    try {
      const updated = await api.updateConversation(id, {
        title,
        topicId: conversationTopicId || null,
      })
      setConversations((current) => upsertConversation(current, updated))
      if (snapshot?.conversation.id === id) {
        const topic = updated.topicId ? topics.find(({ id: topicId }) => topicId === updated.topicId) : undefined
        setSnapshot((current) =>
          current
            ? {
                ...current,
                conversation: updated,
                ...(topic ? { topic } : { topic: undefined }),
              }
            : current,
        )
      }
      setRenameId(undefined)
      setConversationTopicId("")
      void refreshTopics()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRenameSaving(false)
    }
  }

  const confirmDelete = async () => {
    const id = deleteId
    if (!id) return
    setDeleteSaving(true)
    setError(undefined)
    try {
      await api.deleteConversation(id)
      setConversations((current) => removeConversation(current, id))
      setDeleteId(undefined)
      if (selectedId === id) newConversation()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setDeleteSaving(false)
    }
  }

  const selectConversation = (id: ConversationID, updateUrl = true) => {
    cancelPendingSend()
    if (id === selectedId) {
      if (updateUrl && (selectedResearchBranchId || selectedMagi))
        window.history.pushState(null, "", pathForRoute({ kind: "conversation", id }))
      setSelectedResearchBranchId(undefined)
      setSelectedMagi(undefined)
      if (mobileIndexOpen) closeMobileIndex()
      return
    }
    navigationVersionRef.current += 1
    if (updateUrl) window.history.pushState(null, "", pathForRoute({ kind: "conversation", id }))
    setMissingConversation(false)
    setSelectedTopicId(undefined)
    setSelectedId(id)
    setSelectedResearchBranchId(undefined)
    setSelectedMagi(undefined)
    detailReturnPosition.current = undefined
    setSnapshot(undefined)
    setProgress({})
    setOptimistic(undefined)
    setPendingRunId(undefined)
    setError(undefined)
    if (mobileIndexOpen) closeMobileIndex()
  }

  const selectResearchBranch = (conversationId: ConversationID, branchId: BranchID, updateUrl = true) => {
    if (!selectedResearchBranchId && !selectedMagi && conversationId === selectedId) {
      const viewport = document.querySelector<HTMLElement>(".conversation-viewport")
      if (viewport)
        detailReturnPosition.current = { conversationId, top: viewport.scrollTop, focusId: `research-${branchId}` }
    }
    cancelPendingSend()
    if (updateUrl) window.history.pushState(null, "", pathForRoute({ kind: "research", conversationId, branchId }))
    setMissingConversation(false)
    setSelectedTopicId(undefined)
    setSelectedResearchBranchId(branchId)
    setSelectedMagi(undefined)
    setError(undefined)
    if (conversationId !== selectedId) {
      navigationVersionRef.current += 1
      setSelectedId(conversationId)
      setSnapshot(undefined)
      setProgress({})
      setOptimistic(undefined)
      setPendingRunId(undefined)
    }
    if (mobileIndexOpen) closeMobileIndex()
  }

  const selectMagiReview = (conversationId: ConversationID, runId: RunID, updateUrl = true) => {
    if (!selectedMagi && conversationId === selectedId) {
      const viewport = document.querySelector<HTMLElement>(".conversation-viewport")
      if (viewport) detailReturnPosition.current = { conversationId, top: viewport.scrollTop, focusId: `magi-${runId}` }
    }
    if (conversationId !== selectedId) {
      selectConversation(conversationId, false)
    }
    const route = { kind: "magi", conversationId, runId } as const
    if (updateUrl) window.history.pushState(null, "", pathForRoute(route))
    setMissingConversation(false)
    setSelectedTopicId(undefined)
    setSelectedResearchBranchId(undefined)
    setSelectedMagi(route)
    setError(undefined)
    if (mobileIndexOpen) closeMobileIndex()
  }

  const clearConversationView = () => {
    cancelPendingSend()
    navigationVersionRef.current += 1
    setSelectedId(undefined)
    setSelectedResearchBranchId(undefined)
    setSelectedMagi(undefined)
    detailReturnPosition.current = undefined
    setSelectedTopicId(undefined)
    setSnapshot(undefined)
    setProgress({})
    setOptimistic(undefined)
    setPendingRunId(undefined)
    setError(undefined)
  }

  const newConversation = (updateUrl = true) => {
    if (updateUrl) window.history.pushState(null, "", "/")
    setMissingConversation(false)
    clearConversationView()
    setDrafts((current) => ({ ...current, new: "" }))
    setSessionChoices((current) => {
      const next = { ...current }
      delete next.new
      return next
    })
    uploadsRef.current?.clear("new")
    if (mobileIndexOpen) closeMobileIndex()
  }

  const selectTopic = (id: TopicID, updateUrl = true) => {
    setSessionChoices((current) => {
      const next = { ...current }
      delete next.new
      return next
    })
    cancelPendingSend()
    navigationVersionRef.current += 1
    if (updateUrl) window.history.pushState(null, "", pathForRoute({ kind: "topic", id }))
    setMissingConversation(false)
    setSelectedId(undefined)
    setSelectedResearchBranchId(undefined)
    setSelectedMagi(undefined)
    detailReturnPosition.current = undefined
    setSelectedTopicId(id)
    setSnapshot(undefined)
    setProgress({})
    setOptimistic(undefined)
    setPendingRunId(undefined)
    setError(undefined)
    if (mobileIndexOpen) closeMobileIndex()
  }

  const focusComposer = () => {
    requestAnimationFrame(() => document.getElementById("message-input")?.focus({ preventScroll: true }))
  }

  const startNewConversation = () => {
    newConversation()
    focusComposer()
  }

  const startTopicConversation = (id: TopicID) => {
    selectTopic(id)
    focusComposer()
  }

  const openTopicDialog = (topic?: TopicRecord) => {
    setTopicDialog(topic ? { mode: "edit", id: topic.id } : { mode: "create" })
    setTopicTitle(topic?.title ?? "")
    setTopicPrompt(topic?.systemPrompt ?? "")
  }

  const saveTopic = async (event: FormEvent) => {
    event.preventDefault()
    const title = topicTitle.trim()
    const systemPrompt = topicPrompt.trim()
    if (!title || title.length > 200 || topicSaving || !isSystemPromptWithinLimit(topicPrompt)) return
    setTopicSaving(true)
    setError(undefined)
    try {
      if (topicDialog?.mode === "create") await api.createTopic({ title, ...(systemPrompt ? { systemPrompt } : {}) })
      else if (topicDialog?.id) await api.updateTopic(topicDialog.id, { title, systemPrompt: systemPrompt || null })
      setTopicDialog(undefined)
      await refreshTopics()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setTopicSaving(false)
    }
  }

  const confirmDeleteTopic = async () => {
    if (!deleteTopicId || deleteTopicSaving) return
    setDeleteTopicSaving(true)
    try {
      await api.deleteTopic(deleteTopicId)
      if (selectedTopicId === deleteTopicId) newConversation()
      setDeleteTopicId(undefined)
      await refreshTopics()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setDeleteTopicSaving(false)
    }
  }

  const saveChatSettings = async (globalSystemPrompt: string) => {
    const value = globalSystemPrompt.trim()
    const updated = await api.updateChatSettings({ globalSystemPrompt: value || null })
    setChatSettings(updated)
  }

  const downloadTopicArchive = async (topic: TopicRecord) => {
    setError(undefined)
    try {
      downloadFile(await api.exportTopic(topic.id), `topic-${topic.id}.magi`)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const sendPrompt = async (textOverride?: string) => {
    const text = (textOverride ?? draft).trim()
    if (text === "/undo" || text === "/redo") {
      if (!selectedId) setError("There is no conversation to change yet.")
      else if (activeRun) setError("Stop the current response before changing conversation history.")
      else await applyRevert(text.slice(1) as "undo" | "redo")
      return
    }
    let attachmentKey = draftKey
    const selectedAttachments = attachmentDrafts[attachmentKey] ?? []
    if ((!text && selectedAttachments.length === 0) || promptBlocked || !selectedModel || submissionRef.current) return
    if (selectedAttachments.some(({ status }) => status === "failed")) {
      setError("Retry or remove the failed attachment before sending.")
      return
    }
    const navigationVersion = navigationVersionRef.current
    const request = { controller: new AbortController(), phase: "waiting" as "waiting" | "creating" | "admitting" }
    submissionRef.current = request
    setSubmissionPhase("waiting")
    setSubmitting(true)
    setError(undefined)
    let conversationId = selectedId
    let branchId = snapshot?.branches[0]?.id
    const ids = {
      messageId: createEntityId<MessageID>(),
      partId: createEntityId<PartID>(),
      runId: createEntityId<RunID>(),
      idempotencyKey: createEntityId(),
    }
    const timing = captureMessageTime()
    const attachmentKeys = selectedAttachments.map(({ key }) => key)

    try {
      const records = await uploadsRef.current!.wait(attachmentKeys, request.controller.signal)
      if (request.controller.signal.aborted || navigationVersion !== navigationVersionRef.current) return
      const uploaded = [...new Map(records.map((record) => [record.sha256, record])).values()]
      const invalid = uploaded.find((record) =>
        attachmentSelectionError({ name: record.name, type: record.mediaType, size: record.size }, attachmentOptions),
      )
      if (invalid)
        throw new ApiError(400, "attachment_unsupported", "The selected model cannot process the uploaded attachment.")
      request.phase = "creating"
      setSubmissionPhase("creating")
      if (!conversationId || !branchId) {
        const created = await api.createConversation(selectedTopicId ? { topicId: selectedTopicId } : {})
        conversationId = created.conversation.id
        branchId = created.branch.id
        setConversations((current) => upsertConversation(current, created.conversation))
        if (navigationVersion !== navigationVersionRef.current) return
        const createdId = created.conversation.id
        uploadsRef.current?.move(attachmentKey, createdId)
        setDrafts((current) => ({ ...current, [createdId]: current[attachmentKey] ?? text, [attachmentKey]: "" }))
        attachmentKey = createdId
        setSessionChoices((current) => migrateSessionChoice(current, "new", createdId))
        window.history.pushState(null, "", pathForRoute({ kind: "conversation", id: createdId }))
        setSelectedTopicId(undefined)
        setSelectedId(createdId)
        setSnapshot({ conversation: created.conversation, branches: [created.branch], messages: [], runs: [] })
      }

      if (request.controller.signal.aborted || navigationVersion !== navigationVersionRef.current) return
      const input: AdmitPromptRequest = {
        conversationId,
        branchId,
        ...ids,
        ...timing,
        model: selectedModel.selection,
        ...(selectedVariant ? { variant: selectedVariant } : {}),
        text,
        ...(uploaded.length > 0 ? { attachmentIds: uploaded.map(({ id }) => id) } : {}),
      }
      const sequence =
        Math.max(
          -1,
          ...(snapshot?.messages
            .filter(({ message }) => message.branchId === branchId)
            .map(({ message }) => message.sequence) ?? []),
        ) + 1
      setOptimistic(
        optimisticPrompt(
          input,
          sequence,
          timing.sentAt,
          uploaded.map((record) => ({
            content: {
              type: "attachment" as const,
              attachmentId: record.id,
              name: record.name,
              mediaType: record.mediaType,
            },
          })),
        ),
      )
      setPendingRunId(input.runId)
      request.phase = "admitting"
      setSubmissionPhase("admitting")
      receiptsRef.current.set(input.messageId, {
        input,
        keys: attachmentKeys,
        draftKey,
        used: new Set(uploaded.map(({ id }) => id)),
      })
      await api.admitPrompt(input)
      settleReceipt(input.messageId)
    } catch (reason) {
      if (navigationVersion !== navigationVersionRef.current) return
      if (request.controller.signal.aborted) return
      if (request.phase === "admitting" && !receiptsRef.current.has(ids.messageId)) return
      if (reason instanceof ApiError) {
        receiptsRef.current.delete(ids.messageId)
        setOptimistic(undefined)
        setPendingRunId(undefined)
        setDrafts((current) => ({ ...current, [conversationId ?? draftKey]: text }))
        setError(errorMessage(reason))
      } else if (request.phase === "admitting") {
        setError("Prompt delivery could not be confirmed. Reconnect or reload before trying again.")
      } else {
        setError(errorMessage(reason))
      }
    } finally {
      if (submissionRef.current === request) {
        submissionRef.current = undefined
        setSubmitting(false)
        setSubmissionPhase(undefined)
      }
    }
  }

  const cancelPendingSend = () => {
    const request = submissionRef.current
    if (!request || request.phase !== "waiting") return
    request.controller.abort()
    submissionRef.current = undefined
    setSubmitting(false)
    setSubmissionPhase(undefined)
  }

  const chooseAttachments = (files: ReadonlyArray<File>) => {
    if (activeRun || submitting) return
    if (!selectedModel || !attachmentPolicy) {
      setError("Select a model and wait for the server's attachment limits before attaching files.")
      return
    }
    const results = validateAttachmentFiles(files, pendingAttachments.length, attachmentOptions)
    setError(
      results.find(({ error }) => error)?.error ??
        (files.length > results.length ? "You can attach up to 16 files to one prompt." : undefined),
    )
    uploadsRef.current?.add(
      draftKey,
      results.filter(({ error }) => !error).map(({ file }) => file),
    )
  }

  const removeAttachment = (key: string) => {
    cancelPendingSend()
    uploadsRef.current?.remove(key)
  }

  const retryAttachment = (key: string) => uploadsRef.current?.retry(key)

  const setModel = (model: ModelSelection) => {
    const catalogModel = catalog?.providers
      .find((provider) => provider.id === model.provider)
      ?.models.find((item) => item.id === model.model)
    const variants = supportedModelVariants(model, catalogModel)
    const variant = selectedVariant && variants.includes(selectedVariant) ? selectedVariant : undefined
    setSessionChoices((current) => ({ ...current, [key]: { model, ...(variant ? { variant } : {}) } }))
  }
  const setVariant = (variant: ModelVariant | undefined) =>
    selectedModel &&
    setSessionChoices((current) => ({
      ...current,
      [key]: { model: selectedModel.selection, ...(variant ? { variant } : {}) },
    }))

  const admitMagiReview = async (source: RunRecord, conversationId: ConversationID, navigationVersion: number) => {
    const admission = magiAdmissionsRef.current.get(source.id) ?? {
      conversationId,
      branchId: source.branchId,
      promptMessageId: source.promptMessageId,
      sourceRunId: source.id,
      runId: createEntityId<RunID>(),
      idempotencyKey: createEntityId(),
      model: source.model,
      magi: true,
    }
    magiAdmissionsRef.current.set(source.id, admission)
    const result = await api.retryRun(admission)
    magiAdmissionsRef.current.delete(source.id)
    if (navigationVersion !== navigationVersionRef.current) return
    setPendingRunId(result.run.status === "pending" || result.run.status === "running" ? result.run.id : undefined)
    setSnapshot((current) =>
      current?.conversation.id === conversationId
        ? {
            ...current,
            runs: current.runs.some((run) => run.id === result.run.id)
              ? current.runs.map((run) => (run.id === result.run.id ? result.run : run))
              : [...current.runs, result.run],
          }
        : current,
    )
  }
  const summonMagi = async (item: TranscriptMessage) => {
    const source = snapshot?.runs.find((run) => run.id === item.message.runId)
    if (!source || source.status !== "completed" || !snapshot || activeRun || pausedRun || submitting || resumeBusy)
      return
    if (!canStartMagiReview(snapshot, source.id)) return
    if (!magiPersonas.every((persona) => chatSettings?.magi?.[persona]?.model)) {
      magiIntroductionReturnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
      setMagiIntroductionOpen(true)
      return
    }
    const version = navigationVersionRef.current
    setSubmitting(true)
    setError(undefined)
    try {
      await requireMagiServer(api)
      await admitMagiReview(source, snapshot.conversation.id, version)
    } catch (reason) {
      if (version === navigationVersionRef.current) setError(errorMessage(reason))
    } finally {
      setSubmitting(false)
    }
  }

  const restartMagiReview = async (run: RunRecord) => {
    if (!snapshot || run.status !== "paused" || !magiRequiresRestart(run) || submitting || resumeBusy || activeRun)
      return
    const source = snapshot.runs.find((candidate) => candidate.id === run.checkpoint?.magi?.sourceRunId)
    if (
      !source ||
      !canStartMagiReview(
        { ...snapshot, runs: snapshot.runs.filter((candidate) => candidate.id !== run.id) },
        source.id,
      )
    ) {
      setMagiActionError({ runId: run.id, message: "The original answer is not available for a new review." })
      return
    }
    if (!chatSettings?.magi) {
      setSettingsSection("magi")
      setSettingsOpen(true)
      return
    }
    const version = navigationVersionRef.current
    setResumeBusy(true)
    setMagiActionError(undefined)
    let cancelledEarlier = false
    try {
      await requireMagiServer(api)
      const cancelled = await api.cancelRun(run.id)
      if (cancelled.run.status !== "cancelled")
        throw new Error("The earlier review could not be cancelled. Refresh its state before restarting.")
      cancelledEarlier = true
      if (version !== navigationVersionRef.current) return
      setSnapshot((current) =>
        current
          ? { ...current, runs: current.runs.map((item) => (item.id === run.id ? cancelled.run : item)) }
          : current,
      )
      await admitMagiReview(source, snapshot.conversation.id, version)
    } catch (reason) {
      if (version === navigationVersionRef.current) {
        setMagiActionError({ runId: run.id, message: errorMessage(reason) })
        if (cancelledEarlier) setError(errorMessage(reason))
      }
    } finally {
      setResumeBusy(false)
    }
  }

  const retryRun = async (item: TranscriptMessage) => {
    if (!item.sourceRunId || !item.promptMessageId || !selectedModel || !snapshot || activeRun || submitting) return
    const navigationVersion = navigationVersionRef.current
    const branchId = snapshot.runs.find(({ id }) => id === item.sourceRunId)?.branchId
    if (!branchId) return
    setSubmitting(true)
    setError(undefined)
    try {
      const retry = await api.retryRun({
        conversationId: selectedId!,
        branchId,
        promptMessageId: item.promptMessageId as MessageID,
        sourceRunId: item.sourceRunId,
        runId: createEntityId<RunID>(),
        idempotencyKey: createEntityId(),
        model: selectedModel.selection,
        ...(selectedVariant ? { variant: selectedVariant } : {}),
      })
      if (navigationVersion !== navigationVersionRef.current) return
      setPendingRunId(retry.run.id)
      setSnapshot((current) => (current ? { ...current, runs: [...current.runs, retry.run] } : current))
    } catch (reason) {
      if (navigationVersion !== navigationVersionRef.current) return
      setError(errorMessage(reason))
    } finally {
      setSubmitting(false)
    }
  }

  const continueRun = async (
    run = pausedRun,
    magiResponse?: { questionId: string; text: string },
    questionResponse?: ResumeRunRequest["questionResponse"],
  ) => {
    if (!run || run.status !== "paused" || resumeBusy) return
    const version = navigationVersionRef.current
    const admission = `${run.id}:${run.checkpointRevision}:${JSON.stringify(questionResponse ?? magiResponse)}`
    const receipt = resumeKeysRef.current.get(admission) ?? {
      idempotencyKey: createEntityId(),
      ...(magiResponse ? { magiResponse: { ...magiResponse, ...captureMessageTime() } } : {}),
      ...(questionResponse ? { questionResponse } : {}),
    }
    resumeKeysRef.current.set(admission, receipt)
    setResumeBusy(true)
    setError(undefined)
    try {
      if (run.checkpoint?.magi) {
        if (magiRequiresRestart(run))
          throw new Error("This review uses an earlier format. Restart the review instead of continuing it.")
        await requireMagiServer(api)
      }
      const resumed = await api.resumeRun({
        runId: run.id,
        ...receipt,
        expectedCheckpointRevision: run.checkpointRevision,
      })
      if (version !== navigationVersionRef.current) return
      listRefreshRef.current.version += 1
      setPendingRunId(resumed.run.id)
      setSnapshot((current) =>
        current
          ? { ...current, runs: current.runs.map((item) => (item.id === resumed.run.id ? resumed.run : item)) }
          : current,
      )
      setConversations((current) =>
        current.map((item) => (item.id === selectedId ? { ...item, execution: executionForRun(resumed.run) } : item)),
      )
      void refreshConversationList()
    } catch (reason) {
      if (version === navigationVersionRef.current) setError(errorMessage(reason))
    } finally {
      setResumeBusy(false)
    }
  }

  const cancelPausedRun = async () => {
    if (!pausedRun || resumeBusy || !selectedId) return
    const version = navigationVersionRef.current
    setResumeBusy(true)
    try {
      const cancelled = await api.cancelRun(pausedRun.id)
      if (cancelled.run.status !== "cancelled" && pausedRun.checkpoint?.magi)
        throw new Error(
          "The selected API could not cancel this saved review. Update or restart it, then refresh its state.",
        )
      const updated = await api.getConversation(selectedId, undefined, "recent")
      if (version === navigationVersionRef.current) setSnapshot((current) => mergeHistory(current, updated))
    } catch (reason) {
      if (version === navigationVersionRef.current) setError(errorMessage(reason))
    } finally {
      setResumeBusy(false)
    }
  }

  const questionForm = question && pausedRun && (
    <ChatQuestionForm
      key={`${pausedRun.id}:${question.toolCallId}`}
      questions={question.questions}
      approval={question.approval}
      busy={resumeBusy}
      onCancel={cancelPausedRun}
      onAnswer={(answers) => void continueRun(pausedRun, undefined, { toolCallId: question.toolCallId, answers })}
    />
  )

  const requestPause = async () => {
    if (!activeRun || activeRun.pauseRequested) return
    setError(undefined)
    try {
      const requested = await api.pauseRun({
        runId: activeRun.id,
        expectedExecutionGeneration: activeRun.executionGeneration,
      })
      listRefreshRef.current.version += 1
      setSnapshot((current) =>
        current
          ? { ...current, runs: current.runs.map((item) => (item.id === requested.run.id ? requested.run : item)) }
          : current,
      )
      setConversations((current) =>
        current.map((item) => (item.id === selectedId ? { ...item, execution: executionForRun(requested.run) } : item)),
      )
      void refreshConversationList()
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const applyRevert = async (operation: "undo" | "redo" | "revert", messageId?: MessageID) => {
    if (!selectedId || !snapshot?.branches[0] || activeRun) return
    const navigationVersion = navigationVersionRef.current
    setError(undefined)
    try {
      const result = await api[operation]({
        conversationId: selectedId,
        branchId: snapshot.branches[0].id,
        ...(messageId ? { messageId } : {}),
      })
      if (navigationVersion !== navigationVersionRef.current) return
      setSnapshot(result.snapshot)
      listRefreshRef.current.version += 1
      setConversations((current) => upsertConversation(current, listItemForSnapshot(result.snapshot)))
      setProgress({})
      if (operation !== "redo" && result.boundary) {
        uploadsRef.current?.clear(draftKey)
        const target = result.snapshot.messages.find(({ message }) => message.id === result.boundary?.messageId)
        const text = target?.parts.find(({ content }) => content.type === "text")?.content
        setDrafts((current) => ({ ...current, [key]: text?.type === "text" ? text.text : "" }))
        for (const { content } of target?.parts ?? []) {
          if (content.type !== "attachment" || !isEntityId(content.attachmentId)) continue
          const id = content.attachmentId
          uploadsRef.current?.restore(
            draftKey,
            new File([], content.name, { type: content.mediaType }),
            async (signal) => {
              const record = await api.getAttachmentMetadata(id, signal)
              if (record.expiredAt || (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()))
                throw new Error("This attachment has expired. Remove it and attach the file again.")
              const blob = await api.getAttachment(id, signal)
              return { record, file: new File([blob], record.name, { type: record.mediaType }) }
            },
          )
        }
      }
      if (operation === "redo") {
        uploadsRef.current?.clear(draftKey)
        setDrafts((current) => ({ ...current, [key]: "" }))
      }
    } catch (reason) {
      if (navigationVersion !== navigationVersionRef.current) return
      setError(errorMessage(reason))
    }
  }

  const stopRun = async () => {
    if (!activeRun) return
    setError(undefined)
    try {
      await api.cancelRun(activeRun.id)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const saveProvider = async (provider: ProviderID) => {
    const draft = providerDrafts[provider]
    if (!draft) return
    const key = draft.key.trim()
    if (!key) return
    setProviderSaving(provider)
    setError(undefined)
    try {
      const credential: ApiProviderCredential = {
        type: "api",
        key,
        ...(Object.keys(draft.metadata).length > 0 ? { metadata: draft.metadata } : {}),
      }
      await api.setProviderKey(provider, credential)
      setProviderDrafts((current) => ({ ...current, [provider]: { key: "", metadata: draft.metadata } }))
      setProviders((await api.listProviders()).providers)
      await refreshModels(true, true)
    } finally {
      setProviderSaving(undefined)
    }
  }

  const removeProvider = async (provider: ProviderID) => {
    setProviderSaving(provider)
    setError(undefined)
    try {
      await api.removeProviderKey(provider)
      setProviders((await api.listProviders()).providers)
      await refreshModels(true, true)
    } finally {
      setProviderSaving(undefined)
    }
  }

  const saveResearch = async () => {
    const key = researchDraft.trim()
    if (!key) return
    setResearchSaving(true)
    setError(undefined)
    try {
      await api.setResearchKey(key)
      setResearchDraft("")
      setResearch(await api.getResearchStatus())
    } finally {
      setResearchSaving(false)
    }
  }

  const removeResearch = async () => {
    setResearchSaving(true)
    setError(undefined)
    try {
      await api.removeResearchKey()
      setResearch(await api.getResearchStatus())
    } finally {
      setResearchSaving(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void sendPrompt()
  }

  const composerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const matchingCommands = slashCommands.filter((command) => command.name.startsWith(draft.trim()))
    if (slashOpen && matchingCommands.length > 0) {
      if (event.key === "Escape") {
        event.preventDefault()
        setSlashOpen(false)
        return
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        setSlashIndex(
          (current) =>
            (current + (event.key === "ArrowDown" ? 1 : -1) + matchingCommands.length) % matchingCommands.length,
        )
        return
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        const command = matchingCommands[slashIndex] ?? matchingCommands[0]
        setSlashOpen(false)
        void sendPrompt(command.name)
        return
      }
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    void sendPrompt()
  }

  const topicActions = (topic: TopicRecord, list = false) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className={list ? "list-actions" : "conversation-actions"}
          variant="ghost"
          size="icon-sm"
          aria-label={t("Actions for topic {{title}}", { title: topic.title })}
        >
          <EllipsisVertical aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="entity-action-menu" align="end" sideOffset={6} collisionPadding={12}>
        <DropdownMenuItem onSelect={() => startTopicConversation(topic.id)}>
          <Plus aria-hidden="true" />
          {t("New conversation")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openTopicDialog(topic)}>
          <Pencil aria-hidden="true" />
          {t("Edit topic")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void downloadTopicArchive(topic)}>
          <Download aria-hidden="true" />
          {t("Export topic")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={conversations.some(({ topicId }) => topicId === topic.id)}
          onSelect={() => setDeleteTopicId(topic.id)}
        >
          <Trash2 aria-hidden="true" />
          {t("Delete topic")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const conversationActions = (conversation: ConversationListItem, location: "sidebar" | "topic" | "header") => {
    const triggerId = location === "header" ? "conversation-actions" : `${location}-actions-${conversation.id}`
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            id={triggerId}
            className={location === "header" ? "conversation-actions" : "list-actions"}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t(location === "header" ? "Actions for {{title}}" : "Actions for conversation {{title}}", {
              title: conversation.title,
            })}
          >
            <EllipsisVertical aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="entity-action-menu" align="end" sideOffset={6} collisionPadding={12}>
          <DropdownMenuItem
            onSelect={() => {
              prepareConversationAction(triggerId)
              startConversationSettings(conversation)
            }}
          >
            <Pencil aria-hidden="true" />
            {t("Conversation settings")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              openConversationFiles("export", conversation)
              if (!mobileIndexOpen) filesReturnFocus.current = document.getElementById(triggerId)
            }}
          >
            <Download aria-hidden="true" />
            {t("Export conversation")}
          </DropdownMenuItem>
          {import.meta.env.DEV && location === "header" && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  prepareConversationAction(triggerId)
                  setDiagnosticsRunId(snapshot?.runs.at(-1)?.id)
                  setDiagnosticsOpen(true)
                }}
              >
                <ScanSearch aria-hidden="true" />
                {t("Run diagnostics")}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              prepareConversationAction(triggerId)
              setDeleteId(conversation.id)
            }}
          >
            <Trash2 aria-hidden="true" />
            {t("Delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <TooltipProvider>
      <div className="magi-shell">
        <a className="skip-link" href={connectionPrompt ? "#cloud-connect" : "#composer"}>
          {t(connectionPrompt ? "Skip to cloud connection" : "Skip to message composer")}
        </a>
        {mobileIndexOpen && (
          <button
            className="index-scrim"
            type="button"
            aria-label={t("Close conversation index")}
            onClick={closeMobileIndex}
          />
        )}
        <aside
          ref={mobileIndexRef}
          className="conversation-index"
          data-open={mobileIndexOpen || undefined}
          aria-label={t("Conversation index")}
          aria-modal={mobileIndexOpen || undefined}
          role={mobileIndexOpen ? "dialog" : undefined}
        >
          <div className="index-heading">
            <div className="wordmark" aria-label={t("Magi home")}>
              <BrandLockup />
            </div>
            <Button className="mobile-close" variant="ghost" size="icon" onClick={closeMobileIndex}>
              <X />
              <span className="sr-only">{t("Close conversation index")}</span>
            </Button>
          </div>

          <div className="index-actions">
            <Button
              className="new-thread"
              variant="outline"
              disabled={Boolean(connectionPrompt)}
              onClick={startNewConversation}
            >
              <Plus data-icon="inline-start" />
              {t("New conversation")}
            </Button>
            <Button
              className="new-topic"
              variant="ghost"
              disabled={Boolean(connectionPrompt)}
              onClick={() => openTopicDialog()}
            >
              <FolderPlus data-icon="inline-start" />
              {t("New topic")}
            </Button>
          </div>

          <nav className="thread-list" aria-label={t("Saved conversations")}>
            {connectionPrompt ? (
              <p className="index-note">{t("Sign in to open this cloud account's conversations.")}</p>
            ) : loadingList ? (
              <p className="index-note" role="status">
                {t("Opening your conversation index…")}
              </p>
            ) : conversations.length === 0 && topics.length === 0 ? (
              <p className="index-note">
                {t(
                  cloud
                    ? "Nothing saved yet. Your first conversation will stay in your private account."
                    : "Nothing saved yet. Your first conversation will stay on this device.",
                )}
              </p>
            ) : (
              <>
                {topics.length > 0 && (
                  <section className="index-group topics-section" aria-labelledby="topics-title">
                    <h2 className="index-label" id="topics-title">
                      {t("Topics")}
                    </h2>
                    {topics.map((topic) => {
                      const working = conversations.some(
                        (conversation) =>
                          conversation.topicId === topic.id &&
                          (conversation.execution?.status === "pending" ||
                            conversation.execution?.status === "running"),
                      )
                      return (
                        <div
                          className="thread-row topic-row"
                          data-active={selectedTopicId === topic.id || undefined}
                          data-working={working || undefined}
                          key={topic.id}
                        >
                          <a
                            href={pathForRoute({ kind: "topic", id: topic.id })}
                            aria-current={selectedTopicId === topic.id ? "page" : undefined}
                            onClick={(event) => {
                              if (!shouldHandleAnchorClick(event.nativeEvent)) return
                              event.preventDefault()
                              selectTopic(topic.id)
                            }}
                          >
                            <span className="thread-title">
                              {working && <span className="working-mark" aria-hidden="true" />}
                              <span className="thread-name">{topic.title}</span>
                              {working && <span className="sr-only">{t("Working")}</span>}
                            </span>
                          </a>
                          {topicActions(topic, true)}
                        </div>
                      )
                    })}
                  </section>
                )}
                <section className="index-group conversations-section" aria-labelledby="conversations-title">
                  <h2 className="index-label" id="conversations-title">
                    {t("Conversations")}
                  </h2>
                  {conversations.filter(({ topicId }) => !topicId).length === 0 ? (
                    <p className="topic-empty">{t("No conversations yet")}</p>
                  ) : (
                    conversations
                      .filter(({ topicId }) => !topicId)
                      .map((conversation) => (
                        <ConversationRow
                          key={conversation.id}
                          conversation={conversation}
                          selectedId={selectedId}
                          onSelect={selectConversation}
                          actions={conversationActions(conversation, "sidebar")}
                        />
                      ))
                  )}
                </section>
              </>
            )}
          </nav>

          <Button
            className="sidebar-settings sidebar-import"
            variant="ghost"
            disabled={Boolean(connectionPrompt)}
            onClick={() => openConversationFiles("import")}
          >
            <Upload aria-hidden="true" />
            <span>{t("Import conversation")}</span>
          </Button>
          <Button className="sidebar-settings settings-trigger" variant="ghost" onClick={openSettings}>
            <Settings aria-hidden="true" />
            <span>{t("Settings")}</span>
          </Button>

          {connectionPrompt ? (
            <div className="local-note">
              <span className="local-pulse" aria-hidden="true" />
              <span>
                <strong>{server.name}</strong>
                {t("Sign in to this cloud server to continue.")}
              </span>
            </div>
          ) : account ? (
            <div className="account-note">
              <span className="account-mark" aria-hidden="true">
                <Cloud />
              </span>
              <span className="account-copy">
                <strong>{account.displayName ?? account.email ?? t("Cloud account")}</strong>
                <span>
                  {server.name}
                  {account.email && account.displayName ? ` · ${account.email}` : ""}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void onSignOut?.()}
                aria-label={t(server.origin === homeOrigin ? "Sign out" : "Disconnect cloud account")}
              >
                <LogOut aria-hidden="true" />
                <span>{t(server.origin === homeOrigin ? "Sign out" : "Disconnect")}</span>
              </button>
            </div>
          ) : (
            <div className="local-note">
              <span className="local-pulse" aria-hidden="true" />
              <span>
                <strong>{server.name}</strong>
                {t("Conversation data stays on this server.")}
              </span>
            </div>
          )}
        </aside>

        <Dialog
          open={Boolean(filesDialog)}
          onOpenChange={(open) => {
            if (!open) {
              filesGenerationRef.current++
              setFilesDialog(undefined)
            }
          }}
        >
          <DialogContent
            className="conversation-files-dialog"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const target = filesReturnFocus.current
              if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true })
              else mobileMenuRef.current?.focus({ preventScroll: true })
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {t(filesDialog?.mode === "export" ? "Export conversation" : "Import conversation")}
              </DialogTitle>
              <DialogDescription>
                {filesDialog?.mode === "export"
                  ? filesDialog.title
                  : `Restore a Magi archive to ${server.name}. Provider credentials are configured separately.`}
              </DialogDescription>
            </DialogHeader>
            {filesDialog && (
              <ConversationFiles
                mode={filesDialog.mode}
                conversationId={filesDialog.conversationId}
                onRestored={(restored, navigate) => {
                  setConversations((current) => upsertConversation(current, restored.conversation))
                  const currentDialog = filesGenerationRef.current === filesDialog.generation
                  if (navigate && currentDialog && navigationVersionRef.current === filesDialog.navigationVersion) {
                    selectConversation(restored.conversation.id)
                    setSnapshot(restored)
                    filesReturnFocus.current = document.getElementById("message-input")
                  }
                  if (currentDialog) setFilesDialog(undefined)
                }}
              />
            )}
          </DialogContent>
        </Dialog>

        <SettingsDialog
          open={settingsOpen}
          section={settingsSection}
          onSectionChange={setSettingsSection}
          onOpenChange={setSettingsOpen}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const target = settingsReturnFocus.current
            settingsReturnFocus.current = null
            requestAnimationFrame(() => {
              if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true })
              else mobileMenuRef.current?.focus({ preventScroll: true })
            })
          }}
          connectionRequired={Boolean(connectionPrompt)}
          catalog={catalog}
          drafts={providerDrafts}
          providers={providers}
          saving={providerSaving}
          onDraftChange={(provider, draft) => setProviderDrafts((current) => ({ ...current, [provider]: draft }))}
          onRemove={removeProvider}
          onSave={saveProvider}
          onProvidersChange={(providers) => {
            setProviders(providers)
            setCatalog(undefined)
            void refreshModels(true, true).catch(() => undefined)
          }}
          research={research}
          researchDraft={researchDraft}
          researchSaving={researchSaving}
          onResearchDraftChange={setResearchDraft}
          onResearchSave={saveResearch}
          onResearchRemove={removeResearch}
          cloud={cloud}
          conversationId={selectedId}
          topicId={conversationTopic?.id ?? selectedTopic?.id}
          onRestored={(restored, navigate) => {
            setConversations((current) => upsertConversation(current, restored.conversation))
            if (navigate) {
              selectConversation(restored.conversation.id)
              setSnapshot(restored)
            }
          }}
          onTopicRestored={(restored) => {
            setTopics((current) => [restored.topic, ...current.filter(({ id }) => id !== restored.topic.id)])
            setConversations((current) =>
              restored.conversations.reduce(
                (next, snapshot) => upsertConversation(next, snapshot.conversation),
                current,
              ),
            )
          }}
          server={server}
          servers={servers}
          homeOrigin={homeOrigin}
          onSelectServer={onSelectServer}
          onRemoveServer={onRemoveServer}
          chatSettings={chatSettings}
          onSaveDefaultModel={async (defaultModel) => {
            setChatSettings(await api.updateChatSettings({ defaultModel }))
          }}
          onSaveChatSettings={saveChatSettings}
          magiModels={availableModels}
          onRefreshModels={() => void refreshModels(true)}
          onSaveMagi={async (magi) => {
            await requireMagiServer(api)
            setChatSettings(await api.updateChatSettings({ magi }))
          }}
        />

        <Dialog open={magiIntroductionOpen} onOpenChange={setMagiIntroductionOpen}>
          <DialogContent
            className="magi-introduction"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              if (!settingsOpen) magiIntroductionReturnFocus.current?.focus({ preventScroll: true })
            }}
          >
            <DialogHeader>
              <DialogTitle>{t("One answer. Three perspectives.")}</DialogTitle>
              <DialogDescription>
                {t("MAGI brings three AI agents together to review an answer from different perspectives.")}
              </DialogDescription>
            </DialogHeader>
            <MagiExplanation />
            <div className="magi-introduction-actions">
              <Button
                type="button"
                onClick={() => {
                  settingsReturnFocus.current = magiIntroductionReturnFocus.current
                  setMagiIntroductionOpen(false)
                  setSettingsSection("magi")
                  setSettingsOpen(true)
                }}
              >
                {t("Set up MAGI")}
              </Button>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {t("Not now")}
                </Button>
              </DialogClose>
            </div>
          </DialogContent>
        </Dialog>

        <main className="chat-workspace" data-topic={selectedTopicId || undefined} inert={mobileIndexOpen || undefined}>
          <header className="chat-header">
            <Button
              ref={mobileMenuRef}
              className="mobile-menu"
              variant="ghost"
              size="icon"
              onClick={() => setMobileIndexOpen(true)}
            >
              <Menu />
              <span className="sr-only">{t("Open conversation index")}</span>
            </Button>
            <div
              className="conversation-title"
              data-research={Boolean(selectedResearchBranchId || selectedMagi) || undefined}
            >
              <div>
                {snapshot?.conversation ? (
                  <nav
                    className="conversation-breadcrumb"
                    aria-label={t("Breadcrumb")}
                    data-detail={Boolean(selectedResearchBranchId || selectedMagi) || undefined}
                  >
                    {conversationTopic && (
                      <a
                        href={pathForRoute({ kind: "topic", id: conversationTopic.id })}
                        onClick={(event) => {
                          if (!shouldHandleAnchorClick(event.nativeEvent)) return
                          event.preventDefault()
                          selectTopic(conversationTopic.id)
                        }}
                      >
                        {conversationTopic.title}
                      </a>
                    )}
                    {conversationTopic && <span aria-hidden="true">/</span>}
                    {selectedResearchBranchId || selectedMagi ? (
                      <>
                        <a
                          href={pathForRoute({ kind: "conversation", id: snapshot.conversation.id })}
                          title={snapshot.conversation.title}
                          onClick={(event) => {
                            if (!shouldHandleAnchorClick(event.nativeEvent)) return
                            event.preventDefault()
                            selectConversation(snapshot.conversation.id)
                          }}
                        >
                          {snapshot.conversation.title}
                        </a>
                        <span className="breadcrumb-current-separator" aria-hidden="true">
                          /
                        </span>
                        <h1 aria-current="page">
                          {selectedMagi ? t("MAGI review") : (researchBranch?.description ?? t("Research agent"))}
                        </h1>
                      </>
                    ) : (
                      <h1 aria-current="page">{snapshot.conversation.title}</h1>
                    )}
                  </nav>
                ) : selectedTopic ? (
                  <h1>{selectedTopic.title}</h1>
                ) : (
                  <h1>{t(missingTopic ? "Topic not found" : "New conversation")}</h1>
                )}
                {snapshot && (activeRun || pausedRun) && (
                  <p className="execution-status" aria-live="polite">
                    <span aria-hidden="true" className={activeRun ? "working-mark" : "paused-mark"} />
                    {statusText(executionLabel(activeRun, pausedRun, progress, researchRun))}
                    {activeRun?.startedAt && (
                      <time dateTime={activeRun.startedAt}>
                        {" "}
                        · {elapsedLabel(clock - Date.parse(activeRun.startedAt))}
                      </time>
                    )}
                  </p>
                )}
              </div>
            </div>
            <div className="header-actions">
              {snapshot && !selectedResearchBranchId && !selectedMagi && (
                <ConversationUsage snapshot={snapshot} catalog={catalog} providers={providers} />
              )}
              <PageReaderIndicator
                cloud={cloud}
                research={research}
                reconnecting={Boolean(selectedId) && (connection === "reconnecting" || connection === "connecting")}
                signInRequired={Boolean(connectionPrompt)}
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="connection-state"
                    data-state={connectionPrompt ? "sign-in-required" : connection}
                    role="status"
                    aria-live="polite"
                    aria-label={connectionPrompt ? t("Sign-in required") : t(connectionLabel(connection, cloud))}
                    tabIndex={0}
                  >
                    {connection === "connected" && !connectionPrompt ? (
                      <Cloud aria-hidden="true" />
                    ) : (
                      <CloudOff aria-hidden="true" />
                    )}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={8}>
                  {t(connectionPrompt ? "Sign-in required" : connectionLabel(connection, cloud))}
                </TooltipContent>
              </Tooltip>
              {snapshot?.conversation &&
                !selectedResearchBranchId &&
                !selectedMagi &&
                conversationActions(snapshot.conversation, "header")}
              {selectedTopic && topicActions(selectedTopic)}
            </div>
          </header>

          <section
            className="transcript"
            aria-label={
              selectedMagi
                ? t("MAGI council review")
                : selectedResearchBranchId
                  ? t("Research agent transcript")
                  : selectedTopic
                    ? t("{{title}} topic", { title: selectedTopic.title })
                    : t("Conversation transcript")
            }
          >
            {connectionPrompt ? (
              <div className="cloud-connect-panel" id="cloud-connect">
                {connectionPrompt}
              </div>
            ) : missingConversation ? (
              <div className="not-found" role="alert">
                <h2>{t("Conversation not found")}</h2>
                <p>This link does not match a saved conversation in this {cloud ? "account" : "device"}.</p>
                <Button type="button" onClick={() => newConversation()}>
                  {t("Start a new conversation")}
                </Button>
              </div>
            ) : missingTopic ? (
              <div className="not-found" role="alert">
                <h2>{t("Topic not found")}</h2>
                <p>This link does not match a saved topic in this {cloud ? "account" : "device"}.</p>
                <Button type="button" onClick={() => newConversation()}>
                  {t("Start a new conversation")}
                </Button>
              </div>
            ) : conversationLoading ? (
              <div className="transcript-loading" role="status">
                {t("Restoring conversation...")}
              </div>
            ) : researchBranchMissing ? (
              <div className="not-found" role="alert">
                <h2>{t("Research agent not found")}</h2>
                <p>{t("This research branch is not available in the selected conversation.")}</p>
                {selectedId && (
                  <DetailBackLink conversationId={selectedId} onBack={() => selectConversation(selectedId)} />
                )}
              </div>
            ) : selectedMagi ? (
              <div
                className="magi-review-page"
                key={selectedMagi.runId}
                role="region"
                aria-label={t("MAGI review content")}
                tabIndex={0}
              >
                {magiDetailRun ? (
                  <MagiReviewDetail run={magiDetailRun} />
                ) : (
                  <div className="not-found" role="alert">
                    <h2>{t("MAGI review not found")}</h2>
                    <p>{t("This review is not available in the selected conversation.")}</p>
                  </div>
                )}
                {selectedId && (
                  <DetailBackLink conversationId={selectedId} onBack={() => selectConversation(selectedId)} />
                )}
              </div>
            ) : selectedTopic ? (
              <TopicLanding
                topic={selectedTopic}
                conversations={selectedTopicConversations}
                onNewConversation={() => startTopicConversation(selectedTopic.id)}
                onSelectConversation={selectConversation}
                renderActions={(conversation) => conversationActions(conversation, "topic")}
              />
            ) : (
              <Conversation
                key={selectedResearchBranchId ? `${selectedId}:${selectedResearchBranchId}` : (selectedId ?? "new")}
                className="conversation-scroll"
                initial="instant"
                resize="instant"
              >
                <ConversationContent className="transcript-content" scrollClassName="conversation-viewport">
                  {!selectedResearchBranchId && <QuestionNavigation transcript={transcript} />}
                  {selectedResearchBranchId && transcriptSnapshot && researchBranch ? (
                    <>
                      <ResearchAgentTranscript
                        branchId={selectedResearchBranchId}
                        catalog={catalog}
                        snapshot={transcriptSnapshot}
                        progress={progress}
                        pageReads={pageReadActivities}
                      />
                      <DetailBackLink
                        conversationId={transcriptSnapshot.conversation.id}
                        onBack={() => selectConversation(transcriptSnapshot.conversation.id)}
                      />
                    </>
                  ) : transcript.length > 0 ? (
                    <>
                      {groupTranscript(transcript).map((flow) => (
                        <WindowedFlow
                          key={flow.key}
                          items={flow.items}
                          catalog={catalog}
                          snapshot={transcriptSnapshot}
                          progress={progress}
                          pageReads={pageReadActivities}
                          researchDetail={Boolean(selectedResearchBranchId)}
                          onOpenConversation={selectConversation}
                          onOpenResearch={
                            !selectedResearchBranchId && selectedId
                              ? (branchId) => selectResearchBranch(selectedId, branchId)
                              : undefined
                          }
                          onOpenMagi={selectedId ? (runId) => selectMagiReview(selectedId, runId) : undefined}
                          magiSetupState={
                            !chatSettings && !chatSettingsLoadFailed
                              ? "loading"
                              : magiPersonas.every((persona) => chatSettings?.magi?.[persona]?.model)
                                ? "ready"
                                : "setup"
                          }
                          onMagiFollowUp={
                            !selectedResearchBranchId && !activeRun && !pausedRun && !submitting && !resumeBusy
                              ? (text) => {
                                  setDrafts((current) => {
                                    const existing = current[draftKey] ?? ""
                                    return {
                                      ...current,
                                      [draftKey]: existing.includes(text)
                                        ? existing
                                        : [existing, text].filter(Boolean).join("\n\n"),
                                    }
                                  })
                                  setSlashOpen(false)
                                  focusComposer()
                                }
                              : undefined
                          }
                          onRetry={
                            !selectedResearchBranchId && !activeRun && !question && !submitting && !resumeBusy
                              ? (item) => void retryRun(item)
                              : undefined
                          }
                          onMagi={
                            !selectedResearchBranchId && !activeRun && !pausedRun && !submitting && !resumeBusy
                              ? (item) => void summonMagi(item)
                              : undefined
                          }
                          onContinue={
                            !selectedResearchBranchId &&
                            pausedRun &&
                            pausedRun.resumeKind !== "action-required" &&
                            !resumeBusy
                              ? () => void continueRun()
                              : undefined
                          }
                          onUndo={
                            !selectedResearchBranchId && !activeRun && !question && !submitting && !resumeBusy
                              ? (item) => void applyRevert("revert", item.message.id as MessageID)
                              : undefined
                          }
                        />
                      ))}
                      {!selectedResearchBranchId && question?.approval && questionForm}
                      {followUps.length > 0 && (
                        <div className="chat-choices" role="group" aria-label={t("Suggested prompts")}>
                          {followUps.map((text) => (
                            <button key={text} type="button" onClick={() => void sendPrompt(text)}>
                              <span>{text}</span>
                              <ArrowUp aria-hidden="true" />
                            </button>
                          ))}
                        </div>
                      )}
                      {!selectedResearchBranchId && (activeRun?.checkpoint?.magi || pausedRun?.checkpoint?.magi) && (
                        <MagiCouncil
                          conversationId={selectedId!}
                          run={(activeRun?.checkpoint?.magi ? activeRun : pausedRun)!}
                          onOpenReview={selectedId ? (runId) => selectMagiReview(selectedId, runId) : undefined}
                          busy={resumeBusy}
                          actionError={
                            magiActionError && magiActionError.runId === pausedRun?.id
                              ? magiActionError.message
                              : undefined
                          }
                          onRestart={pausedRun ? () => void restartMagiReview(pausedRun) : undefined}
                          onContinue={
                            pausedRun && !magiRequiresRestart(pausedRun) && pausedRun.resumeKind !== "action-required"
                              ? () => void continueRun(pausedRun)
                              : undefined
                          }
                          onAnswer={(text) => {
                            const state = pausedRun?.checkpoint?.magi
                            const question = state && magiQuestion(state)
                            if (question) void continueRun(pausedRun, { questionId: question.id, text })
                          }}
                          onCancel={cancelPausedRun}
                        />
                      )}
                    </>
                  ) : (
                    <ConversationEmptyState className="empty-conversation">
                      <div className="empty-mark brand-empty" aria-hidden="true">
                        <BrandSymbol />
                      </div>
                      <p className="empty-kicker">{t("A quiet place to think")}</p>
                      <h2>{t("What would you like to work through?")}</h2>
                      <p>{t("Start here, then change models whenever another perspective would help.")}</p>
                      <div className="suggestion-list" aria-label={t("Suggested prompts")}>
                        {suggestions.map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            disabled={promptBlocked}
                            onClick={() => void sendPrompt(t(suggestion))}
                          >
                            <span>{t(suggestion)}</span>
                            <ArrowUp aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    </ConversationEmptyState>
                  )}
                </ConversationContent>
                {!selectedResearchBranchId && selectedId && (
                  <EarlierTurns
                    before={transcriptSnapshot?.history?.before}
                    load={async (before, signal) => {
                      try {
                        const page = await api.getConversation(selectedId, signal, before)
                        if (!signal.aborted) setSnapshot((current) => prependHistory(current, page, before))
                      } catch (reason) {
                        if (!signal.aborted) setError(errorMessage(reason))
                        throw reason
                      }
                    }}
                  />
                )}
                <ConversationScrollAnchor
                  restore={
                    detailReturnPosition.current?.conversationId === selectedId
                      ? detailReturnPosition.current
                      : undefined
                  }
                />
                <ConversationScrollButton aria-label={t("Scroll to newest message")} />
              </Conversation>
            )}
          </section>

          {(selectedResearchBranchId || selectedMagi) && selectedId ? (
            (error || connectionError) &&
            !connectionPrompt && (
              <div className="error-banner" role="alert">
                <span>{error ?? connectionError}</span>
                <button type="button" onClick={() => (error ? setError(undefined) : api.retryConnection())}>
                  {t(error ? "Dismiss" : "Retry now")}
                </button>
              </div>
            )
          ) : (
            <footer className="composer-rail" hidden={Boolean(connectionPrompt || missingTopic)}>
              {(error || connectionError) && (
                <div className="error-banner" role="alert">
                  <span>{error ?? connectionError}</span>
                  <button type="button" onClick={() => (error ? setError(undefined) : api.retryConnection())}>
                    {t(error ? "Dismiss" : "Retry now")}
                  </button>
                </div>
              )}
              {selectedId && Boolean(revertedMessageCount) && (
                <div className="undo-dock" role="status">
                  <span>
                    {revertedMessageCount} message{revertedMessageCount === 1 ? "" : "s"} set aside
                  </span>
                  <button type="button" disabled={Boolean(activeRun)} onClick={() => void applyRevert("redo")}>
                    {t("Redo")}
                  </button>
                </div>
              )}
              {providersLoaded && !selectedModel && (
                <p className="credential-hint" role="status">
                  <KeyRound aria-hidden="true" />
                  {t(
                    providers.some((provider) => provider.configured)
                      ? "No models available for your connected providers. Check Settings > Providers or reload the catalog."
                      : "Connect a provider in Settings > Providers before sending.",
                  )}
                </p>
              )}
              {providersLoaded &&
                selectedModel &&
                !choice &&
                chatSettings?.defaultModel &&
                !sameModel(selectedModel.selection, chatSettings.defaultModel) && (
                  <p className="credential-hint" role="status">
                    {t("Your default model is unavailable. Using {{model}} until it is available again.", {
                      model: selectedModel.label,
                    })}
                  </p>
                )}
              {pausedRun && !pausedRun.checkpoint?.magi && !question && (
                <div className="recovery-strip" role="status" aria-live="polite">
                  <div>
                    <strong>{t("Response paused")}</strong>
                    <span>{statusText(pauseCopy(pausedRun.pauseReason))}</span>
                  </div>
                  <div className="recovery-actions">
                    {pausedRun.resumeKind !== "action-required" && (
                      <Button type="button" disabled={resumeBusy} onClick={() => void continueRun()}>
                        {t(
                          resumeBusy
                            ? "Resuming..."
                            : pausedRun.resumeKind === "retry-turn"
                              ? "Retry response"
                              : "Continue",
                        )}
                      </Button>
                    )}
                    {!pausedRun.checkpoint?.magi && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={resumeBusy || submitting}
                        onClick={() => void applyRevert("revert", pausedRun.promptMessageId)}
                      >
                        {t("Edit message")}
                      </Button>
                    )}
                    {selectedModel && !pausedRun.checkpoint?.magi && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={Boolean(activeRun || submitting)}
                        onClick={() => {
                          const item = transcript.find((candidate) => candidate.sourceRunId === pausedRun.id)
                          if (item) void retryRun(item)
                        }}
                      >
                        {t("Start over with {{model}}", { model: selectedModel.label })}
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {!question?.approval && questionForm}
              <form
                className="composer"
                hidden={Boolean(question)}
                id="composer"
                onSubmit={submit}
                onDragOver={(event) => {
                  if (event.dataTransfer.types.includes("Files")) event.preventDefault()
                }}
                onDrop={(event) => {
                  if (!event.dataTransfer.files.length) return
                  event.preventDefault()
                  chooseAttachments(Array.from(event.dataTransfer.files))
                }}
              >
                {(submitting || attachmentsUploading) && (
                  <div className="submission-status" role="status" aria-live="polite">
                    <LoaderCircle className="upload-spinner" aria-hidden="true" />
                    <span>
                      {submitting
                        ? submissionPhase === "waiting"
                          ? `Waiting for attachments · ${pendingAttachments.filter(({ status }) => status === "ready").length}/${pendingAttachments.length} ready`
                          : "Sending message…"
                        : `Preparing attachments · ${pendingAttachments.filter(({ status }) => status === "ready").length}/${pendingAttachments.length} ready`}
                    </span>
                    {submissionPhase === "waiting" && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.preventDefault()
                          cancelPendingSend()
                          focusComposer()
                        }}
                      >
                        {t("Cancel send")}
                      </button>
                    )}
                  </div>
                )}
                <input
                  ref={attachmentInputRef}
                  className="sr-only"
                  type="file"
                  multiple
                  accept={acceptedTypes.join(",")}
                  aria-label={t("Choose files to attach")}
                  onChange={(event) => {
                    chooseAttachments(Array.from(event.target.files ?? []))
                    event.target.value = ""
                  }}
                />
                <label className="sr-only" htmlFor="message-input">
                  {t("Message Magi")}
                </label>
                {pendingAttachments.length > 0 && (
                  <div className="attachment-queue" aria-label={t("Selected attachments")}>
                    {pendingAttachments.map((attachment) => (
                      <div className="attachment-chip" key={attachment.key} data-status={attachment.status}>
                        <AttachmentPreview file={attachment.file} />
                        {["uploading", "processing"].includes(attachment.status) && (
                          <LoaderCircle className="upload-spinner" aria-hidden="true" />
                        )}
                        <span className="attachment-chip-copy">
                          <strong>{attachment.file.name}</strong>
                          <span role="status">
                            {attachmentSelectionError(
                              {
                                name: attachment.file.name,
                                type: attachment.record?.mediaType ?? attachment.file.type,
                                size: attachment.file.size,
                              },
                              attachmentOptions,
                            ) ?? attachmentProgressLabel(attachment)}
                          </span>
                          {attachment.status === "uploading" && attachment.total && (
                            <progress
                              className="attachment-progress"
                              value={attachment.loaded ?? 0}
                              max={attachment.total}
                              aria-label={`Upload progress for ${attachment.file.name}`}
                            />
                          )}
                        </span>
                        {attachment.status === "failed" && (
                          <button
                            type="button"
                            aria-label={`Retry ${attachment.file.name}`}
                            onClick={() => retryAttachment(attachment.key)}
                          >
                            {t("Retry")}
                          </button>
                        )}
                        <button
                          className="attachment-remove"
                          type="button"
                          disabled={Boolean(submitting && submissionPhase !== "waiting")}
                          aria-label={`Remove ${attachment.file.name}`}
                          onClick={() => removeAttachment(attachment.key)}
                        >
                          <X aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <textarea
                  id="message-input"
                  name="message"
                  rows={1}
                  placeholder={
                    selectedTopic
                      ? t("Ask in {{title}}...", { title: selectedTopic.title })
                      : t("Ask, explore, or continue a thought...")
                  }
                  value={draft}
                  readOnly={submitting}
                  aria-busy={submitting}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-controls="composer-commands"
                  aria-expanded={slashOpen && slashCommands.some((command) => command.name.startsWith(draft.trim()))}
                  aria-activedescendant={
                    slashOpen
                      ? slashCommands
                          .filter((command) => command.name.startsWith(draft.trim()))
                          [slashIndex]?.name.slice(1)
                      : undefined
                  }
                  onChange={(event) => {
                    setDrafts((current) => ({ ...current, [draftKey]: event.target.value }))
                    setSlashIndex(0)
                    setSlashOpen(event.target.value.startsWith("/"))
                  }}
                  onKeyDown={composerKeyDown}
                  onPaste={(event) => {
                    const images = clipboardImages(event.clipboardData)
                    if (!images.length) return
                    // Mixed clipboard text still uses the browser's normal insertion/selection behavior.
                    if (!event.clipboardData.getData("text/plain")) event.preventDefault()
                    chooseAttachments(images)
                  }}
                />
                {slashOpen && slashCommands.some((command) => command.name.startsWith(draft.trim())) && (
                  <div className="slash-menu" id="composer-commands" role="listbox" aria-label={t("Composer commands")}>
                    {slashCommands
                      .filter((command) => command.name.startsWith(draft.trim()))
                      .map((command, index) => (
                        <button
                          id={command.name.slice(1)}
                          key={command.name}
                          type="button"
                          role="option"
                          aria-selected={index === slashIndex}
                          disabled={Boolean(activeRun)}
                          onClick={() => {
                            setSlashOpen(false)
                            void sendPrompt(command.name)
                          }}
                        >
                          <strong>{command.name}</strong>
                          <span>{t(command.label)}</span>
                        </button>
                      ))}
                  </div>
                )}
                <div className="composer-tools">
                  <Button
                    className="attach-button"
                    variant="ghost"
                    size="icon"
                    type="button"
                    aria-label={t("Attach files")}
                    disabled={Boolean(
                      activeRun ||
                        submitting ||
                        !selectedModel ||
                        !attachmentPolicy ||
                        pendingAttachments.length >= (attachmentPolicy ?? defaultAttachmentPolicy).maxFiles,
                    )}
                    title={
                      !attachmentPolicy
                        ? "Waiting for this server's attachment limits"
                        : acceptedTypes.some((type) => type.startsWith("video/"))
                          ? `Attach documents, images, or videos (videos up to ${((attachmentPolicy ?? defaultAttachmentPolicy).maxVideoBytes / 1_000_000).toLocaleString()} MB each; 16 files)`
                          : acceptedTypes.some((type) => type.startsWith("image/"))
                            ? "Attach documents or images (16 files)"
                            : "Attach documents (16 files)"
                    }
                    onClick={() => attachmentInputRef.current?.click()}
                  >
                    <FilePlus2 aria-hidden="true" />
                  </Button>
                  {pendingAttachments.some(
                    ({ file }) => file.type.startsWith("image/") || file.type.startsWith("video/"),
                  ) &&
                    typeof attachmentPolicy?.mediaRetentionSeconds === "number" && (
                      <span className="composer-note">
                        Media expires after {formatMediaRetention(attachmentPolicy.mediaRetentionSeconds)}
                      </span>
                    )}
                  <ModelMenu
                    models={availableModels}
                    selection={selectedModel?.selection}
                    onSelect={setModel}
                    onRefresh={(force = false) => void refreshModels(force).catch(() => undefined)}
                    refreshing={modelsRefreshing}
                    stale={
                      modelsRefreshFailed ||
                      Boolean(
                        catalog?.stale || catalog?.providers.some((provider) => provider.modelAvailability?.stale),
                      )
                    }
                  />
                  {selectedModel && availableVariants.length > 1 && (
                    <VariantMenu variants={availableVariants} selection={selectedVariant} onSelect={setVariant} />
                  )}
                  <span className="composer-note">{t("Enter to send · Shift Enter for a new line")}</span>
                  {submitting && !activeRun ? (
                    <Button
                      className="send-button"
                      size="icon"
                      type="button"
                      disabled={submissionPhase !== "waiting"}
                      key="pending-send"
                      onClick={(event) => {
                        event.preventDefault()
                        cancelPendingSend()
                        focusComposer()
                      }}
                      aria-label={t(submissionPhase === "waiting" ? "Cancel pending send" : "Sending message")}
                    >
                      <LoaderCircle className="upload-spinner" aria-hidden="true" />
                    </Button>
                  ) : activeRun ? (
                    <div className="run-controls">
                      <Button
                        className="pause-button"
                        type="button"
                        variant="outline"
                        disabled={activeRun.pauseRequested}
                        onClick={() => void requestPause()}
                      >
                        {t(activeRun.pauseRequested ? "Pausing…" : "Pause")}
                      </Button>
                      <Button
                        className="send-button stop-button"
                        size="icon"
                        type="button"
                        onClick={() => void stopRun()}
                        aria-label={t("Stop response immediately")}
                      >
                        <Square fill="currentColor" aria-hidden="true" />
                      </Button>
                    </div>
                  ) : (
                    <Button
                      className="send-button"
                      size="icon"
                      type="submit"
                      disabled={(!draft.trim() && pendingAttachments.length === 0) || promptBlocked}
                      key="send-message"
                    >
                      <ArrowUp />
                      <span className="sr-only">{t("Send message")}</span>
                    </Button>
                  )}
                </div>
              </form>
              <p className="privacy-line">
                {t("Magi can make mistakes.")}{" "}
                {t(
                  cloud
                    ? "This conversation is stored in your private account."
                    : "Your local conversations are not uploaded.",
                )}
              </p>
            </footer>
          )}
        </main>
      </div>
      {import.meta.env.DEV && (
        <RunDiagnosticsDialog
          open={diagnosticsOpen}
          runs={snapshot?.runs ?? []}
          selectedRunId={diagnosticsRunId}
          diagnostics={diagnostics}
          loading={diagnosticsLoading}
          error={diagnosticsError}
          onOpenChange={(open) => {
            setDiagnosticsOpen(open)
            if (!open) {
              setDiagnostics(undefined)
              setDiagnosticsError(undefined)
            }
          }}
          onSelectRun={setDiagnosticsRunId}
          onCloseAutoFocus={restoreConversationDialogFocus}
        />
      )}
      <Dialog open={Boolean(renameId)} onOpenChange={(open) => !open && !renameSaving && setRenameId(undefined)}>
        <DialogContent className="conversation-settings-dialog" onCloseAutoFocus={restoreConversationDialogFocus}>
          <DialogHeader>
            <DialogTitle>{t("Conversation settings")}</DialogTitle>
            <DialogDescription>
              {t(
                cloud
                  ? "Change the title or topic."
                  : "Change the title or topic, or add instructions for this conversation.",
              )}
            </DialogDescription>
          </DialogHeader>
          <form className="conversation-form" onSubmit={saveRename}>
            <label htmlFor="conversation-title-input">{t("Title")}</label>
            <input
              id="conversation-title-input"
              value={renameTitle}
              maxLength={200}
              autoFocus
              onChange={(event) => setRenameTitle(event.target.value)}
            />
            <label htmlFor="conversation-topic-input">{t("Topic")}</label>
            <select
              id="conversation-topic-input"
              value={conversationTopicId}
              onChange={(event) => setConversationTopicId(event.target.value as TopicID | "")}
            >
              <option value="">{t("Standalone")}</option>
              {topics.map((topic) => (
                <option value={topic.id} key={topic.id}>
                  {topic.title}
                </option>
              ))}
            </select>
            <div className="dialog-actions">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {t("Cancel")}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={!renameTitle.trim() || renameTitle.trim().length > 200 || renameSaving}>
                {t(renameSaving ? "Saving…" : "Save")}
              </Button>
            </div>
          </form>
          {!cloud && renameId && <LocalSessionInstructionsPanel key={renameId} conversationId={renameId} />}
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(deleteId)} onOpenChange={(open) => !open && !deleteSaving && setDeleteId(undefined)}>
        <DialogContent onCloseAutoFocus={restoreConversationDialogFocus}>
          <DialogHeader>
            <DialogTitle>{t("Delete conversation?")}</DialogTitle>
            <DialogDescription>
              {t("This hides the conversation. Unused attachment files are reclaimed on a later restart.")}
            </DialogDescription>
          </DialogHeader>
          <div className="dialog-actions">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("Cancel")}
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" disabled={deleteSaving} onClick={() => void confirmDelete()}>
              {t(deleteSaving ? "Deleting..." : "Delete conversation")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(topicDialog)} onOpenChange={(open) => !open && !topicSaving && setTopicDialog(undefined)}>
        <DialogContent className="topic-settings-dialog">
          <DialogHeader>
            <DialogTitle>{t(topicDialog?.mode === "edit" ? "Edit topic" : "New topic")}</DialogTitle>
            <DialogDescription>
              {t(
                topicDialog?.mode === "edit"
                  ? "Change the topic title or its shared instructions."
                  : "Group related conversations and optionally add shared instructions.",
              )}
            </DialogDescription>
          </DialogHeader>
          <form className="conversation-form" onSubmit={saveTopic}>
            <label htmlFor="topic-title-input">{t("Title")}</label>
            <input
              id="topic-title-input"
              value={topicTitle}
              maxLength={200}
              autoFocus
              onChange={(event) => setTopicTitle(event.target.value)}
            />
            <label htmlFor="topic-prompt-input">
              {t("Topic instructions")} <span className="field-note">{t("Optional")}</span>
            </label>
            <textarea
              id="topic-prompt-input"
              rows={5}
              value={topicPrompt}
              aria-describedby="topic-prompt-note"
              onChange={(event) => {
                if (isSystemPromptWithinLimit(event.target.value)) setTopicPrompt(event.target.value)
              }}
            />
            <p className="field-note" id="topic-prompt-note">
              {promptByteLength(topicPrompt)} / {MAX_SYSTEM_PROMPT_BYTES} bytes
            </p>
            <div className="dialog-actions">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {t("Cancel")}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={!topicTitle.trim() || topicSaving}>
                {t(topicSaving ? "Saving…" : "Save topic")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(deleteTopicId)}
        onOpenChange={(open) => !open && !deleteTopicSaving && setDeleteTopicId(undefined)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Delete topic?")}</DialogTitle>
            <DialogDescription>
              {t("Only empty topics can be deleted. Conversations are never deleted with their topic.")}
            </DialogDescription>
          </DialogHeader>
          <div className="dialog-actions">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("Cancel")}
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteTopicSaving}
              onClick={() => void confirmDeleteTopic()}
            >
              {t(deleteTopicSaving ? "Deleting..." : "Delete topic")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  )
}

function ProviderRequestPrompt({
  request,
  first,
}: {
  readonly request: RunDiagnosticsResponse["providerRequests"][number]
  readonly first: boolean
}) {
  const parsed = request.payload === undefined ? undefined : parseWirePrompt(request.payload, request.protocol)
  const { t, locale } = useI18n()

  return (
    <details className="provider-request" open={first}>
      <summary>
        <span>Request {String(request.sequence).padStart(2, "0")}</span>
        <strong>
          {request.provider} / {request.model}
        </strong>
        <small>
          {request.transport} ·{" "}
          <time dateTime={request.sentAt}>{new Date(request.sentAt).toLocaleTimeString(locale)}</time>
        </small>
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className="provider-request-body">
        {request.payloadStatus !== "complete" || request.payload === undefined ? (
          <p className="run-diagnostics-muted provider-request-empty">
            {request.payloadStatus === "omitted-too-large"
              ? `Exact payload omitted because ${request.payloadBytes.toLocaleString()} bytes exceeds the capture limit. No truncated payload is shown.`
              : "The transport could not expose an exact JSON payload for this send attempt."}
          </p>
        ) : parsed?.status !== "complete" ? (
          <div className="run-diagnostics-notice">
            <strong>{t("Readable prompt unavailable")}</strong>
            <span>{parsed?.message ?? "The exact payload could not be interpreted."}</span>
          </div>
        ) : (
          <>
            <div className="prompt-transcript">
              {parsed.view.entries.length > 0 ? (
                parsed.view.entries.map((entry, index) => (
                  <article className="prompt-entry" data-kind={entry.kind} key={`${entry.path}-${index}`}>
                    <header>
                      <strong>{entry.label}</strong>
                      <small>{entry.path}</small>
                    </header>
                    {entry.text !== undefined && <pre>{entry.text || "(Empty text)"}</pre>}
                    {entry.data !== undefined && <pre>{formatWireValue(entry.data)}</pre>}
                    {entry.note && <p>{entry.note}</p>}
                  </article>
                ))
              ) : (
                <p className="run-diagnostics-muted">{t("This request contains no readable prompt entries.")}</p>
              )}
            </div>
            {parsed.view.tools.length > 0 && (
              <details className="diagnostics-disclosure">
                <summary>
                  <span>{t("Tool definitions")}</span>
                  <small>{parsed.view.tools.length} sent</small>
                  <ChevronDown aria-hidden="true" />
                </summary>
                <div className="wire-tools">
                  {parsed.view.tools.map((tool) => (
                    <article key={tool.path}>
                      <header>
                        <strong>{tool.name}</strong>
                        <small>{tool.path}</small>
                      </header>
                      {tool.description && <p>{tool.description}</p>}
                      {tool.schema !== undefined && <pre>{formatWireValue(tool.schema)}</pre>}
                    </article>
                  ))}
                </div>
              </details>
            )}
            {Object.keys(parsed.view.options).length > 0 && (
              <details className="diagnostics-disclosure">
                <summary>
                  <span>{t("Request options")}</span>
                  <small>{t("Model, limits, sampling, and reasoning")}</small>
                  <ChevronDown aria-hidden="true" />
                </summary>
                <pre>{formatWireValue(parsed.view.options)}</pre>
              </details>
            )}
          </>
        )}
        {request.payload !== undefined && (
          <details className="diagnostics-disclosure exact-json">
            <summary>
              <span>{t("Exact JSON")}</span>
              <small>
                {request.protocol} · {request.payloadBytes.toLocaleString()} bytes
              </small>
              <ChevronDown aria-hidden="true" />
            </summary>
            <pre>{request.payload}</pre>
          </details>
        )}
      </div>
    </details>
  )
}

function RunDiagnosticsDialog({
  open,
  runs,
  selectedRunId,
  diagnostics,
  loading,
  error,
  onOpenChange,
  onSelectRun,
  onCloseAutoFocus,
}: {
  readonly open: boolean
  readonly runs: ReadonlyArray<RunRecord>
  readonly selectedRunId?: RunID
  readonly diagnostics?: RunDiagnosticsResponse
  readonly loading: boolean
  readonly error?: string
  readonly onOpenChange: (open: boolean) => void
  readonly onSelectRun: (id: RunID) => void
  readonly onCloseAutoFocus: (event: Event) => void
}) {
  const providerRequests =
    diagnostics?.providerRequests.filter(
      (request) => request.transport !== undefined && request.payloadStatus !== undefined,
    ) ?? []
  const legacyRequestCount = (diagnostics?.providerRequests.length ?? 0) - providerRequests.length
  const { t, locale } = useI18n()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="run-diagnostics-dialog" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader className="run-diagnostics-header">
          <p className="run-diagnostics-kicker">{t("Development trace")}</p>
          <DialogTitle>{t("Run diagnostics")}</DialogTitle>
          <DialogDescription>
            {t("Inspect the complete prompt and tool context captured at each provider send.")}
          </DialogDescription>
        </DialogHeader>
        {runs.length === 0 ? (
          <div className="run-diagnostics-empty">
            <ScanSearch aria-hidden="true" />
            <p>{t("No runs have been admitted for this conversation.")}</p>
          </div>
        ) : (
          <div className="run-diagnostics-layout">
            <nav className="run-diagnostics-runs" aria-label={t("Conversation runs")}>
              <p>{t("Trace index")}</p>
              {runs.map((run, index) => (
                <button
                  type="button"
                  key={run.id}
                  aria-current={run.id === selectedRunId ? "true" : undefined}
                  onClick={() => onSelectRun(run.id)}
                >
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <span>
                    <strong>{run.model.model}</strong>
                    <small>
                      {run.status} · attempt {run.attempt}
                    </small>
                  </span>
                </button>
              ))}
            </nav>
            <section className="run-diagnostics-detail" aria-live="polite" aria-busy={loading}>
              {loading ? (
                <div className="run-diagnostics-state" role="status">
                  {t("Reading run diagnostics...")}
                </div>
              ) : error ? (
                <div className="run-diagnostics-state" role="alert">
                  <strong>{t("Diagnostics unavailable")}</strong>
                  <span>{error}</span>
                </div>
              ) : diagnostics ? (
                <>
                  <section className="run-diagnostics-summary" aria-labelledby="run-summary-title">
                    <div>
                      <p>Run {diagnostics.run.id.slice(-8)}</p>
                      <h3 id="run-summary-title">{diagnostics.run.model.model}</h3>
                    </div>
                    <span data-status={diagnostics.run.status}>{diagnostics.run.status}</span>
                    <dl>
                      <div>
                        <dt>{t("Provider")}</dt>
                        <dd>{diagnostics.run.model.provider}</dd>
                      </div>
                      <div>
                        <dt>{t("Variant")}</dt>
                        <dd>{diagnostics.run.variant ?? "default"}</dd>
                      </div>
                      <div>
                        <dt>{t("Branch")}</dt>
                        <dd>{diagnostics.run.branchKind ?? "conversation"}</dd>
                      </div>
                      <div>
                        <dt>{t("Created")}</dt>
                        <dd>
                          <time dateTime={diagnostics.run.createdAt}>
                            {new Date(diagnostics.run.createdAt).toLocaleString(locale)}
                          </time>
                        </dd>
                      </div>
                    </dl>
                    {(diagnostics.run.retryOfRunId || diagnostics.run.parentRunId) && (
                      <p className="run-diagnostics-lineage">
                        {diagnostics.run.retryOfRunId
                          ? `Retry of ${diagnostics.run.retryOfRunId.slice(-8)}`
                          : `Research child of ${diagnostics.run.parentRunId?.slice(-8)}`}
                      </p>
                    )}
                  </section>

                  <section className="run-diagnostics-section" aria-labelledby="provider-requests-title">
                    <div className="run-diagnostics-section-heading">
                      <h3 id="provider-requests-title">{t("Prompts sent to model")}</h3>
                      <span>{providerRequests.length} captured requests</span>
                    </div>
                    {providerRequests.length > 0 ? (
                      <div className="provider-request-trace">
                        {providerRequests.map((request, index) => (
                          <ProviderRequestPrompt
                            key={`${request.sequence}-${request.sentAt}`}
                            request={request}
                            first={index === 0}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="run-diagnostics-notice">
                        <strong>{t("No exact wire payload was captured for this run.")}</strong>
                        <span>
                          {legacyRequestCount > 0
                            ? `${legacyRequestCount} legacy request event${legacyRequestCount === 1 ? " was" : "s were"} recorded without payload bodies.`
                            : "Magi does not reconstruct historical provider prompts from saved conversation data."}
                        </span>
                      </div>
                    )}
                  </section>

                  <section className="run-diagnostics-section" aria-labelledby="execution-summary-title">
                    <div className="run-diagnostics-section-heading">
                      <h3 id="execution-summary-title">{t("Persisted outcome")}</h3>
                      <span>{t("Not part of the wire request")}</span>
                    </div>
                    {diagnostics.execution ? (
                      <dl className="run-diagnostics-metrics">
                        <div>
                          <dt>{t("Finish reason")}</dt>
                          <dd>{diagnostics.execution.finishReason ?? "Not reported"}</dd>
                        </div>
                        <div>
                          <dt>{t("Input tokens")}</dt>
                          <dd>
                            {diagnostics.execution.usage?.inputTokens ??
                              diagnostics.execution.contextSelection?.inputTokens ??
                              "Not reported"}
                          </dd>
                        </div>
                        <div>
                          <dt>{t("Output tokens")}</dt>
                          <dd>{diagnostics.execution.usage?.outputTokens ?? "Not reported"}</dd>
                        </div>
                        <div>
                          <dt>{t("Output limit")}</dt>
                          <dd>{diagnostics.execution.contextSelection?.maxOutputTokens ?? "Not reported"}</dd>
                        </div>
                        <div>
                          <dt>{t("Omitted messages")}</dt>
                          <dd>{diagnostics.execution.contextSelection?.omittedMessages ?? "Not reported"}</dd>
                        </div>
                        <div>
                          <dt>{t("Compacted messages")}</dt>
                          <dd>{diagnostics.execution.contextSelection?.compactedMessages ?? "Not reported"}</dd>
                        </div>
                      </dl>
                    ) : (
                      <p className="run-diagnostics-muted">
                        {t("Execution metadata has not been persisted for this run.")}
                      </p>
                    )}
                    <div className="run-diagnostics-tools">
                      <strong>{t("Tools")}</strong>
                      {diagnostics.tools.length > 0 ? (
                        <div>
                          {diagnostics.tools.map((tool) => (
                            <span key={tool}>{tool}</span>
                          ))}
                        </div>
                      ) : (
                        <span>{t("None recorded")}</span>
                      )}
                    </div>
                  </section>
                </>
              ) : (
                <div className="run-diagnostics-state" role="status">
                  Select a run to inspect its trace.
                </div>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function TopicLanding({
  conversations,
  onNewConversation,
  onSelectConversation,
  renderActions,
  topic,
}: {
  readonly conversations: ReadonlyArray<ConversationListItem>
  readonly onNewConversation: () => void
  readonly onSelectConversation: (id: ConversationID) => void
  readonly renderActions: (conversation: ConversationListItem) => ReactNode
  readonly topic: TopicRecord
}) {
  const { t, locale } = useI18n()
  return (
    <div className="topic-page-scroll">
      <div className="topic-landing">
        <header className="topic-hero">
          <div className="topic-hero-mark" aria-hidden="true">
            <Folder />
          </div>
          <div className="topic-hero-heading">
            <div>
              <p className="eyebrow">{t("Topic")}</p>
              <h2>{topic.title}</h2>
            </div>
          </div>
          <p className="topic-hero-summary">
            {conversations.length === 0
              ? t("Start the first conversation in this topic.")
              : t("{{count}} conversations", { count: conversations.length })}
          </p>
          <Button className="topic-start" type="button" variant="ghost" onClick={onNewConversation}>
            <Plus data-icon="inline-start" aria-hidden="true" />
            {t("Start a conversation")}
          </Button>
        </header>

        <section className="topic-conversations" aria-labelledby="topic-conversations-title">
          <div className="topic-conversations-heading">
            <h3 id="topic-conversations-title">{t("Previous conversations")}</h3>
            {conversations.length > 0 && <span>{conversations.length}</span>}
          </div>
          {conversations.length === 0 ? (
            <div className="topic-conversations-empty">
              <p>{t("No conversations yet")}</p>
              <span>{t("Your first message below will create one in this topic.")}</span>
            </div>
          ) : (
            <ol className="topic-conversation-list">
              {conversations.map((conversation) => {
                const working =
                  conversation.execution?.status === "pending" || conversation.execution?.status === "running"
                const paused = conversation.execution?.status === "paused"
                return (
                  <li key={conversation.id} data-working={working || undefined}>
                    <a
                      href={pathForRoute({ kind: "conversation", id: conversation.id })}
                      onClick={(event) => {
                        if (!shouldHandleAnchorClick(event.nativeEvent)) return
                        event.preventDefault()
                        onSelectConversation(conversation.id)
                      }}
                    >
                      <span className="topic-conversation-title">
                        {working && <span className="working-mark" aria-hidden="true" />}
                        {paused && (
                          <span className="paused-mark" aria-hidden="true">
                            {t("Paused")}
                          </span>
                        )}
                        <span>{conversation.title}</span>
                      </span>
                      <time dateTime={conversation.updatedAt}>{relativeDate(conversation.updatedAt, locale, t)}</time>
                    </a>
                    {renderActions(conversation)}
                  </li>
                )
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  )
}

function ConversationRow({
  conversation,
  onSelect,
  selectedId,
  actions,
}: {
  readonly conversation: ConversationListItem
  readonly onSelect: (id: ConversationID) => void
  readonly selectedId: ConversationID | undefined
  readonly actions: ReactNode
}) {
  const working = conversation.execution?.status === "pending" || conversation.execution?.status === "running"
  const { t } = useI18n()
  const paused = conversation.execution?.status === "paused"
  const pauseLabel =
    conversation.execution?.pauseReason === "magi_review_failed"
      ? "Review failed"
      : conversation.execution?.pauseReason === "magi_question" || conversation.execution?.pauseReason === "question"
        ? "Awaiting your answer"
        : "Paused"
  return (
    <div
      className="thread-row"
      data-active={conversation.id === selectedId || undefined}
      data-working={working || undefined}
    >
      <a
        href={pathForRoute({ kind: "conversation", id: conversation.id })}
        aria-current={conversation.id === selectedId ? "page" : undefined}
        onClick={(event) => {
          if (!shouldHandleAnchorClick(event.nativeEvent)) return
          event.preventDefault()
          onSelect(conversation.id)
        }}
      >
        <span className="thread-title">
          {working ? (
            <span className="working-mark" aria-hidden="true" />
          ) : paused ? (
            <span className="paused-mark" aria-hidden="true">
              {t(pauseLabel)}
            </span>
          ) : null}
          <span className="thread-name">{conversation.title}</span>
          {working && <span className="sr-only">{t("Working")}</span>}
          {paused && <span className="sr-only">{t(pauseLabel)}</span>}
        </span>
      </a>
      {actions}
    </div>
  )
}

function WindowedFlow(props: ComponentProps<typeof TranscriptFlow>) {
  const flow = <TranscriptFlow {...props} />
  return props.items[0]?.message.role === "user" ? flow : <AnswerWindow>{flow}</AnswerWindow>
}

function TranscriptFlow({
  items,
  catalog,
  snapshot,
  progress = {},
  pageReads = [],
  researchDetail = false,
  onOpenConversation,
  onOpenResearch,
  onOpenMagi,
  onMagiFollowUp,
  magiSetupState = "loading",
  onRetry,
  onContinue,
  onUndo,
  onMagi,
}: {
  readonly items: ReadonlyArray<TranscriptMessage>
  readonly catalog?: ProviderCatalogResponse
  readonly snapshot?: ConversationSnapshot
  readonly progress?: ProgressByRun
  readonly pageReads?: ReadonlyArray<PageReadActivity>
  readonly researchDetail?: boolean
  readonly onOpenConversation?: (id: ConversationID) => void
  readonly onOpenResearch?: (branchId: BranchID) => void
  readonly onOpenMagi?: (runId: RunID) => void
  readonly onMagiFollowUp?: (text: string) => void
  readonly magiSetupState?: "loading" | "setup" | "ready"
  readonly onRetry?: (item: TranscriptMessage) => void
  readonly onContinue?: () => void
  readonly onUndo?: (item: TranscriptMessage) => void
  readonly onMagi?: (item: TranscriptMessage) => void
}) {
  const { t } = useI18n()
  const first = items[0]
  if (!first) return null
  if (first.message.role === "user") {
    const contextMessage = contextNotice(first.message)
    if (researchDetail)
      return (
        <section className="research-brief" id={`message-${first.message.id}`} aria-label={t("Research brief")}>
          <span className="research-brief-label">{t("Research brief")}</span>
          <div className="research-brief-content">
            {first.parts.map(({ id, content }) =>
              content.type === "text" ? (
                <UserText key={id} text={content.text} />
              ) : (
                <PartFallback content={content} key={id} />
              ),
            )}
          </div>
        </section>
      )
    return (
      <article
        id={`message-${first.message.id}`}
        tabIndex={0}
        className="transcript-message is-user"
        data-streaming={first.streaming || undefined}
      >
        <div className="message-meta">
          <span>{t("You")}</span>
          {first.optimistic && <span className="pending-stamp">{t("Sending")}</span>}
        </div>
        <div className="magi-message-content">
          {contextMessage && (
            <p className="model-stamp" role="note">
              {contextMessage}
            </p>
          )}
          {first.parts.map(({ id, content }) =>
            content.type === "text" ? (
              <UserText key={id} text={content.text} />
            ) : (
              <PartFallback content={content} key={id} />
            ),
          )}
        </div>
        {onUndo && (
          <button className="message-undo" type="button" onClick={() => onUndo(first)}>
            {t("Undo to here")}
          </button>
        )}
      </article>
    )
  }

  const identity = items.find(({ message }) => message.provider || message.model) ?? first
  const providerLabel =
    catalog?.providers.find(({ id }) => id === identity.message.provider)?.name ?? identity.message.provider ?? "Magi"
  const copyMarkdown = assistantMarkdownForClipboard(items)
  const magiRevision = first.magiRevision
  const reviewId = items.find(({ magiReview }) => magiReview)?.magiReview
  const review = reviewId && snapshot?.runs.find(({ id }) => id === reviewId)
  const magiSource = items
    .toReversed()
    .find(
      ({ message }) =>
        message.role === "assistant" &&
        message.status === "complete" &&
        snapshot &&
        message.runId &&
        canStartMagiReview(snapshot, message.runId),
    )
  const retryMagi =
    magiSource && snapshot?.runs.some((run) => run.checkpoint?.magi?.sourceRunId === magiSource.message.runId)
  return (
    <article
      className="transcript-message is-assistant assistant-flow"
      data-streaming={items.some(({ streaming }) => streaming) || undefined}
    >
      <div className="magi-message-content assistant-flow-content">
        {magiRevision && <p className="magi-revision-note">{t("Revised with MAGI")}</p>}
        {assistantFlowSections(items).map((section) =>
          section.kind === "research" ? (
            <ResearchProgress entries={section.entries} snapshot={snapshot} pageReads={pageReads} key={section.key} />
          ) : section.kind === "reasoning" ? (
            <div
              className="assistant-flow-segment is-reasoning"
              id={`message-${section.items[0]?.message.id}`}
              key={section.key}
            >
              <AssistantReasoning
                isStreaming={section.items.some(({ streaming }) => streaming)}
                text={section.items.flatMap(({ parts }) =>
                  parts.flatMap(({ content }) => (content.type === "reasoning" ? [content.text] : [])),
                )}
              />
            </div>
          ) : (
            <AssistantFlowEntry
              item={section.item}
              snapshot={snapshot}
              progress={progress}
              key={section.key}
              onOpenConversation={onOpenConversation}
              onOpenResearch={onOpenResearch}
              onRetry={onRetry && section.item.retryText ? () => onRetry(section.item) : undefined}
              onContinue={onContinue && section.item.paused ? onContinue : undefined}
            />
          ),
        )}
      </div>
      <footer className="assistant-message-footer">
        <div className="message-meta">
          <span>{providerLabel}</span>
          {identity.message.model && <span className="model-stamp">{shortModel(identity.message.model)}</span>}
        </div>
        {copyMarkdown && <AssistantCopyButton markdown={copyMarkdown} />}
        {onMagi && magiSource && (
          <button
            className="magi-summon"
            type="button"
            disabled={magiSetupState === "loading"}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              onMagi(magiSource)
            }}
          >
            {t(
              magiSetupState === "loading"
                ? "Checking MAGI..."
                : magiSetupState === "ready" && retryMagi
                  ? "Retry MAGI review"
                  : "Review with MAGI",
            )}
          </button>
        )}
      </footer>
      {review && snapshot && (
        <MagiCouncil
          conversationId={snapshot.conversation.id}
          run={review}
          onOpenReview={onOpenMagi}
          onFollowUp={onMagiFollowUp}
        />
      )}
    </article>
  )
}

function AssistantCopyButton({ markdown }: { readonly markdown: string }) {
  const { t } = useI18n()
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")
  const resetTimer = useRef<number>(undefined)
  useEffect(
    () => () => {
      if (resetTimer.current !== undefined) window.clearTimeout(resetTimer.current)
    },
    [],
  )
  const label = t(state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy response")
  return (
    <Button
      className={`assistant-copy-action${state === "idle" ? "" : " is-visible"}`}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(markdown)
          setState("copied")
        } catch {
          setState("failed")
        }
        if (resetTimer.current !== undefined) window.clearTimeout(resetTimer.current)
        resetTimer.current = window.setTimeout(() => setState("idle"), 2_000)
      }}
    >
      {state === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </Button>
  )
}

export function ResearchAgentTranscript({
  branchId,
  catalog,
  snapshot,
  progress = {},
  pageReads = [],
}: {
  readonly branchId: BranchID
  readonly catalog?: ProviderCatalogResponse
  readonly snapshot: ConversationSnapshot
  readonly progress?: ProgressByRun
  readonly pageReads?: ReadonlyArray<PageReadActivity>
}) {
  const { t } = useI18n()
  const branch = snapshot.branches.find((candidate) => candidate.id === branchId && candidate.kind === "research")
  if (!branch) return null
  const transcript = projectTranscript(snapshot, progress, undefined, branch.id)
  const parentTask = projectTranscript(snapshot, progress, undefined).find((item) => {
    const card = researchTaskCardFromParts(item.parts)
    return item.sourceRunId === branch.parentRunId && card?.toolCallId === branch.parentToolCallId
  })
  const card = parentTask && researchTaskCardFromParts(parentTask.parts)
  const details = card ? researchTaskDetails(card, snapshot, branch.parentRunId, progress) : undefined
  return (
    <div className="research-agent-transcript">
      {transcript.length > 0 ? (
        groupTranscript(transcript).map((flow) => (
          <TranscriptFlow
            items={flow.items}
            catalog={catalog}
            snapshot={snapshot}
            progress={progress}
            pageReads={pageReads}
            researchDetail
            key={flow.key}
          />
        ))
      ) : (
        <div className="research-agent-empty" role="status">
          {t("Preparing the research agent transcript...")}
        </div>
      )}
      {card && details && <ResearchAgentOutcome card={card} details={details} />}
    </div>
  )
}

type ResearchProgressEntry = { readonly item: TranscriptMessage; readonly card: ResearchCard }
type AssistantFlowSection =
  | { readonly kind: "item"; readonly key: string; readonly item: TranscriptMessage }
  | { readonly kind: "research"; readonly key: string; readonly entries: ReadonlyArray<ResearchProgressEntry> }
  | { readonly kind: "reasoning"; readonly key: string; readonly items: ReadonlyArray<TranscriptMessage> }

const assistantFlowSections = (items: ReadonlyArray<TranscriptMessage>): ReadonlyArray<AssistantFlowSection> => {
  const sections: AssistantFlowSection[] = []
  for (const item of items) {
    const card = researchCardFromParts(item.parts)
    const previous = sections.at(-1)
    if (card && previous?.kind === "research") {
      sections[sections.length - 1] = { ...previous, entries: [...previous.entries, { item, card }] }
      continue
    }
    if (card) {
      sections.push({ kind: "research", key: `research:${item.message.id}`, entries: [{ item, card }] })
      continue
    }
    if (item.parts.length > 0 && item.parts.every(({ content }) => content.type === "reasoning")) {
      if (previous?.kind === "reasoning") {
        sections[sections.length - 1] = { ...previous, items: [...previous.items, item] }
        continue
      }
      sections.push({ kind: "reasoning", key: `reasoning:${item.message.id}`, items: [item] })
      continue
    }
    sections.push({ kind: "item", key: item.message.id, item })
  }
  return sections
}

function AssistantFlowEntry({
  item,
  snapshot,
  progress,
  onOpenConversation,
  onOpenResearch,
  onRetry,
  onContinue,
}: {
  readonly item: TranscriptMessage
  readonly snapshot?: ConversationSnapshot
  readonly progress: ProgressByRun
  readonly onOpenConversation?: (id: ConversationID) => void
  readonly onOpenResearch?: (branchId: BranchID) => void
  readonly onRetry?: () => void
  readonly onContinue?: () => void
}) {
  const taskCard = researchTaskCardFromParts(item.parts)
  const { t, statusText, locale } = useI18n()
  const sourceRun = snapshot?.runs.find((run) => run.id === item.runId)
  const applicationStatus = item.message.id.startsWith("progress:") && sourceRun && !sourceRun.errorMessage
  const contextMessage = contextNotice(item.message)
  const otherParts = item.parts.filter(({ content }) => content.type !== "text" && content.type !== "reasoning")
  if (item.mcp)
    return (
      <p className="field-note" role="status">
        MCP · {item.mcp.tool} · {t(item.mcp.label)}
      </p>
    )
  if (item.memorySaved !== undefined)
    return (
      <p className="field-note" role="status">
        {t(item.memorySaved ? "Preferences saved" : "Preferences not saved")}
      </p>
    )
  if (item.conversationSearch) {
    const { query, label, matches } = item.conversationSearch
    return (
      <section className="past-conversations" aria-label={t("Past conversations")}>
        <p role="status">
          <Search size={15} aria-hidden="true" />
          {t(label)} {query && <bdi>“{query}”</bdi>}
        </p>
        {matches.map(({ conversationId, title, updatedAt, excerpt }) => (
          <a
            key={conversationId}
            href={pathForRoute({ kind: "conversation", id: conversationId })}
            onClick={(event) => {
              if (!onOpenConversation || !shouldHandleAnchorClick(event.nativeEvent)) return
              event.preventDefault()
              onOpenConversation(conversationId)
            }}
          >
            <strong dir="auto">{title}</strong>
            <time dateTime={updatedAt}>{relativeDate(updatedAt, locale, t)}</time>
            <ChevronRight size={15} aria-hidden="true" />
            {excerpt && <span dir="auto">{excerpt}</span>}
          </a>
        ))}
      </section>
    )
  }
  if (item.answeredQuestions)
    return (
      <dl className="chat-answers">
        {item.answeredQuestions.map(({ text, answer }, index) => (
          <div key={index}>
            <dt>{text}</dt>
            <dd>{answer?.join(", ") ?? t("Decide for me")}</dd>
          </div>
        ))}
      </dl>
    )
  if (taskCard)
    return (
      <div className="assistant-flow-segment is-research-task" id={`message-${item.message.id}`}>
        <ResearchTaskProgress
          card={taskCard}
          snapshot={snapshot}
          parentRunId={item.sourceRunId}
          progress={progress}
          onOpenResearch={onOpenResearch}
        />
      </div>
    )
  if (item.message.role === "tool") {
    return (
      <div
        className="assistant-flow-segment assistant-tool-row is-activity"
        id={`message-${item.message.id}`}
        aria-label={t("Tool activity")}
      >
        <span className="assistant-activity-title">{t("Tool activity")}</span>
        {otherParts.map(({ id, content }) => (
          <PartFallback content={content} key={id} onRetry={onRetry} onContinue={onContinue} />
        ))}
      </div>
    )
  }
  return (
    <div
      className="assistant-flow-segment is-response"
      id={`message-${item.message.id}`}
      data-streaming={item.streaming || undefined}
    >
      {contextMessage && (
        <p className="model-stamp" role="note">
          {contextMessage}
        </p>
      )}
      {assistantPartSections(item.parts).map((section) =>
        section.kind === "reasoning" ? (
          <AssistantReasoning isStreaming={item.streaming} key={section.key} text={section.texts} />
        ) : section.part.content.type === "text" ? (
          <AssistantText isStreaming={item.streaming} key={section.part.id} text={section.part.content.text} />
        ) : (
          <PartFallback
            content={
              applicationStatus && section.part.content.type === "error"
                ? { ...section.part.content, message: statusText(section.part.content.message) }
                : section.part.content
            }
            key={section.part.id}
            onRetry={onRetry}
            onContinue={onContinue}
          />
        ),
      )}
      {item.streaming && item.parts.length === 0 && (
        <span className="response-caret" role="status">
          {t("Thinking…")}
        </span>
      )}
    </div>
  )
}

type AssistantPart = TranscriptMessage["parts"][number]
type AssistantPartSection =
  | { readonly kind: "part"; readonly part: AssistantPart }
  | { readonly kind: "reasoning"; readonly key: string; readonly texts: ReadonlyArray<string> }

const assistantPartSections = (parts: ReadonlyArray<AssistantPart>): ReadonlyArray<AssistantPartSection> => {
  const sections: AssistantPartSection[] = []
  for (const part of parts) {
    if (part.content.type !== "reasoning") {
      sections.push({ kind: "part", part })
      continue
    }
    const previous = sections.at(-1)
    if (previous?.kind === "reasoning") {
      sections[sections.length - 1] = { ...previous, texts: [...previous.texts, part.content.text] }
      continue
    }
    sections.push({ kind: "reasoning", key: part.id, texts: [part.content.text] })
  }
  return sections
}

export function ResearchTaskProgress({
  card,
  snapshot,
  parentRunId,
  progress = {},
  onOpenResearch,
}: {
  readonly card: ResearchTaskCard
  readonly snapshot?: ConversationSnapshot
  readonly parentRunId?: RunID
  readonly progress?: ProgressByRun
  readonly onOpenResearch?: (branchId: BranchID) => void
}) {
  const { t } = useI18n()
  const { branch, run, status, transcript, error, partial, durationMs } = researchTaskDetails(
    card,
    snapshot,
    parentRunId,
    progress,
  )
  const active = status === "running" || status === "pending"
  const statusLabel = active
    ? "Working"
    : status === "completed"
      ? "Completed"
      : status === "paused"
        ? "Paused"
        : "Incomplete"
  const trail = researchTrailFromEntries(
    transcript.flatMap((item) => {
      const research = researchCardFromParts(item.parts)
      return research ? [{ card: research }] : []
    }),
    run,
    card.evidence?.length ?? 0,
  )
  const sourceCount = new Set([
    ...(card.readSourceUrls ?? []),
    ...trail.entries.flatMap(({ card }) => {
      if (card.kind !== "page") return []
      const url = card.finalUrl ?? card.url
      return url ? [url] : []
    }),
  ]).size
  const href =
    branch && snapshot
      ? pathForRoute({ kind: "research", conversationId: snapshot.conversation.id, branchId: branch.id })
      : undefined
  const content = (
    <>
      <span className="research-agent-card-icon" data-active={active || undefined} aria-hidden="true">
        <Search />
      </span>
      <span className="research-agent-card-copy">
        <span className="research-agent-card-heading">
          <strong>{t("Research agent")}</strong>
          <span className={`research-agent-card-status is-${status}`}>{t(statusLabel)}</span>
        </span>
        <span className="research-agent-card-description">{card.description}</span>
        {(sourceCount > 0 || partial || formatDuration(durationMs)) && (
          <span className="research-agent-card-meta">
            {sourceCount > 0 && <span>{t("{{count}} sources", { count: sourceCount })}</span>}
            {partial && <span className="is-partial">{t("Partial result")}</span>}
            {formatDuration(durationMs) && <span>{formatDuration(durationMs)}</span>}
          </span>
        )}
      </span>
      {href && <ChevronRight className="research-agent-card-action" aria-hidden="true" />}
      <span className="sr-only">{t("Status: {{status}}", { status: t(status) })}</span>
    </>
  )
  return (
    <section className="research-agent-card" aria-label={t("Research agent {{status}}", { status: t(status) })}>
      {href && branch ? (
        <a
          id={`research-${branch.id}`}
          href={href}
          onClick={(event) => {
            if (!onOpenResearch || !shouldHandleAnchorClick(event.nativeEvent)) return
            event.preventDefault()
            onOpenResearch(branch.id)
          }}
        >
          {content}
        </a>
      ) : (
        <div className="research-agent-card-surface" role={active ? "status" : undefined}>
          {content}
        </div>
      )}
      {!href && error && (
        <p className="research-agent-card-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

function ResearchAgentOutcome({
  card,
  details,
}: {
  readonly card: ResearchTaskCard
  readonly details: ReturnType<typeof researchTaskDetails>
}) {
  const classifiedSources = new Set([...(card.readSourceUrls ?? []), ...(card.discoveredSourceUrls ?? [])])
  const { t } = useI18n()
  const legacySources = card.sourceUrls.filter((url) => !classifiedSources.has(url))
  if (
    !details.answer &&
    !details.error &&
    details.evidence.length === 0 &&
    !card.readSourceUrls?.length &&
    !card.discoveredSourceUrls?.length &&
    legacySources.length === 0
  )
    return null
  return (
    <section className="research-agent-outcome" aria-label={t("Research agent outcome")}>
      {details.answer && <AssistantText text={details.answer} />}
      {details.error && (
        <p className="research-error" role="alert">
          Research failure: {details.error}
        </p>
      )}
      <ResearchEvidenceList evidence={details.evidence} />
      <ResearchSourceList label={t("Sources read")} urls={card.readSourceUrls ?? []} />
      <ResearchSourceList label={t("Sources found")} urls={card.discoveredSourceUrls ?? []} />
      <ResearchSourceList label={t("Sources")} urls={legacySources} />
    </section>
  )
}

function ResearchEvidenceList({
  evidence,
}: {
  readonly evidence: ReadonlyArray<{ readonly url: string; readonly excerpt: string }>
}) {
  const { t } = useI18n()
  if (evidence.length === 0) return null
  return (
    <section className="research-source-group" aria-label={t("Recovered evidence")}>
      <h4>{t("Recovered evidence")}</h4>
      <ul className="research-sources">
        {evidence.map(({ url, excerpt }, index) => {
          const href = safeExternalUrl(url)
          return (
            <li key={`${url}:${index}`}>
              {href ? (
                <a href={href} target="_blank" rel="noreferrer" aria-label={`${url} (opens in a new tab)`}>
                  {sourceLabel(href)}
                </a>
              ) : (
                <span>{t("Source URL unavailable")}</span>
              )}
              <p>{excerpt}</p>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function ResearchProgress({
  entries,
  snapshot,
  pageReads,
}: {
  readonly entries: ReadonlyArray<ResearchProgressEntry>
  readonly snapshot?: ConversationSnapshot
  readonly pageReads: ReadonlyArray<PageReadActivity>
}) {
  const { t } = useI18n()
  const trail = researchTrailFromEntries(
    entries,
    snapshot?.runs.find((run) => run.id === entries[0]?.item.sourceRunId),
    0,
  )
  const failed = trail.failed > 0
  const activePageRead = pageReads.find((activity) =>
    entries.some(
      ({ item }) =>
        (item.sourceRunId ?? item.message.runId) === activity.runId &&
        item.parts.some(({ content }) => content.type === "tool-call" && content.toolCallId === activity.toolCallId),
    ),
  )
  const counts = [
    trail.searches ? t("{{count}} searches", { count: trail.searches }) : undefined,
    trail.readSources ? t("{{count}} sources read", { count: trail.readSources }) : undefined,
    trail.completedReads && !trail.readSources ? t("{{count}} reads", { count: trail.completedReads }) : undefined,
    trail.failed ? t("{{count}} failed", { count: trail.failed }) : undefined,
    formatDuration(trail.durationMs),
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <details
      className="assistant-activity assistant-flow-segment is-activity research-activity"
      aria-label={t("Web research activity")}
    >
      <summary>
        <span className="assistant-activity-labels">
          <span className="assistant-activity-title" role={trail.active ? "status" : undefined}>
            {t(trail.active ? "Researching" : failed ? "Research incomplete" : "Research")}
          </span>
          <span className="assistant-activity-separator" aria-hidden="true">
            ·
          </span>
          <span className="assistant-activity-summary">
            {activePageRead ? pageReadingLabel(activePageRead, t) : counts || t("Preparing web research")}
          </span>
          {trail.partial && <span className="assistant-activity-meta is-partial">{t("Partial")}</span>}
          <ChevronRight className="assistant-activity-chevron" aria-hidden="true" />
        </span>
      </summary>
      <div className="assistant-activity-detail research-operations">
        <div className="research-trail-heading">
          <span>{t("Research trail")}</span>
          <span>
            {t("{{count}} sources read", { count: trail.readSources })} ·{" "}
            {t("{{count}} failed", { count: trail.failed })}
          </span>
        </div>
        {trail.entries.map(({ card, label, status }, index) => {
          const sourceUrl = safeExternalUrl(card.kind === "page" ? (card.finalUrl ?? card.url) : undefined)
          const item = entries[index]?.item
          const activity =
            status === "running"
              ? pageReads.find(
                  (candidate) =>
                    candidate.runId === (item?.sourceRunId ?? item?.message.runId) &&
                    item?.parts.some(
                      ({ content }) => content.type === "tool-call" && content.toolCallId === candidate.toolCallId,
                    ),
                )
              : undefined
          return (
            <section
              className="research-operation"
              aria-label={t(card.kind === "search" ? "Web search" : "Page read")}
              key={`${label}:${index}`}
              data-state={status}
            >
              <div className="research-operation-heading">
                <span>{t(card.kind === "search" ? "Search" : "Read")}</span>
                <span>{activity ? pageReadingLabel(activity, t) : label}</span>
                <span className={`research-operation-status is-${status}`}>{t(status)}</span>
                {formatDuration(card.durationMs) && <span>{formatDuration(card.durationMs)}</span>}
                {card.kind === "page" && card.execution && (
                  <span>
                    {t(
                      status === "completed"
                        ? card.execution === "desktop"
                          ? "Read on Desktop"
                          : "Read in Cloud"
                        : card.execution === "desktop"
                          ? "Desktop read failed"
                          : "Cloud read failed",
                    )}
                  </span>
                )}
              </div>
              {card.kind === "search" ? (
                card.results.length > 0 && (
                  <ul className="research-sources">
                    <li className="research-result-count">{t("{{count}} results", { count: card.results.length })}</li>
                    {card.results.map((result, index) => (
                      <li key={`${label}:${index}:${result.url}`}>
                        <a
                          href={result.url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={t("{{title}} (opens in a new tab)", { title: result.title })}
                        >
                          <span>{result.title}</span>
                          <ExternalLink aria-hidden="true" />
                        </a>
                        {result.snippet && <p>{result.snippet}</p>}
                      </li>
                    ))}
                  </ul>
                )
              ) : (
                <div className="research-page">
                  {sourceUrl ? (
                    <a
                      href={sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t("{{title}} (opens in a new tab)", { title: sourceLabel(sourceUrl) })}
                    >
                      {t("Open source")} <ExternalLink aria-hidden="true" />
                    </a>
                  ) : (
                    <span>{t("Source URL unavailable")}</span>
                  )}
                  {card.summary && <p>{card.summary}</p>}
                </div>
              )}
              {card.error && (
                <p className="research-error" role="alert">
                  Research error: {card.error}
                </p>
              )}
            </section>
          )
        })}
      </div>
    </details>
  )
}

const formatDuration = (durationMs: number | undefined) => {
  if (durationMs === undefined) return undefined
  if (durationMs < 1_000) return `${durationMs} ms`
  const seconds = Math.round(durationMs / 1_000)
  if (seconds < 60) return `${durationMs < 10_000 ? (durationMs / 1_000).toFixed(1) : seconds} s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function ResearchSourceList({ label, urls }: { readonly label: string; readonly urls: ReadonlyArray<string> }) {
  if (urls.length === 0) return null
  return (
    <section className="research-source-group" aria-label={label}>
      <h4>{label}</h4>
      <ul className="research-sources">
        {[...new Set(urls)].map((url) => {
          const href = safeExternalUrl(url)
          return (
            <li key={url}>
              {href ? (
                <a href={href} target="_blank" rel="noreferrer" aria-label={`${url} (opens in a new tab)`}>
                  {url}
                </a>
              ) : (
                <span>{url} (source URL unavailable)</span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

const sourceLabel = (url: string | undefined) => {
  if (!url) return "Source unavailable"
  try {
    return new URL(url).hostname
  } catch {
    return "Source unavailable"
  }
}

export function QuestionNavigation({ transcript }: { readonly transcript: ReadonlyArray<TranscriptMessage> }) {
  const { t } = useI18n()
  const { stopScroll } = useStickToBottomContext()
  const prompts = transcript
    .filter((item) => item.message.role === "user" && item.parts.some(({ content }) => content.type === "text"))
    .reverse()
  if (prompts.length === 0) return null
  return (
    <nav className="question-navigation" aria-label={t("Question navigation")}>
      <details>
        <summary>{t("Jump to")}</summary>
        <div>
          {prompts.map((prompt) => {
            const part = prompt.parts.find(({ content }) => content.type === "text")?.content
            return (
              <button
                type="button"
                key={prompt.message.id}
                onClick={(event) => {
                  stopScroll()
                  event.currentTarget.closest("details")?.removeAttribute("open")
                  const element = document.getElementById(`message-${prompt.message.id}`)
                  element?.scrollIntoView({ behavior: "smooth", block: "center" })
                  element?.focus({ preventScroll: true })
                }}
              >
                {part?.type === "text" ? part.text.slice(0, 46) : t("Question")}
              </button>
            )
          })}
        </div>
      </details>
    </nav>
  )
}

function PartFallback({
  content,
  onRetry,
  onContinue,
}: {
  readonly content: PartContent
  readonly onRetry?: () => void
  readonly onContinue?: () => void
}) {
  const { t } = useI18n()
  if (content.type === "citation") {
    const url = safeExternalUrl(content.url)
    if (!url) return <span className="unsafe-citation">{content.title ?? content.url}</span>
    return (
      <a href={url} target="_blank" rel="noreferrer">
        {content.title ?? content.url}
      </a>
    )
  }
  if (content.type === "attachment") return <AttachmentPart content={content} />
  if (content.type === "error")
    return (
      <div className="part-error" role="alert">
        <p>{content.message}</p>
        {(onRetry || onContinue) && (
          <button type="button" onClick={onContinue ?? onRetry}>
            {t(onContinue ? "Continue" : "Try again")}
          </button>
        )}
      </div>
    )
  if (content.type === "tool-call")
    return <span className="part-chip">{t("Using {{name}}", { name: content.name })}</span>
  if (content.type === "tool-result")
    return <span className="part-chip">{t("Finished {{name}}", { name: content.name })}</span>
  return null
}

function AttachmentPart({ content }: { readonly content: Extract<PartContent, { readonly type: "attachment" }> }) {
  const { t, locale } = useI18n()
  const api = useApi()
  const element = useRef<HTMLButtonElement>(null)
  const [url, setUrl] = useState<string>()
  const [loadPreview, setLoadPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [visible, setVisible] = useState(false)
  const [metadata, setMetadata] = useState<AttachmentRecord>()
  const [expiredError, setExpiredError] = useState(false)
  const expired = Boolean(metadata?.expiredAt || expiredError)
  const image = content.mediaType.startsWith("image/")
  const video = content.mediaType.startsWith("video/")
  useEffect(() => {
    if (!isEntityId(content.attachmentId)) return
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true)
      if (image) setLoadPreview(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return
        setVisible(true)
        if (image) setLoadPreview(true)
        observer.disconnect()
      },
      { rootMargin: "160px" },
    )
    if (element.current) observer.observe(element.current)
    return () => observer.disconnect()
  }, [content.attachmentId, image])
  useEffect(() => {
    if (!visible || !isEntityId(content.attachmentId)) return
    const controller = new AbortController()
    let expiry: ReturnType<typeof setTimeout> | undefined
    const load = () =>
      void api
        .getAttachmentMetadata(content.attachmentId, controller.signal)
        .then((record) => {
          if (controller.signal.aborted) return
          setMetadata(record)
          clearTimeout(expiry)
          if (record.status === "ready" && record.expiresAt)
            expiry = setTimeout(load, Math.min(2_147_483_647, Math.max(100, Date.parse(record.expiresAt) - Date.now())))
        })
        .catch(() => {})
    load()
    window.addEventListener("focus", load)
    return () => {
      controller.abort()
      clearTimeout(expiry)
      window.removeEventListener("focus", load)
    }
  }, [api, content.attachmentId, visible])
  useEffect(() => {
    if (expired) {
      setUrl(undefined)
      return
    }
    if (!loadPreview || !isEntityId(content.attachmentId)) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    void api
      .getAttachment(content.attachmentId, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch((reason) => {
        if (controller.signal.aborted) return
        if (reason instanceof ApiError && reason.code === "attachment_expired") setExpiredError(true)
        setFailed(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [api, content.attachmentId, loadPreview, expired])

  const download = async () => {
    if (!isEntityId(content.attachmentId) || busy || expired) return
    setBusy(true)
    setFailed(false)
    try {
      const downloadUrl = url ?? URL.createObjectURL(await api.getAttachment(content.attachmentId))
      const anchor = document.createElement("a")
      anchor.href = downloadUrl
      anchor.download = content.name
      anchor.click()
      if (!url) setTimeout(() => URL.revokeObjectURL(downloadUrl), 1_000)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="durable-attachment-media">
      <button
        ref={element}
        type="button"
        className="durable-attachment"
        disabled={!isEntityId(content.attachmentId) || busy || expired}
        title={
          metadata?.expiresAt
            ? t("Temporary media; expires {{date}}", { date: new Date(metadata.expiresAt).toLocaleString(locale) })
            : undefined
        }
        onClick={() => void download()}
      >
        {image && url ? <img src={url} alt="" /> : <FilePlus2 aria-hidden="true" />}
        <span>
          <strong>{content.name}</strong>
          <small>
            {expired
              ? t("Original expired - upload again to analyze")
              : failed
                ? t("Download unavailable")
                : busy
                  ? t("Downloading...")
                  : metadata?.expiresAt
                    ? `${content.mediaType} · ${t("Temporary")}`
                    : content.mediaType}
          </small>
        </span>
      </button>
      {video && !loadPreview && !expired && (
        <button
          className="attachment-play"
          type="button"
          onClick={() => setLoadPreview(true)}
          aria-label={t("Play {{name}}", { name: content.name })}
        >
          {t("Preview video")}
        </button>
      )}
      {video && loadPreview && !url && !expired && (
        <span role="status">{t(failed ? "Video preview unavailable" : "Loading video...")}</span>
      )}
      {video && url && (
        <video className="durable-video" src={url} controls playsInline preload="metadata" aria-label={content.name} />
      )}
    </div>
  )
}

function ModelMenu({
  models,
  selection,
  onSelect,
  onRefresh,
  refreshing,
  stale,
}: {
  readonly models: ReadonlyArray<ModelOption>
  readonly selection: ModelSelection | undefined
  readonly onSelect: (selection: ModelSelection) => void
  readonly onRefresh: (force?: boolean) => void
  readonly refreshing: boolean
  readonly stale: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const { t, locale } = useI18n()
  const [activeIndex, setActiveIndex] = useState(0)
  const searchRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const returnFocus = useRef<{
    element: HTMLElement
    start?: number
    end?: number
    direction?: "forward" | "backward" | "none"
  } | null>(null)
  const selected = selection ? models.find((model) => sameModel(model.selection, selection)) : undefined
  const normalizedQuery = query.trim().toLowerCase()
  const filtered = models.filter(
    (model) =>
      !normalizedQuery ||
      `${model.label} ${model.selection.model} ${model.providerLabel}`.toLowerCase().includes(normalizedQuery),
  )
  const displayed = filtered.slice(0, 200)
  const displayedIndex = Math.min(activeIndex, Math.max(0, displayed.length - 1))
  const inspected = displayed[displayedIndex]
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (next) onRefresh()
    else setQuery("")
  }
  useEffect(() => {
    const handleModelShortcut = (event: globalThis.KeyboardEvent) => {
      const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      if (
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) ||
        (event.key !== "'" && event.code !== "Quote")
      )
        return
      if (!open && document.querySelector('[role="dialog"], [aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      if (open) return
      const element = document.activeElement
      returnFocus.current =
        element instanceof HTMLElement
          ? {
              element,
              ...(element instanceof HTMLTextAreaElement
                ? { start: element.selectionStart, end: element.selectionEnd, direction: element.selectionDirection }
                : {}),
            }
          : null
      changeOpen(true)
    }
    window.addEventListener("keydown", handleModelShortcut, true)
    return () => window.removeEventListener("keydown", handleModelShortcut, true)
  }, [open, onRefresh])
  useEffect(() => {
    setActiveIndex(0)
  }, [query, open])
  const activateFromKeyboard = (index: number) => {
    setActiveIndex(index)
    optionRefs.current[index]?.scrollIntoView({ block: "nearest" })
  }
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={changeOpen}>
      <PopoverPrimitive.Trigger asChild>
        <Button
          className="model-trigger"
          variant="ghost"
          type="button"
          title={t("Choose a model (Cmd/Ctrl+')")}
          aria-keyshortcuts="Meta+' Control+'"
        >
          {selected && <span className={`provider-glyph provider-${selected.selection.provider}`} aria-hidden="true" />}
          <span className="model-trigger-label">{selected?.label ?? t("Choose a model")}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          className="model-popover"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label={t("Choose a model")}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            searchRef.current?.focus()
          }}
          onCloseAutoFocus={(event) => {
            const target = returnFocus.current
            returnFocus.current = null
            if (!target?.element.isConnected) return
            event.preventDefault()
            target.element.focus({ preventScroll: true })
            if (target.element instanceof HTMLTextAreaElement && target.start !== undefined && target.end !== undefined)
              target.element.setSelectionRange(target.start, target.end, target.direction)
          }}
        >
          <label className="catalog-search">
            <Search aria-hidden="true" />
            <span className="sr-only">{t("Search models")}</span>
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search models")}
              role="combobox"
              aria-expanded={open}
              aria-haspopup="listbox"
              aria-controls="model-options"
              aria-activedescendant={
                displayed[displayedIndex]
                  ? `model-option-${displayed[displayedIndex].selection.provider}-${displayed[displayedIndex].selection.model}`
                  : undefined
              }
              onKeyDown={(event) => {
                if (!displayed.length) return
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault()
                  activateFromKeyboard(
                    (displayedIndex + (event.key === "ArrowDown" ? 1 : -1) + displayed.length) % displayed.length,
                  )
                }
                if (event.key === "Home") {
                  event.preventDefault()
                  activateFromKeyboard(0)
                }
                if (event.key === "End") {
                  event.preventDefault()
                  activateFromKeyboard(displayed.length - 1)
                }
                if (event.key === "Enter") {
                  event.preventDefault()
                  const active = displayed[displayedIndex]
                  if (!active) return
                  onSelect(active.selection)
                  changeOpen(false)
                }
              }}
            />
          </label>
          <div className="model-options" id="model-options" role="listbox" aria-label={t("Available models")}>
            {filtered.length === 0 ? (
              <p className="catalog-empty">
                {t(
                  models.length === 0
                    ? stale
                      ? "Models could not be loaded. Refresh or reconnect your provider in Settings > Providers."
                      : "No models available. Connect a provider in Settings > Providers."
                    : "No connected models match that search.",
                )}
              </p>
            ) : (
              displayed.map((model, index) => (
                <Fragment key={`${model.selection.provider}:${model.selection.model}`}>
                  {(index === 0 || displayed[index - 1]?.providerLabel !== model.providerLabel) && (
                    <div className="model-provider-label">{model.providerLabel}</div>
                  )}
                  <button
                    ref={(element) => {
                      optionRefs.current[index] = element
                    }}
                    id={`model-option-${model.selection.provider}-${model.selection.model}`}
                    className="model-option-row"
                    type="button"
                    role="option"
                    aria-selected={sameModel(model.selection, selection)}
                    data-active={index === displayedIndex || undefined}
                    onPointerMove={() => setActiveIndex(index)}
                    onClick={() => {
                      onSelect(model.selection)
                      changeOpen(false)
                    }}
                  >
                    <span className="model-option">
                      <strong>{model.label}</strong>
                      <span className="sr-only">
                        {model.providerLabel} {model.selection.model}
                      </span>
                    </span>
                    {sameModel(model.selection, selection) && <Check className="model-check" aria-hidden="true" />}
                  </button>
                </Fragment>
              ))
            )}
          </div>
          {inspected && (
            <section className="model-facts" aria-label={t("Model information")} aria-live="polite">
              <strong>{inspected.label}</strong>
              <dl>
                <div>
                  <dt>{t("Provider")}</dt>
                  <dd>{inspected.providerLabel}</dd>
                </div>
                <div>
                  <dt>{t("Inputs")}</dt>
                  <dd>{inspected.metadata?.inputModalities.join(", ") ?? t("Unknown")}</dd>
                </div>
                <div>
                  <dt>{t("Reasoning")}</dt>
                  <dd>
                    {t(inspected.metadata ? (inspected.metadata.reasoning ? "Supported" : "Not supported") : "Unknown")}
                  </dd>
                </div>
                <div>
                  <dt>{t("Context")}</dt>
                  <dd>{inspected.metadata?.contextWindow?.toLocaleString(locale) ?? t("Unknown")}</dd>
                </div>
                <div>
                  <dt>{t("Max input")}</dt>
                  <dd>{inspected.metadata?.maxInputTokens?.toLocaleString(locale) ?? t("Unknown")}</dd>
                </div>
                <div>
                  <dt>{t("Max output")}</dt>
                  <dd>{inspected.metadata?.maxOutputTokens?.toLocaleString(locale) ?? t("Unknown")}</dd>
                </div>
                <div>
                  <dt>{t("API price / 1M tokens")}</dt>
                  <dd>
                    {inspected.metadata?.pricing
                      ? `$${inspected.metadata.pricing.input} in · $${inspected.metadata.pricing.output} out`
                      : t("Unknown")}
                  </dd>
                </div>
              </dl>
            </section>
          )}
          <div className="model-catalog-status">
            <span role="status">
              {refreshing ? t("Refreshing models...") : stale ? t("Model list may be out of date.") : ""}
            </span>
            <Button variant="ghost" size="sm" type="button" disabled={refreshing} onClick={() => onRefresh(true)}>
              {t("Refresh models")}
            </Button>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

function VariantMenu({
  variants,
  selection,
  onSelect,
  disabled,
}: {
  readonly variants: ReadonlyArray<"default" | ModelVariant>
  readonly selection: ModelVariant | undefined
  readonly onSelect: (variant: ModelVariant | undefined) => void
  readonly disabled?: boolean
}) {
  const value = selection ?? "default"
  const { t } = useI18n()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className="variant-trigger"
          variant="ghost"
          type="button"
          disabled={disabled}
          aria-label={t("Reasoning level: {{level}}", { level: t(variantLabels[value]) })}
        >
          <span>{t(variantLabels[value])}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="variant-menu" side="top" align="start" sideOffset={8} collisionPadding={12}>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const variant = variants.find((candidate) => candidate === next)
            if (variant) onSelect(variant === "default" ? undefined : variant)
          }}
        >
          {variants.map((variant) => (
            <DropdownMenuRadioItem className="variant-option" key={variant} value={variant}>
              {t(variantLabels[variant])}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const settingsSections = [
  { id: "general" as const, label: "General", group: "Application" },
  { id: "providers" as const, label: "Providers", group: "Connections" },
  { id: "mcp" as const, label: "MCP", group: "Connections" },
  { id: "servers" as const, label: "Servers", group: "Connections" },
  { id: "instructions" as const, label: "Instructions", group: "Conversation" },
  { id: "files" as const, label: "Import & export", group: "Conversation" },
  { id: "magi" as const, label: "Magi", group: "Conversation" },
] as const

const personaCopy = {
  melchior: { name: "MELCHIOR", role: "The analyst", description: "Evidence, logic, and what we can actually know." },
  balthasar: {
    name: "BALTHASAR",
    role: "The guardian",
    description: "Your goals, the people affected, and practical consequences.",
  },
  casper: {
    name: "CASPER",
    role: "The independent",
    description: "Hidden assumptions, overlooked possibilities, and another way forward.",
  },
} as const

function MagiExplanation() {
  const { t } = useI18n()
  return (
    <div className="magi-explanation">
      <dl>
        {magiPersonas.map((persona) => (
          <div key={persona}>
            <dt>{personaCopy[persona].name}</dt>
            <dd>{t(personaCopy[persona].description)}</dd>
          </div>
        ))}
      </dl>
      <p>
        {t(
          "If all three agree, your answer stays unchanged. If they raise important concerns, MAGI attempts one revision and reviews it again. Any remaining disagreement stays visible.",
        )}
      </p>
      <p className="field-note">
        {t(
          "The same model can serve all three agents. Reviews make additional model calls. Agreement is not factual verification.",
        )}
      </p>
    </div>
  )
}

const approvalStrictnessLabels = { lenient: "Lenient", balanced: "Balanced", strict: "Strict" } as const
const approvalStrictnessDescriptions = {
  lenient: "Approve a sound, useful core despite tolerable weaknesses.",
  balanced: "Require adequate support for key premises and conclusions.",
  strict: "Block approval on consequential evidence gaps or unresolved counterarguments.",
} as const

function ApprovalStrictnessMenu({
  persona,
  value,
  disabled,
  onSelect,
}: {
  readonly persona: MagiPersona
  readonly value: MagiApprovalStrictness
  readonly disabled: boolean
  readonly onSelect: (value: MagiApprovalStrictness) => void
}) {
  const { t } = useI18n()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className="magi-strictness-trigger"
          disabled={disabled}
          aria-label={`${personaCopy[persona].name} · ${t("Approval strictness")}: ${t(approvalStrictnessLabels[value])}`}
          aria-describedby={`${persona}-strictness-description`}
        >
          <span>
            {t("Approval strictness")}: {t(approvalStrictnessLabels[value])}
          </span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="variant-menu" align="start" sideOffset={8} collisionPadding={12}>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const level = magiApprovalStrictnessLevels.find((candidate) => candidate === next)
            if (level) onSelect(level)
          }}
        >
          {magiApprovalStrictnessLevels.map((level) => (
            <DropdownMenuRadioItem className="variant-option" key={level} value={level}>
              {t(approvalStrictnessLabels[level])}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MagiSettingsPanel({
  settings,
  models,
  onRefresh,
  onSave,
}: {
  readonly settings: MagiSettings | undefined
  readonly models: ReadonlyArray<ModelOption>
  readonly onRefresh: () => void
  readonly onSave: (settings: MagiSettings) => Promise<void>
}) {
  const [draft, setDraft] = useState<Partial<MagiSettings>>(settings ?? {})
  const { t, statusText } = useI18n()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  useEffect(() => {
    setDraft(settings ?? {})
  }, [settings])
  const complete = magiPersonas.every((persona) => draft[persona]?.model)
  return (
    <form
      className="conversation-form magi-settings"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!complete) return
        setSaving(true)
        setError("")
        setNotice("")
        try {
          await onSave(draft as MagiSettings)
          setNotice("Council saved. Changes apply to the next review.")
        } catch (reason) {
          setError(errorMessage(reason))
        } finally {
          setSaving(false)
        }
      }}
    >
      <div className="magi-personas">
        {magiPersonas.map((persona) => {
          const member = draft[persona]
          const copy = personaCopy[persona]
          const approvalStrictness = member?.approvalStrictness ?? draft.approvalStrictness ?? "balanced"
          const modelOption = member && models.find(({ selection }) => sameModel(selection, member.model))
          const variants = member ? supportedModelVariants(member.model, modelOption?.metadata) : (["default"] as const)
          return (
            <fieldset className="magi-persona" key={persona} disabled={saving}>
              <legend>
                <span className="magi-persona-name">{copy.name}</span>
                <span className="magi-persona-role">{t(copy.role)}</span>
              </legend>
              <p className="magi-persona-description" id={`${persona}-description`}>
                {t(copy.description)}
              </p>
              <div className="magi-persona-controls">
                <div className="magi-persona-model" aria-label={`${copy.name} model`}>
                  <ModelMenu
                    models={models}
                    selection={member?.model}
                    onSelect={(model) => {
                      const supported = supportedModelVariants(
                        model,
                        models.find(({ selection }) => sameModel(selection, model))?.metadata,
                      )
                      setDraft((current) => {
                        const previous = current[persona]
                        const variant =
                          previous?.variant && supported.includes(previous.variant) ? previous.variant : undefined
                        return { ...current, [persona]: { ...previous, model, variant } }
                      })
                      setNotice("")
                    }}
                    onRefresh={onRefresh}
                    refreshing={false}
                    stale={false}
                  />
                </div>
                <div className="magi-persona-variant" aria-label={`${copy.name} variant`}>
                  <VariantMenu
                    variants={variants}
                    selection={member?.variant}
                    disabled={!member || (variants.length === 1 && !member.variant)}
                    onSelect={(variant) => {
                      if (member) setDraft((current) => ({ ...current, [persona]: { ...member, variant } }))
                      setNotice("")
                    }}
                  />
                </div>
                <div className="magi-persona-strictness">
                  <ApprovalStrictnessMenu
                    persona={persona}
                    value={approvalStrictness}
                    disabled={!member || saving}
                    onSelect={(level) => {
                      if (member)
                        setDraft((current) => ({
                          ...current,
                          [persona]: { ...current[persona]!, approvalStrictness: level },
                        }))
                      setNotice("")
                    }}
                  />
                </div>
              </div>
              <p className="field-note magi-strictness-description" id={`${persona}-strictness-description`}>
                {t(approvalStrictnessDescriptions[approvalStrictness])}
              </p>
              {member && !models.some(({ selection }) => sameModel(selection, member.model)) && (
                <p className="field-note" role="status">
                  Saved model: {member.model.model}. Reconnect its provider or choose an available model.
                </p>
              )}
              <details className="magi-persona-instructions">
                <summary>
                  <ChevronRight aria-hidden="true" /> {t("Additional instructions")}
                </summary>
                <div className="magi-persona-editor">
                  <label className="sr-only" htmlFor={`${persona}-instructions`}>
                    {copy.name} additional instructions
                  </label>
                  <textarea
                    id={`${persona}-instructions`}
                    rows={3}
                    value={member?.instructions ?? ""}
                    disabled={!member}
                    aria-describedby={`${persona}-description`}
                    onChange={(event) => {
                      const instructions = event.target.value
                      if (member && isSystemPromptWithinLimit(instructions))
                        setDraft((current) => ({ ...current, [persona]: { ...member, instructions } }))
                      setNotice("")
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={!member?.instructions}
                    onClick={() => {
                      if (member)
                        setDraft((current) => ({ ...current, [persona]: { ...member, instructions: undefined } }))
                      setNotice("")
                    }}
                  >
                    {t("Reset instructions")}
                  </Button>
                </div>
              </details>
            </fieldset>
          )
        })}
      </div>
      {!models.length && (
        <p className="field-note">{t("Connect a provider in Settings > Providers to choose models.")}</p>
      )}
      <div className="magi-settings-footer">
        <p className="field-note">
          {t(
            "Normally 3 calls for approval, or 7 with revision and re-review. Clarification adds one call. Calls use your provider allowance.",
          )}
        </p>
        {error && <p role="alert">{error}</p>}
        <p role="status">{statusText(notice)}</p>
        <div className="dialog-actions">
          <Button type="submit" disabled={!complete || saving}>
            {t(saving ? "Saving…" : "Save council")}
          </Button>
        </div>
      </div>
    </form>
  )
}

const magiMemberState = (
  run: RunRecord,
  persona: MagiPersona,
): { review: MagiReview | undefined; status: keyof typeof magiStatusIcons; label: string } => {
  const magi = run.checkpoint!.magi!
  const approval = magi.protocol === "approval-v1" ? magi.approval : undefined
  const round = approval?.result?.round ?? (approval?.revision ? "final" : "initial")
  const versionId = approval?.result?.versionId ?? approval?.revision?.versionId ?? approval?.versions[0]?.id
  const review = magi.reviews.find(
    (entry) =>
      entry.persona === persona && (!approval || (entry.round === round && entry.judgment?.versionId === versionId)),
  )
  if (review?.judgment)
    return { review, status: review.judgment.verdict, label: magiVerdictLabels[review.judgment.verdict] }
  if (review) return { review, status: "reviewed", label: "Reviewed" }
  const failed =
    magi.executionFailures?.some((entry) => entry.persona === persona && entry.versionId === versionId) ||
    magi.validationErrors?.some((entry) => entry.persona === persona && entry.versionId === versionId)
  const status =
    failed || run.status === "failed"
      ? "failed"
      : run.status === "paused"
        ? "paused"
        : run.status === "running"
          ? "running"
          : run.status === "cancelled" || run.status === "interrupted"
            ? "incomplete"
            : "pending"
  return {
    review,
    status,
    label: {
      failed: "Review failed",
      paused: "Paused",
      running: "Reviewing",
      incomplete: "Incomplete",
      pending: run.status === "completed" ? "Not recorded" : "Pending",
    }[status],
  }
}

const magiStatusIcons = {
  approve: CircleCheck,
  revise: Pencil,
  withhold: CircleHelp,
  running: LoaderCircle,
  failed: CircleAlert,
  paused: Pause,
  reviewed: FileText,
  incomplete: Square,
  pending: Clock3,
}
function MagiStatusIcon({ status }: { readonly status: keyof typeof magiStatusIcons }) {
  const Icon = magiStatusIcons[status]
  return <Icon className="magi-status-icon" data-status={status} aria-hidden="true" />
}

function MagiReviewBody({ review, magi }: { readonly review: MagiReview; readonly magi: MagiCheckpoint }) {
  const { t } = useI18n()
  const judgment = review.judgment
  if (!judgment) return <AssistantText text={review.text} />
  return (
    <>
      <AssistantText text={judgment.reason} />
      {!!judgment.observations?.length && (
        <section className="magi-detail-section" aria-label={t("Observations")}>
          {judgment.observations.map((observation, index) => (
            <div className="magi-observation" key={index}>
              <strong>{observation.point}</strong>
              <AssistantText text={observation.implication} />
              {observation.suggestion && <AssistantText text={observation.suggestion} />}
            </div>
          ))}
        </section>
      )}
      {!!judgment.concerns.length && (
        <section className="magi-detail-section" aria-label={t("Concerns")}>
          <h4>{t(judgment.verdict === "withhold" ? "Why judgment is withheld" : "Requested changes")}</h4>
          {judgment.concerns.map((concern) => {
            const resolution = magi.approval?.revision?.resolutions?.find((entry) => entry.concernId === concern.id)
            return (
              <div className="magi-review-concern" key={concern.id}>
                <strong>{concern.problem}</strong>
                <AssistantText text={concern.basis} />
                <AssistantText text={concern.impact} />
                <p className="field-note">
                  {t("For approval")}: {concern.requirement}
                </p>
                {resolution && (
                  <p className="field-note">
                    {t("Representative response")} ·{" "}
                    {t(
                      ({ addressed: "Addressed", not_adopted: "Not adopted", unresolved: "Unresolved" } as const)[
                        resolution.status
                      ],
                    )}
                    : {resolution.reason}
                  </p>
                )}
              </div>
            )
          })}
        </section>
      )}
    </>
  )
}

function MagiPersonaReview({ run, persona }: { readonly run: RunRecord; readonly persona: MagiPersona }) {
  const { t, statusText } = useI18n()
  const magi = run.checkpoint?.magi
  if (!magi) return null
  const { review, status, label } = magiMemberState(run, persona)
  const member = magi.settings[persona]
  const earlier = magi.reviews.filter((entry) => entry.persona === persona && entry !== review)
  const failures = run.status === "paused" ? magi.executionFailures?.filter((entry) => entry.persona === persona) : []
  return (
    <article className="magi-persona-review" aria-label={`${personaCopy[persona].name} review`}>
      <header className="magi-persona-review-header">
        <div className="magi-persona-review-heading">
          <MagiStatusIcon status={status} />
          <h3>{personaCopy[persona].name}</h3>
          <span className="magi-detail-verdict">{statusText(label)}</span>
        </div>
        <p className="field-note">
          {member.model.provider} · {member.model.model}
          {member.variant ? ` · ${t(variantLabels[member.variant])}` : ""}
        </p>
      </header>
      {review ? (
        <MagiReviewBody review={review} magi={magi} />
      ) : (
        <p className="magi-detail-empty" role="status">
          {t(
            status === "running"
              ? "This persona is reviewing the answer. Its judgment will appear here when saved."
              : "No judgment has been recorded for this round.",
          )}
        </p>
      )}
      {failures?.map((failure) => (
        <section className="magi-execution-failure" role="alert" key={`${failure.stage}:${failure.versionId}`}>
          <h4>{t("Review failed")}</h4>
          <p>{failure.message}</p>
          <code>
            {failure.code}
            {failure.status ? ` · HTTP ${failure.status}` : ""}
          </code>
        </section>
      ))}
      {earlier.length > 0 && (
        <details className="magi-detail-history">
          <summary>
            <ChevronRight aria-hidden="true" /> {t("Earlier review")}
          </summary>
          {earlier.map((entry, index) => (
            <section className="magi-detail-section" data-round={entry.round} key={index}>
              <h4>
                {t(entry.round === "final" ? "Final review" : "Original review")}
                {entry.judgment ? ` · ${t(magiVerdictLabels[entry.judgment.verdict])}` : ""}
              </h4>
              <MagiReviewBody review={entry} magi={magi} />
            </section>
          ))}
        </details>
      )}
      {!magi.approval &&
        magi.decision?.minorityReports
          .filter((report) => report.persona === persona)
          .map((report, index) => (
            <section className="magi-detail-section" key={index}>
              <h4>{t("Minority report")}</h4>
              <AssistantText text={report.report} />
            </section>
          ))}
    </article>
  )
}

function DetailBackLink({
  conversationId,
  onBack,
}: {
  readonly conversationId: ConversationID
  readonly onBack: () => void
}) {
  const { t } = useI18n()
  return (
    <footer className="agent-detail-return">
      <a
        href={pathForRoute({ kind: "conversation", id: conversationId })}
        onClick={(event) => {
          if (!shouldHandleAnchorClick(event.nativeEvent)) return
          event.preventDefault()
          onBack()
        }}
      >
        <ArrowLeft aria-hidden="true" /> {t("Back to conversation")}
      </a>
    </footer>
  )
}

const magiFailureLabel = (run: RunRecord) => {
  const magi = run.checkpoint?.magi
  if (run.status !== "paused" || (!magi?.executionFailures?.length && !magi?.validationErrors?.length)) return undefined
  const stage = magi.executionFailures?.[0]?.stage
  return stage === "revision"
    ? "Answer revision failed"
    : stage === "finalization"
      ? "Publishing review failed"
      : "Review failed"
}

const magiReviewStatus = (run: RunRecord) => {
  if (run.status === "completed") return magiOutcomeLabel(run)
  if (run.status === "paused")
    return run.pauseReason === "magi_question"
      ? "Your perspective is needed"
      : magiRequiresRestart(run)
        ? "Earlier review · Restart required"
        : (magiFailureLabel(run) ?? "Review paused")
  return run.status === "running" || run.status === "pending" ? "Reviewing" : "Review incomplete"
}

export function MagiReviewDetail({ run }: { readonly run: RunRecord }) {
  const { t } = useI18n()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  const magi = run.checkpoint?.magi
  if (!magi) return null
  return (
    <article className="magi-review-detail" aria-label={t("MAGI council review")}>
      <header className="magi-review-detail-header">
        <p className="magi-detail-eyebrow">{t(magi.approval?.revision ? "Final review" : "Original review")}</p>
        <h2 className="sr-only" ref={heading} tabIndex={-1}>
          {t("MAGI review")}
        </h2>
        <p className="field-note">
          {t(magiReviewStatus(run))}
          {magi.approval?.result && magi.approval.result.status !== "disputed" && ` · ${t("3/3 approved")}`}
        </p>
      </header>
      {magiPersonas.map((persona) => (
        <MagiPersonaReview key={persona} run={run} persona={persona} />
      ))}
      {magi.approval?.revision?.summary && (
        <details className="magi-detail-history">
          <summary>
            <ChevronRight aria-hidden="true" /> {t("Revision context")}
          </summary>
          <AssistantText text={magi.approval.revision.summary} />
        </details>
      )}
    </article>
  )
}

export function MagiCouncil({
  conversationId,
  run,
  busy = false,
  onAnswer,
  onCancel,
  onContinue,
  onRestart,
  actionError,
  onOpenReview,
  onFollowUp,
}: {
  readonly conversationId: ConversationID
  readonly run: RunRecord
  readonly busy?: boolean
  readonly onAnswer?: (text: string) => void
  readonly onCancel?: () => void
  readonly onContinue?: () => void
  readonly onRestart?: () => void
  readonly actionError?: string
  readonly onOpenReview?: (runId: RunID) => void
  readonly onFollowUp?: (text: string) => void
}) {
  const [answer, setAnswer] = useState("")
  const { t, statusText } = useI18n()
  const magi = run.checkpoint?.magi
  if (!magi) return null
  const completed = run.status === "completed"
  const legacy = magiRequiresRestart(run)
  const approval = magi.protocol === "approval-v1" ? magi.approval : undefined
  const result = approval?.result
  const followUpDraft = magiFollowUpDraft(run)
  const versionId = result?.versionId ?? approval?.revision?.versionId ?? approval?.versions[0]?.id
  const version = approval?.versions.find((entry) => entry.id === versionId)
  const failureLabel = magiFailureLabel(run)
  const failed = failureLabel !== undefined
  const failedStage = magi.executionFailures?.[0]?.stage
  const improving =
    (run.status === "running" || run.status === "pending") &&
    !approval?.revision &&
    magi.reviews.filter((review) => review.round === "initial").length === 3 &&
    magi.reviews.some((review) => review.round === "initial" && review.judgment?.verdict !== "approve")
  const members = (
    <div className="magi-council-members">
      {magiPersonas.map((persona) => {
        const { status, label } = magiMemberState(run, persona)
        return (
          <div key={persona}>
            <MagiStatusIcon status={status} />
            <strong>{personaCopy[persona].name}</strong>
            <span className="magi-verdict" data-verdict={status}>
              <span className="magi-member-model">{shortModel(magi.settings[persona].model.model)}</span>
              {" · "}
              {statusText(label)}
            </span>
          </div>
        )
      })}
    </div>
  )
  const question =
    !magi.response && run.status === "paused" && run.pauseReason === "magi_question" ? magiQuestion(magi) : undefined
  const headerStatus = completed
    ? result?.status === "disputed"
      ? "withhold"
      : result
        ? "approve"
        : "reviewed"
    : run.status === "paused"
      ? failed
        ? "failed"
        : "paused"
      : run.status === "pending"
        ? "pending"
        : "running"
  return (
    <section
      className="magi-council"
      data-completed={completed && result ? true : undefined}
      aria-label={t("MAGI review")}
    >
      <a
        className="magi-council-open"
        id={`magi-${run.id}`}
        href={pathForRoute({ kind: "magi", conversationId, runId: run.id })}
        onClick={(event) => {
          if (!onOpenReview || !shouldHandleAnchorClick(event.nativeEvent)) return
          event.preventDefault()
          onOpenReview(run.id)
        }}
      >
        <header>
          <MagiStatusIcon status={headerStatus} />
          <div className="magi-council-summary">
            <strong>{t("MAGI review")}</strong>
            <span>{t(magiReviewStatus(run))}</span>
            {completed && result && result.status !== "disputed" && <span>{t("3/3 approved")}</span>}
          </div>
          <span className="magi-review-details-label">
            {t("Review details")}
            <ChevronRight className="magi-council-action" aria-hidden="true" />
          </span>
        </header>
        {version && !completed && (
          <p className="magi-review-target">
            {t(version.kind === "original" ? "Original answer" : "Revised answer")}
            {approval?.revision ? ` · ${t("Rechecking with all three personas")}` : ""}
          </p>
        )}
        {improving && (
          <p className="magi-review-target">
            {t("Original model is improving the answer · {{model}}", { model: shortModel(run.model.model) })}
          </p>
        )}
        {!(completed && result) && members}
      </a>
      {completed && result?.status === "disputed" && (
        <div className="magi-remaining-feedback">
          <p className="magi-approval-counts">
            {t("{{approve}} approved · {{revise}} revision requested · {{withhold}} withheld", result.counts)}
          </p>
          {magi.reviews
            .filter(
              (review) =>
                review.round === result.round &&
                review.judgment?.versionId === result.versionId &&
                review.judgment.verdict !== "approve",
            )
            .map((review) => (
              <p key={review.persona}>
                <strong>{personaCopy[review.persona].name}</strong>
                {" · "}
                <span>{t(review.judgment!.verdict === "revise" ? "Revision requested" : "Judgment withheld")}</span>
                <span className="magi-remaining-concern">
                  {review.judgment!.concerns[0]?.problem ?? review.judgment!.reason}
                </span>
              </p>
            ))}
        </div>
      )}
      {followUpDraft && onFollowUp && (
        <div className="magi-follow-up">
          <Button type="button" variant="outline" size="sm" onClick={() => onFollowUp(followUpDraft)}>
            {t("Revise with feedback")}
          </Button>
          <p>{t("Edit the request in the composer before sending.")}</p>
        </div>
      )}
      {legacy && run.status === "paused" && (
        <p className="magi-recovery-note">
          {t(
            "This saved review cannot continue in the current format. Restarting uses current council settings, frozen prompts, and new model calls. Earlier assessments stay saved.",
          )}
        </p>
      )}
      {question && approval?.questionSummary && <p className="magi-question-context">{approval.questionSummary}</p>}
      {run.status === "paused" &&
        !legacy &&
        magi.executionFailures?.map((failure) => (
          <section
            className="magi-execution-failure"
            role="alert"
            key={`${failure.stage}:${failure.persona ?? "representative"}:${failure.versionId ?? ""}`}
          >
            <h4>
              {t(
                (
                  {
                    "initial-review": "Initial review",
                    revision: "Prepare answer",
                    "final-review": "Final review",
                    finalization: "Publish result",
                  } as const
                )[failure.stage],
              )}
              {failure.persona ? ` · ${personaCopy[failure.persona].name}` : ""}
            </h4>
            {failure.model && (
              <p className="field-note">
                {failure.model.provider} · {failure.model.model}
                {failure.status ? ` · HTTP ${failure.status}` : ""}
              </p>
            )}
            <p>{failure.message}</p>
            <code>
              {failure.code}
              {failure.providerCode ? ` · ${failure.providerCode}` : ""}
            </code>
          </section>
        ))}
      {run.status === "paused" &&
        !legacy &&
        !magi.executionFailures?.length &&
        magi.validationErrors?.map((failure) => (
          <p
            className="magi-validation-error"
            role="alert"
            key={`${failure.stage}:${failure.persona ?? "synthesis"}:${failure.versionId ?? "legacy"}`}
          >
            {failure.persona ? `${personaCopy[failure.persona].name}: ` : `${t("Representative")}: `}
            {failure.message}
          </p>
        ))}
      {run.status === "paused" &&
        !legacy &&
        !question &&
        !magi.executionFailures?.length &&
        !magi.validationErrors?.length && (
          <p className="magi-recovery-note">{statusText(pauseCopy(run.pauseReason))}</p>
        )}
      {magi.response && (
        <p className="field-note">
          {t("Your clarification")}: {magi.response.text}
        </p>
      )}
      {actionError && (
        <p role="alert" className="magi-validation-error">
          {actionError}
        </p>
      )}
      {failed && !question && (
        <p className="field-note">
          {t("Completed steps are saved. Retrying calls the model again only for unfinished steps.")}
        </p>
      )}
      {run.status === "paused" && magi.protocol === "approval-v1" && !magi.revisionFormat && !approval?.revision && (
        <p className="field-note">
          {t("Continuing switches answer improvement to Markdown and keeps saved reviews and clarification.")}
        </p>
      )}
      {run.status === "paused" && !question && (onCancel || onRestart || onContinue) && (
        <div className="magi-recovery-actions">
          {legacy && onRestart && (
            <Button type="button" disabled={busy} onClick={onRestart}>
              {t(busy ? "Restarting..." : "Restart MAGI review")}
            </Button>
          )}
          {!legacy && onContinue && (
            <Button type="button" disabled={busy} onClick={onContinue}>
              {t(
                busy
                  ? "Continuing..."
                  : failed
                    ? failedStage === "revision"
                      ? "Retry answer revision"
                      : failedStage === "finalization"
                        ? "Retry publishing review"
                        : "Retry failed review step"
                    : "Continue unfinished step",
              )}
            </Button>
          )}
          {onCancel && (
            <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
              {t("Cancel review")}
            </Button>
          )}
        </div>
      )}
      {question && onAnswer && (
        <form
          className="magi-question"
          onSubmit={(event) => {
            event.preventDefault()
            if (answer.trim()) onAnswer(answer.trim())
          }}
        >
          <label htmlFor={`magi-question-${question.id}`}>{question.text}</label>
          <div className="magi-question-options">
            {question.options.map((option) => (
              <Button key={option} type="button" variant="outline" disabled={busy} onClick={() => onAnswer(option)}>
                {option}
              </Button>
            ))}
          </div>
          <textarea
            id={`magi-question-${question.id}`}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            rows={2}
            maxLength={8000}
            disabled={busy}
            placeholder={t("Or share your own perspective")}
          />
          <div className="magi-question-actions">
            <Button type="submit" disabled={busy || !answer.trim()}>
              {t(busy ? "Continuing..." : "Answer council")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                onAnswer(
                  "Please conclude with the current information, explicitly stating assumptions and unresolved uncertainty.",
                )
              }
            >
              {t("Finish with current information")}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
              {t("Cancel review")}
            </Button>
          </div>
          <p className="field-note">
            The council will wait here. You can return later; no model calls run while it waits.
          </p>
        </form>
      )}
    </section>
  )
}

function DefaultModelPanel({
  settings,
  models,
  onRefresh,
  onSave,
}: {
  readonly settings: ChatSettings | undefined
  readonly models: ReadonlyArray<ModelOption>
  readonly onRefresh: () => void
  readonly onSave: (model: ModelSelection | null) => Promise<void>
}) {
  const [model, setModel] = useState(settings?.defaultModel)
  const { t } = useI18n()
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState("")
  const [error, setError] = useState("")
  useEffect(() => setModel(settings?.defaultModel), [settings?.defaultModel])
  const unavailable = model && !models.some((option) => sameModel(option.selection, model))
  return (
    <form
      className="conversation-form instructions-form"
      onSubmit={async (event) => {
        event.preventDefault()
        setSaving(true)
        setStatus("")
        setError("")
        try {
          await onSave(model ?? null)
          setStatus(t("Default model saved."))
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t("Could not save the default model"))
        } finally {
          setSaving(false)
        }
      }}
    >
      <fieldset disabled={saving || !settings} className="default-model-fields">
        <legend>{t("Default model")}</legend>
        <p className="field-note">
          {t("New conversations start with this model. Existing conversations keep their last model.")}
        </p>
        <div className="default-model-controls">
          <ModelMenu
            models={models}
            selection={model}
            onSelect={(selection) => {
              setModel(selection)
              setStatus("")
            }}
            onRefresh={onRefresh}
            refreshing={false}
            stale={false}
          />
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setModel(undefined)
              setStatus("")
            }}
          >
            {t("Use automatic")}
          </Button>
        </div>
        <p className="field-note">
          {unavailable
            ? `${model.provider} / ${model.model} is unavailable. Your choice is kept; an available model will be used temporarily.`
            : !model
              ? t("Automatic: use the first available model.")
              : t("Applies to new conversations on this server.")}
        </p>
        <div className="dialog-actions">
          <Button type="submit">{t(saving ? "Saving…" : "Save default model")}</Button>
        </div>
      </fieldset>
      {status && (
        <p className="field-note" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="field-note" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

function GlobalInstructionsPanel({
  onSave,
  settings,
}: {
  readonly onSave: (value: string) => Promise<void>
  readonly settings: ChatSettings | undefined
}) {
  const [value, setValue] = useState(settings?.globalSystemPrompt ?? "")
  const { t } = useI18n()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => setValue(settings?.globalSystemPrompt ?? ""), [settings?.globalSystemPrompt])
  return (
    <form
      className="conversation-form instructions-form"
      onSubmit={async (event) => {
        event.preventDefault()
        setSaving(true)
        setError("")
        try {
          await onSave(value)
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : "Could not save global instructions")
        } finally {
          setSaving(false)
        }
      }}
    >
      <label htmlFor="global-system-prompt">{t("Global instructions")}</label>
      <textarea
        id="global-system-prompt"
        rows={9}
        value={value}
        aria-describedby="global-system-prompt-note"
        onChange={(event) => {
          if (isSystemPromptWithinLimit(event.target.value)) setValue(event.target.value)
        }}
      />
      <p className="field-note" id="global-system-prompt-note">
        Applied before topic instructions. {promptByteLength(value)} / {MAX_SYSTEM_PROMPT_BYTES} bytes
      </p>
      {error && (
        <p className="field-note" role="alert" aria-live="polite">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <Button type="submit" disabled={saving}>
          {t(saving ? "Saving…" : "Save instructions")}
        </Button>
      </div>
    </form>
  )
}

function LocalSessionInstructionsPanel({ conversationId }: { readonly conversationId: ConversationID }) {
  const { t } = useI18n()
  const api = useApi()
  const [settings, setSettings] = useState<LocalSessionInstructions>()
  const [value, setValue] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    let cancelled = false
    void api.getLocalSessionInstructions(conversationId).then(
      (result) => {
        if (cancelled) return
        setSettings(result)
        setValue(result.sessionPrompt ?? "")
      },
      (reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load conversation instructions")
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, conversationId])

  const save = async (next: string | null) => {
    setSaving(true)
    setError("")
    try {
      const updated = await api.updateLocalSessionInstructions(conversationId, next)
      setSettings(updated)
      setValue(updated.sessionPrompt ?? "")
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save conversation instructions")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="conversation-form conversation-instructions"
      onSubmit={(event) => {
        event.preventDefault()
        void save(value.trim() || null)
      }}
    >
      <label htmlFor="conversation-session-instructions">{t("Session instructions")}</label>
      <textarea
        id="conversation-session-instructions"
        rows={6}
        value={value}
        disabled={!settings || saving}
        aria-describedby="conversation-session-instructions-note"
        onChange={(event) => {
          if (isSystemPromptWithinLimit(event.target.value)) setValue(event.target.value)
        }}
      />
      <p className="field-note" id="conversation-session-instructions-note">
        {settings
          ? "Added after Magi's built-in, global, and topic instructions for new runs and retries in this conversation. Leave empty to use those instructions alone."
          : "Loading conversation instructions..."}{" "}
        {promptByteLength(value)} / {MAX_SYSTEM_PROMPT_BYTES} bytes
      </p>
      {error && (
        <p className="field-note" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <Button
          type="button"
          variant="outline"
          disabled={saving || !settings?.sessionPrompt}
          onClick={() => void save(null)}
        >
          {t("Clear session instructions")}
        </Button>
        <Button type="submit" disabled={saving || !settings}>
          {saving ? "Saving..." : "Save session instructions"}
        </Button>
      </div>
    </form>
  )
}

function SettingsDialog({
  onSaveDefaultModel,
  magiModels,
  onRefreshModels,
  onSaveMagi,
  catalog,
  chatSettings,
  cloud,
  connectionRequired,
  conversationId,
  topicId,
  drafts,
  homeOrigin,
  onCloseAutoFocus,
  onDraftChange,
  onOpenChange,
  onProvidersChange,
  onRemove,
  onRemoveServer,
  onResearchDraftChange,
  onResearchRemove,
  onResearchSave,
  onRestored,
  onTopicRestored,
  onSaveChatSettings,
  onSave,
  onSectionChange,
  onSelectServer,
  open,
  providers,
  research,
  researchDraft,
  researchSaving,
  saving,
  section,
  server,
  servers,
}: {
  readonly onSaveDefaultModel: (model: ModelSelection | null) => Promise<void>
  readonly magiModels: ReadonlyArray<ModelOption>
  readonly onRefreshModels: () => void
  readonly onSaveMagi: (settings: MagiSettings) => Promise<void>
  readonly catalog: ProviderCatalogResponse | undefined
  readonly chatSettings: ChatSettings | undefined
  readonly cloud: boolean
  readonly connectionRequired: boolean
  readonly conversationId: ConversationID | undefined
  readonly topicId: TopicID | undefined
  readonly drafts: Partial<Record<ProviderID, ProviderDraft>>
  readonly homeOrigin: string
  readonly onCloseAutoFocus: (event: Event) => void
  readonly onDraftChange: (provider: ProviderID, value: ProviderDraft) => void
  readonly onOpenChange: (open: boolean) => void
  readonly onProvidersChange: (providers: ReadonlyArray<ProviderCredentialStatus>) => void
  readonly onRemove: (provider: ProviderID) => Promise<void>
  readonly onRemoveServer: (origin: string) => void
  readonly onResearchDraftChange: (value: string) => void
  readonly onResearchRemove: () => Promise<void>
  readonly onResearchSave: () => Promise<void>
  readonly onRestored: (snapshot: ConversationSnapshot, navigate: boolean) => void
  readonly onTopicRestored: (result: {
    readonly topic: TopicRecord
    readonly conversations: ReadonlyArray<ConversationSnapshot>
  }) => void
  readonly onSaveChatSettings: (value: string) => Promise<void>
  readonly onSave: (provider: ProviderID) => Promise<void>
  readonly onSectionChange: (section: SettingsSection) => void
  readonly onSelectServer: (origin: string) => Promise<void>
  readonly open: boolean
  readonly providers: ReadonlyArray<ProviderCredentialStatus>
  readonly research: ResearchStatus | undefined
  readonly researchDraft: string
  readonly researchSaving: boolean
  readonly saving: ProviderID | undefined
  readonly section: SettingsSection
  readonly server: ServerIdentity
  readonly servers: ReadonlyArray<ServerIdentity>
}) {
  const connectionClose = useRef<(() => void) | undefined>(undefined)
  const { t } = useI18n()
  const magiPanelRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (open && section === "magi") magiPanelRef.current?.scrollTo({ top: 0 })
  }, [open, section])
  const connectionOpenChanged = (next: boolean, close?: () => void) => {
    connectionClose.current = next ? close : undefined
  }
  useEffect(() => {
    if (!open) return
    const closeNestedConnection = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !connectionClose.current) return
      event.preventDefault()
      event.stopImmediatePropagation()
      connectionClose.current()
    }
    window.addEventListener("keydown", closeNestedConnection, true)
    return () => {
      window.removeEventListener("keydown", closeNestedConnection, true)
      connectionClose.current = undefined
    }
  }, [open])
  const changeSectionFromKeyboard = (event: KeyboardEvent<HTMLButtonElement>, current: SettingsSection) => {
    const currentIndex = settingsSections.findIndex(({ id }) => id === current)
    let nextIndex: number | undefined
    if (event.key === "ArrowDown" || event.key === "ArrowRight")
      nextIndex = (currentIndex + 1) % settingsSections.length
    if (event.key === "ArrowUp" || event.key === "ArrowLeft")
      nextIndex = (currentIndex - 1 + settingsSections.length) % settingsSections.length
    if (event.key === "Home") nextIndex = 0
    if (event.key === "End") nextIndex = settingsSections.length - 1
    if (nextIndex === undefined) return
    event.preventDefault()
    const next = settingsSections[nextIndex]
    if (!next) return
    onSectionChange(next.id)
    requestAnimationFrame(() => document.getElementById(`settings-tab-${next.id}`)?.focus())
  }
  const settingsTab = (item: (typeof settingsSections)[number]) => (
    <button
      id={`settings-tab-${item.id}`}
      key={item.id}
      type="button"
      role="tab"
      aria-selected={section === item.id}
      aria-controls={`settings-panel-${item.id}`}
      tabIndex={section === item.id ? 0 : -1}
      onClick={() => onSectionChange(item.id)}
      onKeyDown={(event) => changeSectionFromKeyboard(event, item.id)}
    >
      {item.id === "providers" ? (
        <KeyRound aria-hidden="true" />
      ) : item.id === "mcp" ? (
        <Plug aria-hidden="true" />
      ) : item.id === "servers" ? (
        <ServerIcon aria-hidden="true" />
      ) : item.id === "magi" ? (
        <BrandSymbol />
      ) : (
        <FilePlus2 aria-hidden="true" />
      )}
      <span>{item.label === "Magi" ? item.label : t(item.label)}</span>
    </button>
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog" onCloseAutoFocus={onCloseAutoFocus}>
        <aside className="settings-sidebar">
          <DialogTitle className="settings-dialog-title">{t("Settings")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("Manage Magi provider connections, servers, and conversation files.")}
          </DialogDescription>
          <nav className="settings-nav" aria-label={t("Settings sections")}>
            <div className="settings-tablist" role="tablist">
              {(["Application", "Connections", "Conversation"] as const).map((group) => (
                <div className="settings-nav-group" role="presentation" key={group}>
                  <p aria-hidden="true">{t(group)}</p>
                  {settingsSections.filter((item) => item.group === group).map(settingsTab)}
                </div>
              ))}
            </div>
          </nav>
          <p className="settings-server-note">
            <strong>{server.name}</strong>
            <span>{t(server.mode === "local" ? "Local server" : "Cloud server")}</span>
          </p>
        </aside>
        <div className="settings-content">
          <section
            id="settings-panel-general"
            className="settings-panel"
            role="tabpanel"
            aria-labelledby="settings-tab-general"
            hidden={section !== "general"}
          >
            <header className="settings-panel-header">
              <h2>{t("General")}</h2>
            </header>
            <LanguageSettings />
            <div className="conversation-form instructions-form">
              <a className="underline" href={magiSourceUrl} target="_blank" rel="noreferrer">
                {t("Source code and license")} · AGPL-3.0
              </a>
              <p className="field-note">© 2026 {t("Magi contributors. No warranty.")}</p>
            </div>
          </section>
          <section
            id="settings-panel-magi"
            ref={magiPanelRef}
            className="settings-panel"
            role="tabpanel"
            aria-labelledby="settings-tab-magi"
            hidden={section !== "magi"}
          >
            <header className="settings-panel-header">
              <h2>Magi</h2>
              <p>
                {t(
                  "Three AI agents review an answer for evidence, practical consequences, and overlooked assumptions.",
                )}
              </p>
            </header>
            <details className="magi-settings-explanation">
              <summary>{t("How MAGI works")}</summary>
              <MagiExplanation />
            </details>
            {connectionRequired ? (
              <p role="status">{t("Sign in to this cloud server to configure your council.")}</p>
            ) : (
              <MagiSettingsPanel
                settings={chatSettings?.magi}
                models={magiModels}
                onRefresh={onRefreshModels}
                onSave={onSaveMagi}
              />
            )}
          </section>
          <section
            id="settings-panel-instructions"
            className="settings-panel"
            role="tabpanel"
            aria-labelledby="settings-tab-instructions"
            hidden={section !== "instructions"}
          >
            <header className="settings-panel-header">
              <h2>{t("Instructions")}</h2>
              <p>
                {t(
                  "Effective instructions apply Magi's system prompt, then global, then topic, then local session instructions when set. Changes apply to new runs and retries.",
                )}
              </p>
            </header>
            {connectionRequired ? (
              <div className="settings-unavailable" role="status">
                {t("Sign in to this cloud server to manage chat instructions.")}
              </div>
            ) : (
              <>
                <GlobalInstructionsPanel settings={chatSettings} onSave={onSaveChatSettings} />
                {open && section === "instructions" && <MemorySettings />}
              </>
            )}
          </section>
          <section
            className="settings-panel"
            id="settings-panel-mcp"
            role="tabpanel"
            aria-labelledby="settings-tab-mcp"
            hidden={section !== "mcp"}
          >
            {open &&
              section === "mcp" &&
              (connectionRequired ? (
                <p role="status">{t("Sign in to manage MCP connections.")}</p>
              ) : (
                <McpSettings key={server.origin} />
              ))}
          </section>
          <section
            id="settings-panel-providers"
            className="settings-panel"
            role="tabpanel"
            aria-labelledby="settings-tab-providers"
            hidden={section !== "providers"}
          >
            <header className="settings-panel-header">
              <h2>{t("Providers")}</h2>
              <p>{t("Connect model and research providers for this server.")}</p>
            </header>
            {connectionRequired ? (
              <div className="settings-unavailable" role="status">
                {t("Sign in to this cloud server to manage provider connections.")}
              </div>
            ) : (
              <>
                <DefaultModelPanel
                  settings={chatSettings}
                  models={catalogModels(catalog, providers)}
                  onRefresh={onRefreshModels}
                  onSave={onSaveDefaultModel}
                />
                <ProviderSettingsPanel
                  catalog={catalog}
                  drafts={drafts}
                  providers={providers}
                  saving={saving}
                  onDraftChange={onDraftChange}
                  onRemove={onRemove}
                  onSave={onSave}
                  onProvidersChange={onProvidersChange}
                  research={research}
                  researchDraft={researchDraft}
                  researchSaving={researchSaving}
                  onResearchDraftChange={onResearchDraftChange}
                  onResearchSave={onResearchSave}
                  onResearchRemove={onResearchRemove}
                  onConnectionOpenChange={connectionOpenChanged}
                  cloud={cloud}
                />
              </>
            )}
          </section>
          <section
            id="settings-panel-servers"
            className="settings-panel"
            role="tabpanel"
            aria-labelledby="settings-tab-servers"
            hidden={section !== "servers"}
          >
            <header className="settings-panel-header">
              <h2>{t("Servers")}</h2>
              <p>{t("Choose where Magi stores conversations and runs models.")}</p>
            </header>
            <ServerSettingsPanel
              server={server}
              servers={servers}
              homeOrigin={homeOrigin}
              onSelect={onSelectServer}
              onRemove={onRemoveServer}
            />
          </section>
          <section
            id="settings-panel-files"
            className="settings-panel"
            role="tabpanel"
            aria-labelledby="settings-tab-files"
            hidden={section !== "files"}
          >
            <header className="settings-panel-header">
              <h2>{t("Import & export")}</h2>
              <p>{t("Move a conversation or complete topic deliberately, or download a conversation for reading.")}</p>
            </header>
            {connectionRequired ? (
              <div className="settings-unavailable" role="status">
                {t("Sign in to this cloud server to manage conversation files.")}
              </div>
            ) : (
              <ConversationFiles
                conversationId={conversationId}
                topicId={topicId}
                onRestored={(snapshot, navigate) => {
                  onRestored(snapshot, navigate)
                  onOpenChange(false)
                }}
                onTopicRestored={(result) => {
                  onTopicRestored(result)
                  onOpenChange(false)
                }}
              />
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function ServerSwitcher({
  homeOrigin,
  onRemove,
  onSelect,
  server,
  servers,
}: {
  readonly homeOrigin: string
  readonly onRemove: (origin: string) => void
  readonly onSelect: (origin: string) => Promise<void>
  readonly server: ServerIdentity
  readonly servers: ReadonlyArray<ServerIdentity>
}) {
  const [open, setOpen] = useState(false)
  const { t } = useI18n()
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="sidebar-settings server-switcher" variant="ghost">
          <ServerIcon aria-hidden="true" />
          <span className="server-switcher-copy">
            <strong>{server.name}</strong>
            <small>{server.mode === "local" ? "Local server" : "Cloud server"}</small>
          </span>
          <ArrowRightLeft className="server-switcher-action" aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="server-dialog">
        <DialogHeader>
          <DialogTitle>{t("Switch Magi server")}</DialogTitle>
          <DialogDescription>
            {t("Switch the server used for conversations and model execution without leaving this app.")}
          </DialogDescription>
        </DialogHeader>
        <ServerSettingsPanel
          server={server}
          servers={servers}
          homeOrigin={homeOrigin}
          onSelect={onSelect}
          onRemove={onRemove}
          onSelected={() => setOpen(false)}
          autoFocusAddress
        />
      </DialogContent>
    </Dialog>
  )
}

function ServerSettingsPanel({
  autoFocusAddress = false,
  homeOrigin,
  onRemove,
  onSelect,
  onSelected,
  server,
  servers,
}: {
  readonly autoFocusAddress?: boolean
  readonly homeOrigin: string
  readonly onRemove: (origin: string) => void
  readonly onSelect: (origin: string) => Promise<void>
  readonly onSelected?: () => void
  readonly server: ServerIdentity
  readonly servers: ReadonlyArray<ServerIdentity>
}) {
  const [address, setAddress] = useState(server.origin === previousCloudOrigin ? publicCloudOrigin : "")
  const { t } = useI18n()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const select = async (origin: string) => {
    setError("")
    setBusy(true)
    try {
      await onSelect(normalizeServerOrigin(origin))
      setAddress("")
      onSelected?.()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not connect to this Magi server")
    } finally {
      setBusy(false)
    }
  }
  const connect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void select(address)
  }

  return (
    <div className="server-settings-panel">
      <dl className="current-server">
        <div>
          <dt>{t("Current server")}</dt>
          <dd>{server.name}</dd>
        </div>
        <div>
          <dt>{t("Address")}</dt>
          <dd>{server.origin}</dd>
        </div>
      </dl>
      <div className="server-list" aria-label={t("Saved Magi servers")}>
        {servers.map((item) => (
          <div className="server-list-row" data-active={item.origin === server.origin || undefined} key={item.origin}>
            <button type="button" disabled={busy} onClick={() => void select(item.origin)}>
              <span>
                <strong>{item.name}</strong>
                <small>{item.origin}</small>
              </span>
              {item.origin === server.origin && <Check aria-label={t("Selected")} />}
            </button>
            {item.origin !== homeOrigin && (
              <button
                type="button"
                disabled={busy}
                aria-label={t("Remove {{name}}", { name: item.name })}
                onClick={() => onRemove(item.origin)}
              >
                <Trash2 aria-hidden="true" />
              </button>
            )}
          </div>
        ))}
      </div>
      <form className="server-form" onSubmit={connect}>
        <label htmlFor="server-address">{t("Add server address")}</label>
        <input
          id="server-address"
          autoFocus={autoFocusAddress}
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://magi.example.com"
          value={address}
          aria-describedby="server-address-note"
          aria-invalid={error ? true : undefined}
          onChange={(event) => setAddress(event.target.value)}
        />
        <p id="server-address-note">
          {t(
            "Use a complete HTTP(S) origin. The address bar stays on this app; each server keeps separate data and login.",
          )}
        </p>
        {error && (
          <p className="auth-form-error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={!address.trim() || busy}>
          {t(busy ? "Connecting..." : "Add and switch")}
        </Button>
      </form>
    </div>
  )
}

export function ProviderSettingsPanel({
  catalog,
  drafts,
  providers,
  saving,
  onDraftChange,
  onRemove,
  onSave,
  onProvidersChange,
  research,
  researchDraft,
  researchSaving,
  onResearchDraftChange,
  onConnectionOpenChange,
  onResearchSave,
  onResearchRemove,
  cloud,
  embedded = false,
}: {
  readonly catalog: ProviderCatalogResponse | undefined
  readonly drafts: Partial<Record<ProviderID, ProviderDraft>>
  readonly providers: ReadonlyArray<ProviderCredentialStatus>
  readonly saving: ProviderID | undefined
  readonly onDraftChange: (provider: ProviderID, value: ProviderDraft) => void
  readonly onRemove: (provider: ProviderID) => Promise<void>
  readonly onSave: (provider: ProviderID) => Promise<void>
  readonly onProvidersChange: (providers: ReadonlyArray<ProviderCredentialStatus>) => void
  readonly research: ResearchStatus | undefined
  readonly researchDraft: string
  readonly researchSaving: boolean
  readonly onResearchDraftChange: (value: string) => void
  readonly onConnectionOpenChange: (open: boolean, close?: () => void) => void
  readonly onResearchSave: () => Promise<void>
  readonly onResearchRemove: () => Promise<void>
  readonly cloud: boolean
  readonly embedded?: boolean
}) {
  const [query, setQuery] = useState("")
  const catalogEntries = catalogProviders(catalog)
  const { t } = useI18n()
  const executableEntries = catalogEntries.filter(({ capabilities }) => capabilities.execution)
  const normalizedQuery = query.trim().toLowerCase()
  const matchesQuery = (provider: ProviderCatalogEntry) =>
    !normalizedQuery || `${provider.name} ${provider.id}`.toLowerCase().includes(normalizedQuery)
  const visibleProviders = executableEntries.filter(matchesQuery).sort((left, right) => {
    const leftConnected = providers.some(({ configured, provider }) => configured && provider === left.id)
    const rightConnected = providers.some(({ configured, provider }) => configured && provider === right.id)
    return Number(rightConnected) - Number(leftConnected) || left.name.localeCompare(right.name)
  })
  const catalogResults = normalizedQuery
    ? catalogEntries.filter((provider) => !provider.capabilities.execution && matchesQuery(provider))
    : []
  const showResearch = !normalizedQuery || "web research exa".includes(normalizedQuery)
  const connectedCount =
    providers.filter(({ configured, provider }) => configured && executableEntries.some(({ id }) => id === provider))
      .length + (research?.search.configured ? 1 : 0)
  return (
    <>
      <div className="provider-toolbar">
        <label className="catalog-search">
          <Search aria-hidden="true" />
          <span className="sr-only">{t("Search providers")}</span>
          <input
            name="provider-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("Search providers")}
          />
        </label>
        <p>
          {t("{{connected}} connected · {{integrations}} integrations · {{catalog}} in catalog", {
            connected: connectedCount,
            integrations: executableEntries.length + 1,
            catalog: catalogEntries.length,
          })}
        </p>
      </div>

      {showResearch && (
        <section className="provider-section" aria-labelledby="research-provider-title">
          <div className="provider-section-heading">
            <h3 id="research-provider-title">{t("Web research")}</h3>
            <p>{t("Search and read public sources during a conversation.")}</p>
            {cloud && research?.pageReader && (
              <p>
                {t(
                  research.pageReader.desktopConnected
                    ? "Desktop connected - used for page reading; Cloud takes over if disconnected."
                    : "Desktop offline - pages are read in Cloud.",
                )}
              </p>
            )}
          </div>
          <ProviderListRow
            id="exa"
            name="Exa"
            detail={t("User-funded web search")}
            status={t(researchStatus(research, cloud))}
            statusKind={
              research?.search.source === "environment" ? "managed" : research?.search.configured ? "connected" : "idle"
            }
            action={
              <ExaConnectionDialog
                research={research}
                draft={researchDraft}
                saving={researchSaving}
                onDraftChange={onResearchDraftChange}
                onSave={onResearchSave}
                onRemove={onResearchRemove}
                onOpenChange={onConnectionOpenChange}
                cloud={cloud}
              />
            }
          />
        </section>
      )}

      {visibleProviders.length > 0 && (
        <section className="provider-section" aria-labelledby="model-providers-title">
          <div className="provider-section-heading">
            <h3 id="model-providers-title">{t("Model providers")}</h3>
            <p>{t("Credentials stay on the selected Magi server.")}</p>
          </div>
          <div className="provider-list">
            {visibleProviders.map((entry) => {
              const status = providers.find(({ provider }) => provider === entry.id)
              return (
                <ProviderListRow
                  key={entry.id}
                  id={entry.id}
                  name={entry.name}
                  detail={t("{{count}} models", { count: entry.models.length })}
                  status={t(providerStatus(entry, status, cloud))}
                  statusKind={
                    status?.source === "environment"
                      ? "managed"
                      : status?.configured
                        ? "connected"
                        : entry.capabilities.credentials
                          ? "idle"
                          : "managed"
                  }
                  action={
                    entry.id === "openai" ? (
                      <OpenAIConnection
                        status={status}
                        removing={saving === entry.id}
                        onConnected={onProvidersChange}
                        onRemove={() => onRemove(entry.id)}
                        onOpenChange={onConnectionOpenChange}
                        cloud={cloud}
                        embedded={embedded}
                      />
                    ) : entry.capabilities.credentials ? (
                      <ProviderConnectionDialog
                        provider={entry}
                        status={status}
                        draft={drafts[entry.id] ?? { key: "", metadata: {} }}
                        saving={saving === entry.id}
                        onDraftChange={(draft) => onDraftChange(entry.id, draft)}
                        onSave={() => onSave(entry.id)}
                        onRemove={() => onRemove(entry.id)}
                        onOpenChange={onConnectionOpenChange}
                        cloud={cloud}
                      />
                    ) : null
                  }
                />
              )
            })}
          </div>
        </section>
      )}

      {catalogResults.length > 0 && (
        <section className="provider-section provider-catalog-section" aria-labelledby="catalog-providers-title">
          <div className="provider-section-heading">
            <h3 id="catalog-providers-title">{t("Catalog results")}</h3>
            <p>{t("These providers are known but do not have an executable Magi integration yet.")}</p>
          </div>
          <div className="provider-list">
            {catalogResults.map((entry) => (
              <ProviderListRow
                key={entry.id}
                id={entry.id}
                name={entry.name}
                detail={t("Connection adapter not installed")}
                status={t("Catalog only")}
                statusKind="catalog"
              />
            ))}
          </div>
        </section>
      )}

      {!showResearch && visibleProviders.length === 0 && catalogResults.length === 0 && (
        <p className="provider-empty">{t("No providers match that search.")}</p>
      )}
    </>
  )
}

function ProviderListRow({
  action,
  detail,
  id,
  name,
  status,
  statusKind,
}: {
  readonly action?: ReactNode
  readonly detail: string
  readonly id: string
  readonly name: string
  readonly status: string
  readonly statusKind: "catalog" | "connected" | "idle" | "managed"
}) {
  return (
    <section className="provider-row" aria-labelledby={`provider-${id}`}>
      <span className="provider-mark" aria-hidden="true">
        {providerInitials(name)}
      </span>
      <div className="provider-copy">
        <div className="provider-name-row">
          <h4 id={`provider-${id}`}>{name}</h4>
          <span className="provider-status" data-status={statusKind}>
            {status}
          </span>
        </div>
        <p>{detail}</p>
      </div>
      {action && <div className="provider-row-action">{action}</div>}
    </section>
  )
}

function ProviderConnectionDialog({
  cloud,
  draft,
  onDraftChange,
  onOpenChange,
  onRemove,
  onSave,
  provider,
  saving,
  status,
}: {
  readonly cloud: boolean
  readonly draft: ProviderDraft
  readonly onDraftChange: (draft: ProviderDraft) => void
  readonly onOpenChange: (open: boolean, close?: () => void) => void
  readonly onRemove: () => Promise<void>
  readonly onSave: () => Promise<void>
  readonly provider: ProviderCatalogEntry
  readonly saving: boolean
  readonly status: ProviderCredentialStatus | undefined
}) {
  const [open, setOpen] = useState(false)
  const [localError, setLocalError] = useState<string>()
  const metadataFields = credentialMetadataFields(provider)
  const { t } = useI18n()
  const keyLabel = provider.id === "cloudflare-ai-gateway" ? "Gateway API token" : "API key"
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (next) onOpenChange(true, () => changeOpen(false))
    else onOpenChange(false)
    if (next) return
    setLocalError(undefined)
    onDraftChange({ ...draft, key: "" })
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setLocalError(undefined)
    try {
      await onSave()
      changeOpen(false)
    } catch (reason) {
      setLocalError(errorMessage(reason))
    }
  }
  const remove = async () => {
    setLocalError(undefined)
    try {
      await onRemove()
      changeOpen(false)
    } catch (reason) {
      setLocalError(errorMessage(reason))
    }
  }
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {t(status?.configured ? (status.source === "environment" ? "Override" : "Manage") : "Connect")}
        </Button>
      </DialogTrigger>
      <DialogContent className="provider-connect-dialog">
        <DialogHeader className="provider-connect-header">
          <span className="provider-mark" aria-hidden="true">
            {providerInitials(provider.name)}
          </span>
          <div>
            <DialogTitle>
              {t(status?.configured ? "Manage {{name}}" : "Connect {{name}}", { name: provider.name })}
            </DialogTitle>
            <DialogDescription>{t(providerStatus(provider, status, cloud))}</DialogDescription>
          </div>
        </DialogHeader>
        <form className="provider-connect-form" onSubmit={submit}>
          {status?.source === "environment" && (
            <p className="provider-environment-note">
              {t("This provider is connected from the server environment. Saving here creates a stored override.")}
            </p>
          )}
          <label htmlFor={`key-${provider.id}`}>
            {t(keyLabel)}
            <input
              id={`key-${provider.id}`}
              name="api-key"
              autoFocus
              type="password"
              autoComplete="off"
              placeholder={
                status?.configured ? t("Replace saved credential") : t("Paste {{label}}", { label: t(keyLabel) })
              }
              value={draft.key}
              onChange={(event) => onDraftChange({ ...draft, key: event.target.value })}
            />
          </label>
          {metadataFields.map((field) => (
            <label key={field.key} htmlFor={`${provider.id}-${field.key}`}>
              {field.label}
              <input
                id={`${provider.id}-${field.key}`}
                name={field.key}
                value={draft.metadata[field.key] ?? ""}
                placeholder={field.placeholder}
                onChange={(event) =>
                  onDraftChange({ ...draft, metadata: { ...draft.metadata, [field.key]: event.target.value } })
                }
              />
            </label>
          ))}
          <p className="provider-storage-note">
            {t(
              cloud
                ? "The credential is encrypted for this account and is never included in conversation archives."
                : "The credential is stored privately on this server and is never included in conversation archives.",
            )}
          </p>
          {localError && (
            <p className="auth-form-error" role="alert">
              {localError}
            </p>
          )}
          <div className="provider-connect-actions">
            {status?.source === "stored" && (
              <Button type="button" variant="destructive" disabled={saving} onClick={() => void remove()}>
                {t("Remove")}
              </Button>
            )}
            <DialogClose asChild>
              <Button className="provider-connect-cancel" type="button" variant="outline">
                {t("Cancel")}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={!draft.key.trim() || !credentialMetadataReady(provider, draft.metadata) || saving}
            >
              {t(
                saving
                  ? "Saving…"
                  : status?.source === "environment"
                    ? "Save override"
                    : status?.configured
                      ? "Save changes"
                      : "Connect",
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ExaConnectionDialog({
  cloud,
  draft,
  onDraftChange,
  onOpenChange,
  onRemove,
  onSave,
  research,
  saving,
}: {
  readonly cloud: boolean
  readonly draft: string
  readonly onDraftChange: (draft: string) => void
  readonly onOpenChange: (open: boolean, close?: () => void) => void
  readonly onRemove: () => Promise<void>
  readonly onSave: () => Promise<void>
  readonly research: ResearchStatus | undefined
  readonly saving: boolean
}) {
  const [open, setOpen] = useState(false)
  const [localError, setLocalError] = useState<string>()
  const { t } = useI18n()
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (next) onOpenChange(true, () => changeOpen(false))
    else onOpenChange(false)
    if (next) return
    setLocalError(undefined)
    onDraftChange("")
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setLocalError(undefined)
    try {
      await onSave()
      changeOpen(false)
    } catch (reason) {
      setLocalError(errorMessage(reason))
    }
  }
  const remove = async () => {
    setLocalError(undefined)
    try {
      await onRemove()
      changeOpen(false)
    } catch (reason) {
      setLocalError(errorMessage(reason))
    }
  }
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {t(research?.search.configured ? "Manage" : "Connect")}
        </Button>
      </DialogTrigger>
      <DialogContent className="provider-connect-dialog">
        <DialogHeader className="provider-connect-header">
          <span className="provider-mark" aria-hidden="true">
            E
          </span>
          <div>
            <DialogTitle>
              {t(research?.search.configured ? "Manage {{name}}" : "Connect {{name}}", { name: "Exa" })}
            </DialogTitle>
            <DialogDescription>{t(researchStatus(research, cloud))}</DialogDescription>
          </div>
        </DialogHeader>
        <form className="provider-connect-form" onSubmit={submit}>
          <p className="research-policy">
            {t(
              "Use your own Exa account and API key. Exa bills usage directly. Magi does not provide a fallback provider.",
            )}
          </p>
          {research?.search.source === "environment" && (
            <p className="provider-environment-note">
              {t("Exa is connected from the server environment. Saving here creates a stored override.")}
            </p>
          )}
          <label htmlFor="exa-api-key">
            {t("Exa API key")}
            <input
              id="exa-api-key"
              name="api-key"
              autoFocus
              type="password"
              autoComplete="off"
              placeholder={t(research?.search.configured ? "Replace saved key" : "Paste Exa API key")}
              value={draft}
              onChange={(event) => onDraftChange(event.target.value)}
            />
          </label>
          <p className="provider-storage-note">
            {t(
              cloud
                ? "The credential is encrypted for this account and is never included in conversation archives."
                : "The credential is stored privately on this server and is never included in conversation archives.",
            )}
          </p>
          {localError && (
            <p className="auth-form-error" role="alert">
              {localError}
            </p>
          )}
          <div className="provider-connect-actions">
            {research?.search.source === "stored" && (
              <Button type="button" variant="destructive" disabled={saving} onClick={() => void remove()}>
                {t("Remove")}
              </Button>
            )}
            <DialogClose asChild>
              <Button className="provider-connect-cancel" type="button" variant="outline">
                {t("Cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!draft.trim() || saving}>
              {t(
                saving
                  ? "Saving…"
                  : research?.search.source === "environment"
                    ? "Save override"
                    : research?.search.configured
                      ? "Save changes"
                      : "Connect",
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function OpenAIConnection({
  status,
  removing,
  onConnected,
  onOpenChange,
  onRemove,
  cloud,
  embedded = false,
}: {
  readonly status: ProviderCredentialStatus | undefined
  readonly removing: boolean
  readonly onConnected: (providers: ReadonlyArray<ProviderCredentialStatus>) => void
  readonly onOpenChange: (open: boolean, close?: () => void) => void
  readonly onRemove: () => Promise<void>
  readonly cloud: boolean
  readonly embedded?: boolean
}) {
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [methods, setMethods] = useState<ReadonlyArray<OpenAIAuthMethod>>([])
  const { t } = useI18n()
  const [method, setMethod] = useState<OpenAIAuthMethod>()
  const [authorization, setAuthorization] = useState<OpenAIAuthorization>()
  const [authorizationStatus, setAuthorizationStatus] = useState<OpenAIAuthorizationStatus>()
  const [apiKey, setApiKey] = useState("")
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState<string>()

  useEffect(() => {
    if (!open || methods.length > 0) return
    let cancelled = false
    setBusy(true)
    void api
      .getOpenAIAuthMethods()
      .then((next) => {
        if (!cancelled) setMethods(embedded ? next.filter((item) => item.id !== "chatgpt-browser") : next)
      })
      .catch((reason) => {
        if (!cancelled) setLocalError(errorMessage(reason))
      })
      .finally(() => {
        if (!cancelled) setBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [methods.length, open])

  useEffect(() => {
    if (!authorization || authorizationStatus?.status === "complete" || authorizationStatus?.status === "error") return
    let cancelled = false
    const poll = async () => {
      try {
        const next = await api.getOpenAIAuthorizationStatus(authorization.id)
        if (cancelled) return
        setAuthorizationStatus(next)
        if (next.status === "complete") onConnected((await api.listProviders()).providers)
      } catch (reason) {
        if (!cancelled) setAuthorizationStatus({ status: "error", error: errorMessage(reason) })
      }
    }
    void poll()
    const interval = window.setInterval(() => void poll(), 1_000)
    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [authorization, authorizationStatus?.status, onConnected])

  const selectMethod = async (next: OpenAIAuthMethod) => {
    if (authorization && authorizationStatus?.status === "pending") void api.cancelOpenAIAuthorization(authorization.id)
    setMethod(next)
    setAuthorization(undefined)
    setAuthorizationStatus(undefined)
    setLocalError(undefined)
    if (next.type !== "oauth") return
    setBusy(true)
    try {
      const started = await api.startOpenAIAuthorization(next.id as OpenAIOAuthMethodID)
      setAuthorization(started)
      setAuthorizationStatus({ status: "pending" })
    } catch (reason) {
      setLocalError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const saveApiKey = async (event: FormEvent) => {
    event.preventDefault()
    const key = apiKey.trim()
    if (!key) return
    setBusy(true)
    setLocalError(undefined)
    try {
      await api.setProviderKey("openai", { type: "api", key })
      setApiKey("")
      setAuthorizationStatus({ status: "complete" })
      onConnected((await api.listProviders()).providers)
    } catch (reason) {
      setLocalError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const reset = () => {
    if (authorization && authorizationStatus?.status === "pending") void api.cancelOpenAIAuthorization(authorization.id)
    setMethod(undefined)
    setAuthorization(undefined)
    setAuthorizationStatus(undefined)
    setLocalError(undefined)
    setApiKey("")
  }
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (next) onOpenChange(true, () => changeOpen(false))
    else onOpenChange(false)
    if (!next && authorizationStatus?.status !== "pending") reset()
  }
  const remove = async () => {
    setLocalError(undefined)
    try {
      await onRemove()
      changeOpen(false)
    } catch (reason) {
      setLocalError(errorMessage(reason))
    }
  }

  return (
    <div className="provider-actions">
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            {t(status?.configured ? "Manage" : "Connect")}
          </Button>
        </DialogTrigger>
        <DialogContent className="openai-connect-dialog">
          <DialogHeader>
            <div className="connect-title-row">
              {method && authorizationStatus?.status !== "complete" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={reset}
                  aria-label={t("Choose another login method")}
                >
                  <ArrowLeft />
                </Button>
              )}
              <div>
                <DialogTitle>
                  {t(status?.configured ? "Manage {{name}}" : "Connect {{name}}", { name: "OpenAI" })}
                </DialogTitle>
                <DialogDescription>{method ? method.label : t("Select login method")}</DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {!method && (
            <div className="auth-methods" aria-busy={busy}>
              {methods.map((item) => {
                const details = authMethodDetails(item)
                return (
                  <button className="auth-method" type="button" key={item.id} onClick={() => void selectMethod(item)}>
                    <span className="auth-method-mark" aria-hidden="true">
                      <span />
                    </span>
                    <strong>{details.label}</strong>
                    {details.hint && <small>{details.hint}</small>}
                  </button>
                )
              })}
              {busy && methods.length === 0 && (
                <p className="auth-waiting" role="status">
                  {t("Loading login methods...")}
                </p>
              )}
            </div>
          )}

          {method?.type === "api" && authorizationStatus?.status !== "complete" && (
            <form className="openai-api-form" onSubmit={saveApiKey}>
              <label htmlFor="openai-api-key">{t("API key")}</label>
              <input
                id="openai-api-key"
                name="api-key"
                type="password"
                autoComplete="off"
                placeholder={t("Paste API key")}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
              <Button type="submit" disabled={!apiKey.trim() || busy}>
                {t("Save")}
              </Button>
            </form>
          )}

          {method?.type === "oauth" && authorization && authorizationStatus?.status === "pending" && (
            <div className="oauth-progress">
              <p>
                Visit{" "}
                <a href={authorization.url} target="_blank" rel="noreferrer">
                  OpenAI <ExternalLink aria-hidden="true" />
                </a>{" "}
                to authorize Magi.
              </p>
              {method.id === "chatgpt-headless" && (
                <label>
                  {t("Confirmation code")}
                  <input
                    className="oauth-code"
                    readOnly
                    value={authorization.instructions.split(":").at(-1)?.trim() ?? ""}
                  />
                </label>
              )}
              <p className="auth-waiting" role="status">
                <span aria-hidden="true" />
                {t("Waiting for authorization...")}
              </p>
            </div>
          )}

          {authorizationStatus?.status === "complete" && (
            <div className="auth-complete" role="status">
              <Check aria-hidden="true" />
              <div>
                <strong>{t("OpenAI connected")}</strong>
                <p>Your credential is {cloud ? "encrypted in this account" : "stored locally"}.</p>
              </div>
            </div>
          )}
          {(localError || authorizationStatus?.status === "error") && (
            <p className="auth-error" role="alert">
              {localError ?? (authorizationStatus?.status === "error" ? authorizationStatus.error : undefined)}
            </p>
          )}
          {status?.source === "stored" && (
            <Button
              className="openai-remove"
              type="button"
              variant="destructive"
              size="sm"
              disabled={removing}
              onClick={() => void remove()}
              aria-label={t("Remove saved credential")}
            >
              <Trash2 aria-hidden="true" />
              {t("Remove saved credential")}
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

export const authMethodDetails = (method: OpenAIAuthMethod) => {
  const suffix = method.label.match(/\s+\((browser|headless)\)$/i)
  return {
    label: suffix ? method.label.slice(0, -suffix[0].length) : method.label,
    hint: suffix ? suffix[1][0].toUpperCase() + suffix[1].slice(1) : "",
  }
}

const upsertConversation = (
  items: ReadonlyArray<ConversationListItem>,
  next: ConversationRecord | ConversationListItem,
): ReadonlyArray<ConversationListItem> =>
  [{ ...items.find((item) => item.id === next.id), ...next }, ...items.filter((item) => item.id !== next.id)].sort(
    (left, right) => right.updatedAt.localeCompare(left.updatedAt),
  )

const executionForRun = (run: import("@magi/chat/contracts").RunRecord): ConversationListItem["execution"] =>
  run.status === "pending" || run.status === "running" || run.status === "paused"
    ? {
        runId: run.id,
        status: run.status,
        ...(run.pauseReason ? { pauseReason: run.pauseReason } : {}),
        ...(run.resumeKind ? { resumeKind: run.resumeKind } : {}),
        checkpointRevision: run.checkpointRevision,
        executionGeneration: run.executionGeneration,
      }
    : undefined

const listItemForSnapshot = (snapshot: ConversationSnapshot): ConversationListItem => {
  const run = activeMainRun(snapshot) ?? latestPausedMainRun(snapshot)
  return { ...snapshot.conversation, execution: run ? executionForRun(run) : undefined }
}

const executionLabel = (
  active: import("@magi/chat/contracts").RunRecord | undefined,
  paused: import("@magi/chat/contracts").RunRecord | undefined,
  progress: ProgressByRun,
  researchRun: import("@magi/chat/contracts").RunRecord | undefined,
) => {
  if (paused && !active) return pendingQuestion(paused) ? "Awaiting your answer" : "Paused"
  if (!active) return ""
  if (active.pauseRequested) return "Pausing"
  if (researchRun) return "Researching"
  if (active.status === "pending") return "Queued"
  if (progress[active.id]?.preparation === "uploading") return "Uploading model attachments"
  if (progress[active.id]?.preparation === "processing") return "Processing media"
  return progress[active.id]?.parts.some((part) => part.type === "text") ? "Responding" : "Waiting for model"
}

const elapsedLabel = (durationMs: number) => {
  const seconds = Math.max(0, Math.floor(durationMs / 1_000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const shortModel = (model: string) => fallbackModels.find((item) => item.selection.model === model)?.label ?? model

const shortDate = (value: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(value))

const relativeDate = (value: string, locale: string, t: Translate) => {
  const date = new Date(value)
  const today = new Date()
  const calendarDay = (item: Date) => Date.UTC(item.getFullYear(), item.getMonth(), item.getDate())
  const daysAgo = Math.round((calendarDay(today) - calendarDay(date)) / 86_400_000)
  if (daysAgo === 0) return t("Today")
  if (daysAgo === 1) return t("Yesterday")
  return shortDate(value, locale)
}

const connectionLabel = (state: "idle" | "connecting" | "connected" | "reconnecting", cloud = false) => {
  if (state === "connected") return "Live"
  if (state === "reconnecting") return "Reconnecting"
  if (state === "connecting") return "Connecting"
  return cloud ? "Cloud" : "Local"
}

const providerStatus = (entry: ProviderCatalogEntry, status: ProviderCredentialStatus | undefined, cloud: boolean) => {
  if (!entry.capabilities.execution) return "Catalog only"
  if (!entry.capabilities.credentials) return "Managed externally"
  if (!status?.configured) return "Not connected"
  return status.source === "environment" ? "Environment" : cloud ? "Connected to account" : "Connected"
}

const researchStatus = (research: ResearchStatus | undefined, cloud: boolean) => {
  if (!research?.search.configured) return "Not connected"
  if (research.search.source === "environment") return "Environment"
  return cloud ? "Connected to account" : "Connected"
}

const providerInitials = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase()

const catalogProviders = (catalog: ProviderCatalogResponse | undefined): ReadonlyArray<ProviderCatalogEntry> =>
  catalog?.providers ?? [
    {
      id: "openai",
      name: "OpenAI",
      environmentVariables: [],
      capabilities: { catalog: true, credentials: true, execution: true, protocols: ["responses", "chat"] as const },
      models: [],
    },
    {
      id: "anthropic",
      name: "Anthropic",
      environmentVariables: [],
      capabilities: { catalog: true, credentials: true, execution: true, protocols: ["messages"] as const },
      models: [],
    },
    {
      id: "google",
      name: "Google Gemini",
      environmentVariables: [],
      capabilities: { catalog: true, credentials: true, execution: true, protocols: ["generateContent"] as const },
      models: [],
    },
  ]

const errorMessage = (reason: unknown) => {
  if (reason instanceof ApiError) {
    if (reason.code === "active_run") return "This conversation already has a response in progress."
    if (reason.code === "provider_failure") return "The model provider could not complete this response."
  }
  return reason instanceof Error ? reason.message : "Something went wrong. Please try again deliberately."
}
