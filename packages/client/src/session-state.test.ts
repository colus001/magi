import { createEntityId, type BranchID, type ConversationID, type MessageID, type RunID } from "@magi/chat/contracts"
import { describe, expect, test } from "vitest"
import { choiceFromLatestRun, migrateSessionChoice, sessionKey } from "./session-state"

const model = { provider: "openai" as const, model: "gpt-5" }
describe("session state", () => {
  test("keys new and saved sessions independently and migrates new choice", () => {
    const id = createEntityId<ConversationID>()
    const choices = { new: { model, variant: "high" as const } }
    expect(sessionKey(undefined)).toBe("new")
    expect(migrateSessionChoice(choices, "new", id)[id]).toEqual(choices.new)
  })
  test("uses the latest visible run choice", () => {
    const base = {
      id: createEntityId<RunID>(),
      branchId: createEntityId<BranchID>(),
      promptMessageId: createEntityId<MessageID>(),
      attempt: 1,
      status: "completed" as const,
      pauseRequested: false,
      checkpointRevision: 0,
      executionGeneration: 0,
      createdAt: "2026-01-01",
    }
    expect(
      choiceFromLatestRun([
        { ...base, model },
        {
          ...base,
          id: createEntityId(),
          model: { provider: "google", model: "gemini-3" },
          variant: "max",
          createdAt: "2026-01-02",
        },
      ]),
    ).toEqual({ model: { provider: "google", model: "gemini-3" }, variant: "max" })
  })
})
