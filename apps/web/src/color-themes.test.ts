import { describe, expect, test } from "vitest"
import { colorThemes, customColorTheme, resolveColorTheme } from "./color-themes"

function contrast(first: string, second: string) {
  const luminance = (hex: string) => {
    const channels = hex
      .slice(1)
      .match(/../g)!
      .map((value) => Number.parseInt(value, 16) / 255)
    const [red = 0, green = 0, blue = 0] = channels.map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    )
    return red * 0.2126 + green * 0.7152 + blue * 0.0722
  }
  const a = luminance(first)
  const b = luminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

describe("design color themes", () => {
  test("restores both existing presets and normalized custom colors from a share URL", () => {
    expect(resolveColorTheme("forest").accent).toBe("#24735b")
    const custom = customColorTheme("#FFCCAA")!
    expect(custom.id).toBe("custom-ffccaa")
    expect(resolveColorTheme(custom.id)).toEqual(custom)
    expect(resolveColorTheme("custom-abcdef").accent).toBe("#abcdef")
  })

  test("rejects malformed colors without producing CSS or a malformed share value", () => {
    for (const value of ["", "red", "#fff", "#12345g", "#12345678", "#ffffff; color: red", "url(example.com)"]) {
      expect(customColorTheme(value)).toBeUndefined()
    }
    expect(resolveColorTheme("custom-not-a-color").id).toBe("cobalt")
    expect(resolveColorTheme(null).id).toBe("cobalt")
  })

  test("all 24 presets keep readable action labels and colored text on white", () => {
    expect(colorThemes).toHaveLength(24)
    expect(new Set(colorThemes.map(({ id }) => id)).size).toBe(24)
    for (const theme of colorThemes) {
      expect(contrast(theme.accent, theme.foreground), theme.id).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme.ink, "#ffffff"), theme.id).toBeGreaterThanOrEqual(4.5)
    }
  })

  test("custom light, dark, and middle colors get a readable label and separate text ink", () => {
    for (const red of [0, 64, 128, 192, 255]) {
      for (const green of [0, 64, 128, 192, 255]) {
        for (const blue of [0, 64, 128, 192, 255]) {
          const hex = `#${[red, green, blue].map((value) => value.toString(16).padStart(2, "0")).join("")}`
          const theme = customColorTheme(hex)!
          expect(contrast(theme.accent, theme.foreground), hex).toBeGreaterThanOrEqual(4.5)
          expect(contrast(theme.ink, "#ffffff"), hex).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })
})
