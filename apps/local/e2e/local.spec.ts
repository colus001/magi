import { test, expect, type Page } from "@playwright/test"
import { Buffer } from "node:buffer"
import { readFile } from "node:fs/promises"
import { documentPdf, pixelPng } from "./file-fixtures"
import { videoMp4 } from "../../../packages/storage/test/video-fixture"

const application = `http://127.0.0.1:${process.env.MAGI_E2E_PORT ?? "4122"}`
const fixture = `http://127.0.0.1:${process.env.MAGI_E2E_FIXTURE_PORT ?? "4123"}`
const secondary = `http://127.0.0.1:${process.env.MAGI_E2E_SECONDARY_PORT ?? "4125"}`
const cloudPort = process.env.MAGI_E2E_CLOUD_PORT ?? "4126"
const configure = async (page: Page) => {
  for (const provider of ["google", "openai", "anthropic"])
    expect(
      (await page.request.put(`/api/auth/${provider}`, { data: { type: "api", key: "offline-fixture" } })).ok(),
    ).toBeTruthy()
  await page.request.put("/api/research", { data: { exaApiKey: "offline-fixture" } })
  await page.goto("/")
}
const send = async (page: Page, text: string) => {
  await page.getByRole("combobox", { name: "Message Magi" }).fill(text)
  const submit = page.getByRole("button", { name: "Send message", exact: true })
  await expect(submit).toBeEnabled()
  await submit.click()
}
const openSettingsSection = async (
  page: Page,
  section: "Providers" | "Servers" | "Import & export" | "Instructions",
) => {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  if (!(await dialog.isVisible())) await page.getByRole("button", { name: "Settings", exact: true }).click()
  await dialog.getByRole("tab", { name: section, exact: true }).click()
  return dialog
}

test("native image paste, text paste, and image drop share the multi-attachment composer", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", "Playwright WebKit does not support clipboard-write permission")
  await configure(page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
  const composer = page.getByRole("combobox", { name: "Message Magi" })
  const pastedBytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 2
    canvas.getContext("2d")!.fillRect(0, 0, 2, 2)
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
    return [...new Uint8Array(await blob.arrayBuffer())]
  })
  await composer.focus()
  await composer.press("ControlOrMeta+V")
  await expect(page.locator(".attachment-chip img")).toHaveCount(1)
  await page.evaluate(async () => navigator.clipboard.writeText("Compare these pasted images"))
  await composer.press("ControlOrMeta+V")
  await expect(composer).toHaveValue("Compare these pasted images")
  await composer.evaluate((element, bytes) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)], "second.png", { type: "image/png" }))
    transfer.items.add(new File([new Uint8Array(bytes)], "third.png", { type: "image/png" }))
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }))
  }, pastedBytes)
  await expect(page.locator(".attachment-chip img")).toHaveCount(3)
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  await expect(page.locator(".attachment-chip")).toHaveCount(0)
  const id = new URL(page.url()).pathname.split("/").at(-1)
  const snapshot = await (await page.request.get(`/api/conversations/${id}`)).json()
  // The OS can re-encode clipboard PNGs. Identical dropped files still deduplicate.
  const attachments = snapshot.messages[0].parts.filter(
    (part: { content: { type: string } }) => part.content.type === "attachment",
  )
  expect(attachments).toHaveLength(2)
  expect(
    new Set(attachments.map((part: { content: { attachmentId: string } }) => part.content.attachmentId)).size,
  ).toBe(2)
})

test("unavailable attachment policy blocks uploads while ordinary text chat remains usable", async ({ page }) => {
  await page.route("**/api/attachments/policy", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "unavailable", message: "Unavailable" } }),
    }),
  )
  await configure(page)
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
  await expect(page.getByRole("button", { name: "Attach files", exact: true })).toBeDisabled()
  await send(page, "Text without attachments")
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
})

test("multiple videos use Gemini fileData and remain queued across incompatible model selection", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await configure(page)
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
  const picker = page.getByLabel("Choose files to attach")
  await expect(picker).toHaveAttribute("accept", /video\/mp4/)
  await picker.setInputFiles([
    { name: "one.mp4", mimeType: "video/mp4", buffer: videoMp4 },
    {
      name: "two.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.concat([videoMp4, Buffer.from("0000000866726565", "hex")]),
    },
  ])
  await expect(page.locator(".attachment-chip video")).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.getByRole("combobox", { name: "Message Magi" }).fill("Compare these videos")
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /GPT fixture/ }).click()
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeDisabled()
  await expect(page.locator(".attachment-chip")).toHaveCount(2)
  await expect(page.locator(".attachment-chip").first()).toContainText("video-capable Gemini")
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  const calls = await (await page.request.get(`${fixture}/metrics`)).json()
  const call = calls.findLast((entry: { body: string }) => entry.body.includes("Compare these videos"))
  expect(JSON.parse(call.body).contents[0].parts.filter((part: { fileData?: unknown }) => part.fileData)).toHaveLength(
    2,
  )
  await page.getByRole("button", { name: "Play one.mp4", exact: true }).click()
  await expect(page.locator(".durable-video")).toBeVisible()
})

test("expired video keeps the transcript and allows a subsequent text-only model", async ({ page }) => {
  await configure(page)
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
  await page
    .getByLabel("Choose files to attach")
    .setInputFiles({ name: "temporary.mp4", mimeType: "video/mp4", buffer: videoMp4 })
  await send(page, "Read temporary video")
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  const id = new URL(page.url()).pathname.split("/").at(-1)
  const snapshot = await (await page.request.get(`/api/conversations/${id}`)).json()
  const attachment = snapshot.messages[0].parts.find(
    (part: { content: { type: string } }) => part.content.type === "attachment",
  ).content.attachmentId as string
  await page.getByRole("button", { name: "Play temporary.mp4", exact: true }).click()
  await expect(page.locator(".durable-video")).toBeVisible()
  await page.request.post("/__expire-media", { data: { id: attachment } })
  expect((await page.request.get(`/api/attachments/${attachment}`)).status()).toBe(410)
  await page.reload()
  await expect(page.getByText("Original expired - upload again to analyze")).toBeVisible()
  await expect(page.getByRole("button", { name: "Play temporary.mp4", exact: true })).toHaveCount(0)
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /GPT fixture/ }).click()
  await send(page, "Continue with text only")
  await expect(page.getByText(/Offline GPT answer/)).toBeVisible()
})

test("research and attachments survive model switches, restart, and conversation mutations", async ({ page }) => {
  await configure(page)
  await page
    .getByRole("button", { name: /Choose a model|fixture/ })
    .first()
    .click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
  await page.getByLabel("Choose files to attach").setInputFiles([
    {
      name: "notes.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Background\n".repeat(8000) + "\nThe archive launch code is ORCHID."),
    },
    { name: "report.pdf", mimeType: "application/pdf", buffer: documentPdf() },
    { name: "pixel.png", mimeType: "image/png", buffer: pixelPng },
  ])
  await send(page, "research please: find **ORCHID**")
  const userText = page.locator(".transcript-message.is-user .user-message-text").first()
  await expect(userText).toContainText("**ORCHID**")
  await expect(userText.locator("strong")).toHaveCount(0)
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Undo to here" })).toHaveCount(1)
  const live = page.locator('.connection-state[data-state="connected"]')
  await expect(live).toHaveAttribute("aria-label", "Live")
  await expect(live).toHaveCSS("color", "rgb(34, 197, 94)")
  for (const name of ["GPT", "Claude"]) {
    await page.locator(".model-trigger").click()
    await page.getByRole("option", { name: new RegExp(`${name} fixture`) }).click()
    if (name === "GPT") {
      const variant = page.getByRole("button", { name: "Reasoning level: Default" })
      await variant.click()
      await page.getByRole("menuitemradio", { name: "High" }).click()
      await expect(page.getByRole("button", { name: "Reasoning level: High" })).toBeVisible()
    }
    await send(page, `Continue with ${name}`)
    await expect(page.getByText(new RegExp(`Offline ${name} answer`))).toBeVisible()
    await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  }
  const path = new URL(page.url()).pathname
  const snapshot = await (await page.request.get(`/api/conversations/${path.split("/").at(-1)}`)).json()
  expect(snapshot.messages.filter((item: { message: { role: string } }) => item.message.role === "user")).toHaveLength(
    3,
  )
  const toolIds = snapshot.messages.flatMap(
    (entry: { parts: Array<{ content: { type: string; toolCallId?: string } }> }) =>
      entry.parts.filter((part) => part.content.type === "tool-call").map((part) => part.content.toolCallId),
  )
  expect(toolIds).toHaveLength(2)
  expect(new Set(toolIds).size).toBe(2)
  await page.request.post("/__restart")
  await page.reload()
  await expect(page.getByText(/Offline Claude answer/)).toBeVisible()
  await send(page, "What is the launch code?")
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  const calls = await (await page.request.get(`${fixture}/metrics`)).json()
  expect(calls.at(-1).body).toContain("ORCHID")
  expect(calls.at(-1).body).toContain("Evidence from offline research")
  await page
    .locator(".chat-header")
    .getByRole("button", { name: /^Actions for / })
    .click()
  await page.getByRole("menuitem", { name: "Conversation settings", exact: true }).click()
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Restored evidence")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Restored evidence", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Actions for Restored evidence", exact: true }).click()
  await page.getByRole("menuitem", { name: "Export conversation", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Export conversation", exact: true })).toBeVisible()
  const downloaded = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export archive", exact: true }).click()
  const download = await downloaded
  const archive = await readFile((await download.path())!)
  const callsBeforeRestore = (await (await page.request.get(`${fixture}/metrics`)).json()).length
  await page.request.post("/__fresh")
  await page.goto("/")
  await page.getByRole("button", { name: "Import conversation", exact: true }).click()
  await expect(page.getByRole("dialog", { name: "Import conversation", exact: true })).toBeVisible()
  await page
    .getByLabel("Restore conversation archive")
    .setInputFiles({ name: "research.magi", mimeType: "application/gzip", buffer: archive })
  await expect(page.getByRole("heading", { name: "Restored evidence", exact: true })).toBeVisible()
  expect((await (await page.request.get(`${fixture}/metrics`)).json()).length).toBe(callsBeforeRestore)
  await send(page, "Continue restored evidence")
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  const restoredCall = (await (await page.request.get(`${fixture}/metrics`)).json()).at(-1)
  expect(restoredCall.body).toContain("ORCHID")
  expect(restoredCall.body).toContain("Evidence from offline research")
  expect(restoredCall.body).toContain("Evidence from offline page reading")
  expect(restoredCall.body).toContain("ORCHID-PDF")
  const recovered = await (await page.request.get(`/api/conversations/${path.split("/").at(-1)}`)).json()
  const attachments = recovered.messages.flatMap(
    (entry: { parts: Array<{ content: { type: string; attachmentId?: string } }> }) =>
      entry.parts.filter((part) => part.content.type === "attachment").map((part) => part.content.attachmentId),
  )
  expect(attachments).toHaveLength(3)
  for (const attachmentId of attachments)
    expect((await page.request.get(`/api/attachments/${attachmentId}`)).ok()).toBe(true)
  await page.getByRole("button", { name: "Actions for Restored evidence", exact: true }).click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await page.getByRole("button", { name: "Delete conversation", exact: true }).click()
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible()
})

test("transient conversation stream failures reconnect without an error banner", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright WebKit does not intercept streaming fetch requests")
  await configure(page)
  await send(page, "Reconnect after a quiet network interruption")
  await expect(page.getByText(/Offline (Gemini|GPT|Claude) answer/)).toBeVisible()
  await expect(page.locator('.connection-state[data-state="connected"]')).toHaveAttribute("aria-label", "Live")

  let blockedStreams = 0
  const streamRoute = /\/api\/conversations\/[^/]+\/events(?:\?|$)/
  await page.route(streamRoute, async (route) => {
    blockedStreams += 1
    await route.abort("internetdisconnected")
  })
  await page.reload()
  await expect.poll(() => blockedStreams).toBeGreaterThanOrEqual(2)

  await expect(page.locator('.connection-state[data-state="reconnecting"]')).toHaveAttribute(
    "aria-label",
    "Reconnecting",
  )
  await expect(page.getByRole("alert").filter({ hasText: "Failed to fetch" })).toHaveCount(0)

  await page.unroute(streamRoute)
  await expect(page.locator('.connection-state[data-state="connected"]')).toHaveAttribute("aria-label", "Live")
})

test.describe("intercepted data reads", () => {
  test.use({ serviceWorkers: "block" })

  test("data reads retry quietly, report prolonged outages, and recover without reloading", async ({ page }) => {
    let blocked = 0
    let offline = true
    await page.route("**/api/topics", async (route) => {
      if (offline && route.request().method() === "GET") {
        blocked++
        await route.abort("internetdisconnected")
      } else await route.continue()
    })
    await page.goto("/")
    await expect.poll(() => blocked).toBeGreaterThanOrEqual(2)
    await expect(page.locator(".error-banner")).toHaveCount(0)
    await expect(page.getByText("Unable to connect to the server. Retrying automatically.")).toBeVisible({
      timeout: 20_000,
    })
    // Polling joins the outstanding read instead of starting additional retry loops.
    expect(blocked).toBe(4)
    offline = false
    await page.getByRole("button", { name: "Retry now", exact: true }).click()
    await expect(page.locator(".error-banner")).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible()
  })
})

test("renders Markdown tables and plain text fences without artifact chrome", async ({ page }) => {
  await configure(page)
  await send(page, "markdown layout fixture")
  const response = page.locator(".assistant-response").last()
  await expect(response.getByRole("table")).toBeVisible()
  await expect(response.getByTitle(/Copy Table|Download Table|Fullscreen/i)).toHaveCount(0)

  const tableViewport = response.locator('[data-streamdown="table-wrapper"] > div')
  expect(await tableViewport.evaluate((element) => element.scrollHeight === element.clientHeight)).toBe(true)
  await expect(response.getByRole("cell", { name: "시각 에디터 강력" })).toHaveCSS("word-break", "keep-all")

  const code = response.locator('[data-streamdown="code-block"][data-language="text"]')
  await expect(code).toBeVisible()
  await expect(code.locator('[data-streamdown="code-block-header"]')).toBeHidden()
  const codeActions = code.locator('[data-streamdown="code-block-actions"]')
  await expect(codeActions).toHaveCSS("opacity", "0")
  await code.hover()
  await expect(codeActions).toHaveCSS("opacity", "1")
  await expect(code.getByTitle("Copy Code")).toBeVisible()
  await expect(code.getByTitle("Download Code")).toHaveCount(0)
  await expect(code.locator('[data-streamdown="code-block-body"]')).not.toContainText(/^1\s+Babylon Scene/m)
  const [codeBox, bodyBox] = await Promise.all([
    code.boundingBox(),
    code.locator('[data-streamdown="code-block-body"]').boundingBox(),
  ])
  expect(codeBox).not.toBeNull()
  expect(bodyBox).not.toBeNull()
  expect(bodyBox!.y - codeBox!.y).toBeLessThan(20)
})

test.describe("conversation file shortcuts", () => {
  // The delayed-response check must intercept the API request before the PWA
  // service worker, including WebKit's service-worker network path.
  test.use({ serviceWorkers: "block" })
  test("mobile conversation file shortcuts export all formats and recover from an invalid import", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const title = "Portable mobile conversation"
    const created = await (await page.request.post("/api/conversations", { data: { title } })).json()
    await page.goto(`/s/${created.conversation.id}`)
    const actions = page.getByRole("button", { name: `Actions for ${title}`, exact: true })
    await actions.click()
    const menu = page.getByRole("menu")
    await expect.poll(async () => (await menu.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(230)
    const menuBox = await menu.boundingBox()
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(390)
    for (const item of await menu.getByRole("menuitem").all()) {
      await expect.poll(async () => (await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await expect(item).toHaveCSS("white-space", "nowrap")
    }
    await page.getByRole("menuitem", { name: "Export conversation", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Export conversation", exact: true })
    let archive: Buffer | undefined
    for (const [label, extension] of [
      ["Markdown", "md"],
      ["JSON", "json"],
      ["archive", "magi"],
    ]) {
      const pending = page.waitForEvent("download")
      await dialog.getByRole("button", { name: `Export ${label}`, exact: true }).click()
      const download = await pending
      expect(download.suggestedFilename()).toBe(`conversation-${created.conversation.id}.${extension}`)
      const bytes = await readFile((await download.path())!)
      expect(bytes.length).toBeGreaterThan(0)
      if (extension === "magi") archive = bytes
    }
    await page.keyboard.press("Escape")
    await expect(actions).toBeFocused()
    await page.request.post("/__fresh")
    await page.goto("/")
    await page.getByRole("button", { name: "Open conversation index" }).click()
    await page.getByRole("button", { name: "Import conversation", exact: true }).click()
    const importer = page.getByRole("dialog", { name: "Import conversation", exact: true })
    await expect(importer.getByRole("button", { name: "Choose .magi file", exact: true })).toBeFocused()
    const input = importer.getByLabel("Restore conversation archive")
    await input.setInputFiles({ name: "invalid.magi", mimeType: "application/gzip", buffer: Buffer.from("invalid") })
    await expect(importer.getByRole("alert")).toBeVisible()
    await expect(importer.getByRole("button", { name: "Choose .magi file", exact: true })).toBeEnabled()
    await input.setInputFiles({ name: "valid.magi", mimeType: "application/gzip", buffer: archive! })
    await expect(importer).toHaveCount(0)
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
    await expect(page.getByRole("combobox", { name: "Message Magi" })).toBeFocused()

    let release!: () => void
    let received!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const ready = new Promise<void>((resolve) => {
      received = resolve
    })
    await page.route("**/api/conversations/restore", async (route) => {
      const response = await route.fetch()
      received()
      await held
      await route.fulfill({ response })
    })
    await page.getByRole("button", { name: "Open conversation index" }).click()
    await page.getByRole("button", { name: "Import conversation", exact: true }).click()
    await importer.getByLabel("Restore conversation archive").setInputFiles({
      name: "same.magi",
      mimeType: "application/gzip",
      buffer: archive!,
    })
    await ready
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Open conversation index" }).click()
    await page.getByRole("button", { name: "New conversation", exact: true }).click()
    const settled = page.waitForResponse("**/api/conversations/restore")
    release()
    await settled
    await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible()
    await expect(importer).toHaveCount(0)
    await expect(page).toHaveURL(/\/$/)
  })
})

test("research agent opens a child transcript during streaming and after reload", async ({
  page,
  context,
  browserName,
}, testInfo) => {
  if (browserName === "chromium")
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: application })
  await configure(page)
  const before = (await (await page.request.get(`${fixture}/metrics`)).json()).length
  const invalidEvent = page.locator('[role="alert"]').filter({ hasText: "Invalid conversation event" })

  await send(page, "task child admission fixture")
  const task = page.getByRole("region", { name: /Research agent/ })
  const parentFlow = task.locator("xpath=ancestor::article[contains(@class, 'assistant-flow')]")
  await expect(task).toBeVisible()
  await expect(parentFlow.locator(":scope > .assistant-message-footer > .message-meta")).toHaveCount(1)
  const agentLink = task.getByRole("link", { name: /Research agent/ })
  await expect(agentLink).toContainText("Working")
  await expect(agentLink).toHaveAttribute("href", /\/research\//)
  const desktopBounds = await agentLink.boundingBox()
  expect(desktopBounds).not.toBeNull()
  expect(desktopBounds!.width).toBeLessThan(400)
  await agentLink.click()
  await expect(page).toHaveURL(/\/s\/[^/]+\/research\/[^/]+$/)
  await expect(page.getByRole("heading", { name: "Fixture child research", exact: true })).toBeVisible()
  await expect(page.getByLabel("Research brief")).toBeVisible()
  await expect(page.getByLabel("Web research activity")).toBeVisible()
  await expect(page.locator('.assistant-flow-segment[data-streaming="true"]')).toContainText("Child fixture answer")
  await expect(page.getByLabel("Message Magi")).toHaveCount(0)
  await page.goBack()
  await expect(page.getByRole("region", { name: /Research agent/ })).toBeVisible()
  await page.getByRole("link", { name: /Research agent/ }).click()
  await expect(invalidEvent).toHaveCount(0)

  await page.request.get(`${fixture}/release`)
  await expect(
    page.getByText("Child fixture answer: Evidence from offline page reading", { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  const conversationId = new URL(page.url()).pathname.split("/")[2]
  await expect
    .poll(async () => {
      const current = await (await page.request.get(`/api/conversations/${conversationId}`)).json()
      return current.runs.map((run: { status: string }) => run.status)
    })
    .toEqual(["completed", "completed"])
  const snapshot = await (await page.request.get(`/api/conversations/${conversationId}`)).json()
  expect(snapshot.branches.filter((branch: { kind: string }) => branch.kind === "research")).toHaveLength(1)
  expect(snapshot.runs).toHaveLength(2)
  expect(snapshot.runs.every((run: { status: string }) => run.status === "completed")).toBe(true)
  expect((await (await page.request.get(`${fixture}/metrics`)).json()).length).toBe(before + 4)
  await expect(invalidEvent).toHaveCount(0)

  await page.reload()
  await expect(page.getByRole("heading", { name: "Fixture child research", exact: true })).toBeVisible()
  await expect(
    page.getByText("Child fixture answer: Evidence from offline page reading", { exact: true }),
  ).toBeVisible()
  await page.getByLabel("Web research activity").locator("summary").click()
  await expect(page.getByLabel("Web research activity")).toContainText("public.example/article")
  const back = page.getByRole("link", { name: "Back to conversation", exact: true })
  await expect(back).toBeInViewport()
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await page.screenshot({ path: testInfo.outputPath("research-detail-desktop.png"), animations: "disabled" })
  await page.getByRole("link", { name: "Back to conversation", exact: true }).click()
  const reloadedTask = page.getByRole("region", { name: "Research agent completed", exact: true })
  await expect(reloadedTask).toBeVisible()
  await expect(reloadedTask.getByRole("link", { name: /Research agent/ })).toContainText("Completed")
  await expect(reloadedTask).toHaveCount(1)
  await expect(page.getByText("Parent fixture final: research child completed", { exact: true })).toBeVisible()
  await parentFlow.hover()
  await parentFlow.getByRole("button", { name: "Copy response" }).click()
  await expect(parentFlow.getByRole("button", { name: "Copied" })).toBeVisible()
  if (browserName === "chromium")
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "Parent fixture final: research child completed",
    )
  expect((await (await page.request.get(`${fixture}/metrics`)).json()).length).toBe(before + 4)
  await expect(invalidEvent).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 844 })
  const mobileLink = reloadedTask.getByRole("link", { name: /Research agent/ })
  await expect(mobileLink).toBeVisible()
  const bounds = await mobileLink.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  await mobileLink.click()
  await expect(page.getByRole("heading", { name: "Fixture child research", exact: true })).toBeVisible()
  const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  const parentConversation = breadcrumb.getByRole("link", { name: snapshot.conversation.title, exact: true })
  await expect(parentConversation).toBeVisible()
  await expect(parentConversation).toHaveAttribute("href", `/s/${conversationId}`)
  await expect(
    page.locator(".chat-header").getByRole("link", { name: "Back to conversation", exact: true }),
  ).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 420 })
  const viewport = page.locator(".conversation-viewport")
  await viewport.evaluate((element) => {
    element.scrollTop = 0
  })
  await viewport.hover()
  await page.mouse.wheel(0, 40)
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await page.mouse.wheel(0, 1000)
  await expect(back).toBeInViewport()
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect((await back.boundingBox())!.width).toBeGreaterThanOrEqual(120)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: testInfo.outputPath("research-detail-mobile.png"), animations: "disabled" })
  await parentConversation.click()
  await expect(mobileLink).toBeFocused()
})

test("reload and cancellation never duplicate a provider call", async ({ page }) => {
  await configure(page)
  const before = (await (await page.request.get(`${fixture}/metrics`)).json()).length
  await send(page, "hold response")
  await expect(page.getByRole("button", { name: "Stop response" })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("button", { name: "Stop response" })).toBeVisible()
  await page.getByRole("button", { name: "Stop response" }).click()
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  await page.request.get(`${fixture}/release`)
  expect((await (await page.request.get(`${fixture}/metrics`)).json()).length).toBe(before + 1)
})

test("one local conversation adds session instructions without changing global or other servers", async ({
  page,
}, testInfo) => {
  const created = await page.request.post("/api/conversations", { data: { title: "Session instructions fixture" } })
  const { conversation } = (await created.json()) as { conversation: { id: string } }
  const other = await page.request.post("/api/conversations", { data: { title: "Other local session" } })
  const otherId = ((await other.json()) as { conversation: { id: string } }).conversation.id
  await page.request.patch("/api/chat/settings", { data: { globalSystemPrompt: "Global fixture rules" } })
  await page.goto(`/s/${conversation.id}`)
  await page.getByRole("button", { name: "Actions for Session instructions fixture" }).click()
  await page.getByRole("menuitem", { name: "Conversation settings" }).click()
  const dialog = page.getByRole("dialog", { name: "Conversation settings" })
  const session = dialog.getByRole("textbox", { name: "Session instructions" })
  await expect(session).toHaveValue("")
  await session.fill("Only this conversation")
  await dialog.getByRole("button", { name: "Save session instructions" }).click()
  const path = `/api/local/conversations/${conversation.id}/instructions`
  await expect
    .poll(async () => (await (await page.request.get(path)).json()).sessionPrompt)
    .toBe("Only this conversation")
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
    { width: 320, height: 480 },
    { width: 390, height: 320 },
  ]) {
    await page.setViewportSize(viewport)
    await expect(dialog).toHaveCSS("max-height", `${viewport.height - 32}px`)
    const bounds = (await dialog.boundingBox())!
    expect(bounds.x).toBeGreaterThanOrEqual(0)
    expect(bounds.y).toBeGreaterThanOrEqual(0)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width)
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height)
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    for (const control of await dialog.locator("input, select, textarea, button").all()) {
      await control.scrollIntoViewIfNeeded()
      await expect(control).toBeInViewport()
      const controlBounds = (await control.boundingBox())!
      expect(controlBounds.x).toBeGreaterThanOrEqual(bounds.x)
      expect(controlBounds.x + controlBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width)
    }
    await session.scrollIntoViewIfNeeded()
    await session.focus()
    await expect(session).toBeInViewport()
    await dialog.screenshot({
      path: testInfo.outputPath(`conversation-settings-${viewport.width}-${viewport.height}.png`),
    })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.getByRole("button", { name: "Actions for Session instructions fixture" }).click()
  await page.getByRole("menuitem", { name: "Conversation settings" }).click()
  await expect(session).toHaveValue("Only this conversation")
  expect(
    (await (await page.request.get(`/api/local/conversations/${otherId}/instructions`)).json()).sessionPrompt,
  ).toBeNull()
  expect((await page.request.get(`${secondary}${path}`)).status()).toBe(404)
  expect((await page.request.get(`http://127.0.0.1:${cloudPort}${path}`)).status()).toBe(404)
  await dialog.getByRole("button", { name: "Clear session instructions" }).click()
  await expect(session).toHaveValue("")
  expect((await (await page.request.get(path)).json()).sessionPrompt).toBeNull()
  expect((await (await page.request.get("/api/chat/settings")).json()).globalSystemPrompt).toBe("Global fixture rules")
  await page.request.patch("/api/chat/settings", { data: { globalSystemPrompt: null } })
})

test("settings shortcut and mobile dialog restore keyboard focus", async ({ page, browserName }) => {
  const mobileTitle = `Mobile focus check ${browserName}`
  await page.request.post("/api/conversations", { data: { title: mobileTitle } })
  await configure(page)
  await expect(page.locator(".model-trigger")).toContainText("fixture")
  await page.keyboard.press("ControlOrMeta+Comma")
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible()
  await expect(page.getByRole("tab", { name: "Providers" })).toBeFocused()
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "Open conversation index" }).click()
  const mobileThread = page.locator(".thread-row").filter({ hasText: mobileTitle })
  const [rowBox, linkBox] = await Promise.all([
    mobileThread.boundingBox(),
    mobileThread.getByRole("link").boundingBox(),
  ])
  expect(rowBox).not.toBeNull()
  expect(linkBox).not.toBeNull()
  expect(linkBox?.width).toBeCloseTo(rowBox?.width ?? 0)
  expect(linkBox?.height).toBeCloseTo(rowBox?.height ?? 0)
  await expect(mobileThread).toHaveCSS("user-select", "none")
  await expect(mobileThread.getByRole("button", { name: /^Actions for / })).toBeVisible()
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  const settings = page.getByRole("dialog", { name: "Settings" })
  await expect(settings).toHaveCount(1)
  await settings.getByRole("textbox", { name: "Search providers" }).fill("google")
  const provider = settings.getByRole("region", { name: "google", exact: true })
  const providerTrigger = provider.getByRole("button", { name: /Connect|Manage/ })
  await providerTrigger.click()
  const providerDialog = page.getByRole("dialog", { name: /google$/ })
  await expect(providerDialog.getByLabel("API key")).toBeFocused()
  await providerDialog.getByLabel("API key").fill("unsaved-secret")
  await providerDialog.getByRole("button", { name: "Cancel" }).click()
  await expect(providerDialog).toHaveCount(0)
  await expect(settings).toBeVisible()
  await expect(providerTrigger).toBeFocused()
  await providerTrigger.click()
  await expect(providerDialog.getByLabel("API key")).toHaveValue("")
  await expect(providerDialog.getByLabel("API key")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(providerDialog).toHaveCount(0)
  for (const connection of [
    { query: "exa", region: "Exa", dialog: /Exa$/ },
    { query: "openai", region: "openai", dialog: /OpenAI$/ },
  ]) {
    await settings.getByRole("textbox", { name: "Search providers" }).fill(connection.query)
    const row = settings.getByRole("region", { name: connection.region, exact: true })
    const trigger = row.getByRole("button", { name: /Connect|Manage/ })
    await trigger.click()
    const dialog = page.getByRole("dialog", { name: connection.dialog })
    await expect(dialog).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(settings).toBeVisible()
    await expect(trigger).toBeFocused()
  }
  await settings.getByRole("tab", { name: "Servers" }).click()
  await expect(settings.getByRole("textbox", { name: "Add server address" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Open conversation index" })).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  for (const action of ["Conversation settings", "Delete"]) {
    await page.getByRole("button", { name: "Open conversation index" }).click()
    await page.getByRole("link", { name: new RegExp(mobileTitle) }).click()
    await expect(page.getByRole("heading", { name: mobileTitle, exact: true })).toBeVisible()
    await page.getByRole("button", { name: `Actions for ${mobileTitle}`, exact: true }).click()
    await page.getByRole("menuitem", { name: action, exact: true }).click()
    await expect(page.getByRole("dialog")).toHaveCount(1)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("button", { name: `Actions for ${mobileTitle}` })).toBeFocused()
  }
})

test("sidebar hides an absent Topics heading and keeps empty topics navigable", async ({ page, browserName }) => {
  const created = await page.request.post("/api/conversations", { data: { title: "Sidebar group fixture" } })
  expect(created.ok()).toBe(true)
  const { conversation }: { conversation: { id: string } } = await created.json()
  const topicIds: string[] = []
  try {
    await page.goto("/")
    const sidebar = page.getByRole("navigation", { name: "Saved conversations" })
    await expect(sidebar.getByRole("link", { name: /Sidebar group fixture/ })).toBeVisible()
    await expect(sidebar.getByText("Topics", { exact: true })).toHaveCount(0)
    await expect(sidebar.getByRole("heading", { name: "Conversations", exact: true })).toBeVisible()
    await expect(sidebar.getByText(/^(Local conversations|Cloud conversations|Standalone)$/)).toHaveCount(0)
    const listBounds = await sidebar.boundingBox()
    const headingBounds = await sidebar.locator(".conversations-section > .index-label").boundingBox()
    expect(listBounds).not.toBeNull()
    expect(headingBounds).not.toBeNull()
    expect(headingBounds!.y - listBounds!.y).toBeLessThan(2)

    for (const title of ["Empty sidebar topic", "Mixed Case Notes"]) {
      const topicResponse = await page.request.post("/api/topics", { data: { title } })
      expect(topicResponse.ok()).toBe(true)
      const topic: { id: string } = await topicResponse.json()
      topicIds.push(topic.id)
    }
    await page.reload()
    await expect(sidebar.getByRole("heading", { name: "Topics", exact: true })).toBeVisible()
    const topicLink = sidebar.getByRole("link", { name: "Empty sidebar topic", exact: true })
    const topicRow = sidebar.locator(".topic-row").filter({ hasText: "Empty sidebar topic" })
    const topicActions = topicRow.getByRole("button", { name: "Actions for topic Empty sidebar topic", exact: true })
    await expect(topicLink).toBeVisible()
    await expect(topicLink).toHaveCSS("text-transform", "none")
    await expect(sidebar.getByRole("link", { name: "Mixed Case Notes", exact: true })).toHaveCSS(
      "text-transform",
      "none",
    )
    await expect(sidebar.getByRole("heading", { name: "Conversations", exact: true })).toBeVisible()
    const rows = await sidebar.locator(".topic-row").evaluateAll((elements) =>
      elements.map((element) => {
        const { top, bottom } = element.getBoundingClientRect()
        return { top, bottom }
      }),
    )
    expect(rows).toHaveLength(2)
    expect(rows[1]!.top - rows[0]!.bottom).toBeCloseTo(2)
    await page.getByRole("button", { name: "New conversation", exact: true }).hover()
    await expect(topicActions).toHaveCSS("opacity", "0")
    await topicLink.focus()
    await page.keyboard.press("Tab")
    await expect(topicActions).toBeFocused()
    await expect(topicActions).toHaveCSS("opacity", "1")
    // Safari's default keyboard navigation includes links with Option-Tab.
    await page.keyboard.press(browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab")
    await expect(topicLink).toBeFocused()
    await expect(topicActions).toHaveCSS("opacity", "1")
    await page.keyboard.press("Tab")
    await page.keyboard.press("Enter")
    await expect(page.getByRole("menuitem", { name: "Edit topic", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(topicActions).toBeFocused()
    await topicLink.click()
    await expect(topicLink).toHaveAttribute("aria-current", "page")
    const topicPaint = await topicRow.evaluate((element) => {
      const style = getComputedStyle(element)
      return { background: style.backgroundColor, radius: style.borderRadius, shadow: style.boxShadow }
    })
    const conversationLink = sidebar.getByRole("link", { name: /Sidebar group fixture/ })
    await conversationLink.click()
    await expect(conversationLink).toHaveAttribute("aria-current", "page")
    const conversationPaint = await sidebar
      .locator(".thread-row")
      .filter({ hasText: "Sidebar group fixture" })
      .evaluate((element) => {
        const style = getComputedStyle(element)
        return { background: style.backgroundColor, radius: style.borderRadius, shadow: style.boxShadow }
      })
    expect(topicPaint).toEqual(conversationPaint)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole("button", { name: "Open conversation index" }).click()
    await expect(topicActions).toHaveCSS("opacity", "1")
    expect((await topicActions.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    const [topicBounds, topicLinkBounds] = await Promise.all([topicRow.boundingBox(), topicLink.boundingBox()])
    expect(topicLinkBounds?.width).toBeCloseTo(topicBounds?.width ?? 0)
    expect(topicLinkBounds?.height).toBeCloseTo(topicBounds?.height ?? 0)
    await topicActions.click()
    await expect(page.getByRole("menuitem", { name: "Edit topic", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(topicActions).toBeFocused()
    await topicLink.click()
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Empty sidebar topic", level: 2, exact: true }),
    ).toBeVisible()
    await expect(page.getByText("Start the first conversation in this topic.", { exact: true })).toBeVisible()
    expect(new URL(page.url()).pathname).toBe(`/t/${topicIds[0]}`)

    for (const id of topicIds) expect((await page.request.delete(`/api/topics/${id}`)).ok()).toBe(true)
    topicIds.length = 0
    await page.goto("/")
    await page.getByRole("button", { name: "Open conversation index" }).click()
    await expect(sidebar.getByRole("link", { name: /Sidebar group fixture/ })).toBeVisible()
    await expect(sidebar.getByText("Topics", { exact: true })).toHaveCount(0)
    await expect(sidebar.getByRole("heading", { name: "Conversations", exact: true })).toBeVisible()
  } finally {
    for (const id of topicIds) await page.request.delete(`/api/topics/${id}`)
    await page.request.delete(`/api/conversations/${conversation.id}`)
  }
})

test("shows server identity and installs an API-safe application shell", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("data-appearance", "soft")
  await expect(page.locator("html")).toHaveAttribute("data-symbol", "m-counter")
  await expect(page.locator("html")).toHaveAttribute("data-wordmark", "precision")
  await expect(page.locator("html")).toHaveAttribute("data-color", "navy")
  await expect(page.locator(".composer")).toHaveCSS("border-radius", "14.4px")
  await expect(page.locator(".wordmark .brand-symbol")).toHaveCSS("color", "rgb(44, 79, 134)")
  await expect(page.locator(".magi-shell")).toHaveCSS("background-color", "rgb(255, 255, 255)")
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/icons/magi.svg")
  await expect(page.getByText("Conversation", { exact: true })).toHaveCount(0)
  expect((await page.locator(".chat-header").boundingBox())?.height).toBeLessThanOrEqual(60)
  await expect(page.getByRole("heading", { name: "Pick up the thread." })).toHaveCount(0)
  await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0)
  const manifest = await page.request.get("/manifest.webmanifest")
  expect(manifest.ok()).toBe(true)
  expect(await manifest.json()).toMatchObject({
    name: "Magi",
    display: "standalone",
    scope: "/",
    theme_color: "#ffffff",
    background_color: "#ffffff",
  })
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)

  const settings = await openSettingsSection(page, "Servers")
  await expect(settings).toContainText("http://127.0.0.1:4122")
  const address = page.getByRole("textbox", { name: "Add server address" })
  await address.fill("https://magi.example/path")
  await page.getByRole("button", { name: "Add and switch" }).click()
  await expect(page.getByRole("alert")).toContainText("without a path")
  await address.fill(new URL(page.url()).origin)
  await page.getByRole("button", { name: "Add and switch" }).click()
  await expect(settings).toBeVisible()
  await page.keyboard.press("Escape")

  await page.evaluate(() => fetch("/api/health"))
  await page.evaluate(async () => {
    await caches.delete("magi-shell-v2")
    const response = await fetch("/manifest.webmanifest?runtime-cache=1")
    await response.text()
  })
  await expect
    .poll(() => page.evaluate(async () => Boolean(await caches.match("/manifest.webmanifest?runtime-cache=1"))))
    .toBe(true)
  const cachedApiRequests = await page.evaluate(async () => {
    const requests = await Promise.all((await caches.keys()).map(async (name) => (await caches.open(name)).keys()))
    return requests.flat().filter((request) => new URL(request.url).pathname.startsWith("/api"))
  })
  expect(cachedApiRequests).toHaveLength(0)
})

test("default design retains the reasoning variant through prompt admission and reload", async ({ page }) => {
  await configure(page)
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /GPT fixture/ }).click()
  await expect(page.getByRole("button", { name: "Reasoning level: Default", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Reasoning level: Default", exact: true }).click()
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click()
  await expect(page.getByRole("button", { name: "Reasoning level: High", exact: true })).toBeVisible()

  await send(page, "Default brand reasoning variant fixture")
  await expect(page.getByText(/Offline GPT answer/)).toBeVisible()
  const conversationId = new URL(page.url()).pathname.split("/").at(-1)
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/conversations/${conversationId}`)
      const snapshot: { readonly runs: ReadonlyArray<{ readonly variant?: string; readonly status: string }> } =
        await response.json()
      return snapshot.runs[0]
    })
    .toMatchObject({ variant: "high", status: "completed" })

  await page.reload()
  await expect(page.getByRole("button", { name: "Reasoning level: High", exact: true })).toBeVisible()
  expect(new URL(page.url()).searchParams.has("designPreview")).toBe(false)
  await expect(page.locator("html")).toHaveAttribute("data-symbol", "m-counter")
  await expect(page.locator("html")).toHaveAttribute("data-color", "navy")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "Reasoning level: High", exact: true }).click()
  await page.getByRole("menuitemradio", { name: "Default", exact: true }).click()
  await expect(page.getByRole("button", { name: "Reasoning level: Default", exact: true })).toBeVisible()
  await expect(page.locator(".composer")).toHaveCSS("border-radius", "14.4px")
  await expect(page.locator(".composer-tools")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(page.locator(".send-button")).toHaveCSS("box-shadow", "none")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test("production application omits the run diagnostics control", async ({ page }) => {
  const response = await page.request.post("/api/conversations", { data: { title: "Production diagnostics gate" } })
  expect(response.ok()).toBe(true)
  const created = (await response.json()) as { conversation: { id: string } }
  await page.goto(`/s/${created.conversation.id}`)
  await page.getByRole("button", { name: "Actions for Production diagnostics gate", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Run diagnostics", exact: true })).toHaveCount(0)
  await expect(page.getByRole("menuitem", { name: "Conversation settings", exact: true })).toBeVisible()
})

test("switches between saved servers without navigating the application", async ({ page, browserName }) => {
  await page.goto("/")
  const applicationOrigin = new URL(page.url()).origin
  const primaryTitle = `Primary conversation ${browserName}`
  await page.request.post("/api/conversations", { data: { title: primaryTitle } })
  await page.goto("/")
  await expect(page.getByText(primaryTitle, { exact: true })).toBeVisible()
  await page.getByText(primaryTitle, { exact: true }).click()
  expect(new URL(page.url()).pathname).toMatch(/^\/s\//)

  await openSettingsSection(page, "Servers")
  await page.getByRole("textbox", { name: "Add server address" }).fill(secondary)
  await page.getByRole("button", { name: "Add and switch" }).click()

  await expect(page.locator(".conversation-index")).toContainText("Secondary Magi")
  expect(new URL(page.url()).origin).toBe(applicationOrigin)
  expect(new URL(page.url()).pathname).toBe("/")
  await expect(page.getByText(primaryTitle, { exact: true })).toHaveCount(0)

  await openSettingsSection(page, "Servers")
  await page.getByRole("button", { name: /Local Magi/ }).click()
  expect(new URL(page.url()).origin).toBe(applicationOrigin)
  await expect(page.getByText(primaryTitle, { exact: true })).toBeVisible()
})

test.describe("Firebase session server switching", () => {
  test.use({ serviceWorkers: "block" })

  test("connects at each cloud origin and restores its isolated Firebase session", async ({ page }) => {
    const cloudA = `http://127.0.0.1:${cloudPort}`
    const cloudB = `http://localhost:${cloudPort}`
    await page.request.delete(`${cloudA}/__reject-next-account`)
    const issuedAt = Math.floor(Date.now() / 1000)
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
    const idToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({
      aud: "magi-e2e",
      auth_time: issuedAt,
      email: "e2e@example.com",
      exp: issuedAt + 3600,
      iat: issuedAt,
      iss: "https://securetoken.google.com/magi-e2e",
      sub: "e2e-user",
      user_id: "e2e-user",
    })}.signature`
    let signIns = 0
    let customSignIns = 0
    let waitForCustomSignIn: Promise<void> | undefined
    const accountAuthorizations: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if ([cloudA, cloudB].includes(url.origin) && url.pathname === "/api/auth/account")
        accountAuthorizations.push(request.headers().authorization ?? "")
    })
    await page.context().route(/^https:\/\/identitytoolkit\.googleapis\.com\//, async (route) => {
      if (route.request().url().includes("accounts:lookup")) {
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            users: [
              {
                createdAt: String(issuedAt * 1000),
                displayName: "E2E User",
                email: "e2e@example.com",
                emailVerified: true,
                lastLoginAt: String(issuedAt * 1000),
                localId: "e2e-user",
                providerUserInfo: [],
              },
            ],
          }),
        })
        return
      }
      if (route.request().url().includes("accounts:signInWithPassword")) {
        signIns++
      }
      if (route.request().url().includes("accounts:signInWithCustomToken")) {
        customSignIns++
        await waitForCustomSignIn
      }
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          displayName: "E2E User",
          email: "e2e@example.com",
          expiresIn: "3600",
          idToken,
          localId: "e2e-user",
          refreshToken: "e2e-refresh-token",
          registered: true,
        }),
      })
    })
    await page.context().route(/^https:\/\/securetoken\.googleapis\.com\//, (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          access_token: idToken,
          expires_in: "3600",
          id_token: idToken,
          refresh_token: "e2e-refresh-token",
          token_type: "Bearer",
          user_id: "e2e-user",
        }),
      }),
    )
    await page.context().route(/^https:\/\/www\.googleapis\.com\/identitytoolkit\//, (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ authorizedDomains: ["127.0.0.1", "localhost"], projectId: "magi-e2e" }),
      }),
    )

    // Firebase popup grants are only used by cloud-hosted apps, not the local OAuth broker.
    await page.goto(`http://localhost:${process.env.MAGI_E2E_PORT ?? "4122"}`)
    const applicationOrigin = new URL(page.url()).origin
    await openSettingsSection(page, "Servers")
    await page.getByRole("textbox", { name: "Add server address" }).fill(cloudA)
    await page.getByRole("button", { name: "Add and switch" }).click()
    await expect(page.getByText("Cloud 127.0.0.1 requires an account before this app can connect.")).toBeVisible()
    await expect(page.locator(".conversation-index")).toContainText("Cloud 127.0.0.1")
    await expect(page.getByRole("heading", { name: "New conversation", exact: true })).toBeVisible()
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Pick up the thread." })).toHaveCount(0)
    await page.reload()
    await expect(page.getByText("Cloud 127.0.0.1 requires an account before this app can connect.")).toBeVisible()
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0)
    const cloudAPopupOpened = page.waitForEvent("popup")
    await page.getByRole("button", { name: "Open Cloud 127.0.0.1 sign-in", exact: true }).click()
    const cloudAPopup = await cloudAPopupOpened
    expect(new URL(cloudAPopup.url()).origin).toBe(cloudA)
    expect(cloudAPopup.url()).not.toContain("e2e-custom-token")
    await expect(cloudAPopup.getByRole("heading", { name: "Pick up the thread." })).toBeFocused()
    await cloudAPopup.getByLabel("Email").fill("e2e@example.com")
    await cloudAPopup.getByLabel("Password").fill("password")
    const cloudAPopupClosed = cloudAPopup.waitForEvent("close")
    await cloudAPopup.getByRole("button", { name: "Sign in", exact: true }).click()
    await cloudAPopupClosed
    await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
    expect(signIns).toBe(1)
    expect(customSignIns).toBe(1)

    await openSettingsSection(page, "Servers")
    await page.getByRole("textbox", { name: "Add server address" }).fill(cloudB)
    await page.getByRole("button", { name: "Add and switch" }).click()

    await expect(page.locator(".conversation-index")).toContainText("Cloud localhost")
    await expect(page.getByText("Cloud localhost requires an account before this app can connect.")).toBeVisible()
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0)
    await expect(page.getByRole("heading", { name: "Pick up the thread." })).toHaveCount(0)
    expect(new URL(page.url()).origin).toBe(applicationOrigin)
    expect(signIns).toBe(1)

    const cloudBPopupOpened = page.waitForEvent("popup")
    await page.getByRole("button", { name: "Open Cloud localhost sign-in", exact: true }).click()
    const cloudBPopup = await cloudBPopupOpened
    expect(new URL(cloudBPopup.url()).origin).toBe(cloudB)
    await expect(cloudBPopup.getByRole("heading", { name: "Pick up the thread." })).toBeFocused()
    await cloudBPopup.getByLabel("Email").fill("e2e@example.com")
    await cloudBPopup.getByLabel("Password").fill("password")
    const cloudBPopupClosed = cloudBPopup.waitForEvent("close")
    await cloudBPopup.getByRole("button", { name: "Sign in", exact: true }).click()
    await cloudBPopupClosed
    await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
    expect(signIns).toBe(2)
    expect(customSignIns).toBe(2)

    await openSettingsSection(page, "Servers")
    await page.getByRole("button", { name: /^Cloud 127\.0\.0\.1/ }).click()
    await expect(page.locator(".conversation-index")).toContainText("Cloud 127.0.0.1")
    await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
    expect(signIns).toBe(2)

    await openSettingsSection(page, "Servers")
    await page.getByRole("button", { name: /^Cloud localhost/ }).click()
    await expect(page.locator(".conversation-index")).toContainText("Cloud localhost")
    await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
    await page.request.post(`${cloudA}/__reject-next-account`)
    await openSettingsSection(page, "Servers")
    await page.getByRole("button", { name: /^Cloud 127\.0\.0\.1/ }).click()
    await expect(page.getByText("Cloud 127.0.0.1 requires an account before this app can connect.")).toBeVisible()

    const restoredPopupOpened = page.waitForEvent("popup")
    await page.getByRole("button", { name: "Open Cloud 127.0.0.1 sign-in", exact: true }).click()
    const restoredPopup = await restoredPopupOpened
    await restoredPopup.waitForEvent("close")
    await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
    expect(signIns).toBe(2)
    expect(customSignIns).toBe(3)

    await page.getByRole("button", { name: "Disconnect cloud account", exact: true }).click()
    await expect(page.getByText("Cloud 127.0.0.1 requires an account before this app can connect.")).toBeVisible()
    let releaseCustomSignIn: () => void = () => undefined
    waitForCustomSignIn = new Promise<void>((resolve) => {
      releaseCustomSignIn = resolve
    })
    const delayedPopupOpened = page.waitForEvent("popup")
    await page.getByRole("button", { name: "Open Cloud 127.0.0.1 sign-in", exact: true }).click()
    const delayedPopup = await delayedPopupOpened
    await delayedPopup.waitForEvent("close")
    await expect.poll(() => customSignIns).toBe(4)

    await openSettingsSection(page, "Servers")
    await page.getByRole("button", { name: /^Cloud localhost/ }).click()
    releaseCustomSignIn()
    await expect(page.locator(".conversation-index")).toContainText("Cloud localhost")
    await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
    expect(accountAuthorizations.length).toBeGreaterThan(0)
    expect(accountAuthorizations.every((value) => value === `Bearer ${idToken}`)).toBe(true)
  })
})

test("switching servers disconnects the view without replaying an active run", async ({ page }) => {
  await configure(page)
  const applicationOrigin = new URL(page.url()).origin
  const before = (await (await page.request.get(`${fixture}/metrics`)).json()).length
  await send(page, "hold response")
  await expect(page.getByRole("button", { name: "Stop response" })).toBeVisible()

  await openSettingsSection(page, "Servers")
  await page.getByRole("textbox", { name: "Add server address" }).fill(secondary)
  await page.getByRole("button", { name: "Add and switch" }).click()
  await expect(page.locator(".conversation-index")).toContainText("Secondary Magi")
  expect(new URL(page.url()).origin).toBe(applicationOrigin)

  await page.request.get(`${fixture}/release`)
  await openSettingsSection(page, "Servers")
  await page.getByRole("button", { name: /Local Magi/ }).click()
  await page.locator(".thread-row > a").first().click()
  await expect(page.getByText(/Offline (Gemini|GPT|Claude) answer/)).toBeVisible()
  expect((await (await page.request.get(`${fixture}/metrics`)).json()).length).toBe(before + 1)
})

test("accepted prompt with a lost HTTP response reconciles on reload", async ({ page }) => {
  await configure(page)
  const before = (await (await page.request.get(`${fixture}/metrics`)).json()).length
  await page.route("**/prompts", async (route) => {
    await route.fetch()
    await route.abort()
  })
  await send(page, "admission response lost")
  await expect.poll(async () => (await (await page.request.get(`${fixture}/metrics`)).json()).length).toBe(before + 1)
  await page.unroute("**/prompts")
  await page.reload()
  await expect(
    page
      .getByRole("region", { name: "Conversation transcript" })
      .locator(".transcript-message.is-user")
      .getByText("admission response lost", { exact: true }),
  ).toHaveCount(1)
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  expect((await (await page.request.get(`${fixture}/metrics`)).json()).length).toBe(before + 1)
})

test("provider setup and malformed archive recovery work through the UI", async ({ page }) => {
  await page.request.delete("/api/auth/google")
  await page.request.delete("/api/research")
  await page.goto("/")
  await openSettingsSection(page, "Providers")
  await page.getByRole("textbox", { name: "Search providers" }).fill("google")
  const provider = page.getByRole("region", { name: "google", exact: true })
  await provider.getByRole("button", { name: "Connect" }).click()
  const connection = page.getByRole("dialog", { name: "Connect google" })
  await connection.getByRole("textbox", { name: "API key" }).fill("offline-fixture")
  await connection.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(connection).toBeHidden()
  await expect(provider).toContainText("Connected")
  await page.getByRole("textbox", { name: "Search providers" }).fill("exa")
  const research = page.getByRole("region", { name: "Exa", exact: true })
  await research.getByRole("button", { name: "Connect" }).click()
  const researchConnection = page.getByRole("dialog", { name: "Connect Exa" })
  await researchConnection.getByLabel("Exa API key").fill("offline-fixture")
  await researchConnection.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(researchConnection).toBeHidden()
  await expect(research).toContainText("Connected")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeHidden()
  await openSettingsSection(page, "Import & export")
  await page
    .getByLabel("Restore conversation archive")
    .setInputFiles({ name: "broken.magi", mimeType: "application/gzip", buffer: Buffer.from("invalid") })
  await expect(page.getByRole("alert")).toContainText("Invalid")
  await expect(page.getByRole("button", { name: "Restore archive", exact: true })).toBeEnabled()
})

test("local OpenAI browser OAuth completes through the loopback callback", async ({ page }) => {
  await page.request.delete("/api/auth/openai")
  await page.goto("/")
  await openSettingsSection(page, "Providers")
  await page.getByRole("textbox", { name: "Search providers" }).fill("openai")

  const provider = page.getByRole("region", { name: "openai", exact: true })
  await provider.getByRole("button", { name: "Connect" }).click()
  const dialog = page.getByRole("dialog", { name: /OpenAI$/ })
  await dialog.getByRole("button", { name: /ChatGPT Pro\/Plus.*Browser/i }).click()

  const authorizationLink = dialog.getByRole("link", { name: /OpenAI/ })
  const authorizationUrl = new URL((await authorizationLink.getAttribute("href")) ?? "")
  expect(authorizationUrl.origin).toBe(fixture)
  expect(authorizationUrl.pathname).toBe("/oauth/authorize")

  const popupPromise = page.waitForEvent("popup")
  await authorizationLink.click()
  const popup = await popupPromise
  await popup.getByRole("link", { name: "Authorize fixture account" }).click()
  await expect(popup.getByRole("heading", { name: "Authorization successful" })).toBeVisible()
  await expect(dialog.getByText("OpenAI connected", { exact: true })).toBeVisible()

  const status = (await (await page.request.get("/api/providers")).json()) as {
    providers: Array<Record<string, unknown>>
  }
  expect(status.providers.find((item) => item.provider === "openai")).toMatchObject({
    provider: "openai",
    configured: true,
    source: "stored",
    authentication: "oauth",
  })
  expect(JSON.stringify(status)).not.toContain("e2e-oauth-access")
  expect(JSON.stringify(status)).not.toContain("e2e-oauth-refresh")
  if (!popup.isClosed()) await popup.close()
  await expect(dialog.getByRole("button", { name: "Remove saved credential" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(provider.getByRole("button", { name: "Manage" })).toBeVisible()
  await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
})
