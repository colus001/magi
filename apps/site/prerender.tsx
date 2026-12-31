import { mkdir, readFile, writeFile } from "node:fs/promises"
import { renderToStaticMarkup, renderToString } from "react-dom/server"
import { locales } from "@magi/i18n"
import { Docs } from "./src/docs/docs"
import { parseGuide } from "./src/docs/guide"
import { guidePath, siteRoot } from "./src/docs/paths"
import { Site } from "./src/site"
import { repository } from "./src/release"

const template = await readFile("dist/index.html", "utf8")
const ref = process.env.MAGI_SITE_SOURCE_REF
const source = ref ? `${repository}/tree/${encodeURIComponent(ref)}` : repository
const html = renderToString(<Site initialLocale="en" source={source} />)
await writeFile(
  "dist/index.html",
  template.replace('<div id="root"></div>', () => `<div id="root" data-source="${source}">${html}</div>`),
)

const docs = await readFile("dist/docs/index.html", "utf8")
for (const locale of locales) {
  const chapters = parseGuide(await readFile(`docs/${locale}.md`, "utf8"))
  for (const { topic, title, intro } of chapters) {
    const dir = `dist/${guidePath(locale, topic)}`
    const prefix = siteRoot(locale, topic)
    const metadata = renderToStaticMarkup(
      <>
        <title>{`${title} · Magi Docs`}</title>
        <meta name="description" content={intro} />
      </>,
    )
    const content = renderToString(<Docs locale={locale} topic={topic} chapters={chapters} source={source} />)
    await mkdir(dir, { recursive: true })
    await writeFile(
      `${dir}index.html`,
      docs
        .replaceAll('"../', `"${prefix}`)
        .replace('lang="en"', `lang="${locale}"`)
        .replace("<title>Magi Docs</title>", () => metadata)
        .replace('<div id="root"></div>', () => `<div id="root" data-source="${source}">${content}</div>`),
    )
  }
}
