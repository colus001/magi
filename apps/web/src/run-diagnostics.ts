export type WirePromptKind =
  | "system"
  | "user"
  | "assistant"
  | "reasoning"
  | "tool-call"
  | "tool-result"
  | "media"
  | "reference"
  | "unknown"

export interface WirePromptEntry {
  readonly kind: WirePromptKind
  readonly label: string
  readonly path: string
  readonly text?: string
  readonly data?: unknown
  readonly note?: string
}

export interface WireToolDefinition {
  readonly name: string
  readonly description?: string
  readonly schema?: unknown
  readonly path: string
}

export interface WirePromptView {
  readonly entries: ReadonlyArray<WirePromptEntry>
  readonly tools: ReadonlyArray<WireToolDefinition>
  readonly options: Readonly<Record<string, unknown>>
}

export type WirePromptResult =
  | { readonly status: "complete"; readonly view: WirePromptView }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "unsupported"; readonly message: string }

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

const string = (value: unknown) => (typeof value === "string" ? value : undefined)
const array = (value: unknown) => (Array.isArray(value) ? value : [])
const roleKind = (role: unknown): WirePromptKind =>
  role === "system"
    ? "system"
    : role === "user"
      ? "user"
      : role === "assistant" || role === "model"
        ? "assistant"
        : role === "tool"
          ? "tool-result"
          : "unknown"

const roleLabel = (kind: WirePromptKind) =>
  kind === "tool-call"
    ? "Tool call"
    : kind === "tool-result"
      ? "Tool result"
      : kind.charAt(0).toUpperCase() + kind.slice(1)

const mediaNote = (mimeType: unknown, data: unknown) => {
  const mime = string(mimeType) ?? "unknown media"
  const value = string(data)
  return value ? `${mime} · ${value.length.toLocaleString()} encoded characters` : mime
}

const dataUrlNote = (value: unknown) => {
  const url = string(value)
  if (!url) return "Image reference"
  const match = /^data:([^;,]+)[^,]*,(.*)$/s.exec(url)
  return match ? `${match[1]} · ${match[2].length.toLocaleString()} encoded characters` : "Image URL"
}

const without = (body: Record<string, unknown>, keys: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(body).filter(([key]) => !keys.has(key)))

const contentEntries = (content: unknown, kind: WirePromptKind, path: string, entries: WirePromptEntry[]) => {
  if (typeof content === "string") {
    entries.push({ kind, label: roleLabel(kind), path, text: content })
    return
  }
  array(content).forEach((part, index) => {
    const item = record(part)
    const itemPath = `${path}[${index}]`
    if (!item) {
      entries.push({ kind: "unknown", label: "Unknown content", path: itemPath, data: part })
      return
    }
    const type = string(item.type)
    if (type === "input_text" || type === "output_text" || type === "text") {
      entries.push({ kind, label: roleLabel(kind), path: itemPath, text: string(item.text) ?? "" })
      return
    }
    if (type === "input_image") {
      entries.push({ kind: "media", label: "Image", path: itemPath, note: dataUrlNote(item.image_url) })
      return
    }
    if (type === "image_url") {
      entries.push({
        kind: "media",
        label: "Image",
        path: itemPath,
        note: dataUrlNote(record(item.image_url)?.url),
      })
      return
    }
    if (type === "image") {
      const source = record(item.source)
      entries.push({
        kind: "media",
        label: "Image",
        path: itemPath,
        note: mediaNote(source?.media_type, source?.data),
      })
      return
    }
    entries.push({ kind: "unknown", label: "Unknown content", path: itemPath, data: item })
  })
}

const responseEntries = (body: Record<string, unknown>) => {
  const entries: WirePromptEntry[] = []
  if (typeof body.instructions === "string")
    entries.push({ kind: "system", label: "System", path: "instructions", text: body.instructions })
  array(body.input).forEach((value, index) => {
    const item = record(value)
    const path = `input[${index}]`
    if (!item) return entries.push({ kind: "unknown", label: "Unknown input", path, data: value })
    if (typeof item.role === "string") {
      contentEntries(item.content, roleKind(item.role), `${path}.content`, entries)
      return
    }
    const type = string(item.type)
    if (type === "function_call") {
      entries.push({
        kind: "tool-call",
        label: `Tool call · ${string(item.name) ?? "unknown"}`,
        path,
        text: string(item.arguments),
        data: typeof item.arguments === "string" ? undefined : item.arguments,
      })
      return
    }
    if (type === "function_call_output") {
      if (typeof item.output === "string")
        entries.push({ kind: "tool-result", label: "Tool result", path, text: item.output })
      else contentEntries(item.output, "tool-result", `${path}.output`, entries)
      return
    }
    if (type === "reasoning") {
      const summaries = array(item.summary)
        .map((summary) => string(record(summary)?.text))
        .filter((text): text is string => text !== undefined)
      entries.push({
        kind: "reasoning",
        label: "Reasoning",
        path,
        ...(summaries.length > 0 ? { text: summaries.join("\n") } : {}),
        note: item.encrypted_content ? "Encrypted continuation state is present in exact JSON." : undefined,
      })
      return
    }
    if (type === "item_reference") {
      entries.push({ kind: "reference", label: "Provider item reference", path, text: string(item.id) ?? "" })
      return
    }
    entries.push({ kind: "unknown", label: type ? `Unknown · ${type}` : "Unknown input", path, data: item })
  })
  return entries
}

const chatEntries = (body: Record<string, unknown>) => {
  const entries: WirePromptEntry[] = []
  array(body.messages).forEach((value, index) => {
    const message = record(value)
    const path = `messages[${index}]`
    if (!message) return entries.push({ kind: "unknown", label: "Unknown message", path, data: value })
    const kind = roleKind(message.role)
    contentEntries(message.content, kind, `${path}.content`, entries)
    if (typeof message.reasoning_content === "string")
      entries.push({
        kind: "reasoning",
        label: "Reasoning",
        path: `${path}.reasoning_content`,
        text: message.reasoning_content,
      })
    array(message.tool_calls).forEach((value, toolIndex) => {
      const call = record(value)
      const fn = record(call?.function)
      entries.push({
        kind: "tool-call",
        label: `Tool call · ${string(fn?.name) ?? "unknown"}`,
        path: `${path}.tool_calls[${toolIndex}]`,
        text: string(fn?.arguments),
        data: typeof fn?.arguments === "string" ? undefined : fn?.arguments,
      })
    })
  })
  return entries
}

const anthropicEntries = (body: Record<string, unknown>) => {
  const entries: WirePromptEntry[] = []
  contentEntries(body.system, "system", "system", entries)
  array(body.messages).forEach((value, messageIndex) => {
    const message = record(value)
    const path = `messages[${messageIndex}]`
    if (!message) return entries.push({ kind: "unknown", label: "Unknown message", path, data: value })
    const role = roleKind(message.role)
    if (typeof message.content === "string") return contentEntries(message.content, role, `${path}.content`, entries)
    array(message.content).forEach((value, partIndex) => {
      const part = record(value)
      const partPath = `${path}.content[${partIndex}]`
      if (!part) return entries.push({ kind: "unknown", label: "Unknown content", path: partPath, data: value })
      const type = string(part.type)
      if (type === "text")
        return entries.push({ kind: role, label: roleLabel(role), path: partPath, text: string(part.text) ?? "" })
      if (type === "thinking")
        return entries.push({
          kind: "reasoning",
          label: "Reasoning",
          path: partPath,
          text: string(part.thinking) ?? "",
          note: part.signature ? "A provider signature is present in exact JSON." : undefined,
        })
      if (type === "image") {
        const source = record(part.source)
        return entries.push({
          kind: "media",
          label: "Image",
          path: partPath,
          note: mediaNote(source?.media_type, source?.data),
        })
      }
      if (type === "tool_use" || type === "server_tool_use")
        return entries.push({
          kind: "tool-call",
          label: `${type === "server_tool_use" ? "Hosted tool call" : "Tool call"} · ${string(part.name) ?? "unknown"}`,
          path: partPath,
          data: part.input,
        })
      if (type === "tool_result") {
        if (typeof part.content === "string")
          return entries.push({ kind: "tool-result", label: "Tool result", path: partPath, text: part.content })
        return contentEntries(part.content, "tool-result", `${partPath}.content`, entries)
      }
      if (type === "web_search_tool_result" || type === "web_fetch_tool_result")
        return entries.push({
          kind: "tool-result",
          label: `Hosted tool result · ${type.replaceAll("_", " ")}`,
          path: partPath,
          data: part.content,
        })
      entries.push({
        kind: "unknown",
        label: type ? `Unknown · ${type}` : "Unknown content",
        path: partPath,
        data: part,
      })
    })
  })
  return entries
}

const geminiEntries = (body: Record<string, unknown>) => {
  const entries: WirePromptEntry[] = []
  const systemInstruction = record(body.systemInstruction)
  array(systemInstruction?.parts).forEach((value, index) => {
    const part = record(value)
    entries.push({
      kind: "system",
      label: "System",
      path: `systemInstruction.parts[${index}]`,
      text: string(part?.text) ?? "",
    })
  })
  array(body.contents).forEach((value, contentIndex) => {
    const content = record(value)
    const path = `contents[${contentIndex}]`
    if (!content) return entries.push({ kind: "unknown", label: "Unknown content", path, data: value })
    const role = roleKind(content.role)
    array(content.parts).forEach((value, partIndex) => {
      const part = record(value)
      const partPath = `${path}.parts[${partIndex}]`
      if (!part) return entries.push({ kind: "unknown", label: "Unknown part", path: partPath, data: value })
      if (typeof part.text === "string")
        return entries.push({
          kind: part.thought === true ? "reasoning" : role,
          label: part.thought === true ? "Reasoning" : roleLabel(role),
          path: partPath,
          text: part.text,
          note: part.thoughtSignature ? "A thought signature is present in exact JSON." : undefined,
        })
      const inlineData = record(part.inlineData)
      if (inlineData)
        return entries.push({
          kind: "media",
          label: "Media",
          path: partPath,
          note: mediaNote(inlineData.mimeType, inlineData.data),
        })
      const call = record(part.functionCall)
      if (call)
        return entries.push({
          kind: "tool-call",
          label: `Tool call · ${string(call.name) ?? "unknown"}`,
          path: partPath,
          data: call.args,
        })
      const response = record(part.functionResponse)
      if (response)
        return entries.push({
          kind: "tool-result",
          label: `Tool result · ${string(response.name) ?? "unknown"}`,
          path: partPath,
          data: response.response,
        })
      entries.push({ kind: "unknown", label: "Unknown part", path: partPath, data: part })
    })
  })
  return entries
}

const tools = (body: Record<string, unknown>, protocol: string): WireToolDefinition[] => {
  if (protocol.includes("gemini") || body.contents !== undefined)
    return array(body.tools).flatMap((group, groupIndex) =>
      array(record(group)?.functionDeclarations).map((value, index) => {
        const tool = record(value) ?? {}
        return {
          name: string(tool.name) ?? "unknown",
          ...(typeof tool.description === "string" ? { description: tool.description } : {}),
          ...(tool.parameters === undefined ? {} : { schema: tool.parameters }),
          path: `tools[${groupIndex}].functionDeclarations[${index}]`,
        }
      }),
    )
  return array(body.tools).map((value, index) => {
    const outer = record(value) ?? {}
    const tool = record(outer.function) ?? outer
    return {
      name: string(tool.name) ?? string(outer.type) ?? "unknown",
      ...(typeof tool.description === "string" ? { description: tool.description } : {}),
      ...(tool.parameters !== undefined
        ? { schema: tool.parameters }
        : tool.input_schema !== undefined
          ? { schema: tool.input_schema }
          : {}),
      path: `tools[${index}]${outer.function ? ".function" : ""}`,
    }
  })
}

export const parseWirePrompt = (payload: string, protocol: string): WirePromptResult => {
  let decoded: unknown
  try {
    decoded = JSON.parse(payload)
  } catch {
    return { status: "invalid", message: "The captured provider payload is not valid JSON." }
  }
  const body = record(decoded)
  if (!body) return { status: "invalid", message: "The captured provider payload is not a JSON object." }

  if (Array.isArray(body.input))
    return {
      status: "complete",
      view: {
        entries: responseEntries(body),
        tools: tools(body, protocol),
        options: without(body, new Set(["input", "instructions", "tools"])),
      },
    }
  if (Array.isArray(body.contents) || record(body.systemInstruction))
    return {
      status: "complete",
      view: {
        entries: geminiEntries(body),
        tools: tools(body, protocol),
        options: without(body, new Set(["contents", "systemInstruction", "tools"])),
      },
    }
  if (Array.isArray(body.messages) && (protocol.includes("anthropic") || Array.isArray(body.system)))
    return {
      status: "complete",
      view: {
        entries: anthropicEntries(body),
        tools: tools(body, protocol),
        options: without(body, new Set(["messages", "system", "tools"])),
      },
    }
  if (Array.isArray(body.messages))
    return {
      status: "complete",
      view: {
        entries: chatEntries(body),
        tools: tools(body, protocol),
        options: without(body, new Set(["messages", "tools"])),
      },
    }
  return { status: "unsupported", message: "This provider payload has no recognized prompt structure." }
}

export const formatWireValue = (value: unknown) => {
  const safeValue = (item: unknown, key?: string): unknown => {
    if (typeof item === "string") {
      if (key && /^(encrypted_content|signature|thoughtSignature)$/i.test(key))
        return `[opaque provider state · ${item.length.toLocaleString()} characters]`
      const dataUrl = /^data:([^;,]+)[^,]*,(.*)$/s.exec(item)
      if (dataUrl) return `[embedded ${dataUrl[1]} · ${dataUrl[2].length.toLocaleString()} encoded characters]`
      if (item.length >= 512 && /^[A-Za-z0-9+/\r\n]+={0,2}$/.test(item))
        return `[base64 data · ${item.length.toLocaleString()} encoded characters]`
      return item
    }
    if (Array.isArray(item)) return item.map((entry) => safeValue(entry))
    const object = record(item)
    if (object) return Object.fromEntries(Object.entries(object).map(([name, entry]) => [name, safeValue(entry, name)]))
    return item
  }

  const safe = safeValue(value)
  if (typeof safe === "string") return safe
  try {
    return JSON.stringify(safe, null, 2)
  } catch {
    return String(safe)
  }
}
