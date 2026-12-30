import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AssistantReasoning, AssistantText, UserText } from "./response-content"
import { MessageResponse } from "./components/ai-elements/message"

describe("response Markdown", () => {
  const formula = String.raw`\theta_{soup}=\frac{1}{N}\sum_{i=1}^{N}\theta_i`

  it.each([false, true])("renders standalone equations as display math (streaming=%s)", (isStreaming) => {
    for (const equation of [`[ ${formula} ]`, `\\[ ${formula} \\]`, `$$${formula}$$`, `$$\n${formula}\n$$`]) {
      const html = renderToStaticMarkup(
        <AssistantText text={`평균:\n\n${equation}\n\n결과`} isStreaming={isStreaming} />,
      )
      expect(html).toContain('class="katex-display"')
      expect(html).toContain("<mfrac>")
      expect(html).toContain("∑")
      expect(html).toContain("결과")
    }
  })

  it("renders inline math in Korean answers and reasoning", () => {
    const text = String.raw`평균 $x_i$와 \(\theta_i\)의 관계`
    for (const element of [<AssistantText text={text} />, <AssistantReasoning text={text} isStreaming />]) {
      const html = renderToStaticMarkup(element)
      expect(html.match(/class="katex"/g)).toHaveLength(2)
      expect(html).not.toContain("katex-display")
    }
  })

  it("keeps code, links, prices and unfinished math literal", () => {
    const text =
      "`$x$`\n\n~~~tex\n[ " + formula + " ]\n~~~\n\n[일반] [문서](https://example.com/$x$) $10 and $20\n\n\\[\\frac{1}"
    const html = renderToStaticMarkup(
      <MessageResponse linkSafety={{ enabled: false }} isAnimating>
        {text}
      </MessageResponse>,
    )
    expect(html).not.toContain("katex")
    expect(html).toContain(formula)
    expect(html).toContain('href="https://example.com/$x$"')
    expect(html).toContain("$10 and $20")
  })

  it("waits for a closing dollar fence while streaming", () => {
    const html = renderToStaticMarkup(<AssistantText text={"$$\n\\frac{1}"} isStreaming />)
    expect(html).not.toContain("katex")
    expect(html).toContain("\\frac{1}")
  })

  it("renders user text without interpreting Markdown or HTML", () => {
    const html = renderToStaticMarkup(<UserText text={"**literal**\n<script>alert('no')</script>"} />)
    expect(html).toContain("**literal**")
    expect(html).toContain("&lt;script&gt;alert(&#x27;no&#x27;)&lt;/script&gt;")
    expect(html).not.toContain("data-streamdown")
    expect(html).not.toContain("<strong>")
  })

  it.each([false, true])("renders quoted Korean emphasis next to particles (streaming=%s)", (isStreaming) => {
    const html = renderToStaticMarkup(
      <AssistantText
        text={"**“어떻게 작동하는가?”**에 대해 **“왜 두려워하는가?”**가 질문이다."}
        isStreaming={isStreaming}
      />,
    )
    expect(html).toContain('data-streamdown="strong">“어떻게 작동하는가?”</span>에')
    expect(html).toContain('data-streamdown="strong">“왜 두려워하는가?”</span>가')
    expect(html).not.toContain("**")
  })

  it("uses the same CJK parsing for reasoning", () => {
    const html = renderToStaticMarkup(<AssistantReasoning text="**“조건은 무엇인가?”**를 검토한다." isStreaming />)
    expect(html).toContain('data-streamdown="strong">“조건은 무엇인가?”</span>를')
  })

  it("presents consecutive reasoning segments as one disclosure", () => {
    const html = renderToStaticMarkup(
      <AssistantReasoning text={["First step", "Second step", "Third step"]} isStreaming />,
    )
    expect(html).toContain("Thinking · 3 steps")
    expect(html.match(/collapsible-trigger/g)).toHaveLength(1)
    expect(html).toContain("First step")
    expect(html).toContain("Third step")
  })

  it("handles CJK brackets, italics and strikethrough", () => {
    const html = renderToStaticMarkup(
      <AssistantText text="**《책》(Book)**는 제목이다. *한국어(괄호)*는 강조. ~~中文（标点）。~~继续。 **日本語（括弧）。**続く。" />,
    )
    expect(html).toContain('data-streamdown="strong">《책》(Book)</span>는')
    expect(html).toContain("<em>한국어(괄호)</em>")
    expect(html).toContain("中文（标点）。</del>")
    expect(html).toContain('data-streamdown="strong">日本語（括弧）。</span>続く')
  })

  it("preserves literal markers in code and escaped text", () => {
    const literal = "**“예시?”**가"
    const html = renderToStaticMarkup(
      <AssistantText text={"`" + literal + "`\n\n```text\n" + literal + "\n```\n\n\\*\\*“예시?”\\*\\*가"} />,
    )
    expect(html.match(/\*\*“예시\?”\*\*가/g)).toHaveLength(3)
    expect(html).not.toContain('data-streamdown="strong"')
  })

  it("preserves English emphasis, headings, lists and tables", () => {
    const html = renderToStaticMarkup(
      <AssistantText
        text={"## Heading\n\n**bold** and *italic*\n\n- Item\n\n| Key | Value |\n| --- | --- |\n| A | B |"}
      />,
    )
    expect(html).toContain('data-streamdown="strong">bold</span>')
    expect(html).toContain("<em>italic</em>")
    expect(html).toContain("<h2")
    expect(html).toContain("<ul")
    expect(html).toContain("<table")
  })

  it("keeps tables quiet and limits code controls to copy", () => {
    const html = renderToStaticMarkup(
      <AssistantText text={"| Key | Value |\n| --- | --- |\n| A | B |\n\n```text\nBabylon Scene\n└─ Camera\n```"} />,
    )
    expect(html).not.toContain('title="Copy Table"')
    expect(html).not.toContain('title="Download Table"')
    expect(html).not.toContain('title="View Fullscreen"')
    expect(html).toContain('title="Copy Code"')
    expect(html.match(/title="Copy Code"/g)).toHaveLength(2)
    expect(html).not.toContain('title="Download Code"')
    expect(html).not.toContain("max-height:300px")
    expect(html).not.toContain("max-height:400px")
  })

  it.each([false, true])(
    "adds a footer copy control to every fenced block, not inline code (streaming=%s)",
    (isStreaming) => {
      const html = renderToStaticMarkup(
        <AssistantText text={"`inline`\n\n```md\n# Heading\n```\n\n```\nplain block\n```"} isStreaming={isStreaming} />,
      )
      expect(html.match(/class="markdown-code-block-footer"/g)).toHaveLength(2)
      expect(html.match(/title="Copy Code"/g)).toHaveLength(4)
      expect(html.indexOf("markdown-code-block-footer")).toBeGreaterThan(html.indexOf("# Heading"))
    },
  )

  it("keeps Korean URL paths and separates trailing CJK punctuation", () => {
    const html = renderToStaticMarkup(
      <MessageResponse linkSafety={{ enabled: false }}>
        {"https://example.com/한국어。설명\n\n[문서](https://example.com/문서?q=한국어)"}
      </MessageResponse>,
    )
    expect(decodeURI(html)).toContain('href="https://example.com/한국어"')
    expect(decodeURI(html)).toContain('href="https://example.com/문서?q=한국어"')
    expect(html).toContain("</a>。설명")
  })
})
