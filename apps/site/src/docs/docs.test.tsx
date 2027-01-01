import { existsSync, readFileSync } from "node:fs"
import { renderToString } from "react-dom/server"
import { expect, test } from "vitest"
import { locales, type Locale } from "@magi/i18n"
import { copy } from "@magi/i18n/site"
import { Docs } from "./docs"
import { webApp } from "../release"
import { parseGuide, searchGuide } from "./guide"
import { guidePath, siteRoot, topics } from "./paths"

const load = (locale: Locale) => parseGuide(readFileSync(`docs/${locale}.md`, "utf8"))
const english = load("en")

test.each(locales)("renders all %s topics at their own static paths", (locale) => {
  const chapters = load(locale)
  expect(chapters.map((page) => page.topic)).toEqual(topics)
  expect(chapters.map((page) => page.sections.length)).toEqual(english.map((page) => page.sections.length))
  for (const { topic, title, sections } of chapters) {
    const url = new URL(guidePath(locale, topic), "https://example.org/magi/")
    const html = renderToString(<Docs locale={locale} chapters={chapters} topic={topic} />)
    expect(html).toContain(`<h1>${title}</h1>`)
    if (topic === "start") expect(html.split("<article")[1]).toContain(`href="${webApp}"`)
    expect(html).not.toContain('href="https://magi.bvlt.run/')
    expect(html).toContain(`/edit/develop/apps/site/docs/${locale}.md`)
    for (const { id, body } of sections) {
      expect(body.length).toBeGreaterThan(0)
      expect(html).toContain(`href="#${id}"`)
      expect(html).toContain(`<h2 id="${id}">`)
    }
    for (const other of topics) {
      const href = siteRoot(locale, topic) + guidePath(locale, other)
      expect(html).toContain(`href="${href}"`)
      expect(new URL(href, url).pathname).toEqual(`/magi/${guidePath(locale, other)}`)
    }
    for (const [, src] of html.matchAll(/<img src="([^"]+)"/g)) {
      expect(src).toContain(`-${locale}.webp`)
      expect(existsSync(`public/${new URL(src, url).pathname.slice("/magi/".length)}`)).toBe(true)
    }
  }
})

test.each(locales)("covers each platform in the %s installation help linked from downloads", (locale) => {
  const help = load(locale).find(({ topic }) => topic === "devices")!.sections[1]
  expect(help.title).toBe(copy(locale).installHelp)
  for (const term of ["macOS", "SmartScreen", "SHA256SUMS", "AppImage", "FUSE"]) expect(help.plain).toContain(term)
})

test.each(locales)("keeps %s setup commands in sync and agent prompts separately copyable", (locale) => {
  const chapters = load(locale)
  const commands = (guide: typeof chapters) =>
    guide
      .find(({ topic }) => topic === "self-hosting")!
      .sections.flatMap(({ body }) => body.flatMap((node) => (node.type === "code" ? [node.value] : [])))
  expect(commands(chapters)).toEqual(commands(english))
  const setup = renderToString(<Docs locale={locale} chapters={chapters} topic="self-hosting" />)
  const link = siteRoot(locale, "self-hosting") + guidePath(locale, "agent-setup")
  expect(setup.split("<article")[1].split("</article>")[0]).toContain(`href="${link}"`)
  const prompts = renderToString(<Docs locale={locale} chapters={chapters} topic="agent-setup" />)
  expect(prompts.split(`aria-label="${copy(locale).promptCopy}"`)).toHaveLength(5)
  expect(searchGuide(chapters, "docker compose up").some(({ topic }) => topic === "agent-setup")).toBe(true)
})

test("search covers headings, section text and code within the selected language", () => {
  const korean = load("ko")
  expect(searchGuide(korean, "")).toHaveLength(topics.length)
  expect(searchGuide(korean, "  아카이브   복원 ")[0]).toMatchObject({ topic: "chat", item: { id: "대화-옮기기" } })
  expect(searchGuide(english, "magi_cloud_origin")[0].topic).toBe("self-hosting")
  expect(searchGuide(english, "Claude")[0].topic).toBe("providers")
  expect(searchGuide(load("ja"), "一時停止")[0].topic).toBe("memory")
  expect(searchGuide(load("zh-Hans"), "归档").some(({ topic }) => topic === "chat")).toBe(true)
  expect(searchGuide(english, "교토")).toEqual([])
})

test("invalid chapter structure and unsafe Markdown stop the build", () => {
  const source = readFileSync("docs/en.md", "utf8")
  expect(() => parseGuide(source.split("# Connecting providers")[0])).toThrow()
  expect(() => parseGuide(`${source}\n## Magi will not open`)).toThrow()
  const chapters = parseGuide(`${source}\n\n[invalid](javascript:alert)`)
  expect(() => renderToString(<Docs locale="en" topic="troubleshooting" chapters={chapters} />)).toThrow(
    /Invalid guide link/,
  )
})
