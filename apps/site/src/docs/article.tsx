import { useState, type ReactNode } from "react"
import { Check, CopyIcon, Info } from "lucide-react"
import type { Nodes } from "mdast"
import type { Copy } from "@magi/i18n/site"
import type { Locale } from "@magi/i18n"
import { guidePath, topics } from "./paths"
import type { Chapter } from "./guide"

function CodeBlock({ code, text, prompt }: { code: string; text: Copy; prompt: boolean }) {
  const [status, setStatus] = useState("")
  const label = prompt ? text.promptCopy : text.codeCopy
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setStatus(text.copied)
    } catch {
      setStatus(text.copyError)
    }
  }
  return (
    <div className={prompt ? "guide-code guide-prompt" : "guide-code"}>
      <div>
        <span aria-live="polite">{status}</span>
        <button
          className={prompt ? "prompt-copy" : "icon"}
          aria-label={label}
          title={label}
          onClick={copy}
          onBlur={() => setStatus("")}
        >
          {status === text.copied ? <Check size={16} /> : <CopyIcon size={16} />}
          {prompt && label}
        </button>
      </div>
      <pre tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  )
}

export function Article({
  chapter,
  locale,
  root,
  text,
}: {
  chapter: Chapter
  locale: Locale
  root: string
  text: Copy
}) {
  function render(node: Nodes, key: number): ReactNode {
    const children = "children" in node ? node.children.map(render) : null
    switch (node.type) {
      case "paragraph":
        return <p key={key}>{children}</p>
      case "text":
        return node.value
      case "strong":
        return <strong key={key}>{children}</strong>
      case "inlineCode":
        return <code key={key}>{node.value}</code>
      case "code":
        return <CodeBlock key={key} code={node.value} text={text} prompt={node.lang === "prompt"} />
      case "list":
        return node.ordered ? <ol key={key}>{children}</ol> : <ul key={key}>{children}</ul>
      case "listItem":
        return <li key={key}>{children}</li>
      case "blockquote":
        return (
          <blockquote key={key}>
            <Info size={18} />
            <div>{children}</div>
          </blockquote>
        )
      case "link": {
        const topic = topics.find((slug) => node.url === `#${slug}`)
        const href = topic ? root + guidePath(locale, topic) : node.url === "#download" ? `${root}#download` : node.url
        if (!topic && node.url !== "#download" && !href.startsWith("https://"))
          throw new Error(`Invalid guide link: ${href}`)
        return (
          <a key={key} href={href}>
            {children}
          </a>
        )
      }
      case "image": {
        if (!/^\.\.\/public\/guides\/[\w-]+\.webp$/.test(node.url)) throw new Error("Expected a local guide screenshot")
        const src = root + node.url.slice("../public/".length)
        return (
          <a key={key} className="guide-image" href={src}>
            <img src={src} alt={node.alt ?? ""} />
          </a>
        )
      }
      default:
        throw new Error(`Unsupported guide markup: ${node.type}`)
    }
  }
  return (
    <article className="guide-content">
      <h1>{chapter.title}</h1>
      <p className="guide-intro">{chapter.intro}</p>
      {chapter.sections.map((section) => (
        <section key={section.id}>
          <h2 id={section.id}>
            <a href={`#${section.id}`}>{section.title}</a>
          </h2>
          {section.body.map(render)}
        </section>
      ))}
    </article>
  )
}
