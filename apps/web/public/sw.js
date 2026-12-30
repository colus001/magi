const CACHE_NAME = "magi-shell-v2"
const SHELL = ["/", "/manifest.webmanifest", "/icons/magi.svg"]

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)))
  self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/")
  )
    return

  if (request.mode === "navigate") {
    respondWithCache(
      event,
      fetch(request)
        .then((response) => ({ response, cache: true }))
        .catch(async () => ({
          response: (await caches.match(request)) ?? (await caches.match("/")) ?? Response.error(),
          cache: false,
        })),
    )
    return
  }

  respondWithCache(
    event,
    caches
      .match(request)
      .then(async (cached) =>
        cached ? { response: cached, cache: false } : { response: await fetch(request), cache: true },
      ),
  )
})

const respondWithCache = (event, result) => {
  let cacheWrite = Promise.resolve()
  const response = result.then((resolved) => {
    if (resolved.cache) cacheWrite = store(event.request, resolved.response)
    return resolved.response
  })
  event.respondWith(response)
  event.waitUntil(response.then(() => cacheWrite).catch(() => undefined))
}

const store = async (request, response) => {
  const cacheControl = response.headers.get("cache-control") ?? ""
  if (
    !response.ok ||
    response.type !== "basic" ||
    response.headers.has("set-cookie") ||
    /(?:^|,)\s*(?:private|no-store)\b/i.test(cacheControl)
  )
    return
  const cached = response.clone()
  await (await caches.open(CACHE_NAME)).put(request, cached)
}
