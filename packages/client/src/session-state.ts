import type { ConversationID, ModelSelection, ModelVariant, RunRecord } from "@magi/chat/contracts"

export type SessionKey = ConversationID | "new"
export type SessionChoice = { readonly model: ModelSelection; readonly variant?: ModelVariant }

export const sessionKey = (id: ConversationID | undefined): SessionKey => id ?? "new"

export const choiceFromLatestRun = (runs: ReadonlyArray<RunRecord>): SessionChoice | undefined => {
  const latest = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  return latest ? { model: latest.model, ...(latest.variant ? { variant: latest.variant } : {}) } : undefined
}

export const migrateSessionChoice = (
  choices: Readonly<Record<SessionKey, SessionChoice>>,
  from: SessionKey,
  to: ConversationID,
) => (choices[to] ? choices : { ...choices, [to]: choices[from] })
