import { readFileSync } from "node:fs"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Connect } from "vite"
import worker from "./worker.ts"

// Vite serves the static site without Cloudflare's Worker routing.
function downloads({ middlewares }: { middlewares: Connect.Server }) {
  middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith("/download/")) return next()
    try {
      const request = new Request(`http://localhost${req.url}`, { method: req.method })
      if (req.headers.authorization) request.headers.set("Authorization", req.headers.authorization)
      const response = await worker.fetch(request)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    } catch (error) {
      next(error)
    }
  })
}

export default defineConfig({
  base: "./",
  build: {
    license: { fileName: "licenses/dependencies.txt" },
    rolldownOptions: { input: ["index.html", "docs/index.html"] },
  },
  plugins: [
    react(),
    tailwindcss(),
    { name: "desktop-downloads", configureServer: downloads, configurePreviewServer: downloads },
    {
      name: "docs-development-routes",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const path = request.url?.split("?")[0]
          if (path && /^\/docs(?:\/[\w-]+){0,2}\/?$/.test(path)) {
            if (!path.endsWith("/")) {
              response.writeHead(308, { Location: `${path}/` }).end()
              return
            }
            request.url = "/docs/index.html"
          }
          next()
        })
      },
    },
    {
      name: "site-licenses",
      apply: "build",
      generateBundle() {
        for (const file of ["LICENSE", "licenses/Geist.txt"]) {
          const source = readFileSync(new URL(`../../${file}`, import.meta.url))
          this.emitFile({ type: "asset", fileName: file === "LICENSE" ? "licenses/LICENSE.txt" : file, source })
        }
      },
    },
  ],
  server: { host: "127.0.0.1", port: Number(process.env.MAGI_SITE_PORT ?? 3439), strictPort: true },
  preview: { host: "127.0.0.1", port: Number(process.env.MAGI_SITE_PREVIEW_PORT ?? 3440), strictPort: true },
})
