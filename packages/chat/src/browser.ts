import { ToolDefinition } from "@magi/llm"
import { browserToolNames, type BrowserCommand, type BrowserToolName, type JsonValue } from "./contracts"
import { prompt } from "./prompt"
import type { ToolDispatcher } from "./runner"

export interface BrowserBackend {
  execute(command: BrowserCommand, signal: AbortSignal): Promise<JsonValue>
  release(scope: string): void
}
export const isBrowserTool = (name: string): name is BrowserToolName =>
  (browserToolNames as readonly string[]).includes(name)

const fields: Record<BrowserToolName, string[]> = {
  browser_open: ["url"],
  browser_snapshot: ["pageId"],
  browser_click: ["pageId", "ref"],
  browser_fill: ["pageId", "ref", "value"],
  browser_scroll: ["pageId", "direction"],
  browser_network_requests: ["pageId"],
  browser_network_request: ["pageId", "requestId"],
  browser_console_messages: ["pageId"],
  browser_close: ["pageId"],
}
export const browserToolDefinitions = browserToolNames.map(
  (name) =>
    new ToolDefinition({
      name,
      description: `${prompt("browser")}\nOperation: ${name}.`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: fields[name],
        properties: Object.fromEntries(
          fields[name].map((key) => [
            key,
            {
              type: "string",
              maxLength: key === "url" || key === "value" ? 4096 : 128,
              ...(key === "direction" ? { enum: ["up", "down"] } : {}),
            },
          ]),
        ),
      },
    }),
)

export const parseBrowserCommand = (name: string, value: unknown, scope: string): BrowserCommand => {
  if (
    !isBrowserTool(name) ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !scope ||
    scope.length > 512
  )
    throw new TypeError("Invalid browser command")
  const input = value as Record<string, unknown>
  if (Object.keys(input).some((key) => !fields[name].includes(key))) throw new TypeError("Unknown browser field")
  for (const key of fields[name]) {
    const item = input[key]
    if (
      typeof item !== "string" ||
      (key !== "value" && !item) ||
      item.length > (key === "url" || key === "value" ? 4096 : 128)
    )
      throw new TypeError("Invalid browser field")
  }
  if (name === "browser_scroll" && !["up", "down"].includes(String(input.direction)))
    throw new TypeError("Invalid scroll direction")
  return { name, input: input as Record<string, string>, scope }
}

export const createBrowserDispatcher =
  (backend: Pick<BrowserBackend, "execute">): ToolDispatcher =>
  async (call, signal, context) => {
    if (!context) throw new TypeError("Browser tools require an execution context")
    const scope = `${context.conversationId}:${context.parentBranchId}`
    return { result: await backend.execute(parseBrowserCommand(call.name, call.input, scope), signal) }
  }

const secretKey =
  /authorization|cookie|password|passwd|secret|token|api[-_]?key|credential|session|csrf|signature|^key$/i
export const redactSensitiveText = (value: string) =>
  value
    .replace(/\bBearer\s+[^\s"<>]+/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED]")
    .replace(
      /((?:token|password|secret|api[-_]?key|session|csrf|signature)[\w-]*["']?\s*[=:]\s*["']?)[^\s&"'<>]+/gi,
      "$1[REDACTED]",
    )

export const redactBrowserValue = (value: unknown, depth = 0): JsonValue => {
  if (depth > 8) return "[Nested value omitted]"
  if (typeof value === "string") {
    try {
      const url = new URL(value)
      if (["http:", "https:"].includes(url.protocol)) {
        url.username = ""
        url.password = ""
        for (const key of new Set(url.searchParams.keys()))
          if (secretKey.test(key) || /^(code|state)$/i.test(key)) url.searchParams.set(key, "[REDACTED]")
        value = url.href
      }
    } catch {}
    if (typeof value !== "string") return null
    return redactSensitiveText(value).slice(0, 12000)
  }
  if (Array.isArray(value)) return value.slice(0, 128).map((item) => redactBrowserValue(item, depth + 1))
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 128)
        .map(([key, item]) => [key, secretKey.test(key) ? "[REDACTED]" : redactBrowserValue(item, depth + 1)]),
    )
  return typeof value === "number" || typeof value === "boolean" || value === null ? value : null
}

export const boundedBrowserResult = (value: unknown): JsonValue => {
  const result = redactBrowserValue(value)
  if (new TextEncoder().encode(JSON.stringify(result)).length > 48000)
    return {
      error: "browser_output_limit",
      message: "Browser result exceeded the output limit; request a narrower detail.",
    }
  return result
}
