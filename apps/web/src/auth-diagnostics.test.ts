import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createAuthDiagnostics } from "./auth-diagnostics"

describe("browser authentication diagnostics", () => {
  const log = vi.fn((_prefix: string, _stage: string, _detail: unknown) => undefined)
  beforeEach(() => {
    log.mockClear()
    vi.spyOn(console, "info").mockImplementation(log)
    vi.spyOn(console, "warn").mockImplementation(log)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  test("records only allowlisted error fields and flags, never credentials or raw errors", () => {
    const secret = "fixture-private-token"
    const trace = createAuthDiagnostics("google")
    const fields = {
      hasUser: false,
      token: secret,
      email: "private@example.test",
      url: `https://cloud.test/?state=${secret}`,
    }
    trace.step("google-popup-requested", fields)
    trace.failed("google-popup-failed", {
      code: "auth/popup-closed-by-user",
      status: 401,
      message: secret,
      stack: secret,
      customData: { _tokenResponse: { idToken: secret, refreshToken: secret } },
    })
    trace.close()

    expect(log.mock.calls.at(-1)?.[2]).toEqual(
      expect.objectContaining({
        operation: "google",
        code: "auth/popup-closed-by-user",
        status: 401,
        failedAfter: "google-popup-requested",
      }),
    )
    const output = JSON.stringify(log.mock.calls)
    for (const value of [secret, "private@example.test", "https://cloud.test", "customData", "refreshToken"])
      expect(output).not.toContain(value)
    expect(new Set(log.mock.calls.map(([prefix]) => prefix)).size).toBe(1)
  })

  test("does not print unknown error codes or unreadable error objects", () => {
    const trace = createAuthDiagnostics("google")
    trace.failed("attempt-failed", { code: "auth/fixture-secret", status: "fixture-secret" })
    expect(log.mock.calls.at(-1)?.[2]).toEqual(expect.objectContaining({ code: "unknown" }))
    const unreadable = {
      get code() {
        throw new Error("fixture-secret")
      },
    }
    expect(() => trace.failed("attempt-failed", unreadable)).not.toThrow()
    expect(JSON.stringify(log.mock.calls)).not.toContain("fixture-secret")
    trace.close()
  })

  test("bounds waiting reports and clears timers when the stage settles or the attempt closes", async () => {
    vi.useFakeTimers()
    const trace = createAuthDiagnostics("google")
    const stop = trace.wait("google-popup-requested")
    await vi.advanceTimersByTimeAsync(120_000)
    expect(log.mock.calls.filter(([, stage]) => stage === "waiting")).toHaveLength(3)
    expect(log.mock.calls.at(-1)?.[2]).toEqual(
      expect.objectContaining({ waitingFor: "google-popup-requested", elapsedMs: 60_000 }),
    )
    stop()
    trace.wait("magi-session-requested")
    expect(vi.getTimerCount()).toBe(3)
    trace.close()
    expect(vi.getTimerCount()).toBe(0)
    const count = log.mock.calls.length
    trace.step("attempt-completed")
    await vi.advanceTimersByTimeAsync(120_000)
    expect(log.mock.calls).toHaveLength(count)
  })

  test("console observer failures do not throw or retain timers", () => {
    vi.useFakeTimers()
    const brokenConsole = () => {
      throw new Error("Disconnected observer")
    }
    vi.mocked(console.info).mockImplementation(brokenConsole)
    vi.mocked(console.warn).mockImplementation(brokenConsole)
    const trace = createAuthDiagnostics("google")
    expect(() => trace.step("google-popup-requested")).not.toThrow()
    expect(() => trace.failed("google-popup-failed", { code: "auth/popup-blocked" })).not.toThrow()
    trace.wait("magi-session-requested")
    trace.close()
    expect(vi.getTimerCount()).toBe(0)
  })
})
