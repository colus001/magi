// Replacement for the app worker registered on this origin before the Cloud move.
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(names.filter((name) => /^magi-shell-v\d+$/.test(name)).map((name) => caches.delete(name)))
      await self.registration.unregister()
    })(),
  )
})
