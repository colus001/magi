import type { ServerIdentity } from "@magi/chat/contracts"

const SERVERS_KEY = "magi.servers.v1"
const SELECTED_SERVER_KEY = "magi.selected-server.v1"

export const normalizeServerOrigin = (value: string) => {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new TypeError("Enter a complete HTTP(S) server address")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new TypeError("Server address must use HTTP or HTTPS")
  if (url.username || url.password) throw new TypeError("Server address cannot contain credentials")
  if (url.pathname !== "/" || url.search || url.hash)
    throw new TypeError("Server address must contain only an origin, without a path, query, or fragment")
  return url.origin
}

export const loadServerSelection = (homeOrigin: string) => {
  const home = normalizeServerOrigin(homeOrigin)
  let servers: ReadonlyArray<ServerIdentity> = []
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SERVERS_KEY) ?? "[]")
    if (Array.isArray(parsed)) servers = parsed.filter(isServerIdentity)
  } catch {
    // Invalid or unavailable browser storage falls back to this application's server.
  }
  if (!servers.some(({ origin }) => origin === home))
    servers = [{ name: "This Magi", origin: home, mode: "local" }, ...servers]
  let selectedOrigin = home
  try {
    const selected = localStorage.getItem(SELECTED_SERVER_KEY)
    if (selected && servers.some(({ origin }) => origin === selected)) selectedOrigin = selected
  } catch {
    // Keep the application server selected when browser storage is unavailable.
  }
  return { servers, selectedOrigin }
}

export const persistServerSelection = (servers: ReadonlyArray<ServerIdentity>, selectedOrigin: string) => {
  try {
    localStorage.setItem(SERVERS_KEY, JSON.stringify(servers))
    localStorage.setItem(SELECTED_SERVER_KEY, selectedOrigin)
  } catch {
    // Selection still works for the current page when storage is unavailable.
  }
}

export const upsertServer = (servers: ReadonlyArray<ServerIdentity>, server: ServerIdentity) => [
  ...servers.filter(({ origin }) => origin !== server.origin),
  server,
]

const isServerIdentity = (value: unknown): value is ServerIdentity =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  Boolean(value.name.trim()) &&
  "origin" in value &&
  typeof value.origin === "string" &&
  normalizeStoredOrigin(value.origin) === value.origin &&
  "mode" in value &&
  (value.mode === "local" || value.mode === "cloud")

const normalizeStoredOrigin = (value: string) => {
  try {
    return normalizeServerOrigin(value)
  } catch {
    return undefined
  }
}
