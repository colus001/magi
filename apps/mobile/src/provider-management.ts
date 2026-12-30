import type { MobileApiTarget } from "./mobile-api"

export interface ManagementSource {
  readonly uri: string
  readonly method: "GET" | "POST"
  readonly headers?: Record<string, string>
  readonly body?: string
}

export const managementSource = (
  value: unknown,
  connection: Pick<MobileApiTarget, "mode" | "origin">,
  locale?: string,
): ManagementSource => {
  if (
    !value ||
    typeof value !== "object" ||
    !("mode" in value) ||
    value.mode !== connection.mode ||
    !("url" in value) ||
    typeof value.url !== "string"
  )
    throw new Error("Invalid provider management response")
  const url = new URL(value.url)
  if (url.username || url.password || url.hash || !["https:", "http:"].includes(url.protocol))
    throw new Error("Invalid provider management address")
  if (connection.mode === "cloud") {
    if (
      url.origin !== connection.origin ||
      url.pathname !== "/api/provider-management/session" ||
      url.search ||
      !("ticket" in value) ||
      typeof value.ticket !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.ticket)
    )
      throw new Error("Invalid provider management ticket")
    return {
      uri: url.href,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: connection.origin },
      body: new URLSearchParams({ ticket: value.ticket, ...(locale ? { ui_locales: locale } : {}) }).toString(),
    }
  }
  // API-only Device Hub development may advertise its separate web listener.
  const apiOrigin = url.searchParams.get("api-origin")
  if (
    url.origin !== connection.origin &&
    (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.hostname !== new URL(connection.origin).hostname)
  )
    throw new Error("Invalid Device Hub web listener")
  if (
    url.pathname !== "/connect/providers" ||
    (url.origin !== connection.origin && apiOrigin !== connection.origin) ||
    [...url.searchParams.keys()].some((key) => key !== "api-origin") ||
    (apiOrigin && apiOrigin !== connection.origin)
  )
    throw new Error("Invalid Device Hub management address")
  if (locale) url.searchParams.set("ui_locales", locale)
  return { uri: url.href, method: "GET" }
}

export const managementNavigation = (value: string, source: ManagementSource): "internal" | "external" | "blocked" => {
  try {
    const url = new URL(value)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "blocked"
    const initial = new URL(source.uri)
    const page = new URL("/connect/providers", initial)
    if (source.method === "GET") page.search = initial.search
    else {
      const locale = new URLSearchParams(source.body).get("ui_locales")
      if (locale) page.searchParams.set("ui_locales", locale)
    }
    if (
      url.origin === initial.origin &&
      ((url.pathname === page.pathname && url.search === page.search) ||
        (source.method === "POST" && url.href === initial.href))
    )
      return "internal"
    return url.origin !== initial.origin ? "external" : "blocked"
  } catch {
    return "blocked"
  }
}
