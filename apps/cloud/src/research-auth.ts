import type { ResearchAuthStore } from "@magi/api"
import { CloudCredentialDatabase } from "./cloud-credentials"

export class CloudResearchAuthStore implements ResearchAuthStore {
  readonly #database: CloudCredentialDatabase
  #key: string | undefined

  private constructor(database: CloudCredentialDatabase, key: string | undefined) {
    this.#database = database
    this.#key = key
  }

  static async create(database: CloudCredentialDatabase): Promise<CloudResearchAuthStore> {
    const key = (await database.load()).get("research:exa")
    return new CloudResearchAuthStore(database, key)
  }

  status() {
    return {
      provider: "exa" as const,
      configured: Boolean(this.#key),
      ...(this.#key ? { source: "stored" as const } : {}),
    }
  }

  key() {
    return this.#key
  }

  async set(key: string): Promise<void> {
    const value = key.trim()
    if (!value) throw new TypeError("Exa API key must not be empty")
    await this.#database.set("research:exa", value)
    this.#key = value
  }

  async remove(): Promise<void> {
    await this.#database.remove("research:exa")
    this.#key = undefined
  }

  clear() {
    this.#key = undefined
  }
}

export const createCloudResearchAuth = (database: CloudCredentialDatabase) => CloudResearchAuthStore.create(database)
