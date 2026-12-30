import { lexer, Marked, marked } from "marked"
import markedCjkFriendly from "marked-cjk-friendly"

// Each renderer owns its tokenizer; do not mutate Marked's process-wide defaults.
export const mathMarker = "\0math:"

// Keep consecutive prose in one native selection range. Preserve the app's
// custom math, literal HTML, image links and fenced-code controls at block boundaries.
export function markdownSections(text: string) {
  const tokens = lexer(text, { gfm: true, tokenizer: createMarkdownTokenizer() })
  // Reference definitions belong to the whole document.
  if (Object.keys(tokens.links).length) return [{ native: false, text }]
  const sections: { native: boolean; text: string }[] = []
  for (const token of tokens) {
    const last = sections.at(-1)
    if (token.type === "space") {
      if (last) last.text += token.raw
      continue
    }
    const cjkEmphasis =
      /(?!\*)[\p{P}\p{S}]\*{1,3}[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
    let native = !token.raw.includes("![") && !token.raw.includes("<") && !cjkEmphasis.test(token.raw)
    marked.walkTokens([token], (part) => {
      if (
        part.type === "code" ||
        part.type === "html" ||
        part.type === "image" ||
        part.type === "table" ||
        (part.type === "codespan" && part.text.startsWith(mathMarker))
      )
        native = false
    })
    if (last?.native === native) last.text += token.raw
    else sections.push({ native, text: token.raw })
  }
  return sections
}

export function createMarkdownTokenizer() {
  const tokenizer = new Marked(markedCjkFriendly()).defaults.tokenizer!
  const { fences, escape, codespan, inlineText } = tokenizer
  tokenizer.fences = function (src) {
    const block = /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\[([^\n[\]`]+)\])[ \t]*(?:\n|$)/.exec(src)
    if (!block) return fences.call(this, src)
    const plain = block[3]
    if (plain && (!/\\[a-zA-Z]+/.test(plain) || !/[=^_{}]/.test(plain))) return undefined
    return { type: "code", raw: block[0], lang: mathMarker, text: (block[1] ?? block[2] ?? plain)!.trim() }
  }
  // Let codespan consume complete math before Markdown interprets its punctuation.
  tokenizer.escape = function (src) {
    if (/^\\\(.+?\\\)/.test(src)) return undefined
    return escape.call(this, src)
  }
  tokenizer.codespan = function (src) {
    const match = /^(?:\\\((.+?)\\\)|\$(?![\s$])([^$\n]*?[^$\\\s])\$(?![$\d]))/.exec(src)
    if (!match) return codespan.call(this, src)
    return { type: "codespan", raw: match[0], text: mathMarker + (match[1] ?? match[2]) }
  }
  tokenizer.inlineText = function (src) {
    const token = inlineText.call(this, src)
    const index = token?.raw.indexOf("$", 1) ?? -1
    if (!token || index < 0) return token
    const raw = token.raw.slice(0, index)
    return { ...token, raw, text: raw }
  }
  return tokenizer
}
