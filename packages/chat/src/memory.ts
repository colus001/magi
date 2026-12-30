import type { ToolDefinition } from "@magi/llm"
import { createEntityId, memoryKinds, type PreferenceMemory, type UpdateChatSettingsRequest } from "./contracts"
import { redactSensitiveText } from "./browser"
import { prompt } from "./prompt"

export const emptyMemory: PreferenceMemory = Object.freeze({ enabled: true, revision: 0, entries: Object.freeze([]) })
const maxPreferences = 20
const maxQuote = 160

export const memoryTool = {
  name: "memory",
  description: prompt("memory"),
  inputSchema: {
    type: "object",
    properties: {
      preferences: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: [...memoryKinds] },
            text: { type: "string", minLength: 2, maxLength: maxQuote },
          },
          required: ["kind", "text"],
          additionalProperties: false,
        },
      },
    },
    required: ["preferences"],
    additionalProperties: false,
  },
} satisfies ToolDefinition.Input

export function memoryContext(memory?: PreferenceMemory) {
  if (!memory?.enabled || !memory.entries.length) return []
  return [`${prompt("memory-context")}\n${JSON.stringify(memory.entries.map(({ kind, text }) => ({ kind, text })))}`]
}

export function editMemory(memory: PreferenceMemory, input: UpdateChatSettingsRequest): PreferenceMemory {
  return {
    enabled: input.memoryEnabled ?? memory.enabled,
    revision: memory.revision + 1,
    entries: memory.entries.filter((entry) => entry.id !== input.forgetMemory),
  }
}

export type MemoryWrite = {
  readonly generation: number
  readonly memory: PreferenceMemory
}

const sensitive =
  /https?:\/\/|@|(?:\d[\s.-]*){7}|[a-z0-9_-]{28,}|password|passcode|api[ _-]?key|bearer|token|secret|비밀번호|패스워드|주민등록|인증번호|비밀키|密码|パスワード/iu

// Accept only verbatim excerpts from the initiating user text. No history,
// attachment, tool result or model-generated summary is a source of preferences.
export function remember(memory: PreferenceMemory, input: unknown, source: string): PreferenceMemory | undefined {
  if (
    !memory.enabled ||
    !input ||
    typeof input !== "object" ||
    !("preferences" in input) ||
    Object.keys(input).length !== 1 ||
    !Array.isArray(input.preferences) ||
    !input.preferences.length ||
    input.preferences.length > 4
  )
    return
  const redacted = redactSensitiveText(source)
  let entries = [...memory.entries]
  for (const item of input.preferences) {
    if (!item || typeof item !== "object" || Object.keys(item).length !== 2) return
    const kind = memoryKinds.find((name) => item.kind === name)
    const text = typeof item.text === "string" ? item.text.trim() : ""
    if (
      !kind ||
      text.length < 2 ||
      text.length > maxQuote ||
      !source.includes(text) ||
      !redacted.includes(text) ||
      /[\p{C}<>]/u.test(text) ||
      sensitive.test(text) ||
      text !== redactSensitiveText(text)
    )
      return
    if (entries.some((entry) => entry.text === text)) continue
    if (kind !== "other") entries = entries.filter((entry) => entry.kind !== kind)
    entries.push({ id: createEntityId(), kind, text })
  }
  if (entries.length > maxPreferences) return
  return { enabled: true, revision: memory.revision + 1, entries }
}
