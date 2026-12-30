import { randomBytes } from "node:crypto"
import type { JsonValue, McpApproval, McpConnection, McpRuntime, WorkCapacity } from "@magi/chat"
import { endpoint, object, withMcpSession, type McpRequest, type McpTool } from "./mcp-transport"
import { OpenFolioOAuth, openFolioEndpoint, type Grant } from "./openfolio"
import { requestUrl } from "./research"

type Connection = McpConnection & { token?: string; grant?: Grant; trustReads: boolean }
type Options = {
  owner: string
  oauth: OpenFolioOAuth
  stored?: string
  save: (value: string) => Promise<void> | void
  send?: McpRequest
  capacity?: WorkCapacity
}
const readName = /^(?:get|list|read|find|search|query|inspect|fetch|verify|describe|lookup)(?:[_.-]|$)/i
const automatic = (connection: Connection, tool: McpTool) => {
  if (tool.readOnly === false) return false
  if (connection.grant) return tool.name === "start_work" || readName.test(tool.name)
  return connection.trustReads && tool.readOnly === true && readName.test(tool.name)
}

const authorizedRead = (connection: Connection, tool: McpTool) =>
  automatic(connection, tool) && connection.tools.some((t) => t.name === tool.name && t.automatic)

const parseArgs = (value: unknown) => {
  if (typeof value !== "string" || value.length > 65536) throw new Error("Invalid arguments")
  const args = object(JSON.parse(value))
  const encoded = JSON.stringify(args)
  if (encoded.length > 65536 || /[\u202a-\u202e\u2066-\u2069]/u.test(encoded)) throw new Error("Invalid arguments")
  return args
}

export class McpService implements McpRuntime {
  #connections: Connection[]
  #queue: Promise<void> = Promise.resolve()
  constructor(private readonly options: Options) {
    this.#connections = options.stored ? JSON.parse(options.stored) : []
  }

  servers() {
    return this.#connections.map((item) => item.id)
  }
  list(): McpConnection[] {
    return this.#connections.map(({ id, endpoint, tools }) => ({ id, endpoint, tools }))
  }

  // Serialize rotation, disconnect and use for this owner. Never retry an
  // ambiguous token exchange, nor write a stale connection back after removal.
  #exclusive<T>(work: () => Promise<T>) {
    const pending = this.#queue.then(work)
    this.#queue = pending.then(
      () => {},
      () => {},
    )
    return pending
  }
  async #save(next: Connection[]) {
    await this.options.save(JSON.stringify(next))
    this.#connections = next
  }
  async #session<T>(connection: Connection, signal: AbortSignal, work: Parameters<typeof withMcpSession<T>>[4]) {
    const { oauth, send = requestUrl, capacity } = this.options
    const release = await capacity?.acquire(signal)
    try {
      signal.throwIfAborted()
      const grant = connection.grant
      if (grant && connection.endpoint !== openFolioEndpoint) throw new Error("Invalid OAuth endpoint")
      if (grant && grant.expires <= Date.now() + 30000 && this.#connections.includes(connection)) {
        if (!grant.refresh || connection.endpoint !== openFolioEndpoint) throw new Error("Reconnect")
        const replace = (next: Connection) => this.#save(this.#connections.map((c) => (c.id === next.id ? next : c)))
        await replace({ ...connection, grant: { ...grant, refresh: undefined } })
        const renewed = await oauth.refresh(grant.clientId, grant.refresh)
        connection = { ...connection, ...renewed }
        await replace(connection)
      }
      return await withMcpSession(
        send,
        endpoint(connection.endpoint),
        connection.token,
        AbortSignal.any([signal, AbortSignal.timeout(45000)]),
        work,
      )
    } finally {
      release?.()
    }
  }

  async #connect(url: string, trustReads: boolean, signal: AbortSignal, token?: string, grant?: Grant) {
    if (this.#connections.length >= 5 || this.#connections.some((c) => c.endpoint === url))
      throw new Error("Duplicate server or limit reached")
    if (token && decodeURIComponent(url).includes(token)) throw new Error("Embedded credential")
    const id = `${grant ? "openfolio" : `remote_${new URL(url).hostname.slice(0, 80)}`}_${randomBytes(8).toString("hex")}`
    const connection: Connection = { id, endpoint: url, trustReads, token, grant, tools: [] }
    const tools = await this.#session(connection, signal, async (tools) =>
      tools.map((t) => ({ name: t.name, automatic: automatic(connection, t) })),
    )
    if (!tools.length) throw new Error("No tools available")
    await this.#save([...this.#connections, { ...connection, tools }])
    return this.list()
  }

  manage(input: unknown, signal: AbortSignal) {
    return this.#exclusive(async () => {
      const data = object(input)
      const { oauth, owner } = this.options
      switch (data.action) {
        case "authorize":
          return oauth.start(owner)
        case "finish": {
          if (typeof data.state !== "string" || typeof data.pin !== "string") throw new Error("Invalid receipt")
          const { token, grant } = await oauth.finish(owner, data.state, data.pin)
          return this.#connect(openFolioEndpoint, true, signal, token, grant)
        }
        case "connect": {
          const url = endpoint(data.endpoint)
          if (
            url.origin === new URL(openFolioEndpoint).origin ||
            (data.token !== undefined && (typeof data.token !== "string" || !/^[!-~]{1,8192}$/.test(data.token)))
          )
            throw new Error("Invalid connection")
          return this.#connect(url.href, data.trustReads === true, signal, data.token)
        }
        case "disconnect": {
          const current = this.#connections.find((c) => c.id === data.id)
          if (current) {
            await this.#save(this.#connections.filter((c) => c !== current))
            if (current.grant && current.token) {
              oauth.cancel(owner)
              await oauth.revoke(current.grant.clientId, current.grant.refresh ?? current.token)
            }
          }
          return this.list()
        }
        default:
          throw new Error("Unknown action")
      }
    })
  }

  prepare(name: string, input: unknown, signal: AbortSignal): ReturnType<McpRuntime["prepare"]> {
    return this.#exclusive(async () => {
      const data = object(input)
      const connection = this.#connections.find((c) => c.id === data.server)
      if (!connection || typeof data.tool !== "string") throw new Error("Server unavailable")
      return this.#session(connection, signal, async (tools, call): ReturnType<McpRuntime["prepare"]> => {
        const tool = tools.find((t) => t.name === data.tool)
        if (name === "mcp_tools") {
          const catalog = tool
            ? JSON.stringify({ ...tool, automatic: authorizedRead(connection, tool) })
            : JSON.stringify(tools.map(({ name, description }) => ({ name, description })))
          return { result: catalog.length <= 65536 ? { catalog } : { error: "mcp_schema_too_large" } }
        }
        if (name !== "mcp_call" || !tool) throw new Error("Tool unavailable")
        const args = parseArgs(data.arguments)
        const publish = connection.grant && tool.name === "publish_report"
        if (authorizedRead(connection, tool) || (publish && args.preview === true))
          return { result: await call(tool.name, args) }
        let preview: string | undefined
        if (publish) {
          const check = await call(tool.name, { ...args, preview: true })
          if (check.failed || !check.text.trim() || check.text === "null")
            return { result: { error: "mcp_preview_failed", text: check.text } }
          preview = check.text.slice(0, 12000)
          args.preview = false
        }
        const encoded = JSON.stringify(args)
        if (encoded.length > 65536) throw new Error("Arguments too large")
        return {
          approval: {
            server: connection.id,
            endpoint: connection.endpoint,
            tool: tool.name,
            arguments: encoded,
            ...(preview ? { preview } : {}),
          },
        }
      })
    }).catch(() => ({ result: { error: "mcp_unavailable" } }))
  }

  execute(approval: McpApproval, signal: AbortSignal): Promise<JsonValue> {
    return this.#exclusive(async () => {
      const connection = this.#connections.find((c) => c.id === approval.server && c.endpoint === approval.endpoint)
      if (!connection || (connection.grant && approval.tool === "publish_report" && !approval.preview))
        return { error: "mcp_connection_changed" }
      return this.#session(connection, signal, async (tools, call) => {
        if (!tools.some((t) => t.name === approval.tool)) throw new Error("Tool removed")
        return call(approval.tool, parseArgs(approval.arguments))
      })
    }).catch(() => ({ error: "mcp_outcome_unknown" }))
  }
}
