import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { build } from "tsup"
import { expect, test } from "vitest"

const packageDir = fileURLToPath(new URL("..", import.meta.url))
const run = promisify(execFile)
// Watch builds also run the full declaration compiler, alongside other Turbo tasks in CI.
const buildTimeout = 60_000

test("built and watched public exports share model identity and declarations", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "magi-llm-identity-"))
  const fixture = join(temporary, "packages/llm")
  let watcher: ReturnType<typeof spawn> | undefined
  try {
    await mkdir(fixture, { recursive: true })
    for (const name of ["src", "prompts", "package.json", "tsup.config.ts", "tsconfig.json", "tsconfig.build.json"]) {
      await cp(join(packageDir, name), join(fixture, name), { recursive: true })
    }
    await cp(join(packageDir, "../../tsconfig.base.json"), join(temporary, "tsconfig.base.json"))
    // pnpm's package bin wrappers resolve their virtual-store executable from the workspace root.
    await symlink(join(packageDir, "../../node_modules"), join(temporary, "node_modules"), "dir")
    await symlink(join(packageDir, "node_modules"), join(fixture, "node_modules"), "dir")

    // Bundle the real consumer without bundling LLM: Node must load the public exports.
    await build({
      entry: [join(packageDir, "../chat/src/model-resolver.ts")],
      outDir: join(fixture, "consumer"),
      format: ["esm"],
      external: ["@magi/llm", "@magi/llm/providers"],
      config: false,
      dts: false,
      silent: true,
    })
    const probe = join(fixture, "probe.mjs")
    await writeFile(
      probe,
      `
      import assert from "node:assert/strict"
      import { readFile, access } from "node:fs/promises"
      import { LLM, Model, LLMClient } from "@magi/llm"
      import * as route from "@magi/llm/route"
      import * as providers from "@magi/llm/providers"
      import * as protocols from "@magi/llm/protocols"
      import { resolveModel } from "./consumer/model-resolver.js"
      const manifest = JSON.parse(await readFile(new URL("./package.json", import.meta.url)))
      for (const [name, target] of Object.entries(manifest.exports)) {
        await import(name === "." ? "@magi/llm" : "@magi/llm" + name.slice(1))
        await access(new URL(target.types, import.meta.url))
      }
      assert.equal(LLMClient, route.LLMClient)
      for (const [name, path] of [["OpenAI", "openai"], ["Anthropic", "anthropic"], ["Google", "google"]]) {
        const direct = await import("@magi/llm/providers/" + path)
        assert.equal(providers[name].model, direct.model)
        for (const model of [providers[name].model("fixture-model"), direct.model("fixture-model"), resolveModel({ provider: path, model: "fixture-model" })]) {
          assert.ok(model instanceof Model, name + " must use the root Model class")
          assert.equal(LLM.request({ model, prompt: "offline identity check" }).model, model)
        }
      }
      for (const [name, path] of [["OpenAIChat", "openai-chat"], ["OpenAIResponses", "openai-responses"], ["OpenAICompatibleChat", "openai-compatible-chat"], ["AnthropicMessages", "anthropic-messages"], ["Gemini", "gemini"]]) {
        const direct = await import("@magi/llm/protocols/" + path)
        assert.equal(protocols[name].route, direct.route)
        const model = direct.route.with({ endpoint: { baseURL: "https://example.invalid" } }).model({ id: "fixture-model", provider: "fixture-provider" })
        assert.ok(model instanceof Model)
        assert.equal(LLM.request({ model, prompt: "offline identity check" }).model, model)
      }
    `,
    )

    await run("pnpm", ["build"], { cwd: fixture, timeout: buildTimeout })
    await run(process.execPath, [probe], { cwd: fixture })

    let output = ""
    watcher = spawn("pnpm", ["dev"], {
      cwd: fixture,
      detached: true,
      env: { ...process.env, CHOKIDAR_USEPOLLING: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    })
    watcher.stdout?.on("data", (data: Buffer) => {
      output += data.toString()
    })
    watcher.stderr?.on("data", (data: Buffer) => {
      output += data.toString()
    })
    const waitForBuild = async (count: number) => {
      await expect
        .poll(
          () => {
            if (watcher?.exitCode !== null) throw new Error(output)
            return output.split("LLM declarations built").length - 1
          },
          { timeout: buildTimeout },
        )
        .toBe(count)
        .catch((cause: unknown) => {
          throw new Error(`Timed out waiting for declaration build ${count}.\n${output}`, { cause })
        })
    }
    await waitForBuild(1)
    await run(process.execPath, [probe], { cwd: fixture })

    // Change the shared class's module, not just an entry wrapper, to force new shared chunks.
    const modelSource = join(fixture, "src/schema/options.ts")
    const original = await readFile(modelSource, "utf8")
    expect(original).toContain("export class Model {")
    await writeFile(
      modelSource,
      original.replace(
        "export class Model {",
        'export class Model {\n  static buildIdentitySentinel = "watch-rebuilt"',
      ),
    )
    await waitForBuild(2)
    await run(process.execPath, [probe], { cwd: fixture })
    expect(await readFile(join(fixture, "dist/schema/options.d.ts"), "utf8")).toContain("buildIdentitySentinel")
    await run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import { Model } from "@magi/llm"; if (Model.buildIdentitySentinel !== "watch-rebuilt") process.exit(1)',
      ],
      { cwd: fixture },
    )
  } finally {
    if (watcher?.pid && watcher.exitCode === null) {
      const exited = once(watcher, "exit")
      process.kill(-watcher.pid, "SIGTERM")
      await exited
    }
    await rm(temporary, { recursive: true, force: true })
  }
}, 240_000)
