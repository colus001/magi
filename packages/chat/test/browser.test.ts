import { expect, test } from "vitest"
import { boundedBrowserResult, parseBrowserCommand } from "../src/browser"
import { researchSources } from "../src/research"

test("browser commands reject scripts, unknown fields and unbounded input", () => {
  expect(() => parseBrowserCommand("browser_evaluate", { script: "1" }, "branch")).toThrow()
  expect(() => parseBrowserCommand("browser_open", { url: "https://example.com", script: "1" }, "branch")).toThrow()
  expect(() =>
    parseBrowserCommand("browser_fill", { pageId: "id", ref: "ref", value: "x".repeat(4097) }, "branch"),
  ).toThrow()
  expect(() => parseBrowserCommand("browser_scroll", { pageId: "id", direction: "left" }, "branch")).toThrow()
})

test("network and page outputs redact nested credentials and sensitive URL parameters", () => {
  const result = boundedBrowserResult({
    url: "https://example.com/api?access_token=private&code=private&query=research",
    requestHeaders: { Authorization: "Bearer private", Cookie: "session=private", Accept: "application/json" },
    responseBody: { rows: [{ title: "Evidence", api_key: "private" }], refresh_token: "private" },
    text: 'token="private" password=private Bearer private',
  })
  expect(JSON.stringify(result)).not.toContain("private")
  expect(JSON.stringify(result)).toContain("Evidence")
  expect(JSON.stringify(result)).toContain("query=research")
})

test("research child evidence treats browser snapshots as read pages and links as discovered", () => {
  const sources = researchSources([
    {
      type: "tool-result",
      toolCallId: "open",
      name: "browser_open",
      result: {
        pageId: "temporary",
        url: "https://example.com/read",
        text: "Visible source evidence",
        interactive: [{ href: "https://example.com/unread" }],
      },
    },
  ])
  expect(sources).toEqual({
    read: ["https://example.com/read"],
    discovered: ["https://example.com/unread"],
    evidence: [{ url: "https://example.com/read", excerpt: "Visible source evidence" }],
  })
})
