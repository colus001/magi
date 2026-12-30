import { BrowserWindow, session } from "electron"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { assertPublicPageUrl, readBrowserResource } from "@magi/api"
import { boundedBrowserResult, type BrowserBackend, type BrowserCommand, type JsonValue } from "@magi/chat"

interface Page {
  readonly window: BrowserWindow
  readonly scope: string
  readonly controller: AbortController
  readonly requests: Map<string, Record<string, unknown>>
  readonly console: unknown[]
  timer: ReturnType<typeof setTimeout>
  busy: boolean
  bytes: number
  count: number
  active: number
  reserved: number
  readonly waiting: Array<() => void>
}

const snapshotScript = `(() => {
  const revision = String(Date.now()) + ':' + String(Math.random());
  globalThis.__magiElements = new Map();
  const visible = el => { const rect = el.getBoundingClientRect(); return rect.width && rect.height && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth && getComputedStyle(el).visibility !== 'hidden'; };
  const elements = [...document.querySelectorAll('a[href],button,input,textarea,select,[role="button"]')]
    .filter(visible).slice(0, 80);
  const interactive = elements.map((el, i) => {
    const ref = revision + ':' + i;
    globalThis.__magiElements.set(ref, el);
    return { ref, tag: el.tagName.toLowerCase(), text: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').slice(0, 200), type: el.getAttribute('type'), href: el.tagName === 'A' ? el.href : null };
  });
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let text = '', nodes = 0, node;
  while ((node = walker.nextNode()) && nodes++ < 5000 && text.length < 12000) {
    const parent = node.parentElement;
    if (parent && !parent.closest('script,style,noscript,[hidden]') && visible(parent) && node.textContent.trim()) text += node.textContent.trim() + '\\n';
  }
  return { url: location.href, title: document.title, text: text.slice(0, 12000), interactive, scrollY, hasMore: scrollY + innerHeight < document.documentElement.scrollHeight };
})()`

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export class DesktopBrowser implements BrowserBackend {
  readonly #pages = new Map<string, Page>()
  constructor(private readonly reader: typeof readBrowserResource = readBrowserResource) {}

  release(scope: string) {
    for (const [id, page] of this.#pages) if (page.scope.startsWith(scope)) this.#close(id)
  }

  #close(id: string) {
    const page = this.#pages.get(id)
    if (!page) return
    this.#pages.delete(id)
    clearTimeout(page.timer)
    page.controller.abort()
    if (!page.window.isDestroyed()) {
      const isolated = page.window.webContents.session
      page.window.destroy()
      void isolated.clearStorageData().catch(() => undefined)
      void isolated.clearCache().catch(() => undefined)
      void isolated.closeAllConnections().catch(() => undefined)
    }
  }

  async #create(id: string, scope: string) {
    if (this.#pages.size >= 8 || [...this.#pages.values()].filter((page) => page.scope === scope).length >= 4)
      throw new Error("Browser capacity exceeded")
    const isolated = session.fromPartition(`magi-research-${randomUUID()}`, { cache: false })
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.on("will-download", (event) => event.preventDefault())
    // Fail closed if a resource escapes CDP interception (workers, sockets, browser internals).
    await isolated.setProxy({
      mode: "fixed_servers",
      proxyRules: "http=magi-browser-blocked.invalid:9;https=magi-browser-blocked.invalid:9",
      proxyBypassRules: "<-loopback>",
    })
    const window = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    })
    const page: Page = {
      window,
      scope,
      controller: new AbortController(),
      requests: new Map(),
      console: [],
      busy: false,
      bytes: 0,
      count: 0,
      active: 0,
      reserved: 0,
      waiting: [],
      timer: setTimeout(() => this.#close(id), 300000),
    }
    this.#pages.set(id, page)
    window.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    window.webContents.on("will-navigate", (event, url) => {
      try {
        assertPublicPageUrl(url)
      } catch {
        event.preventDefault()
      }
    })
    window.on("closed", () => this.#close(id))
    await window.loadURL("about:blank")
    const debug = window.webContents.debugger
    debug.attach("1.3")
    debug.on("detach", () => this.#close(id))
    debug.on("message", (_event, method, parameters: unknown) => {
      const params = record(parameters)
      if (method === "Fetch.requestPaused") void this.#resource(page, params).catch(() => this.#close(id))
      if (method === "Runtime.consoleAPICalled" || method === "Runtime.exceptionThrown") {
        if (page.console.length >= 64) page.console.shift()
        page.console.push(
          boundedBrowserResult(
            method === "Runtime.consoleAPICalled"
              ? {
                  level: params.type,
                  text: (Array.isArray(params.args) ? params.args : []).slice(0, 8).map((item) => {
                    const arg = record(item)
                    return arg.value ?? arg.description ?? arg.type
                  }),
                }
              : {
                  level: "error",
                  text:
                    record(record(params.exceptionDetails).exception).description ??
                    record(params.exceptionDetails).text,
                },
          ),
        )
      }
    })
    await debug.sendCommand("Runtime.enable")
    await debug.sendCommand("Page.enable")
    await debug.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
      source: `for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
        Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
      }`,
    })
    await debug.sendCommand("Network.enable", { maxTotalBufferSize: 1048576, maxResourceBufferSize: 262144 })
    await debug.sendCommand("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] })
    return page
  }

  async #resource(page: Page, params: Record<string, unknown>) {
    const debug = page.window.webContents.debugger
    const request = record(params.request)
    const id = String(params.requestId)
    const started = Date.now()
    const entry: Record<string, unknown> = {
      requestId: id,
      url: typeof request.url === "string" ? request.url.slice(0, 4096) : "",
      method: request.method,
      resourceType: params.resourceType,
      requestHeaders: boundedBrowserResult(request.headers),
      requestBody: typeof request.postData === "string" ? request.postData.slice(0, 12000) : undefined,
    }
    if (page.requests.size >= 128) page.requests.delete(page.requests.keys().next().value!)
    page.requests.set(id, entry)
    let acquired = false
    try {
      if (++page.count > 256 || page.waiting.length >= 128) throw new Error("Resource limit")
      page.controller.signal.throwIfAborted()
      while (page.active >= 6)
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            const index = page.waiting.indexOf(wake)
            if (index >= 0) page.waiting.splice(index, 1)
            reject(page.controller.signal.reason)
          }
          const wake = () => {
            page.controller.signal.removeEventListener("abort", abort)
            resolve()
          }
          page.waiting.push(wake)
          page.controller.signal.addEventListener("abort", abort, { once: true })
        })
      page.controller.signal.throwIfAborted()
      if (page.bytes + page.reserved + 2 * 1024 * 1024 > 20 * 1024 * 1024) throw new Error("Resource limit")
      page.active++
      page.reserved += 2 * 1024 * 1024
      acquired = true
      const response = await this.reader(
        {
          url: String(request.url),
          method: String(request.method),
          headers: Object.fromEntries(
            Object.entries(record(request.headers)).filter(
              (item): item is [string, string] => typeof item[1] === "string",
            ),
          ),
          ...(typeof request.postData === "string" ? { body: request.postData } : {}),
        },
        page.controller.signal,
      )
      const bytes = Buffer.from(response.body, "base64")
      page.bytes += bytes.length
      entry.status = response.status
      entry.durationMs = Date.now() - started
      entry.responseHeaders = response.headers
      const mime = response.headers["content-type"] ?? ""
      if (/json|text|javascript|xml/i.test(mime)) {
        const text = bytes.toString("utf8").slice(0, 12000)
        try {
          entry.responseBody = JSON.parse(text)
        } catch {
          entry.responseBody = text
        }
        entry.bodyTruncated = bytes.length > 12000
      } else entry.responseBody = "Binary response omitted"
      const responseHeaders = Object.entries(response.headers)
        .filter(
          ([key, value]) =>
            value !== undefined &&
            !/^(set-cookie|content-length|content-encoding|transfer-encoding|connection)$/i.test(key),
        )
        .map(([name, value]) => ({ name, value: value! }))
      if (params.resourceType === "Document")
        responseHeaders.push(
          { name: "X-DNS-Prefetch-Control", value: "off" },
          {
            name: "Content-Security-Policy",
            value:
              "worker-src 'none'; frame-src 'none'; object-src 'none'; media-src 'none'; connect-src http: https:; form-action http: https:",
          },
        )
      await debug.sendCommand("Fetch.fulfillRequest", {
        requestId: id,
        responseCode: response.status,
        responseHeaders,
        body: response.body,
      })
    } catch {
      entry.error = "Request blocked or failed within public research limits"
      entry.durationMs = Date.now() - started
      if (!page.window.isDestroyed() && debug.isAttached())
        await debug.sendCommand("Fetch.failRequest", { requestId: id, errorReason: "BlockedByClient" })
    } finally {
      if (acquired) {
        page.active--
        page.reserved -= 2 * 1024 * 1024
      }
      page.waiting.shift()?.()
    }
  }

  async execute(command: BrowserCommand, signal: AbortSignal): Promise<JsonValue> {
    signal = AbortSignal.any([signal, AbortSignal.timeout(18000)])
    signal.throwIfAborted()
    const id = String(command.input.pageId ?? randomUUID())
    let page = this.#pages.get(id)
    if (command.name !== "browser_open" && (!page || page.scope !== command.scope))
      return { error: "browser_session_unavailable" }
    if (page?.busy) return { error: "browser_busy" }
    const abort = () => this.#close(id)
    signal.addEventListener("abort", abort, { once: true })
    try {
      if (command.name === "browser_open") {
        assertPublicPageUrl(String(command.input.url))
        if (page) return { error: "browser_session_exists" }
        page = await this.#create(id, command.scope)
      }
      signal.throwIfAborted()
      if (!page) return { error: "browser_session_unavailable" }
      page.busy = true
      clearTimeout(page.timer)
      page.timer = setTimeout(() => this.#close(id), 300000)
      if (command.name === "browser_close") {
        this.#close(id)
        return { closed: true }
      }
      if (command.name === "browser_network_requests")
        return boundedBrowserResult({
          pageId: id,
          requests: [...page.requests.values()]
            .slice(-64)
            .map(({ requestId, url, method, resourceType, status, durationMs, error }) => ({
              requestId,
              url,
              method,
              resourceType,
              status,
              durationMs,
              error,
            })),
          limitReached: page.count > 256,
        })
      if (command.name === "browser_network_request")
        return boundedBrowserResult(
          page.requests.get(String(command.input.requestId)) ?? { error: "request_unavailable" },
        )
      if (command.name === "browser_console_messages") return boundedBrowserResult({ messages: page.console })
      const contents = page.window.webContents
      const evaluate = (code: string) => contents.executeJavaScriptInIsolatedWorld(999, [{ code }]) as Promise<unknown>
      if (command.name === "browser_open") await page.window.loadURL(String(command.input.url))
      if (command.name === "browser_click" || command.name === "browser_fill") {
        // The isolated-world API takes source text. Only interpolate base64 data, never field text.
        const payload = Buffer.from(
          JSON.stringify({
            ref: command.input.ref,
            click: command.name === "browser_click",
            value: command.input.value,
          }),
        ).toString("base64")
        await evaluate(`(() => {
          const bytes = Uint8Array.from(atob("${payload}"), char => char.charCodeAt(0));
          const { ref, click, value } = JSON.parse(new TextDecoder().decode(bytes));
          const el = globalThis.__magiElements?.get(ref);
          if (!el || !el.isConnected || !el.getClientRects().length) throw new Error('Stale element');
          if (click) return el.click();
          if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || el.type === 'password' || el.type === 'file') throw new Error('Unsupported field');
          if (/password|secret|token|credential|api[-_]?key/i.test(el.name + ' ' + el.id + ' ' + el.autocomplete)) throw new Error('Credential field');
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`)
      }
      if (command.name === "browser_scroll")
        await evaluate(`window.scrollBy(0, ${command.input.direction === "up" ? -700 : 700})`)
      if (command.name !== "browser_snapshot") await delay(350, undefined, { signal })
      while (contents.isLoadingMainFrame()) await delay(50, undefined, { signal })
      return boundedBrowserResult({ pageId: id, ...record(await evaluate(snapshotScript)) })
    } catch {
      this.#close(id)
      signal.throwIfAborted()
      return {
        error: "browser_action_failed",
        message:
          "Browser action failed; session closed. Do not automatically repeat an action whose outcome is unknown.",
      }
    } finally {
      if (page) page.busy = false
      signal.removeEventListener("abort", abort)
    }
  }
}
