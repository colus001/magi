import { Laptop } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type {
  ConversationSnapshot,
  PageReadActivity,
  PageReadActivitySnapshot,
  ResearchStatus,
} from "@magi/chat/contracts"
import { createI18n, translator, type Translate } from "@magi/i18n"
import { useI18n } from "@magi/i18n/react"

export const visiblePageReads = (
  snapshot: ConversationSnapshot | undefined,
  pageReads: PageReadActivitySnapshot | undefined,
) => {
  if (!snapshot || snapshot.conversation.id !== pageReads?.conversationId) return []
  return pageReads.activities.filter(
    (activity) =>
      snapshot.runs.some((run) => run.id === activity.runId && run.status === "running") &&
      !snapshot.messages.some(
        ({ message, parts }) =>
          message.runId === activity.runId &&
          parts.some(({ content }) => content.type === "tool-result" && content.toolCallId === activity.toolCallId),
      ),
  )
}

export const mergePageReads = (current: PageReadActivitySnapshot | undefined, next: PageReadActivitySnapshot) =>
  current?.conversationId === next.conversationId && current.revision >= next.revision ? current : next

const english = translator(createI18n("en"))
export const pageReadingLabel = (activity: PageReadActivity, t: Translate = english) => {
  let hostname = "page"
  try {
    hostname = new URL(activity.url).hostname
  } catch {}
  if (activity.state === "desktop-requested") return t("Requesting {{hostname}} on Desktop", { hostname })
  if (activity.state === "desktop-reading") return t("Reading {{hostname}} on Desktop", { hostname })
  return t(
    activity.fallback ? "Reading {{hostname}} in Cloud after Desktop fallback" : "Reading {{hostname}} in Cloud",
    { hostname },
  )
}

export function PageReaderIndicator({
  cloud,
  research,
  reconnecting,
  signInRequired,
}: {
  readonly cloud: boolean
  readonly research?: ResearchStatus
  readonly reconnecting: boolean
  readonly signInRequired: boolean
}) {
  const { t } = useI18n()
  if (!cloud || !research?.pageReader?.desktopConnected || reconnecting || signInRequired) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="page-reader-state"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-label={t("Desktop connected")}
          tabIndex={0}
        >
          <Laptop aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={8}>
        {t("Desktop connected")}
      </TooltipContent>
    </Tooltip>
  )
}
