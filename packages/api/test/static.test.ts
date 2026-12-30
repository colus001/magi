import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import { createStaticHandler } from "../src"

describe("static web handler", () => {
  const directories: string[] = []

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
  })

  const setup = async () => {
    const root = await mkdtemp(join(tmpdir(), "magi-web-"))
    directories.push(root)
    await mkdir(join(root, "assets"))
    await writeFile(join(root, "index.html"), "index")
    await writeFile(join(root, "assets", "app-12345678.js"), "asset")
    await writeFile(join(root, "manifest.webmanifest"), "{}")
    await writeFile(join(root, "sw.js"), "worker")
    return { root, handler: await createStaticHandler(root) }
  }

  test("serves the index and extensionless deep routes", async () => {
    const { handler } = await setup()

    expect((await handler(new Request("http://localhost/")))?.status).toBe(200)
    expect(await (await handler(new Request("http://localhost/conversations/abc")))?.text()).toBe("index")
  })

  test("serves hashed assets with MIME and immutable cache headers", async () => {
    const { handler } = await setup()
    const response = await handler(new Request("http://localhost/assets/app-12345678.js"))

    expect(response?.headers.get("content-type")).toBe("text/javascript; charset=UTF-8")
    expect(response?.headers.get("cache-control")).toContain("immutable")
    expect(await response?.text()).toBe("asset")
  })

  test("serves PWA metadata and worker without immutable caching", async () => {
    const { handler } = await setup()
    const manifest = await handler(new Request("http://localhost/manifest.webmanifest"))
    const worker = await handler(new Request("http://localhost/sw.js"))
    const workerHead = await handler(new Request("http://localhost/sw.js", { method: "HEAD" }))

    expect(manifest?.headers.get("content-type")).toBe("application/manifest+json; charset=UTF-8")
    expect(manifest?.headers.get("cache-control")).toBeNull()
    expect(worker?.headers.get("content-type")).toBe("text/javascript; charset=UTF-8")
    expect(worker?.headers.get("cache-control")).toBeNull()
    expect(await workerHead?.text()).toBe("")
  })

  test("supports HEAD without a body and does not expose traversal", async () => {
    const { root, handler } = await setup()
    await writeFile(join(root, "outside.txt"), "outside")
    const head = await handler(new Request("http://localhost/", { method: "HEAD" }))
    const traversal = await handler({ method: "GET", url: "http://localhost/%2e%2e/outside.txt" } as Request)

    expect(head?.status).toBe(200)
    expect(await head?.text()).toBe("")
    expect(traversal?.status).toBe(404)
  })

  test("returns 404 for API paths and missing extension assets", async () => {
    const { handler } = await setup()

    expect((await handler(new Request("http://localhost/api/missing")))?.status).toBe(404)
    expect((await handler(new Request("http://localhost/assets/missing.js")))?.status).toBe(404)
  })

  test("fails clearly when the web build is missing", async () => {
    const missing = join(tmpdir(), "magi-web-does-not-exist")

    await expect(createStaticHandler(missing)).rejects.toThrow("Run pnpm build before pnpm start")
  })

  test("rejects symlinks outside the web root", async () => {
    const { root, handler } = await setup()
    const outside = await mkdtemp(join(tmpdir(), "magi-outside-"))
    directories.push(outside)
    await writeFile(join(outside, "secret.txt"), "secret")
    await symlink(join(outside, "secret.txt"), join(root, "secret.txt"))

    expect((await handler(new Request("http://localhost/secret.txt")))?.status).toBe(404)
  })
})
