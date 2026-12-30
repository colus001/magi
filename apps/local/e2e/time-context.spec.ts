import { expect, test } from "@playwright/test"

test.use({ timezoneId: "America/New_York" })

test("message send time is UTC, the device zone is stored, and model time metadata stays out of the transcript", async ({
  page,
}) => {
  await page.request.put("/api/auth/openai", { data: { type: "api", key: "offline-fixture" } })
  await page.goto("/")
  await page.locator(".composer .model-trigger").click()
  await page.getByRole("combobox", { name: "Search models" }).fill("GPT fixture")
  await page.getByRole("combobox", { name: "Search models" }).press("Enter")
  await page.clock.setFixedTime(new Date("2026-03-08T06:59:59.000Z"))
  await page.getByRole("combobox", { name: "Message Magi" }).fill("What is tomorrow?")
  const admission = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith("/prompts"),
  )
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  const { message } = await (await admission).json()
  expect(message).toMatchObject({ sentAt: "2026-03-08T06:59:59.000Z", timeZone: "America/New_York" })
  expect(message.createdAt).not.toBe(message.sentAt)
  await expect(page.getByText(/Offline GPT answer/)).toBeVisible()
  await expect(page.getByText("Message timing (UTC):", { exact: false })).toHaveCount(0)
  await page.reload()
  const id = new URL(page.url()).pathname.split("/").at(-1)
  const snapshot = await (await page.request.get(`/api/conversations/${id}`)).json()
  expect(snapshot.messages[0].message).toMatchObject({ sentAt: message.sentAt, timeZone: message.timeZone })
  expect(snapshot.messages[0].parts[0].content).toEqual({ type: "text", text: "What is tomorrow?" })
})
