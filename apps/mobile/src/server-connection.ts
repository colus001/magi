import type { CloudAuthPlatform, CloudSession } from "./cloud-auth"

export type ServerConnection =
  | { readonly mode: "local"; readonly origin: string; readonly name: string }
  | { readonly mode: "cloud"; readonly origin: string; readonly name: string; readonly session: CloudSession }

export class ServerConnectionError extends Error {
  constructor(readonly code: "invalid_server" | "invalid_configuration" | "https_required" | "request_failed") {
    super(
      {
        invalid_server:
          "Enter a complete HTTPS server origin or a loopback HTTP address without a path, query, or fragment.",
        invalid_configuration: "The server did not return a valid Magi server configuration.",
        https_required: "Cloud sign-in requires HTTPS.",
        request_failed: "Could not reach this server. Check its address and that it is running.",
      }[code],
    )
    this.name = "ServerConnectionError"
  }
}

export const normalizeServerOrigin = (value: string) => {
  try {
    const url = new URL(value.trim())
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error()
    return url.origin
  } catch {
    throw new ServerConnectionError("invalid_server")
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const connectServer = async (
  value: string,
  platform: {
    readonly fetch: CloudAuthPlatform["fetch"]
    readonly cloudSession: (origin: string) => CloudSession
  },
  intent: "connect" | "restore" = "connect",
): Promise<ServerConnection | undefined> => {
  const origin = normalizeServerOrigin(value)
  let configuration: unknown
  try {
    const response = await platform.fetch(`${origin}/api/auth/config`, {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error()
    configuration = await response.json()
  } catch {
    throw new ServerConnectionError("request_failed")
  }
  if (
    !record(configuration) ||
    (configuration.mode !== "local" && configuration.mode !== "cloud") ||
    !record(configuration.server) ||
    configuration.server.mode !== configuration.mode ||
    typeof configuration.server.origin !== "string" ||
    typeof configuration.server.name !== "string" ||
    !configuration.server.name.trim()
  )
    throw new ServerConnectionError("invalid_configuration")

  try {
    const advertised = new URL(configuration.server.origin)
    if (!["http:", "https:"].includes(advertised.protocol) || advertised.origin !== configuration.server.origin)
      throw new Error()
  } catch {
    throw new ServerConnectionError("invalid_configuration")
  }
  const name = configuration.server.name
  // API-only Device Hub development advertises its web UI origin. It is metadata,
  // never a new API destination; keep the origin the user explicitly selected.
  if (configuration.mode === "local") return { mode: "local", origin, name }
  if (configuration.server.origin !== origin) throw new ServerConnectionError("invalid_configuration")
  if (new URL(origin).protocol !== "https:") throw new ServerConnectionError("https_required")
  const session = platform.cloudSession(origin)
  const account = intent === "restore" ? await session.restore() : await session.signIn()
  return account ? { mode: "cloud", origin, name, session } : undefined
}
