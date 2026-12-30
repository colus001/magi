import type {
  ConversationSnapshot,
  ProviderCatalogResponse,
  ProviderCredentialStatus,
  TokenUsage,
} from "@magi/chat/contracts"
import { mainBranchId } from "@magi/client/conversation-state"
import { projectMagiMessages } from "@magi/chat/contracts"

const reportedContextTokens = (usage: TokenUsage | undefined) =>
  usage?.totalTokens ??
  (usage?.inputTokens !== undefined && usage.outputTokens !== undefined
    ? usage.inputTokens + usage.outputTokens
    : undefined)

export const conversationUsage = (
  snapshot: ConversationSnapshot,
  catalog: ProviderCatalogResponse | undefined,
  providers: ReadonlyArray<ProviderCredentialStatus>,
) => {
  const branchId = mainBranchId(snapshot)
  const boundary = snapshot.revertBoundaries?.find((item) => item.branchId === branchId && item.mode === "staged")
  const visible = projectMagiMessages(snapshot).filter(
    ({ message }) =>
      message.branchId === branchId && !message.hidden && (!boundary || message.sequence < boundary.sequence),
  )
  const lastResponse = visible.findLast(
    ({ message }) => message.role === "assistant" && (reportedContextTokens(message.usage) ?? 0) > 0,
  )
  const contextTokens = reportedContextTokens(lastResponse?.message.usage)
  const contextModel = catalog?.providers
    .find(({ id }) => id === lastResponse?.message.provider)
    ?.models.find(({ id }) => id === lastResponse?.message.model)
  const contextLimit = contextModel?.contextWindow
  const contextPercent =
    contextTokens !== undefined && contextLimit ? Math.round((contextTokens / contextLimit) * 100) : undefined
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let reportedMessages = 0
  let inputReports = 0
  let outputReports = 0
  let totalReports = 0
  let cost = 0
  let pricedMessages = 0
  let unpricedMessages = 0
  const magiRunIds = new Set(snapshot.runs.filter((run) => run.checkpoint?.magi).map((run) => run.id))
  const usageEntries = [
    ...snapshot.messages
      .filter(({ message }) => !message.runId || !magiRunIds.has(message.runId))
      .map(({ message }) => message),
    ...snapshot.runs.flatMap((run) => {
      const magi = run.checkpoint?.magi
      return magi
        ? [
            ...(magi.rejectedUsage ?? []).map((entry) => ({ ...entry.model, usage: entry.usage })),
            ...magi.reviews.map((review) => ({ ...magi.settings[review.persona].model, usage: review.usage })),
            { ...run.model, usage: magi.usage },
          ]
        : []
    }),
  ]
  for (const message of usageEntries) {
    if (!message.usage) continue
    const usage = message.usage
    reportedMessages++
    if (usage.inputTokens !== undefined) inputReports++
    if (usage.outputTokens !== undefined) outputReports++
    if (usage.totalTokens !== undefined || usage.inputTokens !== undefined || usage.outputTokens !== undefined)
      totalReports++
    inputTokens += usage.inputTokens ?? 0
    outputTokens += usage.outputTokens ?? 0
    totalTokens += usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
    const pricing = catalog?.providers
      .find(({ id }) => id === message.provider)
      ?.models.find(({ id }) => id === message.model)?.pricing
    const subscription = providers.some(
      ({ provider, authentication }) => provider === message.provider && authentication === "oauth",
    )
    if (
      !pricing ||
      subscription ||
      usage.inputTokens === undefined ||
      usage.outputTokens === undefined ||
      (usage.cachedInputTokens ?? 0) > 0
    ) {
      unpricedMessages++
      continue
    }
    cost += (usage.inputTokens * pricing.input + usage.outputTokens * pricing.output) / 1_000_000
    pricedMessages++
  }
  return {
    contextTokens,
    contextLimit,
    contextPercent,
    contextModel: lastResponse ? `${lastResponse.message.provider} / ${lastResponse.message.model}` : undefined,
    lastInputTokens: lastResponse?.message.usage?.inputTokens,
    lastOutputTokens: lastResponse?.message.usage?.outputTokens,
    inputTokens,
    outputTokens,
    totalTokens,
    reportedMessages,
    inputReports,
    outputReports,
    totalReports,
    cost,
    pricedMessages,
    unpricedMessages,
  }
}
