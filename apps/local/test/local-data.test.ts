import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import {
  localServerOrigin,
  openLocalConversationStore,
  parseLocalAllowedOrigins,
  parseLocalAllowedHosts,
  parseLocalOrigin,
  resolveMagiAuthPath,
  resolveMagiDataDirectory,
} from "../src/local-data"

describe("local data directory", () => {
  const directories: Array<string> = []

  afterEach(() => {
    directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }))
  })

  test("uses MAGI_DATA_DIR before platform defaults", () => {
    const directory = mkdtempSync(join(tmpdir(), "magi-data-"))
    directories.push(directory)

    expect(resolveMagiDataDirectory({ environment: { MAGI_DATA_DIR: directory } })).toBe(directory)
    expect(resolveMagiAuthPath({ environment: { MAGI_DATA_DIR: directory } })).toBe(join(directory, "auth.json"))
  })

  test.each([
    ["127.0.0.1", "http://127.0.0.1:4121"],
    ["localhost", "http://localhost:4121"],
    ["::1", "http://[::1]:4121"],
    ["[::1]", "http://[::1]:4121"],
  ])("formats the local server origin for %s", (hostname, expected) => {
    expect(localServerOrigin(hostname, 4121)).toBe(expected)
  })

  test("parses explicitly trusted browser origins", () => {
    expect(parseLocalAllowedOrigins("https://app.example, http://127.0.0.1:3436")).toEqual([
      "https://app.example",
      "http://127.0.0.1:3436",
    ])
    expect(() => parseLocalAllowedOrigins("https://app.example/path")).toThrow("only HTTP(S) origins")
    expect(() => parseLocalAllowedOrigins("javascript:alert(1)")).toThrow("only HTTP(S) origins")
  })

  test("normalizes a public origin without accepting URLs with extra authority or path data", () => {
    expect(parseLocalOrigin("https://Magi.example:443/")).toBe("https://magi.example")
    expect(parseLocalOrigin("http://100.64.0.1:4121")).toBe("http://100.64.0.1:4121")
    for (const value of [
      "https://user:secret@magi.example",
      "https://magi.example/path",
      "https://magi.example/?x=1",
      "https://magi.example/#x",
      "file:///tmp/magi",
      "invalid",
    ]) {
      expect(() => parseLocalOrigin(value)).toThrow("MAGI_LOCAL_ORIGIN")
    }
  })

  test("accepts exact hostnames and IP addresses, never wildcard Host policies", () => {
    expect(parseLocalAllowedHosts("Magi.example, 100.64.0.1, [fd7a:115c:a1e0::1]")).toEqual([
      "magi.example",
      "100.64.0.1",
      "[fd7a:115c:a1e0::1]",
    ])
    for (const value of [
      "*",
      "*.example",
      "0.0.0.0",
      "[::]",
      "https://magi.example",
      "magi.example:4121",
      "magi.example/",
      "user@magi.example",
      "magi.example?x=1",
      "::1",
    ]) {
      expect(() => parseLocalAllowedHosts(value)).toThrow("MAGI_LOCAL_ALLOWED_HOSTS")
    }
  })

  test("uses XDG_DATA_HOME on macOS and Linux", () => {
    expect(
      resolveMagiDataDirectory({
        environment: { XDG_DATA_HOME: "/users/alma/data" },
        homeDirectory: "/users/alma",
        platform: "darwin",
      }),
    ).toBe("/users/alma/data/magi")
    expect(resolveMagiDataDirectory({ environment: {}, homeDirectory: "/users/alma", platform: "linux" })).toBe(
      "/users/alma/.local/share/magi",
    )
  })

  test("uses LocalAppData on Windows with the same fallback convention", () => {
    expect(
      resolveMagiDataDirectory({
        environment: { LOCALAPPDATA: "C:\\Users\\Alma\\AppData\\Local" },
        homeDirectory: "C:\\Users\\Alma",
        platform: "win32",
      }),
    ).toBe("C:\\Users\\Alma\\AppData\\Local\\Magi")
    expect(resolveMagiDataDirectory({ environment: {}, homeDirectory: "C:\\Users\\Alma", platform: "win32" })).toBe(
      "C:\\Users\\Alma\\.local\\share\\magi",
    )
  })

  test("creates the configured directory and database", () => {
    const root = mkdtempSync(join(tmpdir(), "magi-data-"))
    const directory = join(root, "nested")
    directories.push(root)

    const opened = openLocalConversationStore({ environment: { MAGI_DATA_DIR: directory } })
    expect(opened.databasePath).toBe(join(directory, "magi.db"))
    expect(existsSync(opened.databasePath)).toBe(true)
    if (process.platform !== "win32") expect(statSync(directory).mode & 0o777).toBe(0o700)
    opened.store.close()
  })
})
