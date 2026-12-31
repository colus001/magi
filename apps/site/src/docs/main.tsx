import { createRoot, hydrateRoot } from "react-dom/client"
import { locales } from "@magi/i18n"
import "@fontsource-variable/geist"
import "../style.css"
import "./docs.css"
import { Docs } from "./docs"
import { parseGuide } from "./guide"
import { topics } from "./paths"

const guides = import.meta.glob<string>("../../docs/*.md", { query: "?raw", import: "default", eager: true })
const parts = location.pathname
  .split("/docs/")
  .at(-1)!
  .split("/")
  .filter((part) => part && part !== "index.html")
const locale = locales.find((code) => parts[0] === code) ?? "en"
const topic = topics.find((slug) => slug === parts.at(-1)) ?? "start"
const chapters = parseGuide(guides[`../../docs/${locale}.md`])
const page = chapters[topics.indexOf(topic)]
const root = document.getElementById("root")!
const docs = <Docs locale={locale} chapters={chapters} topic={topic} source={root.dataset.source} />
document.documentElement.lang = locale
document.title = `${page.title} · Magi Docs`
if (root.hasChildNodes()) hydrateRoot(root, docs)
else createRoot(root).render(docs)

const section = new URLSearchParams(location.search).get("section")
if (section && page.sections[Number(section)]) {
  location.replace(`#${page.sections[Number(section)].id}`)
  history.replaceState(null, "", location.pathname + location.hash)
}
