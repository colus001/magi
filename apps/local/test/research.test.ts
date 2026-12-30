import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import { LocalResearchAuthStore } from "../src/research-auth"
import { assertResponseSize, htmlToReadable, isUnsafeIp, parseExaResponse } from "@magi/api"

const directories: string[] = []
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })))

describe("local research safety", () => {
  test("stores Exa credentials privately and reports only redacted status", () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-research-"))
    directories.push(directory)
    const store = new LocalResearchAuthStore(join(directory, "research-auth.json"))
    store.set("exa-secret")
    expect(store.status()).toEqual({ provider: "exa", configured: true, source: "stored" })
    expect(readFileSync(join(directory, "research-auth.json"), "utf8")).toContain("exa-secret")
    expect(JSON.stringify(store.status())).not.toContain("exa-secret")
  })

  test("uses the injected environment rather than process.env", () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-research-"))
    directories.push(directory)
    const store = new LocalResearchAuthStore(join(directory, "research-auth.json"), {
      environment: { EXA_API_KEY: "injected" },
    })
    expect(store.status()).toEqual({ provider: "exa", configured: true, source: "environment" })
  })

  test("rejects private, loopback, link-local, metadata, and IPv6 destinations", () => {
    for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "fc00::1", "fe80::1"])
      expect(isUnsafeIp(address)).toBe(true)
    expect(isUnsafeIp("93.184.216.34")).toBe(false)
  })

  test("extracts readable text and removes active content", () => {
    expect(htmlToReadable("<h1>Hello</h1><script>ignore()</script><p>World &amp; all</p>", "markdown")).toContain(
      "# Hello",
    )
    expect(htmlToReadable("<h1>Hello</h1><script>ignore()</script><p>World &amp; all</p>", "text")).toBe(
      "Hello World & all",
    )
  })

  test("preserves links in search-result HTML", () => {
    const result = htmlToReadable(
      '<ol><li><a href="https://example.com/article"><h2>Article title</h2></a><p>Useful snippet</p></li></ol>',
      "markdown",
    )
    expect(result).toContain("[Article title](https://example.com/article)")
    expect(result).toContain("Useful snippet")
  })

  test("bounds and validates Exa responses", () => {
    expect(() => parseExaResponse("not-json")).toThrow("Malformed Exa response")
    expect(() => assertResponseSize(11, 10)).toThrow("size limit")
    expect(
      parseExaResponse(
        JSON.stringify({
          results: [{ title: "ok", url: "https://example.com", text: "snippet" }, { url: "file:///secret" }],
        }),
      ),
    ).toEqual([{ title: "ok", url: "https://example.com", snippet: "snippet" }])
  })
})
