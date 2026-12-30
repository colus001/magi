export const nativeMarkdownFixture = (fixtureOrigin: string) =>
  [
    "## Native Markdown check",
    "한국어 **굵은 글씨**와 *기울임*, ~~취소선~~, `inline code`.",
    "- First item\n  - Nested item\n- Second item",
    "3. Third item\n4. Fourth item",
    "> Quoted **evidence** stays readable.",
    "[Source](https://example.com) and [Blocked destination](javascript:alert(1)).",
    `![Image alternative](${fixtureOrigin}/never-fetch-image.svg)`,
    "<script>globalThis.__markdownFixtureExecuted = true</script>",
    "| Name | Value |\n| :--- | ---: |\n| Mixed **bold** cell | 123 |",
    '```typescript\nconst text = "**literal code**"\nconst longLine = "abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789"\n```',
  ].join("\n\n")
