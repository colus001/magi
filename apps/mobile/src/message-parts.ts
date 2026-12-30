import type { MessageRecord, PartContent } from "@magi/chat/contracts"

interface DisplayPart {
  readonly id: string
  readonly content: PartContent
}

export const messageCopyText = (displayParts: ReadonlyArray<DisplayPart>) =>
  displayParts.flatMap(({ content }) => (content.type === "text" ? [content.text] : [])).join("\n\n")

// Only join adjacent assistant text; a tool, citation, or reasoning part is a boundary.
export const messageDisplayParts = (
  role: MessageRecord["role"],
  parts: ReadonlyArray<DisplayPart>,
): ReadonlyArray<DisplayPart> => {
  if (role !== "assistant") return parts
  const grouped: DisplayPart[] = []
  for (const part of parts) {
    const previous = grouped.at(-1)
    if (previous?.content.type === "text" && part.content.type === "text") {
      grouped[grouped.length - 1] = {
        id: previous.id,
        content: { type: "text", text: previous.content.text + part.content.text },
      }
    } else grouped.push(part)
  }
  return grouped
}
