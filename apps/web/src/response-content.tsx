import { MessageResponse } from "@/components/ai-elements/message"
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning"
import { useI18n } from "@magi/i18n/react"

export function UserText({ text }: { readonly text: string }) {
  return <p className="user-message-text">{text}</p>
}

export function AssistantText({ text, isStreaming }: { readonly text: string; readonly isStreaming?: boolean }) {
  return (
    <MessageResponse className="assistant-response" isAnimating={isStreaming}>
      {text}
    </MessageResponse>
  )
}

export function AssistantReasoning({
  text,
  isStreaming,
}: {
  readonly text: string | ReadonlyArray<string>
  readonly isStreaming?: boolean
}) {
  const segments = typeof text === "string" ? [text] : text
  const { t } = useI18n()
  return (
    <Reasoning className="assistant-reasoning" defaultOpen={isStreaming} isStreaming={isStreaming}>
      <ReasoningTrigger
        getThinkingMessage={(streaming) =>
          `${t(streaming ? "Thinking" : "Reasoning")}${segments.length > 1 ? ` · ${t("{{count}} steps", { count: segments.length })}` : ""}`
        }
      />
      <ReasoningContent className="assistant-reasoning-content">{segments.join("\n\n")}</ReasoningContent>
    </Reasoning>
  )
}
