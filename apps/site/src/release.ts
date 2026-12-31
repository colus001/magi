export const repository = "https://github.com/colus001/magi"
export const webApp = "https://cloud.magi.bvlt.run/"
export const version = "0.1.0"
const tag = `desktop-v${version}`
export const release = `${repository}/releases/tag/${tag}`
export const desktopSource = `${repository}/tree/${tag}`
const asset = (suffix: string) => `${repository}/releases/download/${tag}/Magi-${version}-${suffix}`
export const installers = {
  macOS: [
    { label: "Apple Silicon · DMG", url: asset("mac-arm64.dmg") },
    { label: "Intel · DMG", url: asset("mac-x64.dmg") },
  ],
  Windows: [{ label: "x64 · EXE", url: asset("win-x64.exe") }],
  Linux: [
    { label: "x64 · AppImage", url: asset("linux-x86_64.AppImage") },
    { label: "Debian x64 · DEB", url: asset("linux-amd64.deb") },
  ],
}

export function desktopOS(agent: string, touchPoints: number) {
  if (/Android|iPhone|iPad|iPod|CrOS|Mobile|Windows NT .*ARM/i.test(agent)) return ""
  if (/Macintosh/i.test(agent)) return touchPoints > 1 ? "" : "macOS"
  if (/Windows/i.test(agent)) return "Windows"
  if (/Linux x86_64/i.test(agent)) return "Linux"
  return ""
}
