import { checksums, desktopSource, latest, release, repository, type DesktopRelease } from "./src/release"

const files = new Map([
  ["/download/mac-arm64", "mac-arm64.dmg"],
  ["/download/mac-arm64.zip", "mac-arm64.zip"],
  ["/download/mac-x64", "mac-x64.dmg"],
  ["/download/mac-x64.zip", "mac-x64.zip"],
  ["/download/windows", "win-x64.exe"],
  ["/download/linux", "linux-x86_64.AppImage"],
  ["/download/debian", "linux-amd64.deb"],
])

const versionOrder = new Intl.Collator("en", { numeric: true })
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

function desktopRelease(item: unknown): DesktopRelease | undefined {
  if (!record(item) || item.draft !== false || typeof item.prerelease !== "boolean") return
  if (typeof item.tag_name !== "string" || !Array.isArray(item.assets)) return
  const version = /^desktop-v(\d+\.\d+\.\d+)$/.exec(item.tag_name)?.[1]
  if (!version) return
  const names = new Set<string>()
  for (const asset of item.assets as unknown[]) {
    if (
      record(asset) &&
      asset.state === "uploaded" &&
      typeof asset.name === "string" &&
      typeof asset.size === "number" &&
      asset.size > 0
    )
      names.add(asset.name)
  }
  if (!names.has("SHA256SUMS")) return
  for (const suffix of files.values()) if (!names.has(`Magi-${version}-${suffix}`)) return

  // Only report signing status when the workflow's per-platform lines agree.
  const lines = typeof item.body === "string" ? item.body.split(/[\r\n]+/) : []
  const bothMacs = (status: string) =>
    ["Apple Silicon", "Intel"].every((arch) => lines.includes(`- macOS ${arch} (DMG or ZIP): ${status}`))
  const windows = (status: string) => lines.includes(`- Windows x64 (NSIS installer): ${status}`)
  return {
    version,
    prerelease: item.prerelease,
    macNotarized: bothMacs("Developer ID, notarized")
      ? true
      : bothMacs("Ad hoc signature, not notarized")
        ? false
        : null,
    windowsSigned: windows("Authenticode signed") ? true : windows("Unsigned") ? false : null,
  }
}

export function selectRelease(items: unknown): DesktopRelease | undefined {
  if (!Array.isArray(items)) return
  return items
    .map(desktopRelease)
    .filter((item) => item !== undefined)
    .sort((a, b) => Number(a.prerelease) - Number(b.prerelease) || versionOrder.compare(b.version, a.version))[0]
}

const api = "https://api.github.com/repos/colus001/magi/releases"
const cacheKey = "https://magi.bvlt.run/download/latest.json"

async function currentRelease() {
  const cache = await globalThis.caches?.open("desktop-releases-v1").catch(() => undefined)
  const cached = await cache?.match(cacheKey).catch(() => undefined)
  const previous: { checked: number; data: DesktopRelease } | undefined = await cached?.json()
  if (previous && Date.now() - previous.checked < 300_000) return previous.data

  const signal = AbortSignal.timeout(5000)
  async function github(path: string): Promise<unknown> {
    const response = await fetch(api + path, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "magi-site" },
      redirect: "error",
      signal,
    })
    if (path === "/latest" && response.status === 404) return
    if (!response.ok) throw new Error("Release lookup failed")
    return response.json()
  }
  try {
    const items = await github("?per_page=100")
    let data = selectRelease(items)
    // A long run of previews can push the last stable build off the first page.
    if (Array.isArray(items) && items.length === 100 && (!data || data.prerelease)) {
      const stable = desktopRelease(await github("/latest"))
      if (stable && !stable.prerelease) data = stable
    }
    if (!data) return
    const entry = Response.json(
      { checked: Date.now(), data },
      { headers: { "Cache-Control": "public, max-age=86400" } },
    )
    await cache?.put(cacheKey, entry).catch(() => {})
    return data
  } catch {
    return previous?.data
  }
}

export async function download(path: string, method: string, headers: Headers) {
  const suffix = files.get(path)
  if (!suffix && ![release, desktopSource, checksums, latest].includes(path)) {
    return new Response(null, { status: 404, headers })
  }
  const data = await currentRelease()
  if (path === latest) {
    headers.set("Content-Type", "application/json")
    return new Response(method === "HEAD" ? null : JSON.stringify(data ?? null), { status: data ? 200 : 503, headers })
  }
  let target = `${repository}/releases`
  if (data) {
    const tag = `desktop-v${data.version}`
    if (path === release) target += `/tag/${tag}`
    else if (path === desktopSource) target = `${repository}/tree/${tag}`
    else target += `/download/${tag}/${suffix ? `Magi-${data.version}-${suffix}` : "SHA256SUMS"}`
  }
  headers.set("Location", `${target}#`)
  return new Response(null, { status: 302, headers })
}
