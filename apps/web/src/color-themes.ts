export type ColorFamily = "blue" | "green" | "warm" | "purple" | "neutral"
export interface ColorTheme {
  readonly id: string
  readonly name: string
  readonly accent: string
  readonly ink: string
  readonly foreground: string
  readonly hover: string
}

const luminance = (hex: string) =>
  [1, 3, 5]
    .map((offset) => {
      const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0)

const darken = (hex: string, amount: number) =>
  `#${[1, 3, 5]
    .map((offset) =>
      Math.round(Number.parseInt(hex.slice(offset, offset + 2), 16) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`

export function customColorTheme(value: string): ColorTheme | undefined {
  if (!/^#[0-9a-f]{6}$/i.test(value)) return undefined
  const accent = value.toLowerCase()
  const whiteContrast = 1.05 / (luminance(accent) + 0.05)
  const blackContrast = (luminance(accent) + 0.05) / 0.05
  let ink = accent
  while (1.05 / (luminance(ink) + 0.05) < 4.5) ink = darken(ink, 0.85)
  return {
    id: `custom-${accent.slice(1)}`,
    name: "사용자 지정",
    accent,
    ink,
    foreground: whiteContrast >= blackContrast ? "#ffffff" : "#000000",
    hover: darken(accent, 0.88),
  }
}

const additionalTheme = (id: string, name: string, accent: string, family: ColorFamily) => {
  const theme = customColorTheme(accent)
  if (!theme) throw new Error(`Invalid preset color: ${id}`)
  return { ...theme, id, name, family }
}

const defaultColor = {
  id: "cobalt",
  name: "코발트",
  accent: "#3459d2",
  ink: "#3459d2",
  foreground: "#ffffff",
  hover: "#2949b6",
  family: "blue" as const,
}
export const colorThemes: ReadonlyArray<ColorTheme & { readonly family: ColorFamily }> = [
  defaultColor,
  {
    id: "forest",
    name: "그린",
    accent: "#24735b",
    ink: "#24735b",
    foreground: "#ffffff",
    hover: "#1b5d49",
    family: "green",
  },
  {
    id: "ember",
    name: "오렌지",
    accent: "#b94328",
    ink: "#b94328",
    foreground: "#ffffff",
    hover: "#9b3520",
    family: "warm",
  },
  {
    id: "iris",
    name: "바이올렛",
    accent: "#7652bd",
    ink: "#7652bd",
    foreground: "#ffffff",
    hover: "#60409f",
    family: "purple",
  },
  {
    id: "lime",
    name: "라임",
    accent: "#c8ff36",
    ink: "#526e0d",
    foreground: "#202020",
    hover: "#b7ed24",
    family: "green",
  },
  {
    id: "graphite",
    name: "흑백",
    accent: "#262626",
    ink: "#262626",
    foreground: "#ffffff",
    hover: "#404040",
    family: "neutral",
  },
  additionalTheme("sky", "스카이", "#0b79b0", "blue"),
  additionalTheme("cyan", "시안", "#13b5d1", "blue"),
  additionalTheme("indigo", "인디고", "#4a42a2", "blue"),
  additionalTheme("navy", "네이비", "#2c4f86", "blue"),
  additionalTheme("teal", "틸", "#0e817b", "green"),
  additionalTheme("mint", "민트", "#72ddb4", "green"),
  additionalTheme("emerald", "에메랄드", "#14835d", "green"),
  additionalTheme("olive", "올리브", "#61742a", "green"),
  additionalTheme("yellow", "옐로", "#ffd43b", "warm"),
  additionalTheme("amber", "앰버", "#cf8500", "warm"),
  additionalTheme("coral", "코랄", "#f07965", "warm"),
  additionalTheme("red", "레드", "#c83440", "warm"),
  additionalTheme("rose", "로즈", "#c04472", "purple"),
  additionalTheme("pink", "핑크", "#ed86bd", "purple"),
  additionalTheme("plum", "플럼", "#7b3e82", "purple"),
  additionalTheme("lavender", "라벤더", "#b29bea", "purple"),
  additionalTheme("slate", "슬레이트", "#596574", "neutral"),
  additionalTheme("stone", "스톤", "#716b63", "neutral"),
]

export const resolveColorTheme = (id: string | null): ColorTheme =>
  colorThemes.find((theme) => theme.id === id) ??
  (id?.startsWith("custom-") ? customColorTheme(`#${id.slice(7)}`) : undefined) ??
  defaultColor

export function applyColorTheme(root: HTMLElement, theme: ColorTheme) {
  root.dataset.color = theme.id
  root.style.setProperty("--theme-accent", theme.accent)
  root.style.setProperty("--theme-ink", theme.ink)
  root.style.setProperty("--theme-on-accent", theme.foreground)
  root.style.setProperty("--theme-hover", theme.hover)
}
