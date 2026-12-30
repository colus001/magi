import { test, expect, type Page } from "@playwright/test"
import { pixelPng } from "./file-fixtures"

test.use({ serviceWorkers: "block" })
const setup = async (page: Page) => {
  await page.request.put("/api/auth/google", { data: { type: "api", key: "offline-fixture" } })
  await page.goto("/")
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
}

test("paused image prompt restores attachments through Undo, draft removal, Redo and replacement without reupload", async ({
  page,
}) => {
  await setup(page)
  let uploads = 0
  let deletions = 0
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (path === "/api/attachments" && request.method() === "POST") uploads++
    if (path.startsWith("/api/attachments/") && request.method() === "DELETE") deletions++
  })
  await page
    .getByLabel("Choose files to attach")
    .setInputFiles({ name: "restore.png", mimeType: "image/png", buffer: pixelPng })
  const composer = page.getByRole("combobox", { name: "Message Magi" })
  await composer.fill("recoverable image failure fixture")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.locator(".recovery-strip")).toBeVisible()
  await expect(page.locator(".recovery-strip")).not.toContainText("Paused at provider failure")
  const id = new URL(page.url()).pathname.split("/").at(-1)
  const original = await (await page.request.get(`/api/conversations/${id}`)).json()
  const attachmentId = original.messages[0].parts.find(
    (part: { content: { type: string } }) => part.content.type === "attachment",
  ).content.attachmentId
  await page.getByRole("button", { name: "Edit message", exact: true }).click()
  await expect(page.locator(".recovery-strip")).toHaveCount(0)
  await expect(composer).toHaveValue("recoverable image failure fixture")
  await expect(page.locator('.attachment-chip[data-status="ready"] img')).toBeVisible()
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled()
  await page.getByRole("button", { name: "Remove restore.png" }).click()
  await expect(page.locator(".attachment-chip")).toHaveCount(0)
  expect((await page.request.get(`/api/attachments/${attachmentId}`)).ok()).toBe(true)
  await page.getByRole("button", { name: "Redo", exact: true }).click()
  await expect(page.locator(".recovery-strip")).toBeVisible()
  await expect(page.locator(".transcript-message.is-user")).toContainText("restore.png")
  await page.getByRole("button", { name: "Edit message", exact: true }).click()
  await expect(page.locator('.attachment-chip[data-status="ready"]')).toHaveCount(1)
  await composer.fill("Analyze the restored image")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  expect(uploads).toBe(1)
  expect(deletions).toBe(0)
  const replaced = await (await page.request.get(`/api/conversations/${id}`)).json()
  const visiblePrompt = replaced.messages.find(
    (item: { message: { role: string; hidden?: boolean } }) => item.message.role === "user" && !item.message.hidden,
  )
  expect(
    visiblePrompt.parts.find((part: { content: { type: string } }) => part.content.type === "attachment").content
      .attachmentId,
  ).toBe(attachmentId)
  await page.reload()
  await expect(page.locator(".recovery-strip")).toHaveCount(0)
  await expect(page.locator(".transcript-message.is-user")).toHaveCount(1)
  await expect(page.locator(".transcript-message.is-user")).toContainText("restore.png")
})

test("selection starts upload before Enter; Enter visibly queues exactly one submission", async ({ page }) => {
  await setup(page)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let uploads = 0
  let prompts = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/prompts")) prompts++
  })
  await page.route("**/api/attachments", async (route) => {
    uploads++
    await gate
    await route.continue()
  })
  const before = (await (await page.request.get("/api/conversations")).json()).conversations.length
  await page
    .getByLabel("Choose files to attach")
    .setInputFiles({ name: "immediate.png", mimeType: "image/png", buffer: pixelPng })
  await expect.poll(() => uploads).toBe(1)
  expect(prompts).toBe(0)
  expect((await (await page.request.get("/api/conversations")).json()).conversations).toHaveLength(before)
  const composer = page.getByRole("combobox", { name: "Message Magi" })
  await composer.fill("Background upload Enter fixture")
  await composer.press("Enter")
  await expect(page.locator(".submission-status")).toContainText("Waiting for attachments")
  await expect(page.getByRole("button", { name: "Cancel pending send" })).toBeVisible()
  await expect(page.locator(".upload-spinner").first()).toBeVisible()
  await composer.press("Enter")
  expect(prompts).toBe(0)
  release()
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  expect(uploads).toBe(1)
  expect(prompts).toBe(1)
  await expect(page.locator(".transcript-message.is-user")).toHaveCount(1)
  await expect(composer).toHaveValue("")
})

test("cancel pending send keeps text and completed background uploads for the next Enter", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setup(page)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let uploads = 0
  let prompts = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/prompts")) prompts++
  })
  await page.route("**/api/attachments", async (route) => {
    uploads++
    await gate
    await route.continue()
  })
  await page
    .getByLabel("Choose files to attach")
    .setInputFiles({ name: "cancel.png", mimeType: "image/png", buffer: pixelPng })
  const composer = page.getByRole("combobox", { name: "Message Magi" })
  await composer.fill("Cancel waiting fixture")
  await composer.press("Enter")
  await page.getByRole("button", { name: "Cancel pending send" }).click()
  await expect(composer).toHaveValue("Cancel waiting fixture")
  expect(prompts).toBe(0)
  release()
  await expect(page.locator('.attachment-chip[data-status="ready"]')).toHaveCount(1)
  await composer.press("Enter")
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  expect(uploads).toBe(1)
  expect(prompts).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test("failed background upload is retried explicitly and never mistaken for prompt delivery", async ({ page }) => {
  await setup(page)
  let uploads = 0
  let prompts = 0
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/prompts")) prompts++
  })
  await page.route("**/api/attachments", async (route) => {
    uploads++
    if (uploads === 1)
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "upload_unavailable", message: "Fixture upload failed" } }),
      })
    return route.continue()
  })
  await page
    .getByLabel("Choose files to attach")
    .setInputFiles({ name: "retry.png", mimeType: "image/png", buffer: pixelPng })
  await expect(page.locator('.attachment-chip[data-status="failed"]')).toHaveCount(1)
  expect(prompts).toBe(0)
  await page.getByRole("button", { name: "Retry retry.png" }).click()
  await expect(page.locator('.attachment-chip[data-status="ready"]')).toHaveCount(1)
  const composer = page.getByRole("combobox", { name: "Message Magi" })
  await composer.fill("Explicit upload retry fixture")
  await composer.press("Enter")
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  expect(uploads).toBe(2)
  expect(prompts).toBe(1)
  await expect(page.getByText("Prompt delivery could not be confirmed", { exact: false })).toHaveCount(0)
})
