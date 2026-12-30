import type { ToolDefinition } from "@magi/llm"
import type { JsonValue, McpApproval } from "./contracts"
import { prompt } from "./prompt"

export interface McpRuntime {
  servers(): string[]
  prepare(name: string, input: unknown, signal: AbortSignal): Promise<{ result: JsonValue } | { approval: McpApproval }>
  execute(approval: McpApproval, signal: AbortSignal): Promise<JsonValue>
}

export const isMcpTool = (name: string) => name === "mcp_call" || name === "mcp_tools"

export function mcpTools(servers: string[]): ToolDefinition.Input[] {
  if (!servers.length) return []
  const fields = { server: { type: "string", enum: servers }, tool: { type: "string", maxLength: 128 } }
  return [
    {
      name: "mcp_tools",
      description: prompt("mcp-tools"),
      inputSchema: {
        type: "object",
        properties: fields,
        required: ["server", "tool"],
        additionalProperties: false,
      },
    },
    {
      name: "mcp_call",
      description: prompt("mcp-call"),
      inputSchema: {
        type: "object",
        properties: { ...fields, arguments: { type: "string", maxLength: 65536 } },
        required: ["server", "tool", "arguments"],
        additionalProperties: false,
      },
    },
  ]
}
