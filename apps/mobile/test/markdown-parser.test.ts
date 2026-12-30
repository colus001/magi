import { lexer, marked, type Token } from "marked"
import { expect, test } from "vitest"
import { createMarkdownTokenizer, markdownSections, mathMarker } from "../src/markdown-parser"
import { mathSvg } from "../src/math-svg"

const tokensFor = (source: string) => lexer(source, { gfm: true, tokenizer: createMarkdownTokenizer() })

test("keeps consecutive Korean prose in a single selection range around code and equations", () => {
  const prose = "## 결과\n\n**선택** 테스트입니다.\n\n두 번째 문단입니다.\n\n"
  const special = "```ts\n  const x = 42\n```\n\n$$x^2$$\n\n"
  const end = "마지막 문단"
  expect(markdownSections(prose + special + end)).toEqual([
    { native: true, text: prose },
    { native: false, text: special },
    { native: true, text: end },
  ])
})

test.each([
  "![image](https://example.com/image.png)",
  "[![alt](https://example.com)](https://example.com)",
  "<video src='https://example.com' />",
  "평균 $x_i$와 \\(\\theta_i\\)",
  "[출처][ref]\n\n[ref]: https://example.com",
  "| A | B |\n| --- | --- |\n| 1 | 2 |",
])("retains the custom rendering boundary for %s", (text) => {
  expect(markdownSections(text)).toEqual([{ native: false, text }])
})

test("renders standalone model soup equations with local SVG paths", () => {
  const tex = String.raw`\theta_{soup}=\frac{1}{N}\sum_{i=1}^{N}\theta_i`
  for (const block of [`[ ${tex} ]`, `\\[${tex}\\]`, `$$\n${tex}\n$$`]) {
    expect(tokensFor(`평균:\n\n${block}\n\n결과`)).toContainEqual(
      expect.objectContaining({ lang: mathMarker, text: tex }),
    )
  }
  const svg = mathSvg(tex, true)
  expect(svg?.xml).toContain("<path")
  expect(svg?.xml).toContain('data-mml-node="mfrac"')
  expect(svg?.xml).not.toContain("href=")
  expect(mathSvg("\\frac{1}", true)).toBeUndefined()
  expect(mathSvg("\\href{https://example.com}{x}", true)).toBeUndefined()
})

test("recognizes inline math without interpreting code, prices or incomplete input", () => {
  const tokens = tokensFor("평균 $x_i$와 \\(\\theta_i\\) ` $x$ ` $10 and $20\n\n$$\n\\frac{1}")
  expect(collect(tokens, "codespan")).toMatchObject([
    { text: mathMarker + "x_i" },
    { text: mathMarker + "\\theta_i" },
    { text: "$x$" },
  ])
  expect(collect(tokens, "code")).toEqual([])
})
const collect = (tokens: Token[], type: string) => {
  const found: Token[] = []
  marked.walkTokens(tokens, (token) => {
    if (token.type === type) found.push(token)
  })
  return found
}

test.each([
  ["**“어떤 질문인가?”**가 이어집니다.", "“어떤 질문인가?”"],
  ["**이 괄호(parenthesis)**가 강조를 깨지 않습니다.", "이 괄호(parenthesis)"],
  ["**「日本語」**の強調", "「日本語」"],
  ["**这些标点。**不会破坏强调", "这些标点。"],
])("recognizes CJK emphasis without inserting presentation characters: %s", (source, expected) => {
  const tokens = tokensFor(source)
  expect(markdownSections(source)).toEqual([{ native: false, text: source }])
  expect(collect(tokens, "strong")).toMatchObject([{ text: expected }])
  expect(tokens.map((token) => token.raw).join("")).toBe(source)
})

test("supports incremental fences and emphasis, then authoritative full text", () => {
  const prefixes = [
    '## Answer\n\n```ts\nconst x = "**literal**"',
    '## Answer\n\n```ts\nconst x = "**literal**"\n```\n\n**“미완성”',
    '## Answer\n\n```ts\nconst x = "**literal**"\n```\n\n**“미완성”**이 완료됩니다.',
  ]
  for (const source of prefixes) {
    const sections = markdownSections(source)
    expect(sections.map((part) => part.text).join("")).toBe(source)
    expect(sections.find((part) => part.text.includes("```"))?.native).toBe(false)
    const tokens = tokensFor(source)
    expect(collect(tokens, "code")).toMatchObject([{ lang: "ts", text: 'const x = "**literal**"' }])
    expect(tokens.map((token) => token.raw).join("")).toBe(source)
  }
  expect(collect(tokensFor(prefixes[2]!), "strong")).toMatchObject([{ text: "“미완성”" }])
})

test("keeps GFM table alignment, nested lists, and HTML as data", () => {
  const tokens = tokensFor(
    "> Quote\n\n- First\n  - Nested\n\n| A | B |\n| :--- | ---: |\n| **bold** | 1 |\n\n<script>alert(1)</script>",
  )
  expect(collect(tokens, "table")).toMatchObject([{ align: ["left", "right"] }])
  expect(collect(tokens, "list")).toHaveLength(2)
  expect(collect(tokens, "blockquote")).toHaveLength(1)
  expect(collect(tokens, "html")).toMatchObject([{ raw: "<script>alert(1)</script>" }])
  expect(lexer("**“어떤 질문인가?”**가")[0]).not.toEqual(tokensFor("**“어떤 질문인가?”**가")[0])
})
