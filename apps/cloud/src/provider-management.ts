import { randomBytes, timingSafeEqual } from "node:crypto"
import { isCredentialProviderId } from "@magi/chat/contracts"
import { CloudAuthError, type Account } from "./cloud-session"

const cookieName = "magi_provider_management"
const csrfName = "magi_management_csrf"
const ticketLifetime = 60_000
const sessionLifetime = 10 * 60_000
const maxEntries = 1024

// These sessions can only dispatch provider setup APIs, never conversation or account APIs.
export const providerManagementPath = (path: string, method: string): string | undefined => {
  const target = path.slice("/api/provider-management".length)
  if (target === "/catalog" && method === "GET") return `/api${target}`
  if (target === "/providers" && method === "GET") return `/api${target}`
  if (
    target.startsWith("/auth/") &&
    isCredentialProviderId(target.slice("/auth/".length)) &&
    ["PUT", "DELETE"].includes(method)
  )
    return `/api${target}`
  if (target === "/research" && ["GET", "PUT", "DELETE"].includes(method)) return `/api${target}`
  if (target === "/auth/openai/methods" && method === "GET") return `/api${target}`
  if (target === "/auth/openai/oauth" && method === "POST") return `/api${target}`
  if (/^\/auth\/openai\/oauth\/[A-Za-z0-9_-]+$/.test(target) && ["GET", "DELETE"].includes(method))
    return `/api${target}`
  return undefined
}

export const createProviderManagement = (options: { readonly now?: () => number; readonly secure?: boolean } = {}) => {
  const now = options.now ?? Date.now
  const tickets = new Map<string, { readonly account: Account; readonly origin: string; readonly expiresAt: number }>()
  const sessions = new Map<
    string,
    { readonly account: Account; readonly origin: string; readonly expiresAt: number; readonly csrf: string }
  >()
  const random = () => randomBytes(32).toString("base64url")
  const prune = (entries: Map<string, { readonly expiresAt: number }>) => {
    for (const [key, entry] of entries) if (entry.expiresAt <= now()) entries.delete(key)
    if (entries.size >= maxEntries)
      throw new CloudAuthError("auth_invalid_request", "Provider management is temporarily unavailable", 400)
  }
  const invalid = () => new CloudAuthError("auth_session_invalid", "Reopen provider management from the app", 401)
  const cookie = (name: string, value: string, httpOnly: boolean, path: string) =>
    `${name}=${value}; Path=${path}; Max-Age=${sessionLifetime / 1000}; SameSite=Strict${httpOnly ? "; HttpOnly" : ""}${options.secure === false ? "" : "; Secure"}`
  return {
    issue: (account: Account, origin: string) => {
      prune(tickets)
      const ticket = random()
      tickets.set(ticket, { account, origin, expiresAt: now() + ticketLifetime })
      return ticket
    },
    exchange: (ticket: string, origin: string, locale?: string) => {
      const entry = tickets.get(ticket)
      tickets.delete(ticket)
      if (!entry || entry.origin !== origin || entry.expiresAt <= now()) throw invalid()
      prune(sessions)
      const session = random()
      const csrf = random()
      sessions.set(session, { account: entry.account, origin, expiresAt: now() + sessionLifetime, csrf })
      const page = new URL("/connect/providers", origin)
      if (locale && /^[A-Za-z-]{2,16}$/.test(locale)) page.searchParams.set("ui_locales", locale)
      const response = new Response(null, { status: 303, headers: { location: `${page.pathname}${page.search}` } })
      response.headers.append("set-cookie", cookie(cookieName, session, true, "/api/provider-management"))
      response.headers.append("set-cookie", cookie(csrfName, csrf, false, "/"))
      return response
    },
    authenticate: (request: Request, origin = new URL(request.url).origin): Account => {
      const id = request.headers
        .get("cookie")
        ?.split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${cookieName}=`))
        ?.slice(cookieName.length + 1)
      const session = id ? sessions.get(id) : undefined
      if (!session || session.expiresAt <= now() || session.origin !== origin) {
        if (id) sessions.delete(id)
        throw invalid()
      }
      if (!["GET", "HEAD"].includes(request.method)) {
        const actual = Buffer.from(request.headers.get("x-csrf-token") ?? "")
        const expected = Buffer.from(session.csrf)
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
          throw new CloudAuthError("auth_csrf_invalid", "CSRF validation failed", 403)
      }
      return session.account
    },
  }
}
