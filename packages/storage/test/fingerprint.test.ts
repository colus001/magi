import { describe, expect, test } from "vitest"
import { canonicalJson, fingerprint } from "../src/fingerprint"

describe("stable request fingerprinting", () => {
  test("ignores object property order", () => {
    expect(fingerprint({ value: 1, scope: "profile" })).toBe(fingerprint({ scope: "profile", value: 1 }))
  })

  test("matches JSON handling for omitted and array undefined values", () => {
    expect(canonicalJson({ included: true, omitted: undefined })).toBe('{"included":true}')
    expect(canonicalJson([1, undefined, 3])).toBe("[1,null,3]")
    expect(() => canonicalJson(undefined)).toThrow(TypeError)
  })
})
