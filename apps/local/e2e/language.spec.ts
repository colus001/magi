import { expect, test } from "@playwright/test"

test.use({ serviceWorkers: "block", locale: "en-US" })

test("switches all four UI languages without losing a draft or admitting a prompt", async ({ page }) => {
  const writes: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/(conversations|runs)/.test(request.url())) writes.push(request.url())
  })
  await page.goto("/")
  const draft = "Settings · 日本語 · 사용자 원문 {{title}}"
  await page.locator("#message-input").fill(draft)
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "General", exact: true }).click()
  for (const [locale, settings, general, close] of [
    ["ko", "설정", "일반", "닫기"],
    ["ja", "設定", "一般", "閉じる"],
    ["zh-Hans", "设置", "通用", "关闭"],
    ["en", "Settings", "General", "Close"],
  ]) {
    await page.locator("#magi-language").selectOption(locale)
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
    await expect(page.getByRole("dialog")).toHaveAccessibleName(settings)
    await expect(page.getByRole("tab", { name: general, exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(page.locator("#message-input")).toHaveValue(draft)
    await page.getByRole("button", { name: close, exact: true }).click()
    await expect(page.getByRole("button", { name: settings, exact: true })).toBeVisible()
    // Do not translate user-authored text, even when it matches a message key.
    await expect(page.locator("#message-input")).toHaveValue(draft)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole("button", { name: settings, exact: true }).click()
    await expect(page.getByRole("tab", { name: general, exact: true })).toBeVisible()
  }
  expect(writes).toEqual([])
  await page.locator("#magi-language").selectOption("ja")
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("lang", "ja")
  await expect(page.getByRole("button", { name: "設定", exact: true })).toBeVisible()
})

test("keeps the device language across explicit server changes", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "General", exact: true }).click()
  await page.locator("#magi-language").selectOption("ko")
  await page.getByRole("tab", { name: "서버", exact: true }).click()
  const secondary = `http://127.0.0.1:${process.env.MAGI_E2E_SECONDARY_PORT ?? "4125"}`
  await page.getByRole("textbox", { name: "서버 주소 추가" }).fill(secondary)
  await page.getByRole("button", { name: "추가 후 전환" }).click()
  await expect(page.locator("html")).toHaveAttribute("lang", "ko")
  await expect(page.locator("#message-input")).toHaveAttribute(
    "placeholder",
    "질문하거나, 탐색하거나, 생각을 이어가세요…",
  )
  expect(await page.evaluate(() => localStorage.getItem("magi.language"))).toBe("ko")
})

test("follows browser preference and accepts locale hints only on cloud authorization pages", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ locale: "ko-KR", serviceWorkers: "block" })
  const page = await context.newPage()
  try {
    await page.goto(`${baseURL}/?ui_locales=ja`)
    await expect(page.locator("html")).toHaveAttribute("lang", "ko")
    await page.getByRole("button", { name: "설정", exact: true }).click()
    await page.getByRole("tab", { name: "일반", exact: true }).click()
    await page.locator("#magi-language").selectOption("en")
    await expect(page.locator("html")).toHaveAttribute("lang", "en")
    await page.locator("#magi-language").selectOption("system")
    await expect(page.locator("html")).toHaveAttribute("lang", "ko")
    await page.goto(`${baseURL}/?magi-oauth=1&ui_locales=zh-Hans`)
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans")
    await expect(page.getByRole("heading")).toHaveText("此云授权请求无效。")
    await page.goto(`${baseURL}/?magi-oauth=1&ui_locales=__proto__`)
    await expect(page.locator("html")).toHaveAttribute("lang", "ko")
  } finally {
    await context.close()
  }
})
