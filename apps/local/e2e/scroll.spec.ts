import { expect, test, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block" })

interface SeededChat {
  id: string
  title: string
  prompts: string[]
}
interface ScrollSample {
  path: string
  top: number
  bottom: number
}
interface ScrollAudit {
  mounts: ScrollSample[]
  writes: ScrollSample[]
  rawMarkdownFallbacks: number
  enabled: boolean
}
type AuditedWindow = Window & { scrollAudit: ScrollAudit }
const fixture = `http://127.0.0.1:${process.env.MAGI_E2E_FIXTURE_PORT ?? "4123"}`

const seed = async (page: Page, wide = false): Promise<SeededChat[]> => {
  await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
  return (await page.request.post(`/__scroll-fixture${wide ? "?wide=1" : ""}`)).json()
}
const viewport = (page: Page) => page.locator(".conversation-scroll > div").first()
const atBottom = async (page: Page) =>
  expect
    .poll(() => viewport(page).evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeLessThanOrEqual(2)

const auditRestoration = async (page: Page) =>
  page.addInitScript(() => {
    const audit: ScrollAudit = { mounts: [], writes: [], rawMarkdownFallbacks: 0, enabled: true }
    Object.assign(window, { scrollAudit: audit })
    const sample = (node: Element) => ({
      path: location.pathname,
      top: node.scrollTop,
      bottom: node.scrollHeight - node.clientHeight - node.scrollTop,
    })
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!
    // Observe actual scroll positions, without changing the native setter. A
    // restoration animation produces intermediate writes away from the bottom.
    Object.defineProperty(Element.prototype, "scrollTop", {
      ...descriptor,
      set(value: number) {
        descriptor.set!.call(this, value)
        if (
          audit.enabled &&
          this.matches(".conversation-scroll > div") &&
          this.scrollHeight > this.clientHeight + 200 &&
          audit.writes.length < 500
        )
          audit.writes.push(sample(this))
      },
    })
    const seen = new WeakSet<Element>()
    new MutationObserver((records) => {
      for (const record of records) {
        for (const added of record.addedNodes) {
          if (!(added instanceof Element)) continue
          if (added.matches(".response-fallback") || added.querySelector(".response-fallback")) {
            audit.rawMarkdownFallbacks++
          }
        }
      }
      const node = document.querySelector(".conversation-scroll > div")
      if (audit.enabled && node?.querySelector(".transcript-message") && !seen.has(node)) {
        seen.add(node)
        audit.mounts.push(sample(node))
      }
    }).observe(document, { subtree: true, childList: true })
  })
const assertNoRestorationAnimation = async (page: Page) => {
  const audit = await page.evaluate(() => (window as unknown as AuditedWindow).scrollAudit)
  expect(audit.mounts.length).toBeGreaterThan(0)
  expect(audit.writes.length).toBeGreaterThan(0)
  expect(audit.rawMarkdownFallbacks).toBe(0)
  for (const sample of [...audit.mounts, ...audit.writes])
    expect(sample.bottom, JSON.stringify(sample)).toBeLessThanOrEqual(2)
}
const openChat = async (page: Page, chat: SeededChat, mobile: boolean) => {
  if (mobile) await page.getByRole("button", { name: "Open conversation index" }).click()
  await page.locator(`a[href="/s/${chat.id}"]`).click()
  await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible()
  await atBottom(page)
}

for (const mobile of [false, true]) {
  test(`completion keeps streamed Markdown mounted while the final snapshot is delayed (mobile=${mobile})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 })
    const [chat] = await seed(page)
    await page.goto(`/s/${chat!.id}`)
    await page.getByRole("combobox", { name: "Message Magi" }).fill("hold response")
    await page.getByRole("button", { name: "Send message", exact: true }).click()
    const response = page.locator(".transcript-message[data-streaming] .assistant-response").last()
    await expect(response).toContainText(/Offline (GPT|Claude|Gemini) answer/)
    await page.request.get(`${fixture}/tick`)
    await expect(response).toContainText("Streaming paragraph 12")
    await atBottom(page)
    await viewport(page).hover()
    await page.mouse.wheel(0, -500)
    await expect(page.getByRole("button", { name: "Scroll to newest message" })).toBeVisible()
    await viewport(page).evaluate(
      (node) =>
        new Promise<void>((resolve) => {
          let top = node.scrollTop
          let stable = 0
          const frame = () => {
            stable = node.scrollTop === top ? stable + 1 : 0
            top = node.scrollTop
            if (stable >= 5) resolve()
            else requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        }),
    )
    const top = await viewport(page).evaluate((node) => node.scrollTop)
    const body = (await response.elementHandle())!
    const paragraph = (await response.locator("p").first().elementHandle())!
    const text = await response.innerText()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let requested = false
    await page.route(`**/api/conversations/${chat!.id}?history=latest`, async (route) => {
      requested = true
      await gate
      await route.continue()
    })
    try {
      await page.request.get(`${fixture}/release`)
      await expect.poll(() => requested).toBe(true)
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          }),
      )
      expect(await body.evaluate((node) => node.isConnected)).toBe(true)
      expect(await body.innerText()).toBe(text)
      await expect(page.locator(".response-caret")).toHaveCount(0)
    } finally {
      release()
    }
    await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
    expect(await body.evaluate((node) => node.isConnected)).toBe(true)
    expect(await paragraph.evaluate((node) => node.isConnected)).toBe(true)
    expect(await body.innerText()).toBe(text)
    expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(2)
    await expect(page.locator(".transcript-message.is-assistant").last().locator(".assistant-response")).toHaveCount(1)
    await page.reload()
    await expect(page.locator(".assistant-response").last()).toHaveText(text, { useInnerText: true })
  })

  test(`restores long chats immediately on refresh and navigation (mobile=${mobile})`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 })
    const [first, second] = await seed(page)
    await auditRestoration(page)
    await page.goto(`/s/${first!.id}`, { waitUntil: "domcontentloaded" })
    await expect(page.locator(".transcript-message.is-user")).toHaveCount(3)
    await expect(page.locator(".transcript-message.is-user").first()).toContainText("First question 10")
    await expect(page.getByRole("heading", { name: "First answer 12", exact: true })).toBeVisible()
    await atBottom(page)
    await assertNoRestorationAnimation(page)
    await openChat(page, second!, mobile)
    await openChat(page, first!, mobile)
    await assertNoRestorationAnimation(page)
    await page.reload()
    await expect(page.getByRole("heading", { name: "First answer 12", exact: true })).toBeVisible()
    await atBottom(page)
    await assertNoRestorationAnimation(page)
  })
}

test("a short page fills a taller viewport and stops once it can scroll", async ({ page }) => {
  const [chat] = await seed(page)
  await page.goto(`/s/${chat!.id}`)
  await expect(page.locator(".transcript-message.is-user")).toHaveCount(3)
  await atBottom(page)
  const height = await viewport(page).evaluate((node) => node.scrollHeight)
  await page.setViewportSize({ width: page.viewportSize()!.width, height: height + 450 })
  await expect(page.locator(".transcript-message.is-user")).toHaveCount(6)
  await atBottom(page)
  expect(await viewport(page).evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
})

test("Jump to is the only question navigation and escapes bottom tracking", async ({ page }) => {
  const [chat] = await seed(page)
  await page.goto(`/s/${chat!.id}`)
  await atBottom(page)
  const navigation = page.getByRole("navigation", { name: "Question navigation" })
  expect(await navigation.evaluate((node) => node.parentElement?.classList.contains("transcript-content"))).toBe(true)
  await expect(navigation).toHaveText("Jump toFirst question 12First question 11First question 10")
  for (const count of [6, 9, 12]) {
    const first = page.locator(`#message-${chat!.prompts[12 - count + 3]}`)
    await viewport(page).hover()
    await page.mouse.wheel(0, -10000)
    await expect(page.locator(".transcript-message.is-user")).toHaveCount(count)
    await expect(first).toBeInViewport()
  }
  await expect(navigation).toHaveText(
    "Jump to" + Array.from({ length: 12 }, (_, i) => `First question ${12 - i}`).join(""),
  )
  await expect(page.getByRole("button", { name: "Previous question" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Next question" })).toHaveCount(0)
  await navigation.getByText("Jump to", { exact: true }).click()
  const choice = navigation.getByRole("button", { name: "First question 2", exact: true })
  await choice.focus()
  await page.keyboard.press("Enter")
  const prompt = page.locator(`#message-${chat!.prompts[1]}`)
  await expect(prompt).toBeFocused()
  await expect(prompt).toBeInViewport()
  await expect(navigation.locator("details")).not.toHaveAttribute("open", "")
  await expect(page.getByRole("button", { name: "Scroll to newest message" })).toBeVisible()
})

test("mobile keeps wide Markdown inside the transcript", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const [chat] = await seed(page, true)
  await page.goto(`/s/${chat!.id}`)
  await atBottom(page)
  const response = page.locator(".assistant-response").last()
  const table = response.locator('[data-streamdown="table-wrapper"] > div')
  await expect(table).toBeVisible()
  expect(await table.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
  await table.evaluate((node) => {
    node.scrollLeft = 200
  })
  expect(await table.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0)
  expect(await viewport(page).evaluate((node) => node.scrollLeft)).toBe(0)
  expect(await viewport(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  const [viewportBox, responseBox] = await Promise.all([viewport(page).boundingBox(), response.boundingBox()])
  expect(responseBox!.x).toBeGreaterThanOrEqual(viewportBox!.x)
  expect(responseBox!.x + responseBox!.width).toBeLessThanOrEqual(viewportBox!.x + viewportBox!.width)
  await page.setViewportSize({ width: 390, height: 640 })
  await atBottom(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await atBottom(page)
})

test("an upward touch gesture escapes streaming bottom tracking before a resize", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const [chat] = await seed(page)
  await page.goto(`/s/${chat!.id}`)
  await atBottom(page)
  await page.getByRole("combobox", { name: "Message Magi" }).fill("hold response")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.locator(".transcript-message[data-streaming]")).toContainText(/Offline (GPT|Claude|Gemini) answer/)
  await atBottom(page)
  // Dispatch the gesture before scroll events, matching Safari's ordering when
  // a provider delta and native touch scroll arrive in the same frame.
  await viewport(page).evaluate((node) => {
    const gesture = (name: string, y: number) => {
      const event = new Event(name, { bubbles: true })
      Object.defineProperty(event, "touches", { value: [{ clientX: 180, clientY: y }] })
      node.dispatchEvent(event)
    }
    gesture("touchstart", 300)
    gesture("touchmove", 400)
    node.scrollTop -= 500
    gesture("touchend", 400)
  })
  await expect(page.getByRole("button", { name: "Scroll to newest message" })).toBeVisible()
  const top = await viewport(page).evaluate((node) => node.scrollTop)
  const height = await viewport(page).evaluate((node) => node.scrollHeight)
  await page.request.get(`${fixture}/tick`)
  await expect.poll(() => viewport(page).evaluate((node) => node.scrollHeight)).toBeGreaterThan(height)
  expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(2)
  await page.getByRole("button", { name: "Scroll to newest message" }).click()
  await atBottom(page)
  await page.request.get(`${fixture}/release`)
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
})

test("streaming follows the bottom but preserves a reader's position above it", async ({ page }) => {
  const [chat] = await seed(page)
  await page.goto(`/s/${chat!.id}`)
  await atBottom(page)
  await page.getByRole("combobox", { name: "Message Magi" }).fill("hold response")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect(page.locator(".transcript-message[data-streaming]")).toContainText(/Offline (GPT|Claude|Gemini) answer/)
  await atBottom(page)
  await page.request.get(`${fixture}/tick`)
  await expect(page.locator(".transcript-message[data-streaming]")).toContainText("Streaming paragraph 12")
  await atBottom(page)
  await viewport(page).hover()
  await page.mouse.wheel(0, -700)
  await expect(page.getByRole("button", { name: "Scroll to newest message" })).toBeVisible()
  // Wait for the native wheel gesture to settle, then observe another real delta.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const node = document.querySelector(".conversation-scroll > div")!
        let previous = node.scrollTop
        let stable = 0
        const frame = () => {
          stable = node.scrollTop === previous ? stable + 1 : 0
          previous = node.scrollTop
          if (stable >= 5) resolve()
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }),
  )
  const top = await viewport(page).evaluate((node) => node.scrollTop)
  const height = await viewport(page).evaluate((node) => node.scrollHeight)
  await page.request.get(`${fixture}/tick`)
  await expect.poll(() => viewport(page).evaluate((node) => node.scrollHeight)).toBeGreaterThan(height)
  await expect(page.locator('.transcript-message[data-streaming] [data-streamdown="strong"]')).toHaveText(
    "“어떤 질문인가?”",
  )
  await expect(page.locator(".transcript-message[data-streaming]")).toContainText("“어떤 질문인가?”가 이어집니다.")
  expect(Math.abs((await viewport(page).evaluate((node) => node.scrollTop)) - top)).toBeLessThanOrEqual(2)
  await page.getByRole("button", { name: "Scroll to newest message" }).click()
  await atBottom(page)
  await page.request.get(`${fixture}/release`)
  await expect(page.getByRole("button", { name: "Stop response" })).toHaveCount(0)
  await page.reload()
  await expect(
    page.locator(".transcript-message.is-assistant").last().locator('[data-streamdown="strong"]'),
  ).toHaveText("“어떤 질문인가?”")
})
