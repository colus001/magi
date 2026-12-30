import { cjk } from "@streamdown/cjk"
import { math } from "@streamdown/math"
import { fromMarkdown } from "mdast-util-from-markdown"
import { SKIP, visit } from "unist-util-visit"

export const markdownPlugins = { cjk, math }

function display(body: string) {
  return `\n$$\n${body.trim()}\n$$\n`
}

function normalizeProse(text: string) {
  // Streamdown uses double dollars inline and separate fence lines for display math.
  const delimiters =
    /(?<!\\)(\$\$|\\\[|\\\()|^ {0,3}\[([^\n[\]`]+)\][ \t]*$|(?<![\\$])\$(?![\s$])([^$\n]+?)(?<![\\\s])\$(?![$\d])/gm
  let result = ""
  let offset = 0
  for (let match; (match = delimiters.exec(text)); ) {
    const [raw, open, bracketed, inline] = match
    result += text.slice(offset, match.index)
    offset = delimiters.lastIndex
    if (bracketed) {
      result += /\\[a-zA-Z]+/.test(bracketed) && /[=^_{}]/.test(bracketed) ? display(bracketed) : raw
    } else if (inline) {
      result += `$$${inline}$$`
    } else {
      const close = open === "$$" ? "$$" : open === "\\[" ? "\\]" : "\\)"
      const end = text.indexOf(close, offset)
      // An open dollar fence would otherwise consume the rest of a streaming response.
      if (end < 0) return result + (open === "$$" ? "\\$\\$" : raw) + text.slice(offset)
      const body = text.slice(offset, end)
      result += open === "\\(" ? `$$${body}$$` : display(body)
      offset = delimiters.lastIndex = end + close.length
    }
  }
  return result + text.slice(offset)
}

export function normalizeMath(text: string) {
  if (!/\\[[(a-zA-Z]|\$/.test(text)) return text
  if (!/`|~~~|\]|<|^ {4}|^\t/m.test(text)) return normalizeProse(text)

  // Preserve Markdown code and link destinations verbatim, including multi-line fences.
  let result = ""
  let offset = 0
  visit(fromMarkdown(text), (node) => {
    if (!["code", "inlineCode", "link", "linkReference", "image", "definition", "html"].includes(node.type)) return
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) return
    result += normalizeProse(text.slice(offset, start)) + text.slice(start, end)
    offset = end
    return SKIP
  })
  return result + normalizeProse(text.slice(offset))
}
