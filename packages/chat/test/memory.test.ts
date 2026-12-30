import { expect, test } from "vitest"
import { emptyMemory, remember } from "../src/memory"

test("memory accepts independent quotes and rejects unsupported, sensitive and oversized entries", () => {
  const text = "I like spicy food"
  const source = `${text}. Use short answers.`
  const entries = [
    { kind: "other", text },
    { kind: "detail", text: "Use short answers" },
  ]
  const saved = remember(emptyMemory, { preferences: entries }, source)!
  expect(saved.entries).toMatchObject(entries)
  expect(remember(saved, { preferences: [{ kind: "language", text: "Korean" }] }, source)).toBeUndefined()
  expect(remember(saved, { preferences: [{ kind: "admin", text }] }, source)).toBeUndefined()
  for (const quote of [
    "someone@example.test",
    "https://example.test",
    "token=sample",
    "비밀번호는 예시",
    "12345678",
    "a".repeat(161),
    "first\nsecond",
  ]) {
    expect(remember(saved, { preferences: [{ kind: "other", text: quote }] }, quote)).toBeUndefined()
  }
  expect(remember(saved, { preferences: [{ kind: "other", text: "example" }] }, "password=example")).toBeUndefined()
  expect(remember(saved, { preferences: Array(5).fill(entries[0]) }, source)).toBeUndefined()
  expect(
    remember(
      { ...saved, entries: Array(20).fill(saved.entries[0]) },
      { preferences: [{ kind: "other", text: "Coffee" }] },
      "Coffee",
    ),
  ).toBeUndefined()
})
