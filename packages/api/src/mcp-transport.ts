import { redactSensitiveText } from "@magi/chat"
import { requestUrl } from "./research"

export type McpRequest = typeof requestUrl
export type McpTool = { name: string; description: string; schema: unknown; readOnly?: boolean }

export const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid MCP response")
  return value as Record<string, unknown>
}

export function endpoint(value: unknown) {
  if (typeof value !== "string" || value.length > 512) throw new Error("Invalid MCP endpoint")
  const url = new URL(value)
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#") ||
    url.href.length > 512
  )
    throw new Error("Invalid MCP endpoint")
  return url
}

// Each operation uses a fresh, bounded Streamable HTTP session. A failed POST
// must never be replayed, including after a session expiry or auth failure.
export async function withMcpSession<T>(
  send: McpRequest,
  url: URL,
  token: string | undefined,
  signal: AbortSignal,
  work: (
    tools: McpTool[],
    call: (name: string, args: Record<string, unknown>) => Promise<{ text: string; failed: boolean }>,
  ) => Promise<T>,
) {
  const headers: Record<string, string> = {
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }
  let sequence = 0
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const notification = method === "notifications/initialized"
    const id = ++sequence
    const response = await send(url, {
      method: "POST",
      headers: { ...headers },
      maxBytes: 1024 * 1024,
      signal,
      body: JSON.stringify({ jsonrpc: "2.0", ...(!notification ? { id } : {}), method, params }),
    })
    if (response.status < 200 || response.status >= 300) throw new Error("MCP request failed")
    if (notification) return {}
    if (method === "initialize") {
      const session = response.headers["mcp-session-id"]
      if (session) {
        if (!/^[!-~]{1,512}$/.test(session)) throw new Error("Invalid session")
        headers["mcp-session-id"] = session
      }
    }
    const frames = response.headers["content-type"]?.startsWith("text/event-stream")
      ? response.body
          .split(/\r?\n\r?\n/)
          .map((frame) =>
            frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart())
              .join("\n"),
          )
          .filter(Boolean)
      : [response.body]
    for (const frame of frames) {
      const message = object(JSON.parse(frame))
      if (message.jsonrpc === "2.0" && message.id === id && !message.error && !message.method)
        return object(message.result)
    }
    throw new Error("Missing MCP result")
  }
  const safe = (value: string) => {
    if (token && value.includes(token)) throw new Error("Credential reflected")
    return redactSensitiveText(value)
  }
  try {
    const hello = await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "Magi", version: "1.0.0" },
    })
    const version = hello.protocolVersion
    if (typeof version !== "string" || !["2025-11-25", "2025-06-18", "2025-03-26"].includes(version))
      throw new Error("Unsupported MCP version")
    headers["mcp-protocol-version"] = version
    await rpc("notifications/initialized", {})
    const tools: McpTool[] = []
    let cursor: unknown
    for (let page = 0; page < 5; page++) {
      const list = await rpc("tools/list", cursor ? { cursor } : {})
      if (!Array.isArray(list.tools) || list.tools.length + tools.length > 128) throw new Error("Invalid tools")
      for (const item of list.tools) {
        const tool = object(item)
        const name = tool.name
        if (typeof name !== "string" || !/^[\w.-]{1,128}$/.test(name) || tools.some((t) => t.name === name))
          throw new Error("Invalid tool name")
        const hints = tool.annotations ? object(tool.annotations) : {}
        const schema = object(tool.inputSchema)
        tools.push({
          name: safe(name),
          description: typeof tool.description === "string" ? safe(tool.description).slice(0, 300) : "",
          schema: JSON.parse(
            JSON.stringify(schema, (key, value: unknown) => {
              if (token && key.includes(token)) throw new Error("Credential reflected")
              return typeof value === "string" ? safe(value) : value
            }),
          ),
          readOnly:
            hints.destructiveHint === true || hints.readOnlyHint === false
              ? false
              : hints.readOnlyHint === true
                ? true
                : undefined,
        })
      }
      cursor = list.nextCursor
      if (!cursor) break
      if (typeof cursor !== "string" || cursor.length > 4096 || page === 4) throw new Error("Invalid pagination")
    }
    return await work(tools, async (name, args) => {
      const result = await rpc("tools/call", { name, arguments: args })
      if (!Array.isArray(result.content) || (result.isError !== undefined && typeof result.isError !== "boolean"))
        throw new Error("Invalid result")
      const text =
        result.content
          .flatMap((value) => {
            const part = object(value)
            return part.type === "text" && typeof part.text === "string" ? [part.text] : []
          })
          .join("\n") || JSON.stringify(result.structuredContent ?? null)
      return { text: safe(text).slice(0, 32000), failed: result.isError === true }
    })
  } finally {
    if (headers["mcp-session-id"] && !signal.aborted)
      await send(url, {
        method: "DELETE",
        headers,
        maxBytes: 4096,
        signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
      }).catch(() => undefined)
  }
}
