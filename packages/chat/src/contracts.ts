export { supportedModelVariants } from "./variants"

// Distributors of modified builds must point this offer at their matching source.
export const magiSourceUrl = "https://github.com/colus001/magi/tree/desktop-v0.1.0"

const idAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const idPattern = /^[0-9A-HJKMNP-TV-Z]{26}$/

declare const conversationIdBrand: unique symbol
declare const topicIdBrand: unique symbol
declare const branchIdBrand: unique symbol
declare const messageIdBrand: unique symbol
declare const partIdBrand: unique symbol
declare const runIdBrand: unique symbol
declare const eventIdBrand: unique symbol
declare const attachmentIdBrand: unique symbol

export type ConversationID = string & { readonly [conversationIdBrand]: true }
export type TopicID = string & { readonly [topicIdBrand]: true }
export type BranchID = string & { readonly [branchIdBrand]: true }
export type MessageID = string & { readonly [messageIdBrand]: true }
export type PartID = string & { readonly [partIdBrand]: true }
export type RunID = string & { readonly [runIdBrand]: true }
export type EventID = string & { readonly [eventIdBrand]: true }
export type AttachmentID = string & { readonly [attachmentIdBrand]: true }
export type EntityID = TopicID | ConversationID | BranchID | MessageID | PartID | RunID | EventID | AttachmentID

export const modelVariants = ["low", "medium", "high", "xhigh", "max"] as const
export type ModelVariant = (typeof modelVariants)[number]

export const createEntityId = <ID extends EntityID = EntityID>(
  timestamp = Date.now(),
  randomBytes?: Uint8Array,
): ID => {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffffffff)
    throw new RangeError("ID timestamp must be an integer between 0 and 2^48 - 1")

  const time = Array<string>(10)
  let remainingTime = timestamp
  for (let index = time.length - 1; index >= 0; index--) {
    time[index] = idAlphabet[remainingTime % 32]
    remainingTime = Math.floor(remainingTime / 32)
  }

  const bytes = randomBytes ?? crypto.getRandomValues(new Uint8Array(10))
  if (bytes.byteLength !== 10) throw new RangeError("ID randomness must contain exactly 10 bytes")
  let randomness = bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n)
  const random = Array<string>(16)
  for (let index = random.length - 1; index >= 0; index--) {
    random[index] = idAlphabet[Number(randomness & 31n)]
    randomness >>= 5n
  }

  return `${time.join("")}${random.join("")}` as ID
}

export const isEntityId = (value: unknown): value is EntityID => typeof value === "string" && idPattern.test(value)

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue }

export const MAX_SYSTEM_PROMPT_BYTES = 16 * 1024

export const isValidSystemPrompt = (value: unknown): value is string =>
  typeof value === "string" && new TextEncoder().encode(value.trim()).byteLength <= MAX_SYSTEM_PROMPT_BYTES

export type ProviderID = string
export type ExecutableProviderID =
  | "anthropic"
  | "azure"
  | "baseten"
  | "cerebras"
  | "cloudflare-ai-gateway"
  | "cloudflare-workers-ai"
  | "deepinfra"
  | "deepseek"
  | "fireworks"
  | "google"
  | "groq"
  | "openai"
  | "openai-compatible"
  | "opencode-go"
  | "openrouter"
  | "togetherai"
  | "xai"
export type ModelSelection = {
  readonly provider: ProviderID
  readonly model: string
  readonly protocol?: "responses" | "chat"
}

export const providerIds: ReadonlyArray<ExecutableProviderID> = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "xai",
  "azure",
  "groq",
  "deepseek",
  "cerebras",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "deepinfra",
  "togetherai",
  "fireworks",
  "baseten",
  "openai-compatible",
  "opencode-go",
]

export const asProviderId = (value: string): ProviderID => value as ProviderID

export const isProviderId = (value: unknown): value is ProviderID => isExecutableProviderId(value)

export const isCatalogProviderId = (value: unknown): value is ProviderID =>
  typeof value === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(value)

export const isExecutableProviderId = (value: unknown): value is ExecutableProviderID =>
  typeof value === "string" && providerIds.includes(value as ExecutableProviderID)

export const isCredentialProviderId = isExecutableProviderId

export interface ProviderCatalogModel {
  readonly id: string
  readonly name: string
  readonly family?: string
  readonly status?: "alpha" | "beta" | "deprecated"
  readonly releaseDate?: string
  readonly contextWindow?: number
  readonly maxInputTokens?: number
  readonly maxOutputTokens?: number
  readonly inputModalities: ReadonlyArray<"text" | "audio" | "image" | "video" | "pdf">
  readonly outputModalities: ReadonlyArray<"text" | "audio" | "image" | "video" | "pdf">
  readonly reasoning: boolean
  readonly reasoningVariants?: ReadonlyArray<ModelVariant>
  readonly toolCalling: boolean
  readonly attachment: boolean
  readonly pricing?: { readonly input: number; readonly output: number }
}

export interface ProviderCatalogEntry {
  readonly id: ProviderID
  readonly name: string
  readonly environmentVariables: ReadonlyArray<string>
  readonly capabilities: {
    readonly catalog: true
    readonly credentials: boolean
    readonly execution: boolean
    readonly protocols: ReadonlyArray<"responses" | "chat" | "messages" | "generateContent">
  }
  readonly models: ReadonlyArray<ProviderCatalogModel>
  readonly modelAvailability?: {
    readonly source: "chatgpt"
    readonly fetchedAt?: string
    readonly stale: boolean
  }
}

export interface ProviderCatalogResponse {
  readonly source: "models.dev" | "built-in"
  readonly fetchedAt: string
  readonly stale: boolean
  readonly providers: ReadonlyArray<ProviderCatalogEntry>
}

export const attachmentMediaTypes = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "text/plain",
  "text/markdown",
] as const
export type AttachmentMediaType = (typeof attachmentMediaTypes)[number]

export interface AttachmentPolicy {
  readonly maxFiles: number
  readonly maxDocumentBytes: number
  readonly maxImageBytes: number
  readonly maxVideoBytes: number
  readonly mediaRetentionSeconds: number
}

export const defaultAttachmentPolicy: AttachmentPolicy = {
  maxFiles: 16,
  maxDocumentBytes: 25 * 1024 * 1024,
  maxImageBytes: 20 * 1024 * 1024,
  maxVideoBytes: 20_000_000,
  mediaRetentionSeconds: 86_400,
}

export const isTemporaryMedia = (mediaType: string): boolean =>
  mediaType.startsWith("image/") || mediaType.startsWith("video/")

export const attachmentExpired = (record: AttachmentRecord, now = Date.now()): boolean =>
  Boolean(record.expiredAt || (record.status === "ready" && record.expiresAt && Date.parse(record.expiresAt) <= now))

export const expiredAttachment = (record: AttachmentRecord, now: number): AttachmentRecord =>
  attachmentExpired(record, now)
    ? { ...record, status: "deleted", expiredAt: record.expiredAt ?? record.expiresAt }
    : record

export const attachmentByteLimit = (policy: AttachmentPolicy, mediaType: string): number =>
  mediaType.startsWith("video/")
    ? policy.maxVideoBytes
    : mediaType.startsWith("image/")
      ? policy.maxImageBytes
      : policy.maxDocumentBytes

export const modelSupportsAttachment = (
  selection: ModelSelection,
  model: ProviderCatalogModel | undefined,
  mediaType: string,
): boolean => {
  if (mediaType.startsWith("video/"))
    return selection.provider === "google" && Boolean(model?.inputModalities.includes("video"))
  if (mediaType.startsWith("image/")) return Boolean(model?.inputModalities.includes("image"))
  return model ? model.inputModalities.includes("text") : true
}

export interface ApiProviderCredential {
  readonly type: "api"
  readonly key: string
  readonly metadata?: Readonly<Record<string, string>>
}

export type OpenAIOAuthMethodID = "chatgpt-browser" | "chatgpt-headless"

export interface OAuthProviderCredential {
  readonly type: "oauth"
  readonly methodId: OpenAIOAuthMethodID
  readonly refresh: string
  readonly access: string
  readonly expires: number
  readonly accountId?: string
}

export type ProviderCredential = ApiProviderCredential | OAuthProviderCredential

export function assertApiProviderCredential(value: unknown): asserts value is ApiProviderCredential {
  if (
    !isRecord(value) ||
    value.type !== "api" ||
    typeof value.key !== "string" ||
    value.key.trim().length === 0 ||
    (value.metadata !== undefined &&
      (!isRecord(value.metadata) || !Object.values(value.metadata).every((entry) => typeof entry === "string")))
  )
    throw new TypeError("Invalid API provider credential")
}

export function assertOAuthProviderCredential(value: unknown): asserts value is OAuthProviderCredential {
  if (
    !isRecord(value) ||
    value.type !== "oauth" ||
    (value.methodId !== "chatgpt-browser" && value.methodId !== "chatgpt-headless") ||
    typeof value.refresh !== "string" ||
    value.refresh.length === 0 ||
    typeof value.access !== "string" ||
    typeof value.expires !== "number" ||
    !Number.isFinite(value.expires) ||
    (value.accountId !== undefined && typeof value.accountId !== "string")
  )
    throw new TypeError("Invalid OAuth provider credential")
}

export function assertProviderCredential(value: unknown): asserts value is ProviderCredential {
  if (isRecord(value) && value.type === "api") return assertApiProviderCredential(value)
  assertOAuthProviderCredential(value)
}

export interface OpenAIAuthMethod {
  readonly id: OpenAIOAuthMethodID | "api-key"
  readonly type: "oauth" | "api"
  readonly label: string
}

export interface StartOpenAIAuthorizationRequest {
  readonly method: OpenAIOAuthMethodID
}

export function assertStartOpenAIAuthorizationRequest(
  value: unknown,
): asserts value is StartOpenAIAuthorizationRequest {
  if (!isRecord(value) || (value.method !== "chatgpt-browser" && value.method !== "chatgpt-headless"))
    throw new TypeError("Invalid OpenAI authorization request")
}

export interface OpenAIAuthorization {
  readonly id: string
  readonly url: string
  readonly instructions: string
}

export type OpenAIAuthorizationStatus =
  | { readonly status: "pending" }
  | { readonly status: "complete" }
  | { readonly status: "error"; readonly error: string }

export interface ProviderCredentialStatus {
  readonly provider: ProviderID
  readonly configured: boolean
  readonly source?: "stored" | "environment"
  readonly authentication?: "api-key" | "oauth"
  readonly configuredModels?: ReadonlyArray<string>
}

export interface ResearchStatus {
  readonly search: {
    readonly provider: "exa"
    readonly configured: boolean
    readonly source?: "stored" | "environment"
  }
  readonly pageReader?: { readonly desktopConnected: boolean }
}

export interface WebfetchInput {
  readonly url: string
  readonly format?: "text" | "markdown"
  readonly start?: number
  readonly maxCharacters?: number
}

export interface WebfetchOutput {
  readonly url: string
  readonly finalUrl: string
  readonly contentType: string
  readonly format: "text" | "markdown"
  readonly content: string
  readonly start: number
  readonly end: number
  readonly totalCharacters: number
  readonly hasMore: boolean
  readonly sourceTruncated: boolean
  readonly execution?: "desktop" | "cloud"
}

export interface DesktopWebfetchJob {
  readonly id: string
  readonly input: WebfetchInput
}

export interface DesktopBrowserJob {
  readonly id: string
  readonly browser: BrowserCommand
}

export const browserToolNames = [
  "browser_open",
  "browser_snapshot",
  "browser_click",
  "browser_fill",
  "browser_scroll",
  "browser_network_requests",
  "browser_network_request",
  "browser_console_messages",
  "browser_close",
] as const
export type BrowserToolName = (typeof browserToolNames)[number]
export interface BrowserCommand {
  readonly name: BrowserToolName
  readonly input: Readonly<Record<string, string | number>>
  readonly scope: string
}

export interface DesktopWebfetchPoll {
  readonly jobs: ReadonlyArray<DesktopWebfetchJob | DesktopBrowserJob>
  readonly activeJobIds: ReadonlyArray<string>
}

export interface ServerIdentity {
  readonly name: string
  readonly origin: string
  readonly mode: "local" | "cloud"
}

export const mobileOAuthClientId = "magi-mobile"
export const mobileOAuthRedirectUri = "magi-mobile://oauth/callback"

export interface CloudOAuthConfiguration {
  readonly clientId: "magi"
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly revocationEndpoint: string
}

export interface CloudOAuthAuthorization {
  readonly id: string
  readonly serverOrigin: string
  readonly url: string
}

export interface CloudOAuthAuthorizationRequest {
  readonly responseType: "code"
  readonly clientId: "magi" | typeof mobileOAuthClientId
  readonly redirectUri: string
  readonly codeChallenge: string
  readonly codeChallengeMethod: "S256"
  readonly state: string
}

export type CloudOAuthStatus =
  | { readonly status: "disconnected" }
  | { readonly status: "pending"; readonly id: string }
  | { readonly status: "connected"; readonly expiresAt: number; readonly accountLabel?: string }
  | { readonly status: "error"; readonly error: string }
  | { readonly status: "cancelled" }

export type AuthenticationConfiguration =
  | {
      readonly mode: "local"
      readonly server: ServerIdentity
      readonly desktopWebfetch?: boolean
      readonly magi?: { readonly protocol: string; readonly revisionFormat?: string }
    }
  | {
      readonly mode: "cloud"
      readonly server: ServerIdentity
      readonly magi?: { readonly protocol: string; readonly revisionFormat?: string }
      readonly oauth: CloudOAuthConfiguration
      readonly firebase: {
        readonly apiKey: string
        readonly authDomain: string
        readonly projectId: string
        readonly appId: string
      }
    }

export interface SetResearchCredentialRequest {
  readonly exaApiKey: string
}

export interface ListProviderCredentialsResponse {
  readonly providers: ReadonlyArray<ProviderCredentialStatus>
}

export const isModelSelection = (value: unknown): value is ModelSelection => {
  if (!isRecord(value) || typeof value.model !== "string" || value.model.length === 0) return false
  return (
    isExecutableProviderId(value.provider) &&
    (value.protocol === undefined || value.protocol === "responses" || value.protocol === "chat")
  )
}

const isModelVariant = (value: unknown): value is ModelVariant =>
  typeof value === "string" && modelVariants.includes(value as ModelVariant)

export interface ConversationRecord {
  readonly id: ConversationID
  readonly title: string
  readonly topicId?: TopicID
  readonly syncMode: "local" | "enabled"
  readonly createdAt: string
  readonly updatedAt: string
  readonly deletedAt?: string
}

export interface TopicRecord {
  readonly id: TopicID
  readonly title: string
  readonly systemPrompt?: string
  readonly createdAt: string
  readonly updatedAt: string
}

export const memoryKinds = ["language", "tone", "detail", "format", "units", "other"] as const
export type PreferenceMemory = {
  readonly enabled: boolean
  readonly revision: number
  readonly entries: readonly {
    readonly id: string
    readonly kind: (typeof memoryKinds)[number]
    readonly text: string
  }[]
}

export interface ChatSettings {
  readonly memory?: PreferenceMemory
  readonly defaultModel?: ModelSelection
  readonly globalSystemPrompt?: string
  readonly magi?: MagiSettings
  readonly updatedAt: string
}

export const magiPersonas = ["melchior", "balthasar", "casper"] as const
export const magiApprovalProtocol = "approval-v1" as const
export type MagiPersona = (typeof magiPersonas)[number]
export interface MagiMember {
  readonly model: ModelSelection
  readonly variant?: ModelVariant
  readonly instructions?: string
  readonly approvalStrictness?: MagiApprovalStrictness
}
export const magiApprovalStrictnessLevels = ["lenient", "balanced", "strict"] as const
export type MagiApprovalStrictness = (typeof magiApprovalStrictnessLevels)[number]
export type MagiSettings = Readonly<Record<MagiPersona, MagiMember>> & {
  // Earlier settings used one shared threshold; member values take precedence.
  readonly approvalStrictness?: MagiApprovalStrictness
}
export interface MagiQuestion {
  readonly id: string
  readonly text: string
  readonly options: ReadonlyArray<string>
}
// Retained for earlier completed records; new runs use version-bound approval judgments.
export type MagiChangeKind = "substantive" | "wording"
export interface MagiIssue {
  readonly id: string
  readonly quote: string
  readonly problem: string
  readonly evidence: string
  readonly suggestion: string
  readonly importance: "major" | "minor"
  readonly kind: MagiChangeKind
}
export interface MagiPreservation {
  readonly id: string
  readonly quote: string
  readonly reason: string
}
export interface MagiAssessment {
  readonly summary: string
  readonly issues: ReadonlyArray<MagiIssue>
  readonly preserve: ReadonlyArray<MagiPreservation>
}
export interface MagiChange {
  readonly id: string
  readonly issueIds: ReadonlyArray<string>
  readonly before: string
  readonly after: string
  readonly kind: MagiChangeKind
  readonly reason: string
}
export interface MagiResolution {
  readonly issueId: string
  readonly status: "accepted" | "rejected" | "unresolved"
  readonly reason: string
}
export interface MagiAudit {
  readonly changeType: "unchanged" | "wording" | "revised"
  readonly outcome: "unchanged" | "wording" | "revised" | "unresolved"
  readonly changes: ReadonlyArray<MagiChange>
  readonly resolutions: ReadonlyArray<MagiResolution>
}
export type MagiVerdict = "approve" | "revise" | "withhold"
export type MagiReviewRound = "initial" | "final"
export interface MagiConcern {
  readonly id: string
  readonly problem: string
  readonly basis: string
  readonly impact: string
  readonly requirement: string
}
export interface MagiJudgment {
  readonly versionId: string
  readonly verdict: MagiVerdict
  readonly reason: string
  readonly observations?: ReadonlyArray<{
    readonly point: string
    readonly implication: string
    readonly suggestion?: string
  }>
  readonly concerns: ReadonlyArray<MagiConcern>
}
export interface MagiAnswerVersion {
  readonly id: string
  readonly kind: "original" | "revised"
  readonly text: string
}
export interface MagiConcernResolution {
  readonly concernId: string
  readonly status: "addressed" | "not_adopted" | "unresolved"
  readonly reason: string
}
export interface MagiApprovalResult {
  readonly status: "approved" | "approved-after-revision" | "disputed"
  readonly round: MagiReviewRound
  readonly versionId: string
  readonly counts: Readonly<Record<MagiVerdict, number>>
}
export interface MagiApprovalState {
  readonly versions: ReadonlyArray<MagiAnswerVersion>
  readonly question?: MagiQuestion
  readonly questionSummary?: string
  readonly questionCallId?: string
  readonly revision?: {
    readonly sourceVersionId: string
    readonly versionId: string
    readonly summary?: string
    readonly resolutions?: ReadonlyArray<MagiConcernResolution>
  }
  readonly result?: MagiApprovalResult
}
export interface MagiReview {
  readonly persona: MagiPersona
  readonly text: string
  readonly assessment?: MagiAssessment
  readonly round?: MagiReviewRound
  readonly judgment?: MagiJudgment
  readonly usage?: TokenUsage
}
export interface MagiValidationFailure {
  readonly stage: "review" | "synthesis"
  readonly persona?: MagiPersona
  readonly versionId?: string
  readonly code: string
  readonly message: string
}
export interface MagiExecutionFailure {
  readonly stage: "initial-review" | "revision" | "final-review" | "finalization"
  readonly persona?: MagiPersona
  readonly versionId?: string
  readonly model?: ModelSelection
  readonly code: string
  readonly message: string
  readonly status?: number
  readonly providerCode?: string
}
export interface MagiDecision {
  readonly answer: string
  readonly summary: string
  readonly minorityReports: ReadonlyArray<{ readonly persona: MagiPersona; readonly report: string }>
  readonly question?: MagiQuestion
  readonly audit?: MagiAudit
}
export interface MagiCheckpoint {
  readonly protocol?: "issues-v1" | "approval-v1"
  readonly revisionFormat?: "markdown-v1"
  readonly previousRevisionPrompt?: string
  readonly sourceRunId: RunID
  readonly settings: MagiSettings
  readonly prompts?: Readonly<Record<MagiPersona | "synthesis" | "input", string>> & { readonly questionTool?: string }
  readonly reviews: ReadonlyArray<MagiReview>
  readonly decision?: MagiDecision
  readonly approval?: MagiApprovalState
  readonly response?: { readonly questionId: string; readonly text: string } & MessageTiming
  readonly usage?: TokenUsage
  readonly finalUsage?: TokenUsage
  readonly validationErrors?: ReadonlyArray<MagiValidationFailure>
  readonly rejectedUsage?: ReadonlyArray<{ readonly model: ModelSelection; readonly usage: TokenUsage }>
  readonly executionFailures?: ReadonlyArray<MagiExecutionFailure>
}

export const magiQuestion = (magi: MagiCheckpoint): MagiQuestion | undefined =>
  magi.approval?.question ?? magi.decision?.question
export const magiRequiresRestart = (run: RunRecord): boolean =>
  Boolean(
    run.checkpoint?.magi &&
      (run.checkpoint.magi.protocol !== magiApprovalProtocol || run.pauseReason === "magi_review_upgrade_required"),
  )

export const isMagiSettings = (value: unknown): value is MagiSettings =>
  isRecord(value) &&
  (value.approvalStrictness === undefined ||
    magiApprovalStrictnessLevels.some((level) => level === value.approvalStrictness)) &&
  magiPersonas.every((key) => {
    const member = value[key]
    return (
      isRecord(member) &&
      isModelSelection(member.model) &&
      (member.approvalStrictness === undefined ||
        magiApprovalStrictnessLevels.some((level) => level === member.approvalStrictness)) &&
      (member.variant === undefined || isModelVariant(member.variant)) &&
      (member.instructions === undefined || isValidSystemPrompt(member.instructions))
    )
  })

export interface SystemPromptSnapshot {
  readonly builtIn?: string
  readonly global?: string
  readonly topic?: string
  readonly session?: string
}

export type ConversationTitleSource = "automatic" | "manual"
export type ConversationTitleGenerationStatus = "none" | "pending" | "running" | "completed" | "failed"

export interface ConversationTitleJob {
  readonly conversationId: ConversationID
  readonly promptMessageId: MessageID
  readonly runId: RunID
  readonly model: ModelSelection
  readonly status: Exclude<ConversationTitleGenerationStatus, "none">
  readonly claimedAt?: string
}

export interface ConversationListItem extends ConversationRecord {
  readonly execution?: {
    readonly runId: RunID
    readonly status: "pending" | "running" | "paused"
    readonly pauseReason?: string
    readonly resumeKind?: RunRecord["resumeKind"]
    readonly checkpointRevision: number
    readonly executionGeneration: number
  }
}

export const conversationSearchLimit = 5
export type ConversationMatch = {
  readonly conversationId: ConversationID
  readonly title: string
  readonly updatedAt: string
  readonly excerpt?: string
}

export const isConversationSearchInput = (input: unknown): input is { query: string } =>
  isRecord(input) &&
  Object.keys(input).length === 1 &&
  choiceText(input.query, 120) &&
  !/[\r\n\uD800-\uDFFF]/u.test(input.query) &&
  !input.query.includes("\0")

export const isConversationMatches = (value: unknown): value is readonly ConversationMatch[] =>
  Array.isArray(value) &&
  value.length <= conversationSearchLimit &&
  value.every(
    (item) =>
      isRecord(item) &&
      isEntityId(item.conversationId) &&
      choiceText(item.title, 200) &&
      typeof item.updatedAt === "string" &&
      Number.isFinite(Date.parse(item.updatedAt)) &&
      (item.excerpt === undefined || choiceText(item.excerpt, 320)),
  ) &&
  new Set(value.map((item) => item.conversationId)).size === value.length

export type AttachmentStatus = "ready" | "unsupported" | "deleted"
export interface AttachmentRecord {
  readonly id: AttachmentID
  readonly conversationId?: ConversationID
  readonly name: string
  readonly mediaType: AttachmentMediaType
  readonly size: number
  readonly sha256: string
  readonly status: AttachmentStatus
  readonly width?: number
  readonly height?: number
  readonly pageCount?: number
  readonly createdAt: string
  readonly expiresAt?: string
  readonly expiredAt?: string
}

export interface BranchRecord {
  readonly id: BranchID
  readonly conversationId: ConversationID
  readonly kind?: "conversation" | "research"
  readonly parentBranchId?: BranchID
  readonly parentRunId?: RunID
  readonly parentToolCallId?: string
  readonly description?: string
  readonly forkedFromMessageId?: MessageID
  readonly createdAt: string
}

export interface TokenUsage {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly totalTokens?: number
  readonly cachedInputTokens?: number
  readonly reasoningTokens?: number
}

export interface MessageTiming {
  readonly sentAt?: string
  readonly timeZone?: string
}

export const isUtcTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false
  const time = new Date(value)
  return (
    Number.isFinite(time.getTime()) &&
    time.toISOString() === (value.includes(".") ? value : value.replace("Z", ".000Z"))
  )
}

export const isIanaTimeZone = (value: unknown): value is string => {
  if (typeof value !== "string" || !value.length || value.length > 100 || /^[+-]/.test(value)) return false
  try {
    new Intl.DateTimeFormat("en", { timeZone: value })
    return true
  } catch {
    return false
  }
}

export const isMessageTiming = (value: { readonly sentAt?: unknown; readonly timeZone?: unknown }): boolean =>
  (value.sentAt === undefined || isUtcTimestamp(value.sentAt)) &&
  (value.timeZone === undefined || isIanaTimeZone(value.timeZone))

export interface MessageRecord extends MessageTiming {
  readonly id: MessageID
  readonly branchId: BranchID
  readonly runId?: RunID
  readonly sequence: number
  readonly role: "user" | "assistant" | "tool"
  readonly status: "in-progress" | "complete" | "failed" | "interrupted"
  readonly provider?: ModelSelection["provider"]
  readonly model?: string
  readonly finishReason?: string
  readonly usage?: TokenUsage
  readonly providerMetadata?: JsonValue
  readonly createdAt: string
  readonly completedAt?: string
  readonly hidden?: boolean
}

export interface QuestionOption {
  readonly label: string
  readonly description: string
}

export interface ChatQuestion {
  readonly header?: string
  readonly text: string
  readonly options: readonly (string | QuestionOption)[]
  readonly optionDescriptions?: readonly string[]
  readonly multiple: boolean
  readonly recommended: number
}

export type QuestionAnswers = readonly (readonly string[] | null)[]

export const questionOptions = (question: ChatQuestion): readonly QuestionOption[] =>
  question.options.map((option, index) =>
    typeof option === "string" ? { label: option, description: question.optionDescriptions?.[index] ?? "" } : option,
  )

const choiceText = (value: unknown, limit: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= limit

const choices = (value: unknown, min: number, max: number): value is string[] =>
  Array.isArray(value) &&
  value.length >= min &&
  value.length <= max &&
  value.every((item) => choiceText(item, 120) && !/[\r\n]/.test(item)) &&
  new Set(value.map((item) => item.trim())).size === value.length

export const isSuggestions = (value: unknown): value is readonly string[] =>
  choices(value, 1, 3) && value.every((item) => !item.trim().startsWith("/"))

function validOptions(value: unknown, descriptions: unknown): value is ChatQuestion["options"] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 6) return false
  if (typeof value[0] === "string")
    return (
      choices(value, 2, 6) &&
      (descriptions === undefined ||
        (Array.isArray(descriptions) &&
          descriptions.length === value.length &&
          descriptions.every((item) => choiceText(item, 240))))
    )
  return (
    descriptions === undefined &&
    value.every((option) => isRecord(option) && choiceText(option.description, 240)) &&
    choices(
      value.map((option) => option.label),
      2,
      6,
    )
  )
}

export const isQuestionInput = (value: unknown): value is { questions: readonly ChatQuestion[] } =>
  isRecord(value) &&
  Array.isArray(value.questions) &&
  value.questions.length >= 1 &&
  value.questions.length <= 4 &&
  value.questions.every(
    (question) =>
      isRecord(question) &&
      (question.header === undefined || choiceText(question.header, 30)) &&
      choiceText(question.text, 500) &&
      validOptions(question.options, question.optionDescriptions) &&
      typeof question.multiple === "boolean" &&
      typeof question.recommended === "number" &&
      Number.isInteger(question.recommended) &&
      question.recommended >= 0 &&
      question.recommended <= question.options.length,
  )

export const isQuestionAnswers = (value: unknown): value is QuestionAnswers =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= 4 &&
  value.every(
    (answer) =>
      answer === null ||
      (Array.isArray(answer) &&
        answer.length >= 1 &&
        answer.length <= 7 &&
        answer.every((item) => choiceText(item, 1000)) &&
        new Set(answer).size === answer.length),
  )

export type PartContent =
  | { readonly type: "text"; readonly text: string; readonly suggestions?: readonly string[] }
  | { readonly type: "reasoning"; readonly text: string }
  | {
      readonly type: "attachment"
      readonly attachmentId: AttachmentID
      readonly name: string
      readonly mediaType: string
    }
  | { readonly type: "citation"; readonly url: string; readonly title?: string }
  | {
      readonly type: "tool-call"
      readonly toolCallId: string
      readonly name: string
      readonly input: JsonValue
      readonly providerExecuted?: boolean
    }
  | {
      readonly type: "tool-result"
      readonly toolCallId: string
      readonly name: string
      readonly result: JsonValue
      readonly providerExecuted?: boolean
    }
  | { readonly type: "error"; readonly code: string; readonly message: string }

export interface PartRecord {
  readonly id: PartID
  readonly messageId: MessageID
  readonly sequence: number
  readonly content: PartContent
  readonly createdAt: string
}

export type RunStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled" | "interrupted"

export type RunPausePhase =
  | "before-provider"
  | "provider-in-flight"
  | "provider-unknown"
  | "tools"
  | "before-continuation"
  | "synthesis"

export interface McpConnection {
  readonly id: string
  readonly endpoint: string
  readonly tools: readonly { readonly name: string; readonly automatic: boolean }[]
}

export interface McpApproval {
  readonly server: string
  readonly endpoint: string
  readonly tool: string
  readonly arguments: string
  readonly preview?: string
  readonly started?: boolean
}

export interface RunCheckpoint {
  readonly magi?: MagiCheckpoint
  readonly question?: {
    readonly approval?: McpApproval
    readonly toolCallId: string
    readonly questions: readonly ChatQuestion[]
    readonly answers?: QuestionAnswers
  }
  readonly phase: RunPausePhase
  readonly modelSteps: number
  readonly toolCallCount: number
  readonly synthesisRequested: boolean
  readonly inactivityRetryUsed: boolean
  readonly afterSequence: number
  readonly partialMessageIds: ReadonlyArray<MessageID>
}

export interface RunRecord {
  readonly id: RunID
  readonly branchId: BranchID
  readonly promptMessageId: MessageID
  readonly assistantMessageId?: MessageID
  readonly model: ModelSelection
  readonly variant?: ModelVariant
  readonly attempt: number
  readonly retryOfRunId?: RunID
  readonly status: RunStatus
  readonly pauseRequested: boolean
  readonly pauseReason?: string
  readonly resumeKind?: "continue" | "retry-turn" | "action-required"
  readonly checkpointRevision: number
  readonly executionGeneration: number
  readonly checkpoint?: RunCheckpoint
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly createdAt: string
  readonly startedAt?: string
  readonly completedAt?: string
}

export interface RunDiagnosticsResponse {
  readonly run: Pick<
    RunRecord,
    | "id"
    | "status"
    | "model"
    | "variant"
    | "attempt"
    | "retryOfRunId"
    | "createdAt"
    | "startedAt"
    | "completedAt"
    | "errorCode"
  > & {
    readonly branchKind: BranchRecord["kind"]
    readonly parentRunId?: RunID
  }
  readonly providerRequests: ReadonlyArray<{
    readonly sequence: number
    readonly sentAt: string
    readonly provider: string
    readonly model: string
    readonly protocol: string
    readonly transport: "http-json" | "websocket-json"
    readonly payloadStatus: "complete" | "omitted-too-large" | "unavailable"
    readonly payloadBytes: number
    readonly payload?: string
  }>
  readonly execution?: {
    readonly finishReason?: string
    readonly usage?: TokenUsage
    readonly contextSelection?: {
      readonly inputTokens: number
      readonly maxOutputTokens?: number
      readonly omittedMessages: number
      readonly compactedMessages: number
      readonly compactedSources: number
      readonly usedFallback: boolean
    }
  }
  readonly tools: ReadonlyArray<string>
}

export interface ConversationEventRecord {
  readonly cursor: number
  readonly id: EventID
  readonly conversationId: ConversationID
  readonly type:
    | "conversation-created"
    | "prompt-admitted"
    | "retry-admitted"
    | "run-started"
    | "run-pause-requested"
    | "run-paused"
    | "run-resumed"
    | "run-finished"
    | "revert-staged"
    | "tool-calls-persisted"
    | "tool-result-settled"
    | "research-child-admitted"
    | "conversation-renamed"
    | "conversation-deleted"
  readonly data: JsonValue
  readonly createdAt: string
}

export interface MessageWithParts {
  readonly message: MessageRecord
  readonly parts: ReadonlyArray<PartRecord>
}

export interface ConversationSnapshot {
  /** Present only on paged transcript reads. `before` is an exclusive prompt sequence. */
  readonly history?: { readonly before?: number; readonly previous?: MessageID; readonly reverted: number }
  readonly conversation: ConversationRecord
  readonly topic?: TopicRecord
  readonly branches: ReadonlyArray<BranchRecord>
  readonly messages: ReadonlyArray<MessageWithParts>
  readonly runs: ReadonlyArray<RunRecord>
  readonly revertBoundaries?: ReadonlyArray<RevertBoundary>
}

export const canStartMagiReview = (
  snapshot: Pick<ConversationSnapshot, "runs" | "messages" | "revertBoundaries">,
  sourceRunId: RunID,
): boolean => {
  const source = snapshot.runs.find((run) => run.id === sourceRunId)
  if (!source || source.status !== "completed" || source.checkpoint?.magi) return false
  const answer = snapshot.messages.find(({ message }) => message.id === source.assistantMessageId)
  const boundary = snapshot.revertBoundaries?.find(
    (item) => item.branchId === source.branchId && item.mode === "staged",
  )
  return Boolean(
    answer &&
      answer.message.branchId === source.branchId &&
      answer.message.role === "assistant" &&
      answer.message.status === "complete" &&
      answer.parts.some(({ content }) => content.type === "text" && content.text.trim()) &&
      !answer.message.hidden &&
      (!boundary || answer.message.sequence < boundary.sequence) &&
      !snapshot.runs.some(
        (run) =>
          run.checkpoint?.magi?.sourceRunId === sourceRunId &&
          (run.status === "pending" ||
            run.status === "running" ||
            run.status === "paused" ||
            run.status === "completed"),
      ),
  )
}

export const magiReplacements = (snapshot: ConversationSnapshot) => {
  const messages = new Map(snapshot.messages.map((entry) => [entry.message.id, entry]))
  const runs = new Map(snapshot.runs.map((run) => [run.id, run]))
  const boundaries = new Map(
    snapshot.revertBoundaries?.filter((item) => item.mode === "staged").map((item) => [item.branchId, item.sequence]),
  )
  const visible = (entry: MessageWithParts) =>
    !entry.message.hidden &&
    (boundaries.get(entry.message.branchId) === undefined ||
      entry.message.sequence < boundaries.get(entry.message.branchId)!)
  const replacements = new Map<
    MessageID,
    { readonly original: MessageWithParts; readonly answer: MessageWithParts; readonly run: RunRecord }
  >()
  for (const run of snapshot.runs) {
    const sourceId = run.checkpoint?.magi?.sourceRunId
    if (!sourceId || run.status !== "completed" || !run.assistantMessageId) continue
    const source = runs.get(sourceId)
    const original = source?.assistantMessageId ? messages.get(source.assistantMessageId) : undefined
    const answer = messages.get(run.assistantMessageId)
    if (
      !original ||
      !answer ||
      original.message.branchId !== run.branchId ||
      answer.message.branchId !== run.branchId ||
      !visible(original) ||
      !visible(answer)
    )
      continue
    const previous = replacements.get(original.message.id)
    if (
      !previous ||
      run.attempt > previous.run.attempt ||
      (run.attempt === previous.run.attempt && run.id > previous.run.id)
    )
      replacements.set(original.message.id, { original, answer, run })
  }
  return [...replacements.values()]
}

export const projectMagiMessages = (snapshot: ConversationSnapshot): ReadonlyArray<MessageWithParts> => {
  const replacements = magiReplacements(snapshot)
  if (!replacements.length) return snapshot.messages
  const superseded = new Set(replacements.map(({ original }) => original.message.id))
  const positions = new Map(replacements.map(({ original, answer }) => [answer.message.id, original.message.sequence]))
  return snapshot.messages
    .filter(({ message }) => !superseded.has(message.id))
    .map((entry) => {
      const sequence = positions.get(entry.message.id)
      return sequence === undefined ? entry : { ...entry, message: { ...entry.message, sequence } }
    })
    .sort(
      (left, right) =>
        left.message.sequence - right.message.sequence || left.message.id.localeCompare(right.message.id),
    )
}

export const runAttachmentIds = (snapshot: ConversationSnapshot, run: RunRecord): ReadonlyArray<AttachmentID> => {
  const sequence = snapshot.messages.find(({ message }) => message.id === run.promptMessageId)?.message.sequence
  const boundary = snapshot.revertBoundaries?.find((item) => item.branchId === run.branchId && item.mode === "staged")
  const ids = snapshot.messages
    .filter(
      ({ message }) =>
        message.branchId === run.branchId &&
        message.role === "user" &&
        message.status === "complete" &&
        !message.hidden &&
        sequence !== undefined &&
        message.sequence <= sequence &&
        (!boundary || message.sequence < boundary.sequence),
    )
    .flatMap(({ parts }) =>
      parts.flatMap(({ content }) => (content.type === "attachment" ? [content.attachmentId] : [])),
    )
  return [...new Set(ids.reverse())].slice(0, 16)
}

export interface AdmitResearchChildRequest {
  readonly conversationId: ConversationID
  readonly parentBranchId: BranchID
  readonly parentRunId: RunID
  readonly parentToolCallId: string
  readonly description: string
  readonly prompt: string
  readonly model: ModelSelection
  readonly variant?: ModelVariant
}

export interface AdmitResearchChildResponse {
  readonly outcome: "applied" | "exact-retry"
  readonly branch: BranchRecord
  readonly message: MessageRecord
  readonly parts: ReadonlyArray<PartRecord>
  readonly run: RunRecord
  readonly event: ConversationEventRecord
}

export interface RevertBoundary {
  readonly branchId: BranchID
  readonly messageId: MessageID
  readonly sequence: number
  readonly mode: "staged" | "committed"
}

export interface ConversationStreamState {
  readonly cursor: number
  readonly snapshot: ConversationSnapshot
}

export interface RunProgressPart {
  readonly id: string
  readonly type: "text" | "reasoning"
  readonly text: string
}

export interface RunProgressEvent {
  // A tool checkpoint uses this message ID to replace its transient output.
  readonly turnMessageId?: MessageID
  // Last durable branch message observed before this provider turn.
  readonly afterSequence?: number
  readonly conversationId: ConversationID
  readonly runId: RunID
  readonly sequence: number
  readonly type: "text-delta" | "reasoning-delta" | "attachment-preparation"
  readonly partId: string
  readonly text: string
}

export interface RunProgressSnapshot {
  readonly turnMessageId?: MessageID
  readonly afterSequence?: number
  readonly conversationId: ConversationID
  readonly runId: RunID
  readonly sequence: number
  readonly parts: ReadonlyArray<RunProgressPart>
  readonly preparation?: AttachmentPreparationStage
}

export type AttachmentPreparationStage = "uploading" | "processing" | "ready"

export interface ConversationStreamSnapshot {
  readonly cursor: number
  readonly conversation: ConversationSnapshot
  readonly progress: ReadonlyArray<RunProgressSnapshot>
  readonly pageReads?: PageReadActivitySnapshot
}

export interface PageReadActivity {
  readonly runId: RunID
  readonly toolCallId: string
  readonly url: string
  readonly state: "desktop-requested" | "desktop-reading" | "cloud-reading"
  readonly fallback: boolean
}

export interface PageReadActivitySnapshot {
  readonly conversationId: ConversationID
  readonly revision: number
  readonly activities: ReadonlyArray<PageReadActivity>
}

export interface CreateConversationRequest {
  readonly title?: string
  readonly topicId?: TopicID
}

export function assertCreateConversationRequest(value: unknown): asserts value is CreateConversationRequest {
  if (
    !isRecord(value) ||
    "systemPrompt" in value ||
    (value.title !== undefined && (typeof value.title !== "string" || value.title.trim().length > 200)) ||
    (value.topicId !== undefined && !isEntityId(value.topicId))
  )
    throw new TypeError("Invalid create-conversation request")
}

export interface CreateConversationResponse {
  readonly conversation: ConversationRecord
  readonly branch: BranchRecord
}

export interface RenameConversationRequest {
  readonly title: string
}

export function assertRenameConversationRequest(value: unknown): asserts value is RenameConversationRequest {
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    value.title.trim().length === 0 ||
    value.title.trim().length > 200
  )
    throw new TypeError("Invalid rename-conversation request")
}

export interface UpdateConversationRequest {
  readonly title?: string
  readonly topicId?: TopicID | null
}

export function assertUpdateConversationRequest(value: unknown): asserts value is UpdateConversationRequest {
  if (!isRecord(value) || "systemPrompt" in value || !("title" in value || "topicId" in value))
    throw new TypeError("Invalid update-conversation request")
  if (
    (value.title !== undefined &&
      (typeof value.title !== "string" || value.title.trim().length === 0 || value.title.trim().length > 200)) ||
    (value.topicId !== undefined && value.topicId !== null && !isEntityId(value.topicId))
  )
    throw new TypeError("Invalid update-conversation request")
}

export interface CreateTopicRequest {
  readonly title: string
  readonly systemPrompt?: string
}

export function assertCreateTopicRequest(value: unknown): asserts value is CreateTopicRequest {
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    value.title.trim().length === 0 ||
    value.title.trim().length > 200 ||
    (value.systemPrompt !== undefined && !isValidSystemPrompt(value.systemPrompt))
  )
    throw new TypeError("Invalid create-topic request")
}

export interface UpdateTopicRequest {
  readonly title?: string
  readonly systemPrompt?: string | null
}

export function assertUpdateTopicRequest(value: unknown): asserts value is UpdateTopicRequest {
  if (!isRecord(value) || !("title" in value || "systemPrompt" in value))
    throw new TypeError("Invalid update-topic request")
  if (
    (value.title !== undefined &&
      (typeof value.title !== "string" || value.title.trim().length === 0 || value.title.trim().length > 200)) ||
    (value.systemPrompt !== undefined && value.systemPrompt !== null && !isValidSystemPrompt(value.systemPrompt))
  )
    throw new TypeError("Invalid update-topic request")
}

export interface UpdateChatSettingsRequest {
  readonly memoryEnabled?: boolean
  readonly forgetMemory?: string
  readonly defaultModel?: ModelSelection | null
  readonly globalSystemPrompt?: string | null
  readonly magi?: MagiSettings | null
}

export function assertUpdateChatSettingsRequest(value: unknown): asserts value is UpdateChatSettingsRequest {
  if (
    !isRecord(value) ||
    !(
      "globalSystemPrompt" in value ||
      "magi" in value ||
      "defaultModel" in value ||
      "memoryEnabled" in value ||
      "forgetMemory" in value
    )
  )
    throw new TypeError("Invalid chat-settings request")
  if (
    (value.memoryEnabled !== undefined && typeof value.memoryEnabled !== "boolean") ||
    (value.forgetMemory !== undefined && !isEntityId(value.forgetMemory)) ||
    "memory" in value ||
    (value.globalSystemPrompt !== undefined &&
      value.globalSystemPrompt !== null &&
      !isValidSystemPrompt(value.globalSystemPrompt)) ||
    (value.magi !== undefined && value.magi !== null && !isMagiSettings(value.magi)) ||
    (value.defaultModel !== undefined && value.defaultModel !== null && !isModelSelection(value.defaultModel))
  )
    throw new TypeError("Invalid chat-settings request")
}

export interface AdmitPromptRequest extends MessageTiming {
  readonly conversationId: ConversationID
  readonly branchId: BranchID
  readonly messageId: MessageID
  readonly partId: PartID
  readonly runId: RunID
  readonly idempotencyKey: string
  readonly model: ModelSelection
  readonly variant?: ModelVariant
  readonly text: string
  readonly attachmentIds?: ReadonlyArray<AttachmentID>
}

export function assertAdmitPromptRequest(value: unknown): asserts value is AdmitPromptRequest {
  if (
    !isRecord(value) ||
    !isEntityId(value.conversationId) ||
    !isEntityId(value.branchId) ||
    !isEntityId(value.messageId) ||
    !isEntityId(value.partId) ||
    !isEntityId(value.runId) ||
    typeof value.idempotencyKey !== "string" ||
    value.idempotencyKey.length === 0 ||
    !isModelSelection(value.model) ||
    (value.variant !== undefined && !isModelVariant(value.variant)) ||
    typeof value.text !== "string" ||
    !isMessageTiming(value) ||
    (value.attachmentIds !== undefined &&
      (!Array.isArray(value.attachmentIds) ||
        value.attachmentIds.length > 16 ||
        !value.attachmentIds.every(isEntityId)))
  )
    throw new TypeError("Invalid prompt-admission request")
}

export interface RetryRunRequest {
  readonly magi?: boolean
  readonly conversationId: ConversationID
  readonly branchId: BranchID
  readonly promptMessageId: MessageID
  readonly sourceRunId: RunID
  readonly runId: RunID
  readonly idempotencyKey: string
  readonly model: ModelSelection
  readonly variant?: ModelVariant
}

export function assertRetryRunRequest(value: unknown): asserts value is RetryRunRequest {
  if (
    !isRecord(value) ||
    !isEntityId(value.conversationId) ||
    !isEntityId(value.branchId) ||
    !isEntityId(value.promptMessageId) ||
    !isEntityId(value.sourceRunId) ||
    !isEntityId(value.runId) ||
    typeof value.idempotencyKey !== "string" ||
    value.idempotencyKey.length === 0 ||
    !isModelSelection(value.model) ||
    (value.variant !== undefined && !isModelVariant(value.variant)) ||
    (value.magi !== undefined && typeof value.magi !== "boolean")
  )
    throw new TypeError("Invalid retry request")
}

export interface RetryRunResponse {
  readonly outcome: "applied" | "exact-retry"
  readonly run: RunRecord
  readonly event: ConversationEventRecord
}

export interface RevertRequest {
  readonly conversationId: ConversationID
  readonly branchId: BranchID
  readonly messageId?: MessageID
}

export function assertRevertRequest(value: unknown): asserts value is RevertRequest {
  if (
    !isRecord(value) ||
    !isEntityId(value.conversationId) ||
    !isEntityId(value.branchId) ||
    (value.messageId !== undefined && !isEntityId(value.messageId))
  )
    throw new TypeError("Invalid revert request")
}

export interface RevertResponse {
  readonly boundary?: RevertBoundary
  readonly snapshot: ConversationSnapshot
}

export interface AdmitPromptResponse {
  readonly outcome: "applied" | "exact-retry"
  readonly message: MessageRecord
  readonly parts: ReadonlyArray<PartRecord>
  readonly part?: PartRecord
  readonly run: RunRecord
  readonly event: ConversationEventRecord
}

export interface FinishRunRequest {
  readonly status: "failed" | "cancelled" | "interrupted"
  readonly errorCode?: string
  readonly errorMessage?: string
}

export interface RequestPauseRunRequest {
  readonly runId: RunID
  readonly expectedExecutionGeneration: number
}

export function assertRequestPauseRunRequest(value: unknown): asserts value is RequestPauseRunRequest {
  if (!isRecord(value) || !isEntityId(value.runId) || !isNonnegativeInteger(value.expectedExecutionGeneration))
    throw new TypeError("Invalid pause request")
}

export interface PauseRunRequest {
  readonly expectedExecutionGeneration: number
  readonly expectedCheckpointRevision: number
  readonly pauseReason: string
  readonly resumeKind: "continue" | "retry-turn" | "action-required"
  readonly checkpoint: RunCheckpoint
  readonly partialResponse?: {
    readonly assistantMessageId: MessageID
    readonly parts: ReadonlyArray<{
      readonly id: PartID
      readonly content: Extract<PartContent, { type: "text" | "reasoning" }>
    }>
    readonly provider: ModelSelection["provider"]
    readonly model: string
  }
}

export function assertPauseRunRequest(value: unknown): asserts value is PauseRunRequest {
  if (
    !isRecord(value) ||
    !isNonnegativeInteger(value.expectedExecutionGeneration) ||
    !isNonnegativeInteger(value.expectedCheckpointRevision) ||
    typeof value.pauseReason !== "string" ||
    value.pauseReason.length === 0 ||
    !isResumeKind(value.resumeKind) ||
    !isRunCheckpoint(value.checkpoint) ||
    (value.partialResponse !== undefined && !isPartialResponse(value.partialResponse))
  )
    throw new TypeError("Invalid paused-run checkpoint")
}

export interface SaveRunCheckpointRequest {
  readonly expectedExecutionGeneration: number
  readonly expectedCheckpointRevision: number
  readonly checkpoint: RunCheckpoint
}

export function assertSaveRunCheckpointRequest(value: unknown): asserts value is SaveRunCheckpointRequest {
  if (
    !isRecord(value) ||
    !isNonnegativeInteger(value.expectedExecutionGeneration) ||
    !isNonnegativeInteger(value.expectedCheckpointRevision) ||
    !isRunCheckpoint(value.checkpoint)
  )
    throw new TypeError("Invalid run checkpoint")
}

export interface ResumeRunRequest {
  readonly questionResponse?: { readonly toolCallId: string; readonly answers: QuestionAnswers }
  readonly magiResponse?: { readonly questionId: string; readonly text: string } & MessageTiming
  readonly runId: RunID
  readonly idempotencyKey: string
  readonly expectedCheckpointRevision: number
}

export function assertResumeRunRequest(value: unknown): asserts value is ResumeRunRequest {
  const revision = isRecord(value) ? value.expectedCheckpointRevision : undefined
  if (
    !isRecord(value) ||
    !isEntityId(value.runId) ||
    typeof value.idempotencyKey !== "string" ||
    value.idempotencyKey.length === 0 ||
    !Number.isSafeInteger(revision) ||
    (revision as number) < 0 ||
    (value.questionResponse !== undefined &&
      (value.magiResponse !== undefined ||
        !isRecord(value.questionResponse) ||
        !choiceText(value.questionResponse.toolCallId, 512) ||
        !isQuestionAnswers(value.questionResponse.answers))) ||
    (value.magiResponse !== undefined &&
      (!isRecord(value.magiResponse) ||
        typeof value.magiResponse.questionId !== "string" ||
        typeof value.magiResponse.text !== "string" ||
        value.magiResponse.text.trim().length === 0 ||
        value.magiResponse.text.length > 8000 ||
        !isMessageTiming(value.magiResponse)))
  )
    throw new TypeError("Invalid run resume request")
}

export interface RequestPauseRunResponse {
  readonly run: RunRecord
  readonly event?: ConversationEventRecord
}
export interface PauseRunResponse {
  readonly run: RunRecord
  readonly event: ConversationEventRecord
}
export interface ResumeRunResponse {
  readonly outcome: "applied" | "exact-retry"
  readonly run: RunRecord
  readonly event: ConversationEventRecord
}

export function assertFinishRunRequest(value: unknown): asserts value is FinishRunRequest {
  if (
    !isRecord(value) ||
    (value.status !== "failed" && value.status !== "cancelled" && value.status !== "interrupted") ||
    (value.errorCode !== undefined && (typeof value.errorCode !== "string" || value.errorCode.length === 0)) ||
    (value.errorMessage !== undefined && (typeof value.errorMessage !== "string" || value.errorMessage.length === 0))
  )
    throw new TypeError("Invalid run completion")
}

export interface ClaimRunResponse {
  readonly outcome: "claimed" | "already-running" | "terminal"
  readonly run: RunRecord
}

export interface CompleteRunRequest {
  readonly assistantMessageId: MessageID
  readonly parts: ReadonlyArray<{
    readonly id: PartID
    readonly content: PartContent
  }>
  readonly provider: ModelSelection["provider"]
  readonly model: string
  readonly finishReason: string
  readonly usage?: TokenUsage
  readonly providerMetadata?: JsonValue
}

export interface CompleteRunResponse {
  readonly message: MessageRecord
  readonly parts: ReadonlyArray<PartRecord>
  readonly run: RunRecord
  readonly event: ConversationEventRecord
}

export interface PersistToolCallsRequest {
  readonly assistantMessageId: MessageID
  // Ordered visible content and the same normalized calls listed below.
  readonly parts?: ReadonlyArray<{ readonly id: PartID; readonly content: PartContent }>
  readonly providerMetadata?: JsonValue
  readonly calls: ReadonlyArray<{
    readonly partId: PartID
    readonly toolCallId: string
    readonly name: string
    readonly input: JsonValue
    readonly providerExecuted?: boolean
  }>
}

export interface PersistToolCallsResponse {
  readonly message: MessageRecord
  readonly parts: ReadonlyArray<PartRecord>
  readonly toolCallIds: ReadonlyArray<string>
}

export interface SettleToolCallRequest {
  readonly toolCallId: string
  readonly result: JsonValue
  readonly providerExecuted?: boolean
}

export interface SettleToolCallResponse {
  readonly message: MessageRecord
  readonly part: PartRecord
  readonly result: JsonValue
}

export function assertCompleteRunRequest(value: unknown): asserts value is CompleteRunRequest {
  if (
    !isRecord(value) ||
    !isEntityId(value.assistantMessageId) ||
    !Array.isArray(value.parts) ||
    !value.parts.every((part) => isRecord(part) && isEntityId(part.id) && isPartContent(part.content)) ||
    !isExecutableProviderId(value.provider) ||
    typeof value.model !== "string" ||
    value.model.length === 0 ||
    typeof value.finishReason !== "string" ||
    (value.usage !== undefined && !isTokenUsage(value.usage)) ||
    (value.providerMetadata !== undefined && !isJsonValue(value.providerMetadata))
  )
    throw new TypeError("Invalid run completion payload")
}

export const isPersistToolCallsRequest = (value: unknown): value is PersistToolCallsRequest =>
  isRecord(value) &&
  isEntityId(value.assistantMessageId) &&
  Array.isArray(value.calls) &&
  (value.providerMetadata === undefined || isJsonValue(value.providerMetadata)) &&
  value.calls.every(
    (call) =>
      isRecord(call) &&
      isEntityId(call.partId) &&
      typeof call.toolCallId === "string" &&
      call.toolCallId.length > 0 &&
      typeof call.name === "string" &&
      call.name.length > 0 &&
      isJsonValue(call.input) &&
      (call.providerExecuted === undefined || typeof call.providerExecuted === "boolean"),
  ) &&
  new Set(value.calls.map((call) => call.toolCallId)).size === value.calls.length &&
  (value.parts === undefined ||
    (Array.isArray(value.parts) &&
      value.parts.every(
        (part) =>
          isRecord(part) &&
          isEntityId(part.id) &&
          isPartContent(part.content) &&
          ["text", "reasoning", "tool-call"].includes(part.content.type),
      ) &&
      new Set(value.parts.map((part) => part.id)).size === value.parts.length &&
      JSON.stringify(value.parts.filter((part) => part.content.type === "tool-call")) ===
        JSON.stringify(toolCheckpointParts({ ...value, parts: undefined } as PersistToolCallsRequest))))

export const toolCheckpointParts = (input: PersistToolCallsRequest) =>
  input.parts ??
  input.calls.map((call) => ({
    id: call.partId,
    content: {
      type: "tool-call" as const,
      toolCallId: call.toolCallId,
      name: call.name,
      input: call.input,
      ...(call.providerExecuted === undefined ? {} : { providerExecuted: call.providerExecuted }),
    },
  }))

export const isSettleToolCallRequest = (value: unknown): value is SettleToolCallRequest =>
  isRecord(value) &&
  typeof value.toolCallId === "string" &&
  value.toolCallId.length > 0 &&
  isJsonValue(value.result) &&
  (value.providerExecuted === undefined || typeof value.providerExecuted === "boolean")

export const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (!isRecord(value)) return false
  return Object.values(value).every(isJsonValue)
}

export const isPartContent = (value: unknown): value is PartContent => {
  if (!isRecord(value)) return false
  switch (value.type) {
    case "text":
      return typeof value.text === "string" && (value.suggestions === undefined || isSuggestions(value.suggestions))
    case "reasoning":
      return typeof value.text === "string"
    case "attachment":
      return (
        typeof value.attachmentId === "string" && typeof value.name === "string" && typeof value.mediaType === "string"
      )
    case "citation":
      return typeof value.url === "string" && (value.title === undefined || typeof value.title === "string")
    case "tool-call":
      return (
        typeof value.toolCallId === "string" &&
        typeof value.name === "string" &&
        isJsonValue(value.input) &&
        (value.providerExecuted === undefined || typeof value.providerExecuted === "boolean")
      )
    case "tool-result":
      return (
        typeof value.toolCallId === "string" &&
        typeof value.name === "string" &&
        isJsonValue(value.result) &&
        (value.providerExecuted === undefined || typeof value.providerExecuted === "boolean")
      )
    case "error":
      return typeof value.code === "string" && typeof value.message === "string"
    default:
      return false
  }
}

const isTokenUsage = (value: unknown): value is TokenUsage => {
  if (!isRecord(value)) return false
  return ["inputTokens", "outputTokens", "totalTokens", "cachedInputTokens", "reasoningTokens"].every(
    (key) => value[key] === undefined || (typeof value[key] === "number" && Number.isFinite(value[key])),
  )
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isNonnegativeInteger = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

const isResumeKind = (value: unknown): value is NonNullable<RunRecord["resumeKind"]> =>
  value === "continue" || value === "retry-turn" || value === "action-required"

const isRunCheckpoint = (value: unknown): value is RunCheckpoint => {
  if (!isRecord(value)) return false
  const question = value.question
  if (isRecord(question) && question.approval !== undefined) {
    const a = question.approval
    if (
      !isRecord(a) ||
      !choiceText(a.server, 128) ||
      !choiceText(a.endpoint, 512) ||
      !choiceText(a.tool, 128) ||
      !choiceText(a.arguments, 65536) ||
      (a.preview !== undefined && !choiceText(a.preview, 12000)) ||
      (a.started !== undefined && typeof a.started !== "boolean")
    )
      return false
  }
  if (
    question !== undefined &&
    (value.phase !== "tools" ||
      value.magi !== undefined ||
      !isRecord(question) ||
      !choiceText(question.toolCallId, 512) ||
      !isQuestionInput(question) ||
      ("answers" in question &&
        question.answers !== undefined &&
        (!isQuestionAnswers(question.answers) || question.answers.length !== question.questions.length)))
  )
    return false
  return (
    ["before-provider", "provider-in-flight", "provider-unknown", "tools", "before-continuation", "synthesis"].includes(
      value.phase as string,
    ) &&
    ["modelSteps", "toolCallCount", "afterSequence"].every(
      (key) =>
        typeof value[key] === "number" && Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 100_000,
    ) &&
    typeof value.synthesisRequested === "boolean" &&
    typeof value.inactivityRetryUsed === "boolean" &&
    Array.isArray(value.partialMessageIds) &&
    value.partialMessageIds.length <= 64 &&
    value.partialMessageIds.every(isEntityId)
  )
}

const isPartialResponse = (value: unknown): value is NonNullable<PauseRunRequest["partialResponse"]> => {
  if (
    !isRecord(value) ||
    !isEntityId(value.assistantMessageId) ||
    !isProviderId(value.provider) ||
    typeof value.model !== "string" ||
    !Array.isArray(value.parts) ||
    value.parts.length > 64
  )
    return false
  const ids = value.parts.map((part) => isRecord(part) && part.id)
  return (
    new Set(ids).size === ids.length &&
    value.parts.every(
      (part) =>
        isRecord(part) &&
        isEntityId(part.id) &&
        isPartContent(part.content) &&
        (part.content.type === "text" || part.content.type === "reasoning") &&
        part.content.text.length <= 1_000_000,
    )
  )
}
