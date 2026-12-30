import { createHash, randomBytes, randomInt } from "node:crypto"
import { object, type McpRequest } from "./mcp-transport"
import { requestUrl } from "./research"
import { oauthCallbackPage, oauthCallbackHeaders } from "./oauth-page"

const issuer = "https://of.bvlt.run"
export const openFolioEndpoint = `${issuer}/mcp`
const resource = { resource: openFolioEndpoint }
const random = () => randomBytes(32).toString("base64url")
type Attempt = {
  owner: string
  clientId: string
  verifier: string
  redirect: string
  expires: number
  receipt?: { pin: string; code: string }
}
export type Grant = { clientId: string; refresh?: string; expires: number }

// The system browser need not share the app session. A callback can only
// deposit a code; redemption requires the initiating account and the displayed PIN.
export class OpenFolioOAuth {
  readonly #attempts = new Map<string, Attempt>()
  constructor(
    private readonly origin: () => string,
    private readonly send: McpRequest = requestUrl,
  ) {}

  async #post(path: string, body: string, form = true) {
    const response = await this.send(new URL(path, issuer), {
      method: "POST",
      body,
      headers: {
        "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
        accept: "application/json",
      },
      maxBytes: 32768,
    })
    if (response.status < 200 || response.status >= 300) throw new Error("OAuth request failed")
    return object(JSON.parse(response.body))
  }

  cancel(owner: string) {
    for (const [state, item] of this.#attempts)
      if (item.owner === owner || item.expires <= Date.now()) this.#attempts.delete(state)
  }

  async start(owner: string) {
    const redirect = new URL("/api/mcp/openfolio/callback", this.origin())
    if (
      redirect.protocol !== "https:" &&
      !(redirect.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(redirect.hostname))
    )
      throw new Error("HTTPS required")
    const registration = await this.#post(
      "/oauth/register",
      JSON.stringify({
        client_name: "Magi",
        redirect_uris: [redirect.href],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
      false,
    )
    const clientId = registration.client_id
    if (typeof clientId !== "string" || !clientId || clientId.length > 512 || registration.client_secret)
      throw new Error("Invalid client")
    this.cancel(owner)
    if (this.#attempts.size >= 512) throw new Error("Too many connections")
    const state = random(),
      verifier = random()
    this.#attempts.set(state, { owner, clientId, redirect: redirect.href, verifier, expires: Date.now() + 600000 })
    const url = new URL("/oauth/authorize", issuer)
    url.search = new URLSearchParams({
      ...resource,
      client_id: clientId,
      response_type: "code",
      state,
      redirect_uri: redirect.href,
      scope: "agent publish snapshot menu handoff request",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString()
    return { url: url.href, state }
  }

  callback(request: Request) {
    const params = new URL(request.url).searchParams
    const item = this.#attempts.get(params.get("state") ?? "")
    const code = params.get("code")
    const page = oauthCallbackHeaders()
    const headers = {
      ...page,
      "referrer-policy": "no-referrer",
      "Content-Security-Policy": `${page["Content-Security-Policy"]}; frame-ancestors 'none'; base-uri 'none'`,
    }
    if (
      !item ||
      item.receipt ||
      item.expires <= Date.now() ||
      !code ||
      code.length > 2048 ||
      params.has("error") ||
      (params.has("iss") && params.get("iss") !== issuer) ||
      ["code", "state", "iss"].some((key) => params.getAll(key).length > 1)
    )
      return new Response(
        oauthCallbackPage.error("Return to Magi and start again.", "OpenFolio authorization unavailable."),
        { status: 400, headers },
      )
    const pin = randomInt(10000000, 100000000).toString()
    item.receipt = { pin, code }
    return new Response(oauthCallbackPage.confirmation(pin), { headers })
  }

  async finish(owner: string, state: string, pin: string) {
    const item = this.#attempts.get(state)
    if (!item || item.owner !== owner || !item.receipt) throw new Error("Missing authorization")
    this.#attempts.delete(state)
    if (item.expires <= Date.now() || item.receipt.pin !== pin) throw new Error("Invalid authorization")
    return this.#token(item.clientId, {
      grant_type: "authorization_code",
      code: item.receipt.code,
      code_verifier: item.verifier,
      redirect_uri: item.redirect,
    })
  }

  refresh(clientId: string, refresh: string) {
    return this.#token(clientId, { grant_type: "refresh_token", refresh_token: refresh })
  }

  async #token(clientId: string, fields: Record<string, string>) {
    const data = await this.#post(
      "/oauth/token",
      new URLSearchParams({ ...resource, client_id: clientId, ...fields }).toString(),
    )
    if (
      typeof data.access_token !== "string" ||
      !/^[!-~]{1,8192}$/.test(data.access_token) ||
      String(data.token_type).toLowerCase() !== "bearer" ||
      (data.refresh_token !== undefined && typeof data.refresh_token !== "string")
    )
      throw new Error("Invalid grant")
    const ttl = typeof data.expires_in === "number" ? data.expires_in : 3600
    return {
      token: data.access_token,
      grant: { clientId, expires: Date.now() + ttl * 1000, refresh: data.refresh_token ?? fields.refresh_token },
    }
  }

  async revoke(clientId: string, token: string) {
    await this.send(new URL("/oauth/revoke", issuer), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, token }).toString(),
      maxBytes: 4096,
    }).catch(() => undefined)
  }
}
