export const repository = "https://github.com/colus001/magi"
export const webApp = "https://cloud.magi.bvlt.run/"
export type DesktopRelease = {
  version: string
  prerelease: boolean
  macNotarized: boolean | null
  windowsSigned: boolean | null
}

export function isDesktopRelease(value: unknown): value is DesktopRelease {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof value.version === "string" &&
    /^\d+\.\d+\.\d+$/.test(value.version) &&
    "prerelease" in value &&
    typeof value.prerelease === "boolean" &&
    "macNotarized" in value &&
    (typeof value.macNotarized === "boolean" || value.macNotarized === null) &&
    "windowsSigned" in value &&
    (typeof value.windowsSigned === "boolean" || value.windowsSigned === null)
  )
}

export const release = "/download/release"
export const desktopSource = "/download/source"
export const checksums = "/download/checksums"
export const latest = "/download/latest.json"
export const installers = {
  macOS: [
    { label: "Apple Silicon · DMG", url: "/download/mac-arm64" },
    { label: "Intel · DMG", url: "/download/mac-x64" },
  ],
  Windows: [{ label: "x64 · EXE", url: "/download/windows" }],
  Linux: [
    { label: "x64 · AppImage", url: "/download/linux" },
    { label: "Debian x64 · DEB", url: "/download/debian" },
  ],
}

export function desktopOS(agent: string, touchPoints: number) {
  if (/Android|iPhone|iPad|iPod|CrOS|Mobile|Windows NT .*ARM/i.test(agent)) return ""
  if (/Macintosh/i.test(agent)) return touchPoints > 1 ? "" : "macOS"
  if (/Windows/i.test(agent)) return "Windows"
  if (/Linux x86_64/i.test(agent)) return "Linux"
  return ""
}
