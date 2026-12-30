import { app } from "electron"
import { strict as assert } from "node:assert"
import { createServer, request } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { gzipSync } from "node:zlib"
import {
  readBrowserResource,
  DesktopWebfetchBroker,
  createDesktopWebfetchRoutes,
  type ResearchTransport,
} from "@magi/api"
import { type BrowserCommand } from "@magi/chat"
import { DesktopBrowser } from "../src/browser"
import { DesktopWebfetchClient } from "../../local/src/desktop-webfetch"

app.on("window-all-closed", () => {})

// Real Chromium and fixture HTTP; fake public DNS maps only validated requests to the fixture.
const seen: string[] = []
const broker = new DesktopWebfetchBroker({ pollMs: 20 })
const routes = createDesktopWebfetchRoutes(broker)
const fixture = createServer(async (req, res) => {
  if (req.url?.startsWith("/api/desktop/webfetch")) {
    if (req.headers.authorization !== "Bearer fixture-cloud-access") {
      res.writeHead(401).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const response = await routes.fetch(
      new Request(`http://fixture${req.url.replace("/api/desktop/webfetch", "")}`, {
        method: req.method,
        headers: { "content-type": "application/json" },
        ...(req.method === "POST" ? { body: Buffer.concat(chunks).toString() } : {}),
      }),
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(await response.text())
    return
  }
  seen.push(req.url ?? "")
  assert.equal(req.headers.authorization, undefined)
  assert.equal(req.headers.cookie, undefined)
  if (req.url === "/slow") return
  if (req.url === "/private-redirect") {
    res.writeHead(302, { location: "http://127.0.0.1/private" })
    res.end()
    return
  }
  if (req.url === "/data") {
    res.setHeader("content-type", "application/json")
    res.setHeader("content-encoding", "gzip")
    res.end(gzipSync(JSON.stringify({ title: "Fixture evidence", access_token: "fixture-private" })))
    return
  }
  res.setHeader("content-type", "text/html")
  res.end(`<html><body><h1>Research fixture</h1><input aria-label="Search"><button id="search">Search now</button><div id="result"></div><script>
    console.log('token=fixture-private');
    setTimeout(() => { throw new Error('Fixture console error'); }, 50);
    document.querySelector('#search').onclick = async () => {
      const value = await (await fetch('/data', { headers: { Authorization: 'Bearer fixture-private' }})).json();
      document.querySelector('#result').innerText = value.title + ': ' + document.querySelector('input').value;
    };
  </script></body></html>`)
})

const main = async () => {
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve))
  const address = fixture.address()
  assert(address && typeof address !== "string")
  const transport: ResearchTransport = {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => [],
    timeoutMs: 3000,
    request: (_protocol, options, response) =>
      request({ ...options, hostname: "127.0.0.1", port: address.port, lookup: undefined }, response),
  }
  const browser = new DesktopBrowser((input, signal) => readBrowserResource(input, signal, transport))
  const client = new DesktopWebfetchClient({
    browser,
    retryMs: 10,
    auth: {
      accessToken: async () => "fixture-cloud-access",
      status: () => ({ status: "connected", expiresAt: Date.now() + 60000 }),
    },
  })
  const controller = new AbortController()
  const run = (name: BrowserCommand["name"], input: BrowserCommand["input"], scope = "fixture:branch") =>
    browser.execute({ name, input, scope }, controller.signal)
  const object = (value: unknown) => {
    assert(value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>
  }
  try {
    const opened = object(await run("browser_open", { url: "https://fixture.example/" }))
    assert.equal(opened.title, "")
    assert.equal(typeof opened.pageId, "string")
    const pageId = String(opened.pageId)
    assert(String(opened.text).includes("Research fixture"))
    const elements = opened.interactive as Record<string, unknown>[]
    const inputRef = String(elements.find((item) => item.tag === "input")?.ref)
    const value = `Chromium "Magi" · 안녕 \\ 🌐`
    const filled = object(await run("browser_fill", { pageId, ref: inputRef, value }))
    const buttonRef = String(
      (filled.interactive as Record<string, unknown>[]).find((item) => item.tag === "button")?.ref,
    )
    await run("browser_click", { pageId, ref: buttonRef })
    await delay(200)
    const snapshot = object(await run("browser_snapshot", { pageId }))
    assert(String(snapshot.text).includes(`Fixture evidence: ${value}`))
    const network = object(await run("browser_network_requests", { pageId }))
    const data = (network.requests as Record<string, unknown>[]).find((item) => String(item.url).endsWith("/data"))
    assert(data)
    const detail = await run("browser_network_request", { pageId, requestId: String(data.requestId) })
    assert(JSON.stringify(detail).includes("Fixture evidence"))
    assert(!JSON.stringify(detail).includes("fixture-private"))
    const diagnostics = await run("browser_console_messages", { pageId })
    assert(!JSON.stringify(diagnostics).includes("fixture-private"))
    assert(JSON.stringify(diagnostics).includes("REDACTED"))
    assert(JSON.stringify(diagnostics).includes("Fixture console error"))
    assert.equal(
      object(await run("browser_snapshot", { pageId }, "fixture:other-branch")).error,
      "browser_session_unavailable",
    )
    assert.equal(object(await run("browser_close", { pageId })).closed, true)
    assert.equal(
      object(await run("browser_open", { url: "https://fixture.example/private-redirect" })).error,
      "browser_action_failed",
    )
    assert(seen.includes("/private-redirect"))
    assert(!seen.includes("/private"))
    client.selectCloud(`http://127.0.0.1:${address.port}`)
    for (let attempt = 0; attempt < 100 && !broker.browserConnected(); attempt++) await delay(20)
    assert(broker.browserConnected())
    const remote = object(
      await broker.execute(
        { name: "browser_open", input: { url: "https://fixture.example/" }, scope: "cloud:branch" },
        controller.signal,
      ),
    )
    assert(String(remote.text).includes("Research fixture"))
    const remoteId = String(remote.pageId)
    const remoteNetwork = object(
      await broker.execute(
        { name: "browser_network_requests", input: { pageId: remoteId }, scope: "cloud:branch" },
        controller.signal,
      ),
    )
    assert((remoteNetwork.requests as unknown[]).length > 0)
    await broker.execute(
      { name: "browser_close", input: { pageId: remoteId }, scope: "cloud:branch" },
      controller.signal,
    )
    const cancelled = new AbortController()
    cancelled.abort()
    await assert.rejects(
      browser.execute(
        { name: "browser_open", input: { url: "https://fixture.example/" }, scope: "cancel" },
        cancelled.signal,
      ),
    )
    const inFlight = new AbortController()
    const slow = browser.execute(
      { name: "browser_open", input: { url: "https://fixture.example/slow" }, scope: "cancel:branch" },
      inFlight.signal,
    )
    for (let attempt = 0; attempt < 100 && !seen.includes("/slow"); attempt++) await delay(20)
    assert(seen.includes("/slow"))
    inFlight.abort()
    await assert.rejects(slow, { name: "AbortError" })
    console.log(
      "Desktop Chromium browser, Network, Console, Cloud delivery, isolation and private redirect checks passed",
    )
  } finally {
    await client.close()
    broker.close()
    browser.release("")
    await new Promise<void>((resolve) => fixture.close(() => resolve()))
    app.quit()
  }
}
void app
  .whenReady()
  .then(main)
  .catch((error: unknown) => {
    console.error(error)
    app.exit(1)
  })
