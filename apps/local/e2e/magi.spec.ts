import { expect, test } from "@playwright/test"
import type { ConversationSnapshot } from "@magi/chat/contracts"

test.use({ serviceWorkers: "block" })

test("per-persona approval settings stay compact and preserve earlier council defaults", async ({ page }, testInfo) => {
  await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
  const member = { model: { provider: "openai", model: "gpt-fixture", protocol: "responses" } }
  const configured = await page.request.patch("/api/chat/settings", {
    data: { magi: { approvalStrictness: "strict", melchior: member, balthasar: member, casper: member } },
  })
  expect(configured.ok()).toBe(true)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto("/")
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "Magi", exact: true }).click()
  const panel = page.getByRole("tabpanel", { name: "Magi", exact: true })
  for (const persona of ["MELCHIOR", "BALTHASAR", "CASPER"])
    await expect(
      panel.getByRole("button", { name: `${persona} · Approval strictness: Strict`, exact: true }),
    ).toBeVisible()
  for (const [persona, level] of [
    ["MELCHIOR", "Lenient"],
    ["BALTHASAR", "Balanced"],
  ]) {
    await panel.getByRole("button", { name: `${persona} · Approval strictness: Strict`, exact: true }).click()
    await page.getByRole("menuitemradio", { name: level!, exact: true }).click()
  }
  await panel.getByRole("button", { name: "Save council", exact: true }).click()
  await expect(panel.getByRole("status")).toHaveText("Council saved. Changes apply to the next review.")
  await page.reload()
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "Magi", exact: true }).click()
  const values = [
    ["MELCHIOR", "Lenient"],
    ["BALTHASAR", "Balanced"],
    ["CASPER", "Strict"],
  ] as const
  for (const [persona, level] of values)
    await expect(
      panel.getByRole("button", { name: `${persona} · Approval strictness: ${level}`, exact: true }),
    ).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("approval-desktop.png"), animations: "disabled" })
  const analyst = panel.getByRole("button", { name: "MELCHIOR · Approval strictness: Lenient", exact: true })
  await analyst.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menuitemradio", { name: "Lenient", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  )
  await page.screenshot({ path: testInfo.outputPath("approval-menu.png"), animations: "disabled" })
  await page.keyboard.press("Escape")
  await expect(analyst).toBeFocused()
  for (const width of [900, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await panel.evaluate((element) => {
      element.scrollTop = 0
    })
    await page.screenshot({ path: testInfo.outputPath(`approval-${width}.png`), animations: "disabled" })
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    for (const trigger of await panel.locator(".magi-strictness-trigger").all()) {
      const box = await trigger.boundingBox()
      const bounds = await panel.boundingBox()
      expect(box!.height).toBeLessThan(65)
      expect(box!.x).toBeGreaterThanOrEqual(bounds!.x + 16)
      expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width - 16)
    }
  }
})

test("configure three personas, summon on an answer, reload a question, and preserve dissent", async ({
  page,
  browserName,
}, testInfo) => {
  // This scenario spans setup, both viewports, clarification, reload, and result screenshots.
  test.slow()
  for (const provider of ["google", "openai", "anthropic"])
    expect(
      (await page.request.put(`/api/auth/${provider}`, { data: { type: "api", key: "offline-fixture" } })).ok(),
    ).toBe(true)
  await page.request.patch("/api/chat/settings", { data: { magi: null } })
  await page.goto("/")
  await page.locator(".composer .model-trigger").click()
  const search = page.getByRole("combobox", { name: "Search models" })
  await search.fill("GPT fixture")
  await search.press("Enter")
  await page.getByRole("combobox", { name: "Message Magi" }).fill("Magi council business decision fixture")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(
    page.locator(".assistant-flow-content").getByText("Start immediately without validating demand.", { exact: true }),
  ).toBeVisible()
  const reviewAction = page.getByRole("button", { name: "Review with MAGI", exact: true })
  await expect(reviewAction).toBeEnabled()
  await reviewAction.click()
  const introduction = page.getByRole("dialog", { name: "One answer. Three perspectives.", exact: true })
  await expect(introduction).toBeVisible()
  for (const persona of ["MELCHIOR", "BALTHASAR", "CASPER"])
    await expect(introduction.getByText(persona, { exact: true })).toBeVisible()
  await expect(introduction).toContainText("If all three agree, your answer stays unchanged.")
  await expect(introduction).toContainText("Reviews make additional model calls.")
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(introduction.getByRole("button", { name: "Set up MAGI", exact: true })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath("magi-introduction-mobile.png"), animations: "disabled" })
  await introduction.getByRole("button", { name: "Not now", exact: true }).click()
  await expect(reviewAction).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 720 })
  await reviewAction.click()
  await introduction.getByRole("button", { name: "Set up MAGI", exact: true }).click()
  await expect(page.getByRole("tab", { name: "Magi", exact: true })).toHaveAttribute("aria-selected", "true")
  const panel = page.getByRole("tabpanel", { name: "Magi", exact: true })
  await expect(panel.getByRole("heading", { name: "Magi", exact: true })).toBeVisible()
  await panel.getByText("How MAGI works", { exact: true }).click()
  await expect(panel.getByText(/If all three agree/)).toBeVisible()
  await panel.getByText("How MAGI works", { exact: true }).click()
  await panel.getByRole("button", { name: "Save council", exact: true }).scrollIntoViewIfNeeded()
  await expect(panel.getByRole("button", { name: "Save council", exact: true })).toBeInViewport()
  await panel.evaluate((element) => {
    element.scrollTop = 0
  })
  await page.screenshot({ path: testInfo.outputPath("magi-settings-empty.png"), animations: "disabled" })
  for (const [persona, model] of [
    ["MELCHIOR", "GPT fixture"],
    ["BALTHASAR", "Claude fixture"],
    ["CASPER", "Gemini fixture"],
  ]) {
    const fieldset = page.getByRole("group", { name: new RegExp(persona!) })
    await fieldset.locator(".model-trigger").click()
    await search.fill(model!)
    await search.press("Enter")
  }
  const analyst = panel.getByRole("group", { name: /MELCHIOR/ })
  await analyst.getByRole("button", { name: "Reasoning level: Default", exact: true }).click()
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click()
  for (const [persona, level] of [
    ["MELCHIOR", "Strict"],
    ["BALTHASAR", "Lenient"],
    ["CASPER", "Balanced"],
  ]) {
    const member = panel.getByRole("group", { name: new RegExp(persona!) })
    await member.getByRole("button", { name: new RegExp(`${persona} · Approval strictness:`) }).click()
    await page.getByRole("menuitemradio", { name: level!, exact: true }).click()
  }
  await analyst.locator(".model-trigger").click()
  await search.fill("Claude fixture")
  await search.press("Enter")
  await expect(analyst.getByRole("button", { name: "Reasoning level: Default", exact: true })).toBeDisabled()
  await expect(
    analyst.getByRole("button", { name: "MELCHIOR · Approval strictness: Strict", exact: true }),
  ).toBeVisible()
  await analyst.locator(".model-trigger").click()
  await search.fill("GPT fixture")
  await search.press("Enter")
  await analyst.getByRole("button", { name: "Reasoning level: Default", exact: true }).click()
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click()
  await panel.evaluate((element) => {
    element.scrollTop = 0
  })
  await page.screenshot({ path: testInfo.outputPath("magi-settings-selected.png"), animations: "disabled" })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.screenshot({ path: testInfo.outputPath("magi-settings-desktop.png"), animations: "disabled" })
  await analyst.getByRole("button", { name: "MELCHIOR · Approval strictness: Strict", exact: true }).click()
  await expect(page.getByRole("menuitemradio", { name: "Strict", exact: true })).toHaveAttribute("aria-checked", "true")
  await page.screenshot({ path: testInfo.outputPath("magi-strictness-menu.png"), animations: "disabled" })
  await page.keyboard.press("Escape")
  await expect(
    analyst.getByRole("button", { name: "MELCHIOR · Approval strictness: Strict", exact: true }),
  ).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 720 })
  for (const control of await panel.locator(".magi-strictness-trigger").all()) {
    const box = await control.boundingBox()
    expect(box!.height).toBeLessThan(60)
    expect(box!.width).toBeLessThan(360)
  }
  expect(await panel.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft))).toBeGreaterThan(
    16,
  )
  const analystInstructions = analyst.getByRole("textbox", { name: "MELCHIOR additional instructions" })
  await analyst.locator("summary").focus()
  await page.keyboard.press("Enter")
  await analystInstructions.fill("Distinguish verified facts from assumptions. Highlight missing evidence.")
  await panel.evaluate((element) => {
    element.scrollTop = 0
  })
  await page.screenshot({ path: testInfo.outputPath("magi-settings-expanded.png"), animations: "disabled" })
  await analyst.getByRole("button", { name: "Reset instructions", exact: true }).click()
  await expect(analystInstructions).toHaveValue("")
  await expect(analyst.locator(".model-trigger")).toContainText("GPT fixture")
  await expect(analyst.getByRole("button", { name: "Reasoning level: High", exact: true })).toBeVisible()
  await analyst.locator("summary").click()
  await page.setViewportSize({ width: 390, height: 844 })
  await panel.evaluate((element) => {
    element.scrollTop = 0
  })
  await page.screenshot({ path: testInfo.outputPath("magi-settings-mobile.png"), animations: "disabled" })
  await analyst.locator("summary").click()
  await expect(analystInstructions).toBeVisible()
  await analystInstructions.fill("Consider uncertainty and explain what would change the conclusion.")
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await panel.evaluate((element) => {
    element.scrollTop = 0
  })
  await page.screenshot({ path: testInfo.outputPath("magi-settings-expanded-mobile.png"), animations: "disabled" })
  await analyst.locator("summary").click()
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByRole("button", { name: "Save council", exact: true }).click()
  await expect(page.getByText("Council saved. Changes apply to the next review.")).toBeVisible()
  expect(await (await page.request.get("/api/chat/settings")).json()).toMatchObject({
    magi: {
      melchior: { variant: "high", approvalStrictness: "strict" },
      balthasar: { approvalStrictness: "lenient" },
      casper: { approvalStrictness: "balanced" },
    },
  })
  await page.screenshot({ path: testInfo.outputPath("magi-settings.png"), animations: "disabled" })
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Review with MAGI", exact: true })).toBeFocused()
  await expect(page.getByRole("region", { name: "MAGI review" })).toHaveCount(0)
  await page.reload()
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "Magi", exact: true }).click()
  await expect(panel.getByRole("heading", { name: "Magi", exact: true })).toBeVisible()
  await expect(analyst.getByRole("button", { name: "Reasoning level: High", exact: true })).toBeVisible()
  await expect(
    analyst.getByRole("button", { name: "MELCHIOR · Approval strictness: Strict", exact: true }),
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Review with MAGI", exact: true }).click()
  const question = page.getByRole("textbox", { name: "Which priority should guide the council?" })
  await expect(question).toBeVisible({ timeout: 30_000 })
  await page.reload()
  await expect(question).toBeVisible({ timeout: 30_000 })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole("button", { name: "Preserve stability", exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("magi-question-mobile.png"), animations: "disabled" })
  await page.getByRole("button", { name: "Preserve stability", exact: true }).click()
  await expect(
    page
      .locator(".assistant-flow-content")
      .getByText("MAGI recommends validating demand before committing.", { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText("The unconditional recommendation was replaced with a demand-validation step.", { exact: true }),
  ).toHaveCount(0)
  const completedCouncil = page.getByRole("region", { name: "MAGI review" })
  await expect(completedCouncil.getByText("Judgment withheld", { exact: true })).toBeVisible()
  await expect(completedCouncil.getByText("Your clarification", { exact: false })).toBeVisible()
  await expect(completedCouncil.locator(".magi-approval-counts")).toContainText("2 approved")
  const metrics: Array<{ body: string }> = await (
    await page.request.get(`http://127.0.0.1:${process.env.MAGI_E2E_FIXTURE_PORT ?? "4123"}/metrics`)
  ).json()
  const review = metrics.find(({ body }) => body.includes("You are MELCHIOR"))
  expect(review).toBeDefined()
  expect(JSON.parse(review!.body)).toMatchObject({ reasoning: { effort: "high" } })
  await expect(page.getByRole("button", { name: "Review with MAGI", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Retry MAGI review", exact: true })).toHaveCount(0)
  const original = page.locator(".assistant-flow").filter({ hasText: "Start immediately without validating demand." })
  const reviewLink = completedCouncil.getByRole("link")
  const revisionLabel = page.getByText("Revised with MAGI", { exact: true })
  const revised = page.locator(".assistant-flow").filter({ has: revisionLabel })
  await expect(original).toBeVisible()
  await expect(original.getByRole("link", { name: /Review details/ })).toBeVisible()
  await expect(revised.getByRole("region", { name: "MAGI review" })).toHaveCount(0)
  await expect(revised).toContainText("MAGI recommends validating demand before committing.")
  await expect(page.locator(".magi-original-answer")).toHaveCount(0)
  await expect(page.locator(".magi-change-comparison")).toHaveCount(0)
  await page.locator(".conversation-viewport").evaluate((element) => {
    element.scrollTop = 0
  })
  await page.screenshot({ path: testInfo.outputPath("magi-result-mobile.png"), animations: "disabled" })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator(".conversation-viewport").evaluate((element) => {
    element.scrollTop = 0
  })
  await page.screenshot({ path: testInfo.outputPath("magi-result-desktop.png"), animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(question).toHaveCount(0)
  const parentUrl = page.url()
  await reviewLink.focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/magi\/[A-Z0-9]+$/)
  const fullReview = page.getByRole("article", { name: "MAGI council review", exact: true })
  await expect(fullReview.getByRole("heading", { name: "MAGI review", exact: true })).toBeFocused()
  await expect(
    page.locator(".chat-header").getByRole("link", { name: "Back to conversation", exact: true }),
  ).toHaveCount(0)
  const viewport = page.getByRole("region", { name: "MAGI review content", exact: true })
  const back = viewport.getByRole("link", { name: "Back to conversation", exact: true })
  const viewportMetrics = await viewport.evaluate((element) => ({
    height: element.clientHeight,
    content: element.scrollHeight,
    parent: element.parentElement!.clientHeight,
  }))
  expect(viewportMetrics.content).toBeGreaterThan(viewportMetrics.height)
  expect(viewportMetrics.height).toBeLessThanOrEqual(viewportMetrics.parent)
  await expect(back).not.toBeInViewport()
  await viewport.hover()
  await page.mouse.wheel(0, 40)
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  const wheelTop = await viewport.evaluate((element) => element.scrollTop)
  await viewport.focus()
  await page.keyboard.press("PageDown")
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(wheelTop)
  if (browserName === "chromium") {
    await viewport.evaluate((element) => {
      element.scrollTop = 0
    })
    const box = (await viewport.boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    try {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true })
      const x = box.x + box.width / 2
      const y = box.y + box.height * 0.75
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 35 }] })
        await page.waitForTimeout(20)
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    } finally {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false })
      await cdp.detach()
    }
  }
  await viewport.focus()
  await page.keyboard.press("End")
  await expect(back).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath("magi-review-bottom-mobile.png"), animations: "disabled" })
  await page.keyboard.press("Home")
  // Native Home offsets vary across engines; the first review must be fully reachable.
  await expect(fullReview.getByRole("heading", { name: "MELCHIOR", exact: true })).toBeInViewport({ ratio: 1 })
  const detail = page.getByRole("article", { name: "CASPER review", exact: true })
  await expect(detail.getByText("Judgment withheld", { exact: true })).toBeVisible()
  await expect(detail.getByRole("heading", { name: "Why judgment is withheld", exact: true })).toBeVisible()
  for (const persona of ["MELCHIOR", "BALTHASAR", "CASPER"])
    await expect(fullReview.getByRole("heading", { name: persona, exact: true })).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath("magi-review-mobile.png"), animations: "disabled" })
  await detail.getByText("Earlier review", { exact: true }).click()
  await expect(detail.locator('[data-round="initial"]')).toBeVisible()
  await expect(fullReview.getByText("Revision context", { exact: true })).toHaveCount(0)
  await expect(detail.locator('[data-round="initial"]')).toContainText("Require demand validation before committing.")
  await page.screenshot({ path: testInfo.outputPath("magi-review-history-mobile.png"), animations: "disabled" })
  await viewport.focus()
  await page.keyboard.press("End")
  await expect(back).toBeInViewport()
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.reload()
  await expect(detail.getByText("Judgment withheld", { exact: true })).toBeVisible()
  await page.getByRole("link", { name: "Back to conversation", exact: true }).click()
  await expect(page).toHaveURL(parentUrl)
  await expect(page.getByRole("button", { name: "Review with MAGI", exact: true })).toHaveCount(0)
  await expect(original).toBeVisible()
  await expect(revised).toBeVisible()
})

for (const [mode, status] of [
  ["approved", "approved"],
  ["revised", "approved-after-revision"],
  ["disputed", "disputed"],
  ["withheld", "disputed"],
] as const) {
  test(`Magi reports ${mode} with approvals bound to the reviewed version`, async ({ page }, testInfo) => {
    await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
    const member = { model: { provider: "openai", model: "gpt-fixture", protocol: "responses" } }
    expect(
      (
        await page.request.patch("/api/chat/settings", {
          data: { magi: { melchior: member, balthasar: member, casper: member } },
        })
      ).ok(),
    ).toBe(true)
    await page.goto("/")
    await page.locator(".composer .model-trigger").click()
    const search = page.getByRole("combobox", { name: "Search models" })
    await search.fill("GPT fixture")
    await search.press("Enter")
    await page.getByRole("combobox", { name: "Message Magi" }).fill(`magi ${mode} fixture`)
    await page.getByRole("button", { name: "Send message", exact: true }).click()
    await page.getByRole("button", { name: "Review with MAGI", exact: true }).click()
    const council = page.getByRole("region", { name: "MAGI review" })
    const revision = page.getByText("Revised with MAGI", { exact: true })
    const id = new URL(page.url()).pathname.split("/").at(-1)!
    await expect
      .poll(
        async () => {
          const snapshot = (await (await page.request.get(`/api/conversations/${id}`)).json()) as ConversationSnapshot
          return snapshot.runs.find((entry) => entry.checkpoint?.magi)?.status
        },
        { timeout: 30_000 },
      )
      .toBe("completed")
    const snapshot = (await (await page.request.get(`/api/conversations/${id}`)).json()) as ConversationSnapshot
    const run = snapshot.runs.find((entry) => entry.checkpoint?.magi?.approval?.result)!
    expect(run.checkpoint?.magi?.approval?.result?.status).toBe(status)
    expect(run.checkpoint?.magi?.reviews).toHaveLength(mode === "approved" ? 3 : 6)
    const source = snapshot.runs.find((entry) => entry.id === run.checkpoint?.magi?.sourceRunId)!
    const original = page.locator(`#message-${source.assistantMessageId}`)
    const followUp = page.locator(`#message-${run.assistantMessageId}`)
    await page.reload()
    await expect(original).toBeVisible()
    await expect(council.getByText("Review details", { exact: true })).toBeVisible()
    await expect(council.getByRole("button", { name: "Revise with feedback" })).toHaveCount(
      status === "disputed" ? 1 : 0,
    )
    await expect(page.getByRole("button", { name: "Review with MAGI", exact: true })).toHaveCount(0)
    if (mode === "approved") {
      await expect(council.getByText("Review completed · No changes", { exact: true })).toBeVisible()
      await expect(revision).toHaveCount(0)
      await expect(followUp).toHaveCount(0)
      expect(run.checkpoint?.magi?.approval?.revision).toBeUndefined()
    } else {
      await expect(
        council.getByText(
          mode === "revised" ? "Review completed · Answer revised" : "Review completed · Differences remain",
          { exact: true },
        ),
      ).toBeVisible()
      await expect(revision).toBeVisible()
      await expect(followUp).toBeVisible()
      expect(run.checkpoint?.magi?.approval?.versions).toHaveLength(2)
      expect(
        await original.evaluate((element, followUpId) => {
          const followUp = document.getElementById(followUpId)
          return (
            !!followUp &&
            element.closest("article") !== followUp.closest("article") &&
            Boolean(element.compareDocumentPosition(followUp) & Node.DOCUMENT_POSITION_FOLLOWING)
          )
        }, `message-${run.assistantMessageId}`),
      ).toBe(true)
    }
    if (mode === "revised") {
      const topicTitle = "MAGI navigation with a long topic title"
      const conversationTitle = "Approved answer with a long conversation title for breadcrumb navigation"
      const topic = (await (await page.request.post("/api/topics", { data: { title: topicTitle } })).json()) as {
        id: string
      }
      expect(
        (
          await page.request.patch(`/api/conversations/${id}`, {
            data: { title: conversationTitle, topicId: topic.id },
          })
        ).ok(),
      ).toBe(true)
      await page.reload()
      const parentUrl = page.url()
      const link = council.getByRole("link")
      await link.scrollIntoViewIfNeeded()
      const top = await page.locator(".conversation-viewport").evaluate((element) => element.scrollTop)
      await link.click()
      const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
      await expect(breadcrumb.getByRole("link", { name: topicTitle, exact: true })).toHaveAttribute(
        "href",
        `/t/${topic.id}`,
      )
      await expect(breadcrumb.getByRole("link", { name: conversationTitle, exact: true })).toHaveAttribute(
        "href",
        `/s/${id}`,
      )
      await expect(breadcrumb.getByRole("heading", { name: "MAGI review", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      )
      for (const persona of ["MELCHIOR", "BALTHASAR", "CASPER"]) {
        const detail = page.getByRole("article", { name: `${persona} review`, exact: true })
        await expect(detail).toBeVisible()
        await expect(page.getByRole("combobox", { name: "Message Magi" })).toHaveCount(0)
      }
      await page.screenshot({ path: testInfo.outputPath("magi-review-desktop.png"), animations: "disabled" })
      const viewport = page.getByRole("region", { name: "MAGI review content", exact: true })
      await viewport.hover()
      await page.mouse.wheel(0, 120)
      await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      await viewport.focus()
      await page.keyboard.press("End")
      await expect(viewport.getByRole("link", { name: "Back to conversation", exact: true })).toBeInViewport()
      await page.goBack()
      await expect(page).toHaveURL(parentUrl)
      await expect(link).toBeFocused()
      await expect
        .poll(async () =>
          Math.abs((await page.locator(".conversation-viewport").evaluate((element) => element.scrollTop)) - top),
        )
        .toBeLessThan(2)
      await page.setViewportSize({ width: 1280, height: 360 })
      await link.scrollIntoViewIfNeeded()
      const scrolledTop = await page.locator(".conversation-viewport").evaluate((element) => element.scrollTop)
      expect(scrolledTop).toBeGreaterThan(0)
      await link.click()
      await breadcrumb.getByRole("link", { name: conversationTitle, exact: true }).click()
      await expect(link).toBeFocused()
      await expect
        .poll(async () =>
          Math.abs(
            (await page.locator(".conversation-viewport").evaluate((element) => element.scrollTop)) - scrolledTop,
          ),
        )
        .toBeLessThan(2)
      await page.setViewportSize({ width: 320, height: 600 })
      await link.click()
      await expect(breadcrumb.getByRole("link", { name: topicTitle, exact: true })).toBeInViewport()
      await expect(breadcrumb.getByRole("link", { name: conversationTitle, exact: true })).toBeInViewport()
      await expect(breadcrumb.getByRole("heading", { name: "MAGI review", exact: true })).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath("magi-breadcrumb-mobile.png"), animations: "disabled" })
      await breadcrumb.getByRole("link", { name: conversationTitle, exact: true }).click()
      await expect(link).toBeFocused()
      await link.press("Enter")
      await breadcrumb.getByRole("link", { name: topicTitle, exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`/t/${topic.id}$`))
      await page.goto(`${parentUrl}/magi/${run.checkpoint!.magi!.sourceRunId}`)
      await expect(page.getByRole("heading", { name: "MAGI review not found", exact: true })).toBeVisible()
      await page.getByRole("link", { name: "Back to conversation", exact: true }).click()
      await page.setViewportSize({ width: 1280, height: 720 })
      await expect(original).toBeVisible()
    }
    await page.locator(".conversation-viewport").evaluate((element) => {
      element.scrollTop = 0
    })
    await page.screenshot({ path: testInfo.outputPath(`magi-${mode}.png`), animations: "disabled" })
  })
}

test("representative failure shows the actual step and resumes without repeating saved judgments", async ({
  page,
}, testInfo) => {
  await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
  const member = { model: { provider: "openai", model: "gpt-fixture", protocol: "responses" } }
  await page.request.patch("/api/chat/settings", {
    data: { magi: { melchior: member, balthasar: member, casper: member } },
  })
  await page.goto("/")
  await page.locator(".composer .model-trigger").click()
  const search = page.getByRole("combobox", { name: "Search models" })
  await search.fill("GPT fixture")
  await search.press("Enter")
  await page.getByRole("combobox", { name: "Message Magi" }).fill("magi failure fixture")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await page.getByRole("button", { name: "Review with MAGI", exact: true }).click()
  const council = page.getByRole("region", { name: "MAGI review" })
  await expect(council.getByRole("heading", { name: "Prepare answer", exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(council.getByText(/provider_authentication_failed/)).toBeVisible({ timeout: 30_000 })
  await expect(council.getByText("openai · gpt-fixture · HTTP 401", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("private-upstream-fixture-message", { exact: false })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Retry response", exact: true })).toHaveCount(0)
  const id = new URL(page.url()).pathname.split("/").at(-1)!
  const paused = (await (await page.request.get(`/api/conversations/${id}`)).json()) as ConversationSnapshot
  const originalReview = paused.runs.find((run) => run.status === "paused" && run.checkpoint?.magi)!
  expect(originalReview.checkpoint?.magi?.reviews).toHaveLength(3)
  await page.screenshot({ path: testInfo.outputPath("magi-failure.png"), animations: "disabled" })
  await council.getByRole("button", { name: "Retry answer revision", exact: true }).click()
  await expect(page.getByText("Revised with MAGI", { exact: true })).toBeVisible({ timeout: 30_000 })
  const completed = (await (await page.request.get(`/api/conversations/${id}`)).json()) as ConversationSnapshot
  const run = completed.runs.find((entry) => entry.id === originalReview.id)!
  expect(run.status).toBe("completed")
  expect(run.checkpoint?.magi?.reviews).toHaveLength(6)
  expect(run.checkpoint?.magi?.executionFailures).toEqual([])
})

test("an earlier free-form review restarts explicitly without treating saved approval prose as votes", async ({
  page,
}, testInfo) => {
  await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
  const member = { model: { provider: "openai", model: "gpt-fixture", protocol: "responses" }, variant: "low" }
  await page.request.patch("/api/chat/settings", {
    data: { magi: { melchior: member, balthasar: member, casper: member } },
  })
  const seeded = (await (await page.request.post("/__legacy-magi")).json()) as {
    conversationId: string
    legacyRunId: string
  }
  await page.goto(`/s/${seeded.conversationId}`)
  const council = page.getByRole("region", { name: "MAGI review" })
  await expect(council.getByText("Earlier review · Restart required", { exact: true })).toBeVisible()
  await expect(council.getByText("Approved", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Retry response", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("magi-earlier-format.png"), animations: "disabled" })
  await page.route("**/api/auth/config", async (route) => {
    const response = await route.fetch()
    const value = (await response.json()) as { magi?: unknown }
    delete value.magi
    await route.fulfill({ response, json: value })
  })
  await council.getByRole("button", { name: "Restart MAGI review", exact: true }).click()
  await expect(page.getByText(/The running local API does not support this app's MAGI format/)).toHaveCount(1)
  const unchanged = (await (
    await page.request.get(`/api/conversations/${seeded.conversationId}`)
  ).json()) as ConversationSnapshot
  expect(unchanged.runs.filter((run) => run.checkpoint?.magi)).toHaveLength(1)
  expect(unchanged.runs.find((run) => run.id === seeded.legacyRunId)?.status).toBe("paused")
  await page.unroute("**/api/auth/config")
  await council.getByRole("button", { name: "Restart MAGI review", exact: true }).click()
  await expect
    .poll(async () => {
      const snapshot = (await (
        await page.request.get(`/api/conversations/${seeded.conversationId}`)
      ).json()) as ConversationSnapshot
      return snapshot.runs.find((run) => run.id !== seeded.legacyRunId && run.checkpoint?.magi)?.status
    })
    .toBe("completed")
  await expect(council.getByText("Review completed · No changes", { exact: true })).toBeVisible()
  const snapshot = (await (
    await page.request.get(`/api/conversations/${seeded.conversationId}`)
  ).json()) as ConversationSnapshot
  const previous = snapshot.runs.find((run) => run.id === seeded.legacyRunId)!
  expect(previous.status).toBe("cancelled")
  expect(
    previous.checkpoint?.magi?.reviews.every((review) => !review.judgment && review.text.includes("이전 형식")),
  ).toBe(true)
  const current = snapshot.runs.find((run) => run.id !== seeded.legacyRunId && run.checkpoint?.magi)!
  expect(current.checkpoint?.magi?.protocol).toBe("approval-v1")
  expect(current.checkpoint?.magi?.reviews).toHaveLength(3)
})

test("an older backend is detected before any new review admission", async ({ page }) => {
  await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
  const member = { model: { provider: "openai", model: "gpt-fixture", protocol: "responses" } }
  await page.request.patch("/api/chat/settings", {
    data: { magi: { melchior: member, balthasar: member, casper: member } },
  })
  await page.route("**/api/auth/config", async (route) => {
    const response = await route.fetch()
    const value = (await response.json()) as { magi?: unknown }
    delete value.magi
    await route.fulfill({ response, json: value })
  })
  await page.goto("/")
  await page.locator(".composer .model-trigger").click()
  const search = page.getByRole("combobox", { name: "Search models" })
  await search.fill("GPT fixture")
  await search.press("Enter")
  await page.getByRole("combobox", { name: "Message Magi" }).fill("magi approved fixture")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await page.getByRole("button", { name: "Review with MAGI", exact: true }).click()
  await expect(page.getByText(/The running local API does not support this app's MAGI format/)).toBeVisible()
  const id = new URL(page.url()).pathname.split("/").at(-1)!
  const snapshot = (await (await page.request.get(`/api/conversations/${id}`)).json()) as ConversationSnapshot
  expect(snapshot.runs.filter((run) => run.checkpoint?.magi)).toHaveLength(0)
})
