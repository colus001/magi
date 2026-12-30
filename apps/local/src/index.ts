import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { startLocalServer } from "./server"

const defaultWebRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist")
const local = await startLocalServer({
  webRoot: process.argv.includes("--serve-web") ? (process.env.MAGI_WEB_ROOT ?? defaultWebRoot) : undefined,
  log: console.log,
})

const shutdown = () => {
  void local.shutdown().catch(() => {
    process.exitCode = 1
  })
}

process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)
