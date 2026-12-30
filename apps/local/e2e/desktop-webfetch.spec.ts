import { test, expect, type Page } from "@playwright/test"

const home = `http://127.0.0.1:${process.env.MAGI_E2E_PORT ?? "4122"}`
const cloud = `http://127.0.0.1:${process.env.MAGI_E2E_CLOUD_PORT ?? "4126"}`

const settings = async (page: Page, section: "Servers" | "Providers") => {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  if (!(await dialog.isVisible())) await page.getByRole("button", { name: "Settings", exact: true }).click()
  await dialog.getByRole("tab", { name: section, exact: true }).click()
}

test.use({ serviceWorkers: "block" })

test("Desktop selection activates only the authenticated Cloud origin and shows page-reader availability", async ({
  page,
}) => {
  const selections: Array<string | null> = []
  let connected = true
  await page.request.delete(`${cloud}/__reject-next-account`)
  // The browser sees a Desktop capability and an existing private broker session. The
  // worker transport and OAuth refresh are exercised by the real HTTP integration tests.
  await page.route(`${home}/api/auth/config`, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ json: { ...(await response.json()), desktopWebfetch: true } })
  })
  await page.route(`${home}/api/auth/cloud/oauth/status?**`, (route) =>
    route.fulfill({ json: { status: "connected", expiresAt: Date.now() + 600_000 } }),
  )
  await page.route(`${home}/api/auth/cloud/oauth/token`, (route) =>
    route.fulfill({ json: { token: "e2e-desktop-access" } }),
  )
  await page.route(`${home}/api/auth/cloud/oauth?**`, (route) => route.fulfill({ status: 204 }))
  await page.route(`${home}/api/local/desktop/webfetch`, async (route) => {
    const body = route.request().postDataJSON() as { serverOrigin: string | null }
    expect(Object.keys(body)).toEqual(["serverOrigin"])
    expect(body.serverOrigin === null || body.serverOrigin === cloud).toBe(true)
    expect(route.request().headers().authorization).toBeUndefined()
    selections.push(body.serverOrigin)
    await route.fulfill({ status: 204 })
  })
  await page.route(`${cloud}/api/research`, (route) =>
    route.fulfill({
      json: {
        search: { provider: "exa", configured: false },
        pageReader: { desktopConnected: connected },
      },
    }),
  )
  await page.goto("/")
  await settings(page, "Servers")
  await page.getByRole("textbox", { name: "Add server address" }).fill(cloud)
  await page.getByRole("button", { name: "Add and switch" }).click()
  await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
  await expect.poll(() => selections.at(-1)).toBe(cloud)
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
  await settings(page, "Providers")
  await expect(
    page.getByText("Desktop connected - used for page reading; Cloud takes over if disconnected."),
  ).toBeVisible()
  connected = false
  await expect(page.getByText("Desktop offline - pages are read in Cloud.")).toBeVisible({ timeout: 10_000 })
  await expect(page.locator(".page-reader-state")).toHaveCount(0)

  await settings(page, "Servers")
  await page.getByRole("button", { name: /^Local Magi/ }).click()
  await expect.poll(() => selections.at(-1)).toBeNull()
  await settings(page, "Servers")
  await page.getByRole("button", { name: /^Cloud 127\.0\.0\.1/ }).click()
  await expect.poll(() => selections.at(-1)).toBe(cloud)
  const beforeReload = selections.length
  await page.reload()
  await expect.poll(() => selections.length).toBeGreaterThan(beforeReload)
  await expect.poll(() => selections.at(-1)).toBe(cloud)
  await page.getByRole("button", { name: "Disconnect cloud account", exact: true }).click()
  await expect.poll(() => selections.at(-1)).toBeNull()
  await expect(page.getByRole("heading", { name: "Sign in at Cloud 127.0.0.1" })).toBeVisible()
})

test("live page reader activity survives reload, shows Cloud fallback and clears after completion or cancellation", async ({
  page,
}) => {
  await page.request.delete(`${cloud}/__reject-next-account`)
  await page.route(`${home}/api/auth/cloud/oauth/status?**`, (route) =>
    route.fulfill({ json: { status: "connected", expiresAt: Date.now() + 600_000 } }),
  )
  await page.route(`${home}/api/auth/cloud/oauth/token`, (route) =>
    route.fulfill({ json: { token: "e2e-reader-access" } }),
  )
  await page.route(`${cloud}/api/research`, (route) =>
    route.fulfill({
      json: {
        search: { provider: "exa", configured: false },
        pageReader: { desktopConnected: true },
      },
    }),
  )
  await page.goto("/")
  await settings(page, "Servers")
  await page.getByRole("textbox", { name: "Add server address" }).fill(cloud)
  await page.getByRole("button", { name: "Add and switch" }).click()
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
  const created = await page.request.post(`${cloud}/__page-read-fixture`, { data: { state: "desktop-requested" } })
  const fixture = (await created.json()) as { conversationId: string; runId: string }
  await page.goto(`/s/${fixture.conversationId}`)
  await expect(page.locator(".page-reader-state")).toHaveText("")
  await page.request.post(`${cloud}/__page-read-fixture`, { data: { runId: fixture.runId, state: "desktop-reading" } })
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
  await expect(page.locator(".research-activity > summary")).toContainText("Reading public.example on Desktop")
  await page.reload()
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
  await page.screenshot({ path: test.info().outputPath("page-reader-desktop.png"), animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator(".page-reader-state")).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath("page-reader-mobile.png"), animations: "disabled" })
  await page.request.post(`${cloud}/__page-read-fixture`, { data: { runId: fixture.runId, state: "cloud-reading" } })
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
  await expect(page.locator(".research-activity > summary")).toContainText("in Cloud after Desktop fallback")
  await page.request.post(`${cloud}/__page-read-fixture`, {
    data: { runId: fixture.runId, state: "complete", execution: "cloud" },
  })
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
  await page.locator(".research-activity > summary").click()
  await expect(page.getByText("Read in Cloud", { exact: true })).toBeVisible()
  const second = (await (
    await page.request.post(`${cloud}/__page-read-fixture`, { data: { state: "desktop-reading" } })
  ).json()) as { conversationId: string; runId: string }
  await page.goto(`/s/${second.conversationId}`)
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
  await page.request.post(`${cloud}/__page-read-fixture`, { data: { runId: second.runId, state: "cancel" } })
  await expect(page.locator(".page-reader-state")).toHaveAttribute("aria-label", "Desktop connected")
})
