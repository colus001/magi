import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { readFileSync } from "node:fs"

const apiUrl = process.env.MAGI_API_URL ?? "http://127.0.0.1:4121"
const previewPort = Number.parseInt(process.env.MAGI_WEB_PREVIEW_PORT ?? "3437", 10)
const webPort = Number.parseInt(process.env.MAGI_WEB_PORT ?? "3436", 10)

export default defineConfig({
  build: { license: { fileName: "licenses/dependencies.txt" } },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "magi-notices",
      apply: "build",
      generateBundle() {
        for (const file of [
          "LICENSE",
          "THIRD_PARTY_NOTICES.md",
          "licenses/Geist.txt",
          "licenses/KaTeX.txt",
          "licenses/shadcn.txt",
          "licenses/Apache-2.0.txt",
        ]) {
          const fileName = file.startsWith("licenses/") ? file : `licenses/${file}.txt`
          this.emitFile({ type: "asset", fileName, source: readFileSync(new URL(`../../${file}`, import.meta.url)) })
        }
      },
    },
  ],
  resolve: {
    alias: {
      "@": new URL("./src", import.meta.url).pathname,
    },
  },
  preview: {
    host: "127.0.0.1",
    port: previewPort,
    strictPort: true,
  },
  server: {
    host: "127.0.0.1",
    port: webPort,
    proxy: {
      "/api": {
        changeOrigin: true,
        target: apiUrl,
      },
    },
    strictPort: true,
  },
})
