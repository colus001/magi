import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const source = fileURLToPath(new URL("../../../", import.meta.url))
const target = await mkdtemp(join(tmpdir(), "magi-clean-install-"))
const excluded = new Set([
  "node_modules",
  "dist",
  "release",
  "ios",
  "android",
  ".expo",
  ".turbo",
  "coverage",
  "test-results",
  "playwright-report",
  ".playwright-mcp",
])
try {
  for (const entry of [
    "package.json",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "licenses",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".gitignore",
    ".prettierignore",
    ".editorconfig",
    ".node-version",
    ".nvmrc",
    "tsconfig.json",
    "tsconfig.base.json",
    "turbo.json",
    "apps",
    "packages",
  ])
    await cp(join(source, entry), join(target, entry), {
      recursive: true,
      filter: (path) =>
        !relative(source, path)
          .split(sep)
          .some((part) => excluded.has(part) || part.startsWith(".env") || part.endsWith(".tsbuildinfo")),
    })
  // The staged tree has neither .git nor the upstream Hena checkout nor any
  // existing node_modules/dist. --offline verifies the lockfile using pnpm's cache.
  for (const args of [["install", "--frozen-lockfile", "--offline"], ["check"], ["test:startup"]]) {
    const result = spawnSync("pnpm", args, { cwd: target, stdio: "inherit", env: process.env })
    if (result.status !== 0) throw new Error(`Clean-install command failed: pnpm ${args.join(" ")}`)
  }
  console.log("Clean source installation, workspace checks and production startup passed")
} finally {
  await rm(target, { recursive: true, force: true })
}
