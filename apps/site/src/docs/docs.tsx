import { useEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot,
  Brain,
  ChevronRight,
  CircleHelp,
  FilePenLine,
  KeyRound,
  List,
  Menu,
  MessagesSquare,
  MonitorSmartphone,
  Plug,
  ScanSearch,
  Server,
  ShieldCheck,
  Waypoints,
  X,
} from "lucide-react"
import type { Locale } from "@magi/i18n"
import { copy } from "@magi/i18n/site"
import { Brand, Preferences } from "../site"
import { repository, webApp } from "../release"
import { Article } from "./article"
import type { Chapter } from "./guide"
import { guidePath, siteRoot, topics, type Topic } from "./paths"
import { GuideSearch } from "./search"

const icons = {
  start: BookOpen,
  providers: KeyRound,
  chat: MessagesSquare,
  magi: Waypoints,
  research: ScanSearch,
  memory: Brain,
  mcp: Plug,
  devices: MonitorSmartphone,
  "self-hosting": Server,
  "agent-setup": Bot,
  privacy: ShieldCheck,
  troubleshooting: CircleHelp,
}
const group = (index: number) => (index < 2 ? 0 : index < 7 ? 1 : 2)

export function Docs({
  locale,
  chapters,
  topic,
  source = repository,
}: {
  locale: Locale
  chapters: Chapter[]
  topic: Topic
  source?: string
}) {
  const text = copy(locale)
  const index = topics.indexOf(topic)
  const chapter = chapters[index]
  const root = siteRoot(locale, topic)
  const drawer = useRef<HTMLDialogElement>(null)
  const [active, setActive] = useState(chapter.sections[0].id)
  const link = (page: Chapter) => root + guidePath(locale, page.topic)
  useEffect(() => {
    function track() {
      const bottom =
        window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2
      const section = chapter.sections.findLast(
        ({ id }) => bottom || document.getElementById(id)!.getBoundingClientRect().top < 142,
      )
      setActive(section?.id ?? chapter.sections[0].id)
    }
    track()
    window.addEventListener("scroll", track, { passive: true })
    window.addEventListener("resize", track)
    return () => {
      window.removeEventListener("scroll", track)
      window.removeEventListener("resize", track)
    }
  }, [chapter])
  function changeLanguage(language: Locale) {
    try {
      localStorage.setItem("magi.site.language", language)
    } catch {
      /* The locale is also part of the URL. */
    }
    const anchor = chapter.sections.findIndex(({ id }) => `#${encodeURIComponent(id)}` === location.hash)
    location.href = root + guidePath(language, topic) + (anchor >= 0 ? `?section=${anchor}` : "")
  }
  const contents = (
    <div className="guide-list">
      {text.groups.map((name, groupIndex) => (
        <div key={name}>
          <strong>{name}</strong>
          {chapters.map((page, i) => {
            if (group(i) !== groupIndex) return null
            const Icon = icons[page.topic]
            return (
              <a aria-current={page.topic === topic ? "page" : undefined} key={page.topic} href={link(page)}>
                <Icon size={16} />
                {page.title}
              </a>
            )
          })}
        </div>
      ))}
      <a href={webApp}>
        {text.open} <ArrowUpRight size={15} />
      </a>
    </div>
  )
  const outline = (
    <div className="guide-anchors">
      {chapter.sections.map(({ title, id }) => (
        <a key={id} href={`#${id}`} aria-current={id === active ? "location" : undefined}>
          {title}
        </a>
      ))}
    </div>
  )
  return (
    <div className="docs" id="top" lang={locale}>
      <a className="skip" href="#main">
        {text.skip}
      </a>
      <div className="guide-header">
        <div className="guide-width">
          <div className="guide-brand">
            <button className="icon drawer-open" aria-label={text.menu} onClick={() => drawer.current?.showModal()}>
              <Menu size={20} />
            </button>
            <Brand href={root} />
            <span>/</span>
            <a href={root + guidePath(locale)}>{text.docs}</a>
          </div>
          <GuideSearch chapters={chapters} locale={locale} root={root} text={text} />
          <div className="guide-prefs">
            <a href={repository}>
              GitHub <ArrowUpRight size={15} />
            </a>
            <Preferences text={text} locale={locale} onChange={changeLanguage} />
          </div>
        </div>
      </div>
      <dialog
        className="guide-drawer"
        ref={drawer}
        aria-label={text.docs}
        onClick={(event) => {
          if (event.target === event.currentTarget || (event.target as Element).closest("a")) drawer.current?.close()
        }}
      >
        <div>
          <button className="icon" aria-label={text.close} onClick={() => drawer.current?.close()}>
            <X size={19} />
          </button>
          {contents}
        </div>
      </dialog>
      <div className="guide-layout guide-width">
        <aside className="guide-sidebar" aria-label={text.docs}>
          {contents}
        </aside>
        <main id="main">
          <div className="guide-crumb">
            {text.docs}
            <ChevronRight size={14} />
            {text.groups[group(index)]}
          </div>
          <details
            className="guide-mobile-outline"
            onClick={(event) => {
              if ((event.target as Element).closest("a")) event.currentTarget.open = false
            }}
          >
            <summary>
              <List size={16} />
              {text.onPage}
            </summary>
            {outline}
          </details>
          <Article chapter={chapter} locale={locale} root={root} text={text} />
          <a className="guide-edit" href={`${repository}/edit/develop/apps/site/docs/${locale}.md`}>
            <FilePenLine size={15} />
            {text.edit}
          </a>
          <div className="guide-pages">
            {index > 0 && (
              <a href={link(chapters[index - 1])}>
                <small>
                  <ArrowLeft size={14} />
                  {text.previous}
                </small>
                {chapters[index - 1].title}
              </a>
            )}
            {index < chapters.length - 1 && (
              <a rel="next" href={link(chapters[index + 1])}>
                <small>
                  {text.next}
                  <ArrowRight size={14} />
                </small>
                {chapters[index + 1].title}
              </a>
            )}
          </div>
          <div className="guide-legal">
            <a href={source}>{text.source}</a>
            <a href={`${repository}/blob/main/LICENSE`}>AGPL-3.0</a>
          </div>
        </main>
        <aside className="guide-outline" aria-label={text.onPage}>
          <strong>
            <List size={16} />
            {text.onPage}
          </strong>
          {outline}
        </aside>
      </div>
    </div>
  )
}
