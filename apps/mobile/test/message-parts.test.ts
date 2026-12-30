import { expect, test } from "vitest"
import { createEntityId, type PartContent } from "@magi/chat/contracts"
import { messageCopyText, messageDisplayParts } from "../src/message-parts"

const text = (id: string, value: string) => ({ id, content: { type: "text" as const, text: value } })

test("joins Markdown split across provider text parts without adding newlines or mutating history", () => {
  const parts = [
    text("a", "## 답변\n\n**굵"),
    text("b", "게**와 [링크](https://example.com)\n\n```ts\n"),
    text("c", 'const value = "원문"\n'),
    text("d", "```\n\n| 열 | 값 |\n| --- | --- |\n| A | B |"),
  ]
  const before = structuredClone(parts)
  expect(messageDisplayParts("assistant", parts)).toEqual([text("a", parts.map((part) => part.content.text).join(""))])
  expect(parts).toEqual(before)
})

test.each<PartContent>([
  { type: "reasoning", text: "private reasoning display" },
  { type: "citation", url: "https://example.com" },
  { type: "tool-call", toolCallId: "fetch", name: "webfetch", input: { url: "https://example.com" } },
  { type: "tool-result", toolCallId: "fetch", name: "webfetch", result: { text: "Source" } },
  { type: "attachment", attachmentId: createEntityId(), name: "fixture.txt", mediaType: "text/plain" },
  { type: "error", code: "fixture_failure", message: "Fixture error" },
])("does not move or join text across $type", (content) => {
  const boundary = { id: "boundary", content }
  const parts = [text("a", "First"), text("b", " answer"), boundary, text("c", "Next"), text("d", " answer")]
  const result = messageDisplayParts("assistant", parts)
  expect(result).toEqual([text("a", "First answer"), boundary, text("c", "Next answer")])
  expect(result[1]).toBe(boundary)
  expect(messageCopyText(result)).toBe("First answer\n\nNext answer")
  expect(messageCopyText([boundary])).toBe("")
})

test("copies original Markdown and user text with whitespace intact", () => {
  const source = "  예시\n```ts\n  x++\n```\n"
  expect(messageCopyText(messageDisplayParts("user", [text("a", source)]))).toBe(source)
  expect(messageCopyText(messageDisplayParts("assistant", [text("a", source), text("b", "**끝**")]))).toBe(
    source + "**끝**",
  )
})

test.each(["user", "tool"] as const)("preserves %s content and part identity as plain text", (role) => {
  const parts = [text("a", "**literal user syntax**"), text("b", "\n```unfinished")]
  expect(messageDisplayParts(role, parts)).toBe(parts)
})

test("stream prefixes and snapshot replacement preserve all text, including unfinished fences and emphasis", () => {
  const chunks = [
    "# Streaming\n\n",
    "```typescript\n",
    "const text = '**not emphasis**'",
    "\n```\n\n",
    "**미완성",
    " 강조**",
  ]
  for (let length = 1; length <= chunks.length; length++) {
    const parts = chunks.slice(0, length).map((chunk, index) => text(`part:${index}`, chunk))
    const grouped = messageDisplayParts("assistant", parts)
    expect(grouped).toEqual([text("part:0", chunks.slice(0, length).join(""))])
  }
  const settled = [text("durable", chunks.join(""))]
  expect(messageDisplayParts("assistant", settled)).toEqual(settled)
  expect(messageDisplayParts("assistant", [])).toEqual([])
})
