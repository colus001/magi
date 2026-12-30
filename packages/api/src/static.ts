import { readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"

const mimeTypes: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=UTF-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=UTF-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=UTF-8",
  ".json": "application/json; charset=UTF-8",
  ".map": "application/json; charset=UTF-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=UTF-8",
  ".webmanifest": "application/manifest+json; charset=UTF-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
}

export const assertWebRoot = async (webRoot: string) => {
  const root = await realpath(webRoot).catch(() => null)
  if (!root) throw new Error(`Web build not found at ${webRoot}. Run pnpm build before pnpm start.`)
  const index = join(root, "index.html")
  if (
    !(await stat(index)
      .then((value) => value.isFile())
      .catch(() => false))
  )
    throw new Error(`Web build is missing index.html at ${webRoot}. Run pnpm build before pnpm start.`)
  return root
}

export const createStaticHandler = async (webRoot: string) => {
  const root = await assertWebRoot(webRoot)
  const indexPath = join(root, "index.html")

  return async (request: Request): Promise<Response | null> => {
    if (request.method !== "GET" && request.method !== "HEAD") return null
    let pathname: string
    try {
      const url = new URL(request.url)
      const rawPathname = request.url.match(/^[a-z][a-z\d+.-]*:\/\/[^/]*(\/[^?#]*)?/i)?.[1] ?? url.pathname
      if (/(?:^|\/)(?:\.\.?|%2e\.?|\.?%2e|%2e%2e)(?:\/|$)/i.test(rawPathname))
        return new Response("Not found", { status: 404 })
      pathname = decodeURIComponent(rawPathname)
    } catch {
      return new Response("Not found", { status: 404 })
    }
    if (!pathname.startsWith("/") || pathname.includes("\0") || pathname.includes("\\"))
      return new Response("Not found", { status: 404 })

    const requested = resolve(root, `.${pathname}`)
    const pathRelativeToRoot = relative(root, requested)
    if (pathRelativeToRoot.startsWith("..") || isAbsolute(pathRelativeToRoot))
      return new Response("Not found", { status: 404 })

    const filePath = await realpath(requested).catch(() => null)
    if (!filePath) {
      if (pathname.includes(".") || pathname === "/api" || pathname.startsWith("/api/"))
        return new Response("Not found", { status: 404 })
      const headers = new Headers({ "cache-control": "no-cache", "content-type": "text/html; charset=UTF-8" })
      if (request.method === "HEAD") return new Response(null, { status: 200, headers })
      return new Response(await readFile(indexPath), { status: 200, headers })
    }
    const realRelativePath = relative(root, filePath)
    const insideRoot = !realRelativePath.startsWith("..") && !isAbsolute(realRelativePath)
    const file = insideRoot ? await stat(filePath).catch(() => null) : null
    if (file?.isFile()) {
      const extension = filePath.slice(filePath.lastIndexOf(".")).toLowerCase()
      const contentType = mimeTypes[extension]
      if (!contentType) return new Response("Not found", { status: 404 })
      const headers = new Headers({ "content-type": contentType })
      if (pathname !== "/index.html") {
        const assetName = filePath.slice(filePath.lastIndexOf("/") + 1)
        if (/-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(assetName))
          headers.set("cache-control", "public, max-age=31536000, immutable")
      } else headers.set("cache-control", "no-cache")
      if (request.method === "HEAD") return new Response(null, { status: 200, headers })
      return new Response(await readFile(filePath), { status: 200, headers })
    }

    if (pathname.includes(".") || pathname === "/api" || pathname.startsWith("/api/"))
      return new Response("Not found", { status: 404 })
    const headers = new Headers({ "cache-control": "no-cache", "content-type": "text/html; charset=UTF-8" })
    if (request.method === "HEAD") return new Response(null, { status: 200, headers })
    return new Response(await readFile(indexPath), { status: 200, headers })
  }
}
