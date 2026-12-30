import { chmodSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join, posix, resolve, win32 } from "node:path"
import { SqliteConversationStore } from "@magi/storage"

export interface LocalDataOptions {
  readonly environment?: Readonly<Record<string, string | undefined>>
  readonly homeDirectory?: string
  readonly platform?: NodeJS.Platform
}

export const isLoopbackHostname = (hostname: string) =>
  ["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname.toLowerCase())

export const localServerOrigin = (hostname: string, port: number) => {
  const urlHostname = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname
  return `http://${urlHostname}:${port}`
}

export const parseLocalOrigin = (value: string, name = "MAGI_LOCAL_ORIGIN") => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} must contain only HTTP(S) origins`)
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(`${name} must contain only HTTP(S) origins`)
  return url.origin
}

export const parseLocalAllowedOrigins = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => parseLocalOrigin(item, "MAGI_LOCAL_ALLOWED_ORIGINS"))

export const parseLocalAllowedHosts = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      let url: URL
      try {
        url = new URL(`http://${item}`)
      } catch {
        throw new Error("MAGI_LOCAL_ALLOWED_HOSTS must contain only hostnames or bracketed IPv6 addresses")
      }
      if (item.toLowerCase() !== url.hostname || item.includes("*") || ["0.0.0.0", "[::]"].includes(url.hostname))
        throw new Error("MAGI_LOCAL_ALLOWED_HOSTS must contain only hostnames or bracketed IPv6 addresses")
      return url.hostname
    })

export const resolveMagiDataDirectory = (options: LocalDataOptions = {}) => {
  const environment = options.environment ?? process.env
  const platform = options.platform ?? process.platform
  const homeDirectory = options.homeDirectory ?? homedir()
  const override = environment.MAGI_DATA_DIR?.trim()
  if (override) return resolve(override)

  const paths = platform === "win32" ? win32 : posix
  const localAppData = environment.LOCALAPPDATA?.trim()
  if (platform === "win32" && localAppData) return paths.join(localAppData, "Magi")

  const xdgDataHome = environment.XDG_DATA_HOME?.trim()
  if (platform !== "win32" && xdgDataHome && paths.isAbsolute(xdgDataHome)) return paths.join(xdgDataHome, "magi")
  return paths.join(homeDirectory, ".local", "share", "magi")
}

export const openLocalConversationStore = (options: LocalDataOptions = {}) => {
  const directory = resolveMagiDataDirectory(options)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const databasePath = join(directory, "magi.db")
  const maxVideoBytes = (options.environment ?? process.env).MAGI_MAX_VIDEO_BYTES
  const mediaRetentionSeconds = (options.environment ?? process.env).MAGI_MEDIA_RETENTION_SECONDS
  return {
    databasePath,
    store: new SqliteConversationStore(databasePath, {
      maxVideoBytes: maxVideoBytes === undefined ? undefined : Number(maxVideoBytes),
      mediaRetentionSeconds: mediaRetentionSeconds === undefined ? undefined : Number(mediaRetentionSeconds),
    }),
  }
}

export const resolveMagiAuthPath = (options: LocalDataOptions = {}) =>
  join(resolveMagiDataDirectory(options), "auth.json")

export const resolveMagiResearchAuthPath = (options: LocalDataOptions = {}) =>
  join(resolveMagiDataDirectory(options), "research-auth.json")

export const resolveMagiCloudAuthPath = (options: LocalDataOptions = {}) =>
  join(resolveMagiDataDirectory(options), "cloud-auth.json")
