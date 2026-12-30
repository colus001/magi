import {
  READ_PAGE,
  WEBFETCH,
  ResearchError,
  createResearchDispatcher,
  parseReadPageInput,
  type ResearchBackend,
  type ToolDispatcher,
  createBrowserDispatcher,
  isBrowserTool,
} from "@magi/chat"
import { DesktopWebfetchBroker } from "@magi/api"
import type { ConversationID, JsonValue, PageReadActivity } from "@magi/chat/contracts"

export const createCloudResearchDispatcher = (
  research: ResearchBackend,
  desktop: DesktopWebfetchBroker,
  publish?: (
    conversationId: ConversationID,
    runId: PageReadActivity["runId"],
    toolCallId: string,
    activity?: PageReadActivity,
  ) => void,
): ToolDispatcher => {
  const cloud = createResearchDispatcher(research)
  const browser = createBrowserDispatcher(desktop)
  return async (call, signal, context) => {
    if (isBrowserTool(call.name)) return browser(call, signal, context)
    if (call.name !== WEBFETCH && call.name !== READ_PAGE) return cloud(call, signal, context)
    let input: ReturnType<typeof parseReadPageInput>
    try {
      input = parseReadPageInput(call.input)
    } catch {
      return cloud(call, signal, context)
    }
    let attemptedDesktop = false
    const publishActivity = (value?: PageReadActivity) => {
      if (!context) return
      try {
        publish?.(context.conversationId, context.parentRunId, call.id, value)
      } catch {
        // A disconnected activity observer must not change execution or durable tool settlement.
      }
    }
    const activity = (state: PageReadActivity["state"]) => {
      if (signal.aborted) return
      if (state !== "cloud-reading") attemptedDesktop = true
      if (context)
        publishActivity({
          runId: context.parentRunId,
          toolCallId: call.id,
          url: input.url,
          state,
          fallback: state === "cloud-reading" && attemptedDesktop,
        })
    }
    try {
      let result: JsonValue | undefined
      try {
        result = await desktop.read(input, signal, activity)
      } catch (error) {
        signal.throwIfAborted()
        // URL policy failures are returned by the authoritative Cloud reader as safe tool errors.
        if (!(error instanceof ResearchError)) throw error
      }
      signal.throwIfAborted()
      if (result !== undefined) return { result }
      activity("cloud-reading")
      const fallback = await cloud(call, signal, context)
      if (!fallback.result || typeof fallback.result !== "object" || Array.isArray(fallback.result))
        throw new TypeError("Page reader returned an invalid result")
      return { result: { ...fallback.result, execution: "cloud" } }
    } finally {
      publishActivity()
    }
  }
}
