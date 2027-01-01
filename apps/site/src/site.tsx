import { useEffect, useRef, useState } from "react"
import { languageNames, locales, type Locale } from "@magi/i18n"
import {
  ArrowUpRight,
  ChevronDown,
  Download,
  Earth,
  Globe,
  KeyRound,
  Menu,
  MessagesSquare,
  Monitor,
  Moon,
  Plus,
  ScanSearch,
  Sun,
  Waypoints,
  X,
} from "lucide-react"
import { copy, type Copy } from "@magi/i18n/site"
import { Demo } from "./demo"
import {
  checksums,
  desktopOS,
  desktopSource,
  installers,
  isDesktopRelease,
  latest,
  release,
  repository,
  webApp,
  type DesktopRelease,
} from "./release"
import { guidePath } from "./docs/paths"

const shortName = { en: "EN", ko: "KO", ja: "JA", "zh-Hans": "简中" }
const featureIcons = [MessagesSquare, Waypoints, ScanSearch, Monitor, KeyRound, Earth]

export function Brand({ href = "#top" }: { href?: string }) {
  return (
    <a href={href} className="brand">
      <span aria-hidden="true" />
      magi
    </a>
  )
}

function Scenery() {
  return (
    <div className="landscape" aria-hidden="true">
      <div className="sun" />
      <svg className="birds" viewBox="0 0 220 90" fill="currentColor">
        <defs>
          <path id="bird" d="M0 0 Q9 1 13 7 Q16 2 26 3 Q18 4 13 10 Q8 3 0 0" />
        </defs>
        <use href="#bird" transform="translate(7 53) rotate(-8) scale(.5)" />
        <use href="#bird" transform="translate(39 61) rotate(-15) scale(.67)" />
        <use href="#bird" transform="translate(56 21) rotate(9) scale(.55)" />
        <use href="#bird" transform="translate(86 33) rotate(-18) scale(.96)" />
        <use href="#bird" transform="translate(117 5) rotate(-12) scale(.52)" />
        <use href="#bird" transform="translate(143 20) rotate(12) scale(.4)" />
        <use href="#bird" transform="translate(185 2) rotate(-12) scale(.33)" />
      </svg>
    </div>
  )
}

function Header({ text, locale, onChange }: { text: Copy; locale: Locale; onChange: (locale: Locale) => void }) {
  const [open, setOpen] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const header = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open) return
    function close(event: Event) {
      if (!header.current?.contains(event.target as Node)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return
      setOpen(false)
      menuButton.current?.focus()
    }
    document.addEventListener("keydown", escape)
    document.addEventListener("pointerdown", close)
    document.addEventListener("focusin", close)
    return () => {
      document.removeEventListener("keydown", escape)
      document.removeEventListener("pointerdown", close)
      document.removeEventListener("focusin", close)
    }
  }, [open])
  return (
    <header ref={header}>
      <Brand />
      <div className="settings flex items-center">
        <Preferences text={text} locale={locale} onChange={onChange} />
        <button
          className="icon menu"
          ref={menuButton}
          aria-label={text.menu}
          aria-expanded={open}
          aria-controls="nav"
          onClick={() => setOpen(!open)}
        >
          {open ? <X size={21} /> : <Menu size={21} />}
        </button>
      </div>
      <nav id="nav" data-open={open} onClick={() => setOpen(false)}>
        <a href="#features">{text.features}</a>
        <a href="#download">{text.download}</a>
        <a href={`./${guidePath(locale)}`}>{text.docs}</a>
        <a href="#faq">{text.faq}</a>
        <a href={repository}>
          GitHub <ArrowUpRight size={14} />
        </a>
      </nav>
    </header>
  )
}

export function Preferences({
  text,
  locale,
  onChange,
}: {
  text: Copy
  locale: Locale
  onChange: (locale: Locale) => void
}) {
  function toggleTheme() {
    const root = document.documentElement
    const dark = getComputedStyle(root).colorScheme === "dark"
    root.dataset.theme = dark ? "light" : "dark"
    try {
      localStorage.setItem("magi.site.theme", root.dataset.theme)
    } catch {
      /* Keep the choice for this page. */
    }
  }
  return (
    <>
      <label className="language flex items-center gap-2">
        <Globe size={17} />
        {shortName[locale]}
        <ChevronDown size={13} />
        <select
          value={locale}
          aria-label={text.language}
          onChange={(event) => {
            const language = locales.find((code) => code === event.currentTarget.value)
            if (language) onChange(language)
          }}
        >
          {locales.map((code) => (
            <option value={code} key={code} lang={code}>
              {languageNames[code]}
            </option>
          ))}
        </select>
      </label>
      <span className="separator" />
      <button className="icon theme" onClick={toggleTheme} aria-label={text.theme} title={text.theme}>
        <Sun size={19} />
        <Moon size={18} />
      </button>
    </>
  )
}

export function Site({ initialLocale, source = repository }: { initialLocale: Locale; source?: string }) {
  const [locale, setLocale] = useState(initialLocale)
  const [os, setOs] = useState("")
  const [desktop, setDesktop] = useState<DesktopRelease>()
  const text = copy(locale)
  useEffect(() => {
    setOs(desktopOS(navigator.userAgent, navigator.maxTouchPoints))
    const controller = new AbortController()
    fetch(latest, { credentials: "omit", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return
        const data: unknown = await response.json()
        if (isDesktopRelease(data)) setDesktop(data)
      })
      .catch(() => {
        // Fixed links still work without release metadata.
      })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    document.documentElement.lang = locale
    document.title = `Magi — ${text.first} ${text.second}`
  }, [locale, text.first, text.second])
  function changeLanguage(language: Locale) {
    setLocale(language)
    try {
      localStorage.setItem("magi.site.language", language)
    } catch {
      /* The page also works without storage. */
    }
  }
  return (
    <div id="top" lang={locale}>
      <a className="skip" href="#main">
        {text.skip}
      </a>
      <Header text={text} locale={locale} onChange={changeLanguage} />
      <main id="main">
        <section className="intro text-center">
          <Scenery />
          <h1>
            {text.first} <em>{text.second}</em>
          </h1>
          <p>
            {text.intro} <span>{text.intro2}</span>
          </p>
          <div className="actions flex flex-wrap items-center justify-center gap-3">
            <a className="primary" href="#download">
              <Download size={18} />
              {text.downloadFor(os)}
            </a>
            <a className="secondary" href={webApp}>
              {text.open}
              <ArrowUpRight size={18} />
            </a>
          </div>
        </section>
        <Demo text={text} />
        <section className="section" id="features">
          <h2>{text.featureHeading}</h2>
          <div className="features grid md:grid-cols-3">
            {text.highlights.map(([label, description], index) => {
              const Icon = featureIcons[index]
              return (
                <article key={label}>
                  <Icon size={25} />
                  <h3>{label}</h3>
                  <p>{description}</p>
                </article>
              )
            })}
          </div>
        </section>
        <section className="section" id="download">
          <h2>
            {text.download}{" "}
            {desktop && (
              <span>
                Magi {desktop.version}
                {desktop.prerelease && ` · ${text.prerelease}`}
              </span>
            )}
          </h2>
          <div className="downloads grid md:grid-cols-3">
            {Object.entries(installers).map(([platform, files]) => (
              <div key={platform} data-current={platform === os}>
                <h3>{platform}</h3>
                {files.map(({ label, url }) => (
                  <a key={url} href={url} aria-label={`${platform} ${label}`}>
                    <Download size={16} />
                    {label}
                  </a>
                ))}
                {platform === "macOS" && desktop?.macNotarized != null && (
                  <p>{desktop.macNotarized ? text.notarized : text.notNotarized}</p>
                )}
                {platform === "Windows" && desktop?.windowsSigned != null && (
                  <p>{desktop.windowsSigned ? text.signed : text.unsigned}</p>
                )}
              </div>
            ))}
          </div>
          <p className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <a href={release}>
              {text.release} <ArrowUpRight size={14} />
            </a>
            <a href={checksums}>
              SHA256SUMS <Download size={14} />
            </a>
            <a href={desktopSource}>
              {text.source} <ArrowUpRight size={14} />
            </a>
            <a href={`${repository}/releases`}>
              {text.allReleases} <ArrowUpRight size={14} />
            </a>
          </p>
        </section>
        <section id="faq" className="section">
          <h2>{text.faq}</h2>
          <div>
            {text.questions.map(([question, answer]) => (
              <details key={question}>
                <summary>
                  {question}
                  <Plus size={20} />
                </summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <footer className="section flex flex-wrap items-center">
        <Brand />
        <a href={`./${guidePath(locale, "privacy")}`}>{text.privacy}</a>
        <a href={`./${guidePath(locale, "self-hosting")}`}>{text.hosting}</a>
        <a href={`${repository}/blob/main/LICENSE`}>AGPL-3.0</a>
        <a href={source}>
          {text.source}
          <ArrowUpRight size={14} />
        </a>
      </footer>
    </div>
  )
}
