import { locales } from "@magi/i18n"
import { renderToString } from "react-dom/server"
import { expect, test } from "vitest"
import { copy } from "@magi/i18n/site"
import { checksums, desktopOS, desktopSource, installers, release, webApp } from "./release"
import { Site } from "./site"
import { guidePath } from "./docs/paths"

test.each(locales)("renders the %s site and example conversations without a browser or API", (locale) => {
  const source = "https://example.org/magi/tree/site-test"
  const page = renderToString(<Site initialLocale={locale} source={source} />)
  const text = copy(locale)
  expect(page).toContain(text.first)
  expect(page).toContain(text.second)
  expect(page).toContain(`href="${webApp}"`)
  expect(page).toContain(`href="${release}"`)
  expect(page).toContain(`href="${checksums}"`)
  expect(page).not.toContain("desktop-v")
  expect(page).toContain(`href="${desktopSource}"`)
  expect(page).toContain(`href="${source}"`)
  expect(page).toContain(`href="./${guidePath(locale)}"`)
  const downloads = page.split('id="download"')[1].split("</section>")[0]
  expect(downloads).toContain(`href="./${guidePath(locale, "devices")}?section=1"`)
  expect(downloads).toContain(text.installHelp)
  for (const { title, turns } of text.chats) {
    expect(page).toContain(title)
    expect(turns).toHaveLength(3)
    for (const [prompt, answer] of turns) {
      expect(prompt).toBeTruthy()
      expect(answer).toBeTruthy()
    }
  }
  for (const id of ["features", "download", "faq"]) {
    expect(page).toContain(`href="#${id}"`)
    expect(page).toContain(`id="${id}"`)
  }
  const ids = Array.from(page.matchAll(/ id="([^"]+)"/g), (match) => match[1])
  expect(new Set(ids).size).toBe(ids.length)
  for (const { url } of Object.values(installers).flat()) expect(page).toContain(`href="${url}"`)
})

test.each([
  ["Macintosh; Intel Mac OS X", 0, "macOS"],
  ["Windows NT 10.0; Win64; x64", 0, "Windows"],
  ["X11; Linux x86_64", 0, "Linux"],
  ["Macintosh; Intel Mac OS X", 5, ""],
  ["Linux; Android 13; Mobile", 5, ""],
  ["Windows NT 10.0; ARM64", 0, ""],
  ["iPhone; CPU iPhone OS", 5, ""],
  ["Linux aarch64", 0, ""],
  ["", 0, ""],
])("chooses the download label for %s with %i touch points", (agent, touchPoints, expected) => {
  expect(desktopOS(agent, touchPoints)).toBe(expected)
})
