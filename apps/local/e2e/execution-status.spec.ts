import { expect, test } from "@playwright/test"

test.use({ serviceWorkers: "block" })

test("running conversations keep their indicator unclipped and surface activity on their topic", async ({ page }) => {
  const fixture = `http://127.0.0.1:${process.env.MAGI_E2E_FIXTURE_PORT ?? "4123"}`
  await page.request.put("/api/auth/google", { data: { type: "api", key: "offline-fixture" } })
  const topic = await (await page.request.post("/api/topics", { data: { title: "Active research topic" } })).json()
  const { conversation } = await (
    await page.request.post("/api/conversations", {
      data: { title: "A long conversation title that should leave room for the running indicator and date" },
    })
  ).json()
  try {
    await page.goto(`/s/${conversation.id}`)
    await page.locator(".model-trigger").click()
    await page.getByRole("option", { name: /Gemini fixture/ }).click()
    await page.getByRole("combobox", { name: "Message Magi" }).fill("hold response")
    await page.getByRole("button", { name: "Send message", exact: true }).click()
    const row = page.locator('.conversations-section .thread-row[data-active="true"]')
    await expect(row.locator(".working-mark")).toBeVisible()
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 })
      if (width === 320) await page.getByRole("button", { name: "Open conversation index" }).click()
      await expect(row.locator(".working-mark")).toBeVisible()
      // The dot's outer halo must fit every clipping ancestor, not just the dot itself.
      await expect
        .poll(() =>
          row.locator(".working-mark").evaluate((mark) => {
            const bounds = mark.getBoundingClientRect()
            const halo = Number.parseFloat(getComputedStyle(mark).boxShadow.split(" ").at(-1) ?? "0")
            for (let parent = mark.parentElement; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent)
              const clip = parent.getBoundingClientRect()
              if (style.overflowX !== "visible" && (bounds.left - halo < clip.left || bounds.right + halo > clip.right))
                return false
              if (style.overflowY !== "visible" && (bounds.top - halo < clip.top || bounds.bottom + halo > clip.bottom))
                return false
            }
            return true
          }),
        )
        .toBe(true)
    }
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.request.get(`${fixture}/release`)
    await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
    const moved = await page.request.patch(`/api/conversations/${conversation.id}`, { data: { topicId: topic.id } })
    expect(moved.ok()).toBe(true)
    await page.reload()
    await page.getByRole("combobox", { name: "Message Magi" }).fill("hold response")
    await page.getByRole("button", { name: "Send message", exact: true }).click()
    await expect(page.getByRole("button", { name: "Stop response" })).toBeVisible()
    await page.goto(`/t/${topic.id}`)
    const topicRow = page.locator(".topic-row").filter({ hasText: topic.title })
    await expect(topicRow.locator(".working-mark")).toBeVisible()
    await expect(topicRow).toHaveAttribute("data-working", "true")
    await expect(topicRow.getByRole("link")).toHaveAccessibleName(`${topic.title} Working`)
    await expect(page.locator(".topic-conversation-list .working-mark")).toBeVisible()
    await page.request.get(`${fixture}/release`)
    await expect(topicRow.locator(".working-mark")).toHaveCount(0, { timeout: 15_000 })
    await expect(topicRow).not.toHaveAttribute("data-working")
    await expect(page.locator(".topic-conversation-list .working-mark")).toHaveCount(0)
  } finally {
    await page.request.get(`${fixture}/release`)
    await page.request.delete(`/api/conversations/${conversation.id}`)
    await page.request.delete(`/api/topics/${topic.id}`)
  }
})

test("a delayed paused list response cannot overwrite a newer completed conversation snapshot", async ({ page }) => {
  await page.request.put("/api/auth/google", { data: { type: "api", key: "offline-fixture" } })
  await page.goto("/")
  await page.locator(".model-trigger").click()
  await page.getByRole("option", { name: /Gemini fixture/ }).click()
  const composer = page.getByRole("combobox", { name: "Message Magi" })
  await composer.fill("recoverable image failure fixture")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.locator(".recovery-strip")).toBeVisible()
  const selectedThread = page.locator('.thread-row[data-active="true"]')
  await expect(selectedThread.locator(".paused-mark")).toBeVisible()

  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let captured = false
  await page.route("**/api/conversations", async (route) => {
    if (route.request().method() !== "GET" || captured) return route.continue()
    const response = await route.fetch()
    captured = true
    await gate
    await route.fulfill({ response })
  })
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect.poll(() => captured).toBe(true)

  await page.getByRole("button", { name: "Edit message", exact: true }).click()
  await expect(page.locator(".recovery-strip")).toHaveCount(0)
  await expect(composer).toHaveValue("recoverable image failure fixture")
  await composer.fill("A successful replacement question")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  await expect(selectedThread.locator(".paused-mark")).toHaveCount(0)

  const response = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/conversations")
  release()
  await (await response).finished()
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  await expect(selectedThread.locator(".paused-mark")).toHaveCount(0)
  await page.reload()
  await expect(page.getByText(/Offline Gemini answer/)).toBeVisible()
  await expect(page.locator('.thread-row[data-active="true"] .paused-mark')).toHaveCount(0)
})
