import type { ConversationSnapshot, MessageRecord, RunRecord } from "./contracts"
import { prompt } from "./prompt"

export const messageTimeContext = (message: Pick<MessageRecord, "createdAt" | "sentAt" | "timeZone">) =>
  `${prompt("message-time")}\n${JSON.stringify({ receivedAt: message.createdAt, ...(message.sentAt ? { sentAt: message.sentAt } : {}), ...(message.timeZone ? { timeZone: message.timeZone } : {}) })}`

export const userTimeZoneForRun = (snapshot: ConversationSnapshot, run: RunRecord): string | undefined => {
  let current: RunRecord | undefined = run
  for (let remaining = snapshot.branches.length + 1; current && remaining > 0; remaining--) {
    const currentRun: RunRecord = current
    const timeZone =
      currentRun.checkpoint?.magi?.response?.timeZone ??
      snapshot.messages.find(({ message }) => message.id === currentRun.promptMessageId)?.message.timeZone
    if (timeZone) return timeZone
    const branch = snapshot.branches.find((branch) => branch.id === currentRun.branchId)
    current = branch?.parentRunId ? snapshot.runs.find((run) => run.id === branch.parentRunId) : undefined
  }
  return undefined
}

export const currentTimeContext = (timeZone?: string, now = new Date()) =>
  `${prompt("current-time")}\n${JSON.stringify({ currentTime: now.toISOString(), ...(timeZone ? { timeZone } : {}) })}`
