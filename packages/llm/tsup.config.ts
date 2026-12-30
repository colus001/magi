import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { defineConfig } from "tsup"
import manifest from "./package.json"

export default defineConfig((options) => ({
  // Every public entry must share one bundle graph, including during watch builds.
  entry: Object.values(manifest.exports).map((entry) =>
    entry.import.replace("./dist/", "src/").replace(/\.js$/, ".ts"),
  ),
  format: ["esm"],
  splitting: true,
  outDir: "dist",
  clean: !options.watch,
  dts: false,
  onSuccess: async () => {
    // Preserve tsc's unbundled declarations and refresh them on every watch rebuild.
    // Node's script runner also works on Windows where execFile cannot start pnpm.cmd.
    await promisify(execFile)(process.execPath, ["--run", "build:types", "--", "--outDir", options.outDir ?? "dist"])
    console.log("LLM declarations built")
  },
}))
