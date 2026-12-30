import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { ResearchAuthStore } from "@magi/api"

export interface LocalResearchAuthOptions {
  readonly environment?: Readonly<Record<string, string | undefined>>
}

export class LocalResearchAuthStore implements ResearchAuthStore {
  readonly #environment: Readonly<Record<string, string | undefined>>

  constructor(
    readonly path: string,
    options: LocalResearchAuthOptions = {},
  ) {
    this.#environment = options.environment ?? process.env
    try {
      chmodSync(this.path, 0o600)
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
    }
  }

  status() {
    return {
      provider: "exa" as const,
      configured: Boolean(this.key()),
      source: this.#storedKey()
        ? ("stored" as const)
        : this.#environment.EXA_API_KEY
          ? ("environment" as const)
          : undefined,
    }
  }

  set(key: string) {
    if (!key.trim()) throw new TypeError("Exa API key must not be empty")
    this.#write({ exaApiKey: key.trim() })
  }

  remove() {
    this.#write({})
  }

  key() {
    return this.#storedKey() ?? (this.#environment.EXA_API_KEY?.trim() || undefined)
  }

  #storedKey() {
    try {
      const value: unknown = JSON.parse(readFileSync(this.path, "utf8"))
      if (
        typeof value === "object" &&
        value !== null &&
        "exaApiKey" in value &&
        typeof value.exaApiKey === "string" &&
        value.exaApiKey.trim()
      )
        return value.exaApiKey
    } catch {
      // A missing or malformed private settings file means the provider is unconfigured.
    }
    return undefined
  }

  #write(value: { readonly exaApiKey?: string }) {
    const temporaryPath = `${this.path}.${process.pid}.tmp`
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      chmodSync(dirname(this.path), 0o700)
      writeFileSync(temporaryPath, `${JSON.stringify(value)}\n`, { mode: 0o600 })
      chmodSync(temporaryPath, 0o600)
      renameSync(temporaryPath, this.path)
      chmodSync(this.path, 0o600)
    } catch (cause) {
      rmSync(temporaryPath, { force: true })
      throw cause
    }
  }
}
