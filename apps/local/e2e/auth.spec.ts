import { test, expect, type BrowserContext } from "@playwright/test"
import { Buffer } from "node:buffer"

test.use({ serviceWorkers: "block" })

test("cloud sign-out resets Firebase and cookie sessions and allows signing in again", async ({
  page,
  context,
  browser,
}) => {
  const authLogs: Array<ReadonlyArray<unknown>> = []
  page.on("console", (message) => {
    if (!message.text().startsWith("[Magi auth #")) return
    void Promise.all(message.args().map((argument) => argument.jsonValue()))
      .then((record) => authLogs.push(record))
      .catch(() => undefined)
  })
  const origin = `http://localhost:${process.env.MAGI_E2E_PORT ?? "4122"}`
  const issuedAt = Math.floor(Date.now() / 1000)
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const idToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({
    aud: "magi-e2e",
    auth_time: issuedAt,
    exp: issuedAt + 3600,
    iat: issuedAt,
    iss: "https://securetoken.google.com/magi-e2e",
    sub: "e2e-user",
    user_id: "e2e-user",
  })}.signature`
  let signIns = 0
  const installFirebaseFixtures = async (context: BrowserContext) => {
    await context.route(/^https:\/\/identitytoolkit\.googleapis\.com\//, async (route) => {
      if (route.request().url().includes("accounts:lookup")) {
        await route.fulfill({
          json: {
            users: [{ localId: "e2e-user", email: "e2e@example.com", displayName: "E2E User", providerUserInfo: [] }],
          },
        })
        return
      }
      expect(route.request().url()).toContain("accounts:signInWithPassword")
      signIns++
      await route.fulfill({
        json: {
          displayName: "E2E User",
          email: "e2e@example.com",
          expiresIn: "3600",
          idToken,
          localId: "e2e-user",
          refreshToken: "e2e-refresh-token",
          registered: true,
        },
      })
    })
    await context.route(
      /^https:\/\/(?:securetoken\.googleapis\.com|www\.googleapis\.com\/identitytoolkit)\//,
      (route) => route.abort(),
    )
  }
  await installFirebaseFixtures(context)
  const parameters = new URLSearchParams({
    "magi-oauth": "1",
    response_type: "code",
    client_id: "magi",
    redirect_uri: "http://127.0.0.1:4121/api/auth/cloud/oauth/callback",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    state: "e2e-state-long-enough",
  })
  await page.goto(`${origin}/?${parameters}`)
  const signOut = page.getByRole("button", { name: "Sign out", exact: true })
  await expect(page.getByRole("heading", { name: "Pick up the thread." })).toBeVisible()

  // Resetting an already signed-out form must not fail on the missing server session.
  await signOut.click()
  await expect(page.getByRole("status")).toHaveText(/Signed out of Magi/)

  const signIn = async () => {
    await page.getByLabel("Email", { exact: true }).fill("e2e@example.com")
    await page.getByLabel("Password", { exact: true }).fill("password")
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(page.getByRole("heading", { name: /Continue to Browser cloud as E2E User/ })).toBeVisible()
  }
  await signIn()
  const stages = [
    "sdk-import-requested",
    "sdk-import-ready",
    "firebase-ready",
    "email-sign-in-requested",
    "firebase-token-ready",
    "magi-session-requested",
    "magi-session-created",
    "magi-account-accepted",
    "attempt-completed",
  ]
  await expect.poll(() => authLogs.some((record) => record[1] === "email-sign-in-requested")).toBe(true)
  const attempt = authLogs.find((record) => record[1] === "email-sign-in-requested")?.[0]
  expect(attempt).toEqual(expect.stringContaining("Magi auth"))
  await expect
    .poll(() =>
      authLogs
        .filter((record) => record[0] === attempt && stages.includes(String(record[1])))
        .map((record) => record[1]),
    )
    .toEqual(stages)
  for (const value of [idToken, "e2e-refresh-token", "e2e@example.com", "password", "e2e-state-long-enough"])
    expect(JSON.stringify(authLogs)).not.toContain(value)
  expect((await page.context().cookies(origin)).some((cookie) => cookie.name === "magi_session")).toBe(true)

  // Simulate a user signed in before local persistence was enabled.
  await page.evaluate(() => {
    const key = `firebase:authUser:firebase-api-key:magi-${encodeURIComponent(window.location.origin)}`
    const saved = localStorage.getItem(key)
    if (!saved) throw new Error("Firebase user was not persisted across browser sessions")
    sessionStorage.setItem(key, saved)
    localStorage.removeItem(key)
  })
  await context.clearCookies()
  await page.reload()
  await expect(page.getByRole("heading", { name: /Continue to Browser cloud as E2E User/ })).toBeVisible()
  expect(signIns).toBe(1)

  // Move the real SDK's persisted user to the old namespace, then restore without a cookie or another sign-in.
  const sessionKeys = await page.evaluate(() => {
    const current = `firebase:authUser:firebase-api-key:magi-${encodeURIComponent(window.location.origin)}`
    const legacy = `firebase:authUser:firebase-api-key:magi:${window.location.origin}`
    const saved = localStorage.getItem(current)
    if (!saved) throw new Error("Firebase session was not persisted in its popup-safe namespace")
    sessionStorage.setItem(legacy, saved)
    localStorage.removeItem(current)
    return { current, legacy }
  })
  await page.context().clearCookies()
  await page.reload()
  await expect(page.getByRole("heading", { name: /Continue to Browser cloud as E2E User/ })).toBeVisible()
  expect(
    await page.evaluate(
      ({ current, legacy }) => ({
        current: Boolean(localStorage.getItem(current)),
        legacy: sessionStorage.getItem(legacy),
      }),
      sessionKeys,
    ),
  ).toEqual({ current: true, legacy: null })
  await expect.poll(() => authLogs.some((record) => record[1] === "firebase-session-migrated")).toBe(true)
  expect(signIns).toBe(1)

  // A fresh tab has no sessionStorage and must restore without relying on the server cookie.
  await context.clearCookies()
  const freshTab = await context.newPage()
  await freshTab.goto(`${origin}/?${parameters}`)
  await expect(freshTab.getByRole("heading", { name: /Continue to Browser cloud as E2E User/ })).toBeVisible()
  expect(signIns).toBe(1)
  await freshTab.close()

  // Restore only durable browser storage in a new context, as after a browser restart.
  const savedState = await context.storageState()
  const restarted = await browser.newContext({ storageState: { ...savedState, cookies: [] }, serviceWorkers: "block" })
  try {
    await installFirebaseFixtures(restarted)
    const restoredPage = await restarted.newPage()
    await restoredPage.goto(`${origin}/?${parameters}`)
    await expect(restoredPage.getByRole("heading", { name: /Continue to Browser cloud as E2E User/ })).toBeVisible()
    expect(signIns).toBe(1)
    await restoredPage.getByRole("button", { name: "Sign out", exact: true }).click()
    await expect(restoredPage.getByRole("heading", { name: "Pick up the thread." })).toBeVisible()
    await restoredPage.reload()
    await expect(restoredPage.getByRole("heading", { name: "Pick up the thread." })).toBeVisible()
  } finally {
    await restarted.close()
  }

  await signOut.click()
  await expect(page.getByRole("heading", { name: "Pick up the thread." })).toBeVisible()
  expect(
    (await page.context().cookies(origin)).some((cookie) => ["magi_session", "magi_csrf"].includes(cookie.name)),
  ).toBe(false)
  await page.reload()
  await expect(page.getByRole("heading", { name: "Pick up the thread." })).toBeVisible()
  expect(signIns).toBe(1)

  await signIn()
  expect(signIns).toBe(2)
  await page.goto(origin)
  await expect(page.getByText("E2E User", { exact: true })).toBeVisible()
  await expect(signOut).toHaveText("Sign out")
  await signOut.click()
  await expect(page.getByRole("heading", { name: "Sign in at Browser cloud" })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("heading", { name: "Sign in at Browser cloud" })).toBeVisible()
  await expect(page.getByText("E2E User", { exact: true })).toHaveCount(0)

  await page.goto(`${origin}/?${parameters}`)
  await signIn()
  expect(signIns).toBe(3)
  // A cookie-only restored account must also be able to sign out.
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  await page.reload()
  await expect(page.getByRole("heading", { name: /Continue to Browser cloud as E2E User/ })).toBeVisible()
  await signOut.click()
  await expect(page.getByRole("heading", { name: "Pick up the thread." })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("heading", { name: "Pick up the thread." })).toBeVisible()
  expect(signIns).toBe(3)
})
