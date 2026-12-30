import { expect, test, type Page } from "@playwright/test"
import { MAX_SYSTEM_PROMPT_BYTES, type TopicRecord } from "@magi/chat/contracts"

async function openTopicMenu(page: Page, title: string) {
  const sidebar = page.getByRole("navigation", { name: "Saved conversations" })
  await sidebar.getByRole("link", { name: title, exact: true }).hover()
  await sidebar.getByRole("button", { name: `Actions for topic ${title}`, exact: true }).click()
  const menu = page.getByRole("menu")
  await expect(menu).toBeVisible()
  return menu
}

test("topic and conversation menus share sizing across list and detail and target the chosen record", async ({
  page,
}, testInfo) => {
  const topic: TopicRecord = await (
    await page.request.post("/api/topics", { data: { title: "Shared menu topic" } })
  ).json()
  const { conversation } = await (
    await page.request.post("/api/conversations", {
      data: { title: "Shared menu conversation" },
    })
  ).json()
  try {
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`/t/${topic.id}`)
      const header = page.locator(".chat-header")
      await header.getByRole("button", { name: `Actions for topic ${topic.title}`, exact: true }).click()
      const menu = page.getByRole("menu")
      await expect(menu).toHaveCSS("width", "260px")
      await expect(menu.getByRole("menuitem", { name: "Edit topic", exact: true })).toHaveCSS("min-height", "44px")
      await menu.screenshot({ path: testInfo.outputPath(`topic-detail-menu-${width}.png`) })
      await page.keyboard.press("Escape")
      if (width === 320) await page.getByRole("button", { name: "Open conversation index" }).click()
      await openTopicMenu(page, topic.title)
      await expect(menu).toHaveCSS("width", "260px")
      await expect(menu.getByRole("menuitem", { name: "Delete topic", exact: true })).toBeEnabled()
      await page.keyboard.press("Escape")
      const row = page.locator(".thread-row").filter({ hasText: conversation.title })
      await row.hover()
      await row.getByRole("button").click()
      await expect(menu).toHaveCSS("width", "260px")
      await menu.screenshot({ path: testInfo.outputPath(`conversation-list-menu-${width}.png`) })
      await menu.getByRole("menuitem", { name: "Conversation settings", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "Conversation settings", exact: true })
      await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue(conversation.title)
      await expect(page).toHaveURL(new RegExp(`/t/${topic.id}$`))
      await page.keyboard.press("Escape")
      if (width === 320) await expect(page.getByRole("button", { name: "Open conversation index" })).toBeFocused()
    }
    await page.request.patch(`/api/conversations/${conversation.id}`, { data: { topicId: topic.id } })
    await page.goto(`/t/${topic.id}`)
    await page.locator(".topic-conversation-list").getByRole("button").click()
    await page.getByRole("menuitem", { name: "Export conversation", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "Export conversation", exact: true })).toContainText(
      conversation.title,
    )
    await page.keyboard.press("Escape")
    await page
      .locator(".chat-header")
      .getByRole("button", { name: `Actions for topic ${topic.title}`, exact: true })
      .click()
    await expect(page.getByRole("menuitem", { name: "Delete topic", exact: true })).toBeDisabled()
    await page.keyboard.press("Escape")
    await page.goto(`/s/${conversation.id}`)
    await page
      .locator(".chat-header")
      .getByRole("button", { name: `Actions for ${conversation.title}`, exact: true })
      .click()
    await expect(page.getByRole("menu")).toHaveCSS("width", "260px")
  } finally {
    await page.request.delete(`/api/conversations/${conversation.id}`)
    await page.request.delete(`/api/topics/${topic.id}`)
  }
})

test("topic action menus fit their labels and stay inside desktop and mobile viewports", async ({ page }, testInfo) => {
  const response = await page.request.post("/api/topics", { data: { title: "Menu bounds fixture" } })
  expect(response.ok()).toBe(true)
  const topic: TopicRecord = await response.json()
  try {
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 320, height: 600 },
      { width: 390, height: 480 },
    ]) {
      await page.setViewportSize(viewport)
      await page.goto("/")
      if (viewport.width <= 760) await page.getByRole("button", { name: "Open conversation index" }).click()
      const menu = await openTopicMenu(page, topic.title)
      const bounds = await menu.boundingBox()
      expect(bounds).not.toBeNull()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.y).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width)
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
      expect(bounds!.width).toBeGreaterThan(176)
      const start = menu.getByRole("menuitem", { name: "New conversation", exact: true })
      const edit = menu.getByRole("menuitem", { name: "Edit topic", exact: true })
      for (const label of ["New conversation", "Edit topic", "Export topic", "Delete topic"]) {
        const item = menu.getByRole("menuitem", { name: label, exact: true })
        await expect(item).toBeVisible()
        await expect(item).toHaveCSS("white-space", "nowrap")
      }
      const [startBounds, editBounds] = await Promise.all([start.boundingBox(), edit.boundingBox()])
      expect(Math.abs(startBounds!.height - editBounds!.height)).toBeLessThan(2)
      expect(await page.locator(".conversation-index [data-slot=dropdown-menu-content]").count()).toBe(0)
      if (viewport.width === 1280) await menu.screenshot({ path: testInfo.outputPath("topic-menu.png") })
      await page.keyboard.press("Escape")
      await expect(page.getByRole("button", { name: `Actions for topic ${topic.title}`, exact: true })).toBeFocused()
    }
  } finally {
    await page.request.delete(`/api/topics/${topic.id}`)
  }
})

test("topic creation saves optional instructions in one request and restores them for editing", async ({
  page,
}, testInfo) => {
  const createdIds: string[] = []
  try {
    await page.goto("/")
    await page.getByRole("button", { name: "New topic", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "New topic", exact: true })
    await expect(dialog.getByLabel("Title", { exact: true })).toBeFocused()
    await dialog.getByLabel("Title", { exact: true }).fill("Instructions at creation")
    const instructions = "Cite sources.\n한국어로 답해 주세요."
    await dialog.getByRole("textbox", { name: /Topic instructions/ }).fill(`  ${instructions}  `)
    await expect(dialog.locator("#topic-prompt-note")).toContainText(`${MAX_SYSTEM_PROMPT_BYTES} bytes`)
    await dialog.screenshot({ path: testInfo.outputPath("topic-create-with-instructions.png") })
    const creating = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().endsWith("/api/topics"),
    )
    await dialog.getByRole("button", { name: "Save topic", exact: true }).click()
    const creation = await creating
    expect(creation.status()).toBe(201)
    expect(creation.request().postDataJSON()).toEqual({ title: "Instructions at creation", systemPrompt: instructions })
    const topic: TopicRecord = await creation.json()
    createdIds.push(topic.id)
    expect(topic.systemPrompt).toBe(instructions)
    await expect(dialog).toHaveCount(0)

    await page.reload()
    const menu = await openTopicMenu(page, topic.title)
    await menu.getByRole("menuitem", { name: "Edit topic", exact: true }).click()
    const editing = page.getByRole("dialog", { name: "Edit topic", exact: true })
    await expect(editing.getByRole("textbox", { name: /Topic instructions/ })).toHaveValue(instructions)
    await editing.getByRole("textbox", { name: /Topic instructions/ }).fill("Updated topic instructions")
    const updating = page.waitForResponse(
      (response) => response.request().method() === "PATCH" && response.url().endsWith(`/api/topics/${topic.id}`),
    )
    await editing.getByRole("button", { name: "Save topic", exact: true }).click()
    expect((await updating).ok()).toBe(true)
    await expect(editing).toHaveCount(0)

    await page.getByRole("button", { name: "New topic", exact: true }).click()
    const blankDialog = page.getByRole("dialog", { name: "New topic", exact: true })
    await expect(blankDialog.getByRole("textbox", { name: /Topic instructions/ })).toHaveValue("")
    await page.setViewportSize({ width: 390, height: 320 })
    await blankDialog.getByLabel("Title", { exact: true }).fill("Title-only topic")
    await blankDialog.getByRole("textbox", { name: /Topic instructions/ }).fill(" \n ")
    await expect.poll(async () => (await blankDialog.boundingBox())!.y).toBeGreaterThanOrEqual(0)
    await expect
      .poll(async () => {
        const bounds = (await blankDialog.boundingBox())!
        return bounds.y + bounds.height
      })
      .toBeLessThanOrEqual(320)
    const creatingBlank = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().endsWith("/api/topics"),
    )
    await blankDialog.getByRole("button", { name: "Save topic", exact: true }).click()
    const blankCreation = await creatingBlank
    expect(blankCreation.status()).toBe(201)
    expect(blankCreation.request().postDataJSON()).toEqual({ title: "Title-only topic" })
    const blank: TopicRecord = await blankCreation.json()
    createdIds.push(blank.id)
    expect(blank).not.toHaveProperty("systemPrompt")
    await expect(blankDialog).toHaveCount(0)

    const list: { topics: ReadonlyArray<TopicRecord> } = await (await page.request.get("/api/topics")).json()
    expect(list.topics.find(({ id }) => id === topic.id)?.systemPrompt).toBe("Updated topic instructions")
    expect(list.topics.find(({ id }) => id === blank.id)).not.toHaveProperty("systemPrompt")
    const rejected = await page.request.post("/api/topics", {
      data: { title: "Oversized topic", systemPrompt: "x".repeat(MAX_SYSTEM_PROMPT_BYTES + 1) },
    })
    expect(rejected.status()).toBe(400)
    const after: { topics: ReadonlyArray<TopicRecord> } = await (await page.request.get("/api/topics")).json()
    expect(after.topics).toHaveLength(list.topics.length)
  } finally {
    for (const id of createdIds) await page.request.delete(`/api/topics/${id}`)
  }
})
