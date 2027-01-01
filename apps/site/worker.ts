import { webApp } from "./src/release.ts"
import { download } from "./downloads.ts"

// Static assets take precedence. Only the former app's bookmarkable routes can move.
const id = "[0-9A-HJKMNP-TV-Z]{26}"
const bookmark = new RegExp(`^/(?:t/${id}|s/${id}(?:/(?:research|magi)/${id})?)$`)
const retired = /^\/(?:api|oauth|\.well-known)(?:\/|$)/

export default {
  async fetch(request: Request) {
    const { pathname } = new URL(request.url)
    const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" })
    if (retired.test(pathname)) return new Response(null, { status: 410, headers })
    if ((request.method === "GET" || request.method === "HEAD") && !request.headers.has("Authorization")) {
      if (pathname.startsWith("/download/")) return download(pathname, request.method, headers)
      // An explicit empty fragment prevents browsers from inheriting one from the old URL.
      if (bookmark.test(pathname)) {
        headers.set("Location", new URL(`${pathname}#`, webApp).href)
        return new Response(null, { status: 302, headers })
      }
    }
    return new Response(null, { status: 404, headers })
  },
}
