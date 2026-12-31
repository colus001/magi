import { fromMarkdown } from "mdast-util-from-markdown"
import { toString } from "mdast-util-to-string"
import type { RootContent } from "mdast"
import { topics, type Topic } from "./paths"

export type Chapter = {
  topic: Topic
  title: string
  intro: string
  sections: { id: string; title: string; body: RootContent[]; plain: string }[]
}

export function parseGuide(markdown: string): Chapter[] {
  const chapters: Chapter[] = []
  for (const node of fromMarkdown(markdown).children) {
    if (node.type === "heading" && node.depth === 1) {
      chapters.push({ topic: topics[chapters.length], title: toString(node), intro: "", sections: [] })
      continue
    }
    const chapter = chapters.at(-1)
    if (!chapter) throw new Error("Start each guide with a title")
    if (node.type === "heading" && node.depth === 2) {
      const title = toString(node)
      const id = title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-|-$/g, "")
      if (!id || chapter.sections.some((section) => section.id === id)) throw new Error(`Invalid section: ${title}`)
      chapter.sections.push({ id, title, body: [], plain: "" })
      continue
    }
    const section = chapter.sections.at(-1)
    if (!section) {
      if (node.type !== "paragraph" || chapter.intro)
        throw new Error(`Expected a short introduction for ${chapter.title}`)
      chapter.intro = toString(node)
    } else {
      section.body.push(node)
      section.plain += ` ${toString(node)}`
    }
  }
  if (chapters.length !== topics.length || chapters.some((page) => !page.intro || !page.sections.length)) {
    throw new Error("Expected one complete chapter per documentation topic")
  }
  return chapters
}

export function searchGuide(chapters: Chapter[], query: string) {
  if (!query.trim())
    return chapters.map(({ topic, title, intro }) => ({
      topic,
      title,
      item: { id: "", title, plain: intro },
      score: 0,
    }))
  const terms = query.toLowerCase().trim().split(/\s+/)
  return chapters
    .flatMap(({ topic, title, intro, sections }) => {
      const items = [{ title, id: "", plain: intro }, ...sections]
      return items.flatMap((item) => {
        const heading = item.title.toLowerCase()
        const haystack = `${title} ${item.title} ${item.plain}`.toLowerCase()
        if (!terms.every((term) => haystack.includes(term))) return []
        const score = terms.filter((term) => heading.includes(term)).length
        return [{ topic, title, item, score }]
      })
    })
    .sort((a, b) => b.score - a.score)
}
