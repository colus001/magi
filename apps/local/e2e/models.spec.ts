import { expect, test } from "@playwright/test"

// WebKit bypasses page.route once the PWA service worker controls the page.
test.use({ serviceWorkers: "block" })

test.beforeEach(async ({ page }) => {
  for (const provider of ["google", "openai", "anthropic"])
    expect(
      (await page.request.put(`/api/auth/${provider}`, { data: { type: "api", key: "offline-fixture" } })).ok(),
    ).toBe(true)
})

test("council model choices save and survive reopening settings after reload", async ({ page }) => {
  expect((await page.request.patch("/api/chat/settings", { data: { magi: null } })).ok()).toBe(true)
  await page.goto("/")
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "Magi", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Magi", exact: true })
  for (const persona of ["MELCHIOR", "BALTHASAR", "CASPER"]) {
    await panel
      .getByRole("group", { name: new RegExp(persona) })
      .locator(".model-trigger")
      .click()
    const search = page.getByRole("combobox", { name: "Search models" })
    await search.fill("GPT fixture")
    await search.press("Enter")
  }
  await panel.getByRole("button", { name: "Save council", exact: true }).click()
  await expect(panel.getByRole("status")).toHaveText("Council saved. Changes apply to the next review.")
  await page.reload()
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "Magi", exact: true }).click()
  for (const trigger of await panel.locator(".model-trigger").all()) await expect(trigger).toContainText("GPT fixture")
})

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 390, height: 600 },
]) {
  test(`council model list scrolls inside settings at ${viewport.width}px`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.route("**/api/catalog**", async (route) => {
      const response = await route.fetch()
      const catalog = await response.json()
      const openai = catalog.providers.find((provider: { id: string }) => provider.id === "openai")
      openai.models = Array.from({ length: 60 }, (_, index) => ({
        ...openai.models[0],
        id: `scroll-fixture-${index}`,
        name: `Scroll fixture ${index.toString().padStart(2, "0")}`,
      }))
      await route.fulfill({ json: catalog })
    })
    await page.goto("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("tab", { name: "Magi", exact: true }).click()
    await page.setViewportSize(viewport)
    const panel = page.getByRole("tabpanel", { name: "Magi", exact: true })
    await panel.locator(".model-trigger").first().click()
    const search = page.getByRole("combobox", { name: "Search models" })
    await search.fill("Scroll fixture")
    const options = page.getByRole("listbox", { name: "Available models" })
    const panelScroll = await panel.evaluate((element) => element.scrollTop)
    await options.hover()
    await page.mouse.wheel(0, 500)
    await expect.poll(() => options.evaluate((element) => element.scrollTop)).toBeGreaterThan(100)
    expect(await panel.evaluate((element) => element.scrollTop)).toBe(panelScroll)
    if (browserName === "chromium") {
      await search.press("Home")
      await expect.poll(() => options.evaluate((element) => element.scrollTop)).toBeLessThan(50)
      const session = await page.context().newCDPSession(page)
      await session.send("Emulation.setTouchEmulationEnabled", { enabled: true })
      const listBounds = (await options.boundingBox())!
      const beforeTouch = await options.evaluate((element) => element.scrollTop)
      const x = listBounds.x + listBounds.width / 2
      const y = listBounds.y + listBounds.height / 2
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      for (let step = 1; step <= 8; step++) {
        await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 20 }] })
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await session.send("Emulation.setTouchEmulationEnabled", { enabled: false })
      await session.detach()
      await expect.poll(() => options.evaluate((element) => element.scrollTop)).toBeGreaterThan(beforeTouch)
      expect(await panel.evaluate((element) => element.scrollTop)).toBe(panelScroll)
    }
    const popover = page.locator(".model-popover")
    const bounds = await popover.boundingBox()
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
    await search.press("End")
    await expect(options.getByRole("option", { name: /Scroll fixture 59/ })).toBeInViewport()
    await search.press("Escape")
    await expect(popover).toHaveCount(0)
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible()
    await expect(panel.locator(".model-trigger").first()).toBeFocused()
  })
}

test("model facts follow keyboard selection and usage details work on desktop and mobile", async ({ page }) => {
  await page.route("**/api/catalog**", async (route) => {
    const response = await route.fetch()
    const catalog = await response.json()
    const openai = catalog.providers.find((provider: { id: string }) => provider.id === "openai")
    openai.models[0].contextWindow = 100000
    openai.models[0].maxInputTokens = 90000
    openai.models[0].maxOutputTokens = 10000
    openai.models[0].pricing = { input: 2, output: 4 }
    await route.fulfill({ json: catalog })
  })
  await page.goto("/")
  await page.locator(".model-trigger").click()
  const search = page.getByRole("combobox", { name: "Search models" })
  await search.fill("GPT fixture")
  await expect(page.getByRole("region", { name: "Model information" })).toContainText("100,000")
  await expect(page.getByRole("region", { name: "Model information" })).toContainText("10,000")
  await expect(page.getByRole("region", { name: "Model information" })).toContainText("90,000")
  await search.press("Enter")
  const composer = page.getByRole("combobox", { name: "Message Magi" })
  await composer.fill("Usage facts fixture")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.getByText(/Offline GPT answer/)).toBeVisible()
  await page.getByRole("button", { name: /^Conversation usage/ }).focus()
  const details = page.getByRole("region", { name: "Conversation usage details" })
  await expect(details).toContainText("100,000")
  await expect(details).toContainText("Cumulative tokens")
  await expect(details).toContainText("Context used")
  await expect(details).toContainText("Last request tokens")
  await expect(details).toContainText("Response model")
  await expect(
    details
      .locator("dt")
      .filter({ hasText: /^Last request tokens$/ })
      .locator("+ dd"),
  ).toHaveText("2")
  await page.keyboard.press("Escape")
  await expect(details).toHaveCount(0)
  await page.locator(".model-trigger").click()
  await search.fill("Gemini fixture")
  await search.press("Enter")
  await composer.focus()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: /^Conversation usage/ }).click()
  await expect(details).toBeVisible()
  await expect(details).toContainText("100,000")
  await expect(details).toContainText("openai / gpt-fixture")
  const bounds = await details.boundingBox()
  expect(bounds?.x).toBeGreaterThanOrEqual(0)
  expect(bounds && bounds.x + bounds.width).toBeLessThanOrEqual(390)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

for (const [platform, modifier, otherModifier] of [
  ["MacIntel", "Meta", "Control"],
  ["Win32", "Control", "Meta"],
]) {
  test(`model shortcut opens search and restores the composer caret on ${platform}`, async ({ page }) => {
    await page.addInitScript((platform) => Object.defineProperty(navigator, "platform", { value: platform }), platform)
    await page.goto("/")
    const composer = page.getByRole("combobox", { name: "Message Magi" })
    await composer.fill("A draft to keep")
    await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(2, 7, "backward"))
    await page.keyboard.press(`${otherModifier}+'`)
    await expect(page.getByRole("combobox", { name: "Search models" })).toHaveCount(0)
    await page.keyboard.press(`${modifier}+Shift+'`)
    await expect(page.getByRole("combobox", { name: "Search models" })).toHaveCount(0)
    await page.keyboard.press(`${modifier}+'`)
    const search = page.getByRole("combobox", { name: "Search models" })
    await expect(search).toBeFocused()
    await search.fill("GPT fixture")
    await search.press("ArrowDown")
    await search.press("Enter")
    await expect(page.locator(".model-trigger")).toContainText("GPT fixture")
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue("A draft to keep")
    expect(
      await composer.evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
        element.selectionDirection,
      ]),
    ).toEqual([2, 7, "backward"])
    await page.keyboard.press(`${modifier}+'`)
    await expect(search).toHaveValue("")
    await search.press("Escape")
    await expect(composer).toBeFocused()
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible()
    await page.keyboard.press(`${modifier}+'`)
    await expect(search).toHaveCount(0)
  })
}

test("refreshes model choices on opening and focus, retaining the last list on transport failure", async ({ page }) => {
  let newest = false
  let fail = false
  let calls = 0
  let forcedCalls = 0
  await page.route("**/api/catalog**", async (route) => {
    calls++
    if (new URL(route.request().url()).searchParams.get("refresh") === "1") forcedCalls++
    if (fail)
      return route.fulfill({
        status: 503,
        json: { error: { code: "fixture_unavailable", message: "Fixture unavailable" } },
      })
    const response = await route.fetch()
    const catalog = await response.json()
    if (newest) {
      const openai = catalog.providers.find((provider: { id: string }) => provider.id === "openai")
      openai.models.push({
        ...openai.models[0],
        id: "brand-new-fixture",
        name: "Brand new fixture",
        releaseDate: "2026-10-02",
      })
    }
    await route.fulfill({ json: catalog })
  })
  await page.goto("/")
  await expect(page.locator(".model-trigger")).toContainText("fixture")
  newest = true
  await page.locator(".model-trigger").click()
  const option = page.getByRole("option", { name: /Brand new fixture/ })
  await expect(option).toBeVisible()
  await page.getByRole("combobox", { name: "Search models" }).press("Escape")
  const beforeFocus = calls
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect.poll(() => calls).toBeGreaterThan(beforeFocus)
  fail = true
  await page.locator(".model-trigger").click()
  await expect(page.getByText("Model list may be out of date.")).toBeVisible()
  await expect(option).toBeVisible()
  fail = false
  const beforeForce = forcedCalls
  await page.getByRole("button", { name: "Refresh models" }).click()
  await expect(page.getByText("Model list may be out of date.")).toHaveCount(0)
  await expect.poll(() => forcedCalls).toBeGreaterThan(beforeForce)
})

test("shows a discovered ChatGPT model absent from the public catalog and only its reasoning levels", async ({
  page,
}) => {
  await page.route("**/api/providers", async (route) => {
    const response = await route.fetch()
    const status = await response.json()
    status.providers.find((provider: { provider: string }) => provider.provider === "openai").authentication = "oauth"
    await route.fulfill({ json: status })
  })
  await page.route("**/api/catalog", async (route) => {
    const response = await route.fetch()
    const catalog = await response.json()
    const openai = catalog.providers.find((provider: { id: string }) => provider.id === "openai")
    openai.models = [
      {
        ...openai.models[0],
        id: "new-account-model",
        name: "New ChatGPT model",
        reasoningVariants: ["medium", "xhigh"],
      },
    ]
    openai.modelAvailability = { source: "chatgpt", fetchedAt: catalog.fetchedAt, stale: false }
    await route.fulfill({ json: catalog })
  })
  await page.goto("/")
  await page.locator(".model-trigger").click()
  await expect(page.getByRole("option", { name: /GPT fixture/ })).toHaveCount(0)
  await page.getByRole("option", { name: /New ChatGPT model/ }).click()
  await page.getByRole("button", { name: "Reasoning level: Default" }).click()
  await expect(page.getByRole("menuitemradio", { name: "Extra high" })).toBeVisible()
  await expect(page.getByRole("menuitemradio", { name: "Low", exact: true })).toHaveCount(0)
})
