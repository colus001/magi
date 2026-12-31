import type { Locale } from "@magi/i18n"

export const topics = [
  "start",
  "providers",
  "chat",
  "magi",
  "research",
  "memory",
  "mcp",
  "devices",
  "self-hosting",
  "agent-setup",
  "privacy",
  "troubleshooting",
] as const
export type Topic = (typeof topics)[number]

export function guidePath(locale: Locale, topic: Topic = "start") {
  return `docs/${locale === "en" ? "" : `${locale}/`}${topic === "start" ? "" : `${topic}/`}`
}

export function siteRoot(locale: Locale, topic: Topic) {
  return "../".repeat(guidePath(locale, topic).split("/").length - 1)
}
