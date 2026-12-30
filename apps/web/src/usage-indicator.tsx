import { useState } from "react"
import type { ConversationSnapshot, ProviderCatalogResponse, ProviderCredentialStatus } from "@magi/chat/contracts"
import { conversationUsage } from "./conversation-usage"
import { useI18n } from "@magi/i18n/react"

export function ConversationUsage({
  snapshot,
  catalog,
  providers,
}: {
  readonly snapshot: ConversationSnapshot
  readonly catalog: ProviderCatalogResponse | undefined
  readonly providers: ReadonlyArray<ProviderCredentialStatus>
}) {
  const [open, setOpen] = useState(false)
  const { t, locale } = useI18n()
  const usage = conversationUsage(snapshot, catalog, providers)
  const limit = usage.contextLimit
  const percent = usage.contextPercent
  const number = (value: number) => value.toLocaleString(locale)
  return (
    <div
      className="conversation-usage"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setOpen(false)
          event.stopPropagation()
        }
      }}
    >
      <button
        type="button"
        className="usage-trigger"
        aria-label={
          percent === undefined
            ? t("Conversation usage")
            : t("Conversation usage: {{percent}}% context used", { percent })
        }
        aria-expanded={open}
        aria-controls={open ? "conversation-usage-details" : undefined}
        onClick={() => setOpen(true)}
      >
        <svg className="usage-ring" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="none" stroke="var(--border)" strokeWidth="2" />
          <circle
            cx="8"
            cy="8"
            r="7"
            fill="none"
            stroke="var(--sage)"
            strokeWidth="2"
            pathLength="100"
            strokeDasharray={`${Math.max(0, Math.min(100, percent ?? 0))} 100`}
            transform="rotate(-90 8 8)"
          />
        </svg>
      </button>
      {open && (
        <div
          className="usage-details"
          id="conversation-usage-details"
          role="region"
          aria-label={t("Conversation usage details")}
        >
          <strong>{t("Conversation usage")}</strong>
          <dl>
            <div>
              <dt>{t("Context used")}</dt>
              <dd>{percent === undefined ? t("Unknown") : `${number(percent)}%`}</dd>
            </div>
            <div>
              <dt>{t("Last request tokens")}</dt>
              <dd>{usage.contextTokens === undefined ? t("Not reported") : number(usage.contextTokens)}</dd>
            </div>
            <div>
              <dt>{t("Response model")}</dt>
              <dd>{usage.contextModel ?? t("Not reported")}</dd>
            </div>
            <div>
              <dt>{t("Model limit")}</dt>
              <dd>{limit ? number(limit) : t("Unknown")}</dd>
            </div>
            <div>
              <dt>{t("Last input / output")}</dt>
              <dd>
                {usage.lastInputTokens === undefined ? t("Not reported") : number(usage.lastInputTokens)} /{" "}
                {usage.lastOutputTokens === undefined ? t("Not reported") : number(usage.lastOutputTokens)}
              </dd>
            </div>
            <div>
              <dt>{t("Cumulative tokens")}</dt>
              <dd>{usage.totalReports ? number(usage.totalTokens) : t("Not reported")}</dd>
            </div>
            <div>
              <dt>{t("Cumulative input / output")}</dt>
              <dd>
                {usage.inputReports ? number(usage.inputTokens) : t("Not reported")} /{" "}
                {usage.outputReports ? number(usage.outputTokens) : t("Not reported")}
              </dd>
            </div>
            <div>
              <dt>{t("Estimated cost")}</dt>
              <dd>
                {usage.pricedMessages
                  ? `≈$${usage.cost.toFixed(4)}${usage.unpricedMessages ? " (partial)" : ""}`
                  : t("Unavailable")}
              </dd>
            </div>
          </dl>
          <p>
            {t(
              "Context usage is the provider-reported input and output for the latest visible response with usage, divided by that response model's context limit. Cached input and reasoning are already included. Selecting a different model does not change this measurement. Missing usage or model limits remain unknown.",
            )}
          </p>
          <p>
            {t(
              "Cumulative tokens include saved attempts and research, even after Undo. Missing usage is not counted. Cost uses current API prices where known; subscription and cached-token pricing are excluded.",
            )}
          </p>
        </div>
      )}
    </div>
  )
}
