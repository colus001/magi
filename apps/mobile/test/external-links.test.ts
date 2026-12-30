import { expect, test } from "vitest"
import { safeExternalUrl } from "../src/external-links"

test("Markdown links and citations share the same explicit HTTP(S) opening policy", () => {
  expect(safeExternalUrl("https://example.com")).toBe("https://example.com/")
  expect(safeExternalUrl("http://example.com/path?q=1#source")).toBe("http://example.com/path?q=1#source")
  expect(safeExternalUrl("https://example.com/한글")).toBe(new URL("https://example.com/한글").href)
})

test.each([
  "javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "file:///private/auth.json",
  "magi-mobile://oauth/callback?code=fixture",
  "intent://example",
  "mailto:fixture@example.com",
  "tel:1234",
  "https://user:password@example.com",
  "https://user@example.com",
  "//example.com",
  "/api/auth/account",
  "#heading",
  "not a URL",
])("does not make unsafe or relative Markdown destination actionable: %s", (url) => {
  expect(safeExternalUrl(url)).toBeUndefined()
})
