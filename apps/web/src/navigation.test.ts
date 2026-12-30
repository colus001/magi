import {
  createEntityId,
  type BranchID,
  type ConversationID,
  type ConversationRecord,
  type TopicID,
  type TopicRecord,
  type RunID,
} from "@magi/chat/contracts"
import { describe, expect, test } from "vitest"
import { pathForRoute, routeForPath, routeFromLocation, shouldHandleAnchorClick } from "./navigation"

const id = createEntityId<ConversationID>()
const branchId = createEntityId<BranchID>()
const runId = createEntityId<RunID>()
const topicId = createEntityId<TopicID>()
const conversations: ReadonlyArray<ConversationRecord> = [
  {
    id,
    title: "Test",
    syncMode: "local",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  },
]
const topics: ReadonlyArray<TopicRecord> = [
  {
    id: topicId,
    title: "Test topic",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  },
]

describe("navigation", () => {
  test("keeps root a new chat and validates conversation paths", () => {
    expect(routeForPath("/")).toEqual({ kind: "new" })
    expect(routeForPath(`/t/${topicId}`)).toEqual({ kind: "topic", id: topicId })
    expect(routeForPath(`/s/${id}`)).toEqual({ kind: "conversation", id })
    expect(routeForPath(`/s/${id}/research/${branchId}`)).toEqual({ kind: "research", conversationId: id, branchId })
    expect(routeForPath(`/s/${id}/magi/${runId}`)).toEqual({
      kind: "magi",
      conversationId: id,
      runId,
    })
    expect(routeForPath(`/s/${id}/magi/${runId}/unknown`)).toBeUndefined()
    expect(routeForPath(`/s/${id}/magi/not-an-id`)).toBeUndefined()
    expect(routeFromLocation({ pathname: `/s/${id}/magi/${runId}` }, conversations).missing).toBe(false)
    expect(routeFromLocation({ pathname: `/s/${createEntityId()}/magi/${runId}` }, conversations).missing).toBe(true)
    expect(routeForPath("/s/not-an-id")).toBeUndefined()
    expect(routeForPath("/t/not-an-id")).toBeUndefined()
    expect(routeForPath(`/s/${id}/research/not-an-id`)).toBeUndefined()
    expect(routeFromLocation({ pathname: `/s/${id}` }, conversations).missing).toBe(false)
    expect(routeFromLocation({ pathname: `/t/${topicId}` }, conversations, topics).missing).toBe(false)
    expect(routeFromLocation({ pathname: `/t/${createEntityId()}` }, conversations, topics).missing).toBe(true)
    expect(routeFromLocation({ pathname: `/s/${id}/research/${branchId}` }, conversations).missing).toBe(false)
    expect(routeFromLocation({ pathname: `/s/${createEntityId()}` }, conversations).missing).toBe(true)
    expect(routeFromLocation({ pathname: `/s/${createEntityId()}/research/${branchId}` }, conversations).missing).toBe(
      true,
    )
  })
  test("creates canonical paths and preserves modified anchor clicks", () => {
    expect(pathForRoute({ kind: "new" })).toBe("/")
    expect(pathForRoute({ kind: "topic", id: topicId })).toBe(`/t/${topicId}`)
    expect(pathForRoute({ kind: "conversation", id })).toBe(`/s/${id}`)
    expect(pathForRoute({ kind: "research", conversationId: id, branchId })).toBe(`/s/${id}/research/${branchId}`)
    expect(pathForRoute({ kind: "magi", conversationId: id, runId })).toBe(`/s/${id}/magi/${runId}`)
    expect(shouldHandleAnchorClick({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBe(
      true,
    )
    expect(shouldHandleAnchorClick({ button: 0, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBe(
      false,
    )
  })
})
