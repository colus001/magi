import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import {
  ProviderAuthWriteError,
  OpenAIModelCatalog,
  providerConfigurations,
  providerStatuses,
  refreshOpenAICredential,
  validateProviderCredential,
  type ProviderAuthStore,
  type ProviderCredentialMap,
} from "@magi/api"
import type { ProviderConfigurations } from "@magi/chat"
import {
  assertProviderCredential,
  isCredentialProviderId,
  providerIds,
  type OAuthProviderCredential,
  type ProviderCredential,
  type ProviderCredentialStatus,
  type ProviderID,
} from "@magi/chat/contracts"

export interface LocalProviderAuthOptions {
  readonly environment?: Readonly<Record<string, string | undefined>>
  readonly now?: () => number
  readonly refreshOpenAI?: (credential: OAuthProviderCredential) => Promise<OAuthProviderCredential>
  readonly fetchOpenAIModels?: typeof fetch
}

export class LocalProviderAuthStore implements ProviderAuthStore {
  readonly #environment: Readonly<Record<string, string | undefined>>
  readonly #now: () => number
  readonly #refreshOpenAI: (credential: OAuthProviderCredential) => Promise<OAuthProviderCredential>
  #openAIRefresh: Promise<OAuthProviderCredential> | undefined
  readonly #openAIModels: OpenAIModelCatalog

  constructor(
    readonly path: string,
    options: LocalProviderAuthOptions = {},
  ) {
    this.#environment = options.environment ?? process.env
    this.#now = options.now ?? Date.now
    this.#refreshOpenAI = options.refreshOpenAI ?? ((credential) => refreshOpenAICredential(credential))
    this.#openAIModels = new OpenAIModelCatalog({
      credential: () => {
        const credential = this.get("openai")
        return credential?.type === "oauth" ? credential : undefined
      },
      accessCredential: () => this.#openAICredential(),
      fetch: options.fetchOpenAIModels,
      now: this.#now,
    })
    try {
      chmodSync(this.path, 0o600)
    } catch (cause) {
      if (!isMissingFile(cause)) throw new ProviderAuthWriteError(cause)
    }
  }

  get(provider: ProviderID) {
    return this.#read()[provider]
  }

  set(provider: ProviderID, credential: ProviderCredential) {
    validateProviderCredential(provider, credential)
    this.#write({ ...this.#read(), [provider]: credential })
    if (provider === "openai") this.#openAIModels.clear()
  }

  remove(provider: ProviderID) {
    if (!isCredentialProviderId(provider)) throw new TypeError("Provider credentials are not supported")
    const credentials = this.#read()
    delete credentials[provider]
    this.#write(credentials)
    if (provider === "openai") this.#openAIModels.clear()
  }

  statuses(): ReadonlyArray<ProviderCredentialStatus> {
    return providerStatuses(this.#read(), this.#environment)
  }

  configurations(): ProviderConfigurations {
    return providerConfigurations(this.#read(), this.#environment, () => this.#openAICredential())
  }

  isModelAllowed(selection: { readonly provider: ProviderID; readonly model: string }) {
    if (selection.provider !== "openai") return true
    const credential = this.#read().openai
    return credential?.type !== "oauth" || this.#openAIModels.isModelAllowed(selection.model)
  }

  async openAIModels(refresh = false) {
    if (this.get("openai")?.type === "oauth") return this.#openAIModels.get(refresh)
    this.#openAIModels.clear()
    return undefined
  }

  async #openAICredential() {
    const current = this.get("openai")
    if (current?.type !== "oauth") throw new Error("ChatGPT is not connected")
    if (current.access && current.expires >= this.#now())
      return { access: current.access, ...(current.accountId ? { accountId: current.accountId } : {}) }

    if (!this.#openAIRefresh) {
      const refreshToken = current.refresh
      this.#openAIRefresh = this.#refreshOpenAI(current)
        .then((credential) => {
          const latest = this.get("openai")
          if (latest?.type !== "oauth" || latest.refresh !== refreshToken)
            throw new Error("ChatGPT credentials changed while refreshing")
          validateProviderCredential("openai", credential)
          this.#write({ ...this.#read(), openai: credential })
          return credential
        })
        .finally(() => {
          this.#openAIRefresh = undefined
        })
    }
    const refreshed = await this.#openAIRefresh
    return { access: refreshed.access, ...(refreshed.accountId ? { accountId: refreshed.accountId } : {}) }
  }

  #read(): ProviderCredentialMap {
    try {
      const value: unknown = JSON.parse(readFileSync(this.path, "utf8"))
      if (!isRecord(value)) return {}
      return Object.fromEntries(
        providerIds.flatMap((provider) => {
          try {
            assertProviderCredential(value[provider])
            if ((value[provider] as ProviderCredential).type === "oauth" && provider !== "openai") return []
            return [[provider, value[provider]]]
          } catch {
            return []
          }
        }),
      )
    } catch {
      return {}
    }
  }

  #write(credentials: ProviderCredentialMap) {
    const temporaryPath = `${this.path}.${process.pid}.tmp`
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      chmodSync(dirname(this.path), 0o700)
      writeFileSync(temporaryPath, `${JSON.stringify(credentials, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
      chmodSync(temporaryPath, 0o600)
      renameSync(temporaryPath, this.path)
      chmodSync(this.path, 0o600)
    } catch (cause) {
      rmSync(temporaryPath, { force: true })
      throw new ProviderAuthWriteError(cause)
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isMissingFile = (value: unknown) =>
  value instanceof Error && "code" in value && (value as NodeJS.ErrnoException).code === "ENOENT"
