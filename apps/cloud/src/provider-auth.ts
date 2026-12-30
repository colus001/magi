import {
  providerConfigurations,
  providerStatuses,
  OpenAIModelCatalog,
  refreshOpenAICredential,
  validateProviderCredential,
  type ProviderAuthStore,
  type ProviderCredentialMap,
} from "@magi/api"
import type { ProviderConfigurations } from "@magi/chat"
import {
  isCredentialProviderId,
  type OAuthProviderCredential,
  type ProviderCredential,
  type ProviderID,
} from "@magi/chat/contracts"
import { CloudCredentialDatabase } from "./cloud-credentials"

export interface CloudProviderAuthOptions {
  readonly fetchOpenAIModels?: typeof fetch
}

export class CloudProviderAuthStore implements ProviderAuthStore {
  readonly #database: CloudCredentialDatabase
  #credentials: ProviderCredentialMap
  #openAIRefresh: Promise<OAuthProviderCredential> | undefined
  readonly #openAIModels: OpenAIModelCatalog

  private constructor(
    database: CloudCredentialDatabase,
    credentials: ProviderCredentialMap,
    options: CloudProviderAuthOptions,
  ) {
    this.#database = database
    this.#credentials = credentials
    this.#openAIModels = new OpenAIModelCatalog({
      credential: () => {
        const credential = this.get("openai")
        return credential?.type === "oauth" ? credential : undefined
      },
      accessCredential: () => this.#openAICredential(),
      fetch: options.fetchOpenAIModels,
    })
  }

  static async create(
    database: CloudCredentialDatabase,
    options: CloudProviderAuthOptions = {},
  ): Promise<CloudProviderAuthStore> {
    const values = await database.load()
    const credentials: ProviderCredentialMap = {}
    for (const [kind, value] of values) {
      if (!kind.startsWith("provider:")) continue
      const provider = kind.slice("provider:".length) as ProviderID
      try {
        const credential: unknown = JSON.parse(value)
        validateProviderCredential(provider, credential)
        credentials[provider] = credential
      } catch {
        throw new Error("Cloud provider credentials are unavailable")
      }
    }
    return new CloudProviderAuthStore(database, credentials, options)
  }

  get(provider: ProviderID) {
    return this.#credentials[provider]
  }

  statuses() {
    return providerStatuses(this.#credentials)
  }

  configurations(): ProviderConfigurations {
    return providerConfigurations(this.#credentials, {}, () => this.#openAICredential())
  }

  isModelAllowed(selection: { readonly provider: ProviderID; readonly model: string }) {
    return (
      selection.provider !== "openai" ||
      this.#credentials.openai?.type !== "oauth" ||
      this.#openAIModels.isModelAllowed(selection.model)
    )
  }

  async openAIModels(refresh = false) {
    if (this.#credentials.openai?.type === "oauth") return this.#openAIModels.get(refresh)
    this.#openAIModels.clear()
    return undefined
  }

  async set(provider: ProviderID, credential: ProviderCredential): Promise<void> {
    validateProviderCredential(provider, credential)
    await this.#database.set(`provider:${provider}`, JSON.stringify(credential))
    this.#credentials[provider] = credential
    if (provider === "openai") this.#openAIModels.clear()
  }

  async remove(provider: ProviderID): Promise<void> {
    if (!isCredentialProviderId(provider)) throw new TypeError("Provider credentials are not supported")
    await this.#database.remove(`provider:${provider}`)
    delete this.#credentials[provider]
    if (provider === "openai") this.#openAIModels.clear()
  }

  clear() {
    this.#credentials = {}
    this.#openAIModels.clear()
  }

  async #openAICredential() {
    const current = this.#credentials.openai
    if (current?.type !== "oauth") throw new Error("ChatGPT is not connected")
    if (current.access && current.expires >= Date.now())
      return { access: current.access, ...(current.accountId ? { accountId: current.accountId } : {}) }
    if (!this.#openAIRefresh) {
      const refreshing = current
      this.#openAIRefresh = refreshOpenAICredential(current)
        .then(async (credential) => {
          if (this.#credentials.openai !== refreshing) throw new Error("ChatGPT credentials changed while refreshing")
          validateProviderCredential("openai", credential)
          await this.#database.set("provider:openai", JSON.stringify(credential))
          if (this.#credentials.openai !== refreshing) throw new Error("ChatGPT credentials changed while refreshing")
          this.#credentials.openai = credential
          return credential
        })
        .finally(() => {
          this.#openAIRefresh = undefined
        })
    }
    const refreshed = await this.#openAIRefresh
    return { access: refreshed.access, ...(refreshed.accountId ? { accountId: refreshed.accountId } : {}) }
  }
}

export const createCloudProviderAuth = (database: CloudCredentialDatabase) => CloudProviderAuthStore.create(database)
