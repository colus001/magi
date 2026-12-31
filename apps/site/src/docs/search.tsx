import { useEffect, useRef, useState } from "react"
import { ArrowUpRight, Search, X } from "lucide-react"
import type { Copy } from "@magi/i18n/site"
import type { Locale } from "@magi/i18n"
import { searchGuide, type Chapter } from "./guide"
import { guidePath } from "./paths"

export function GuideSearch({
  chapters,
  root,
  locale,
  text,
}: {
  chapters: Chapter[]
  root: string
  locale: Locale
  text: Copy
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState("")
  const [current, setCurrent] = useState(0)
  const [shortcut, setShortcut] = useState("⌘ K")
  const results = searchGuide(chapters, query)
  useEffect(() => {
    if (!/Mac|iPhone|iPad/.test(navigator.userAgent)) setShortcut("Ctrl K")
    function keydown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !event.isComposing) {
        event.preventDefault()
        if (dialog.current?.open) dialog.current.close()
        else if (!document.querySelector("dialog[open]")) dialog.current?.showModal()
      }
    }
    document.addEventListener("keydown", keydown)
    return () => document.removeEventListener("keydown", keydown)
  }, [])
  return (
    <>
      <button className="guide-search" aria-label={text.docsSearch} onClick={() => dialog.current?.showModal()}>
        <Search size={17} />
        <span>{text.docsSearch}</span>
        <kbd>{shortcut}</kbd>
      </button>
      <dialog
        className="search-box"
        aria-label={text.docsSearch}
        ref={dialog}
        onClose={() => {
          setQuery("")
          setCurrent(0)
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close()
        }}
      >
        <div className="search-input">
          <Search size={19} />
          <input
            type="search"
            autoFocus
            value={query}
            aria-label={text.docsSearch}
            placeholder={text.docsSearch}
            role="combobox"
            aria-autocomplete="list"
            aria-controls="results"
            aria-expanded={true}
            aria-activedescendant={results.length ? `result-${current}` : undefined}
            onChange={(event) => {
              setQuery(event.target.value)
              setCurrent(0)
              document.getElementById("results")?.scrollTo(0, 0)
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !results.length) return
              if (event.key === "Enter") {
                event.preventDefault()
                document.getElementById(`result-${current}`)?.click()
              }
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
              event.preventDefault()
              const next = (current + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length
              setCurrent(next)
              document.getElementById(`result-${next}`)?.scrollIntoView({ block: "nearest" })
            }}
          />
          <button className="icon" aria-label={text.close} onClick={() => dialog.current?.close()}>
            <X size={18} />
          </button>
        </div>
        <div id="results" role="listbox" aria-label={text.docsSearch}>
          {results.map(({ topic, title, item }, index) => (
            <a
              id={`result-${index}`}
              key={`${topic}/${item.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              href={`${root}${guidePath(locale, topic)}${item.id ? `#${item.id}` : ""}`}
              onPointerMove={() => setCurrent(index)}
              onClick={() => dialog.current?.close()}
            >
              <span>
                {item.id && <small>{title}</small>}
                {item.title}
              </span>
              <ArrowUpRight size={16} />
            </a>
          ))}
        </div>
        {!results.length && <p role="status">{text.docsEmpty}</p>}
      </dialog>
    </>
  )
}
