import { createRoot, hydrateRoot } from "react-dom/client"
import { isLanguagePreference, resolveLocale } from "@magi/i18n"
import "@fontsource-variable/geist"
import "./style.css"
import { Site } from "./site"

let saved: string | null = null
try {
  saved = localStorage.getItem("magi.site.language")
} catch {
  // System preferences still work when storage is unavailable.
}
const locale = resolveLocale(isLanguagePreference(saved) ? saved : "system", navigator.languages)
const root = document.getElementById("root")!
const site = <Site initialLocale={locale} source={root.dataset.source} />
if (root.hasChildNodes() && locale === "en") hydrateRoot(root, site)
else createRoot(root).render(site)
