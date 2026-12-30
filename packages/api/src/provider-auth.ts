import type { ProviderConfigurations } from "@magi/chat"
import {
  assertProviderCredential,
  isCredentialProviderId,
  providerIds,
  type ProviderCredential,
  type ProviderCredentialStatus,
  type ProviderID,
} from "@magi/chat/contracts"
import { OpenAI } from "@magi/llm/providers"
import type { OpenAIModelCatalogResponse } from "./openai-model-catalog"

export interface ProviderAuthStore {
  readonly isModelAllowed: (selection: {
    readonly provider: ProviderID
    readonly model: string
  }) => boolean | Promise<boolean>
  readonly openAIModels?: (refresh?: boolean) => Promise<OpenAIModelCatalogResponse | undefined>
  readonly remove: (provider: ProviderID) => void | Promise<void>
  readonly set: (provider: ProviderID, credential: ProviderCredential) => void | Promise<void>
  readonly statuses: () => ReadonlyArray<ProviderCredentialStatus>
}

export class ProviderAuthWriteError extends Error {
  readonly code = "provider_auth_write_failed"

  constructor(cause: unknown) {
    super("Failed to write provider authentication data", { cause })
    this.name = "ProviderAuthWriteError"
  }
}

export type ProviderCredentialMap = Partial<Record<ProviderID, ProviderCredential>>

export const providerStatuses = (
  credentials: ProviderCredentialMap,
  environment: Readonly<Record<string, string | undefined>> = {},
): ReadonlyArray<ProviderCredentialStatus> =>
  providerIds.map((provider) => {
    const credential = credentials[provider]
    if (credential && providerConfigured(provider, credential, environment))
      return {
        provider,
        configured: true,
        source: "stored" as const,
        authentication: credential.type === "oauth" ? ("oauth" as const) : ("api-key" as const),
        ...configuredModels(credential.type === "api" ? credential.metadata?.models : undefined),
      }
    if (environmentKey(provider, environment) && providerConfigured(provider, undefined, environment))
      return { provider, configured: true, source: "environment" as const, authentication: "api-key" as const }
    return { provider, configured: false }
  })

export const providerConfigurations = (
  credentials: ProviderCredentialMap,
  environment: Readonly<Record<string, string | undefined>> = {},
  openAICredential?: () => Promise<{ readonly access: string; readonly accountId?: string }>,
): ProviderConfigurations => {
  const key = (provider: ProviderID) =>
    (credentials[provider]?.type === "api" ? credentials[provider].key : undefined) ??
    environmentKey(provider, environment)
  const openai = key("openai")
  const azure = key("azure")
  const compatible = apiCredential(credentials["openai-compatible"])
  const azureMetadata = apiCredential(credentials.azure)?.metadata
  const gateway = apiCredential(credentials["cloudflare-ai-gateway"])
  const workers = apiCredential(credentials["cloudflare-workers-ai"])
  const azureConfiguration = !azure
    ? undefined
    : azureMetadata?.baseURL
      ? {
          apiKey: azure,
          baseURL: azureMetadata.baseURL,
          ...(azureMetadata.apiVersion ? { apiVersion: azureMetadata.apiVersion } : {}),
        }
      : azureMetadata?.resourceName
        ? {
            apiKey: azure,
            resourceName: azureMetadata.resourceName,
            ...(azureMetadata.apiVersion ? { apiVersion: azureMetadata.apiVersion } : {}),
          }
        : undefined
  return {
    ...(credentials.openai?.type === "oauth" && openAICredential
      ? { openai: OpenAI.chatGPT(openAICredential) }
      : openai
        ? { openai: { apiKey: openai } }
        : {}),
    ...(key("anthropic") ? { anthropic: { apiKey: key("anthropic") } } : {}),
    ...(key("google") ? { google: { apiKey: key("google") } } : {}),
    ...(key("openrouter") ? { openrouter: { apiKey: key("openrouter") } } : {}),
    ...(key("xai") ? { xai: { apiKey: key("xai") } } : {}),
    ...(azureConfiguration ? { azure: azureConfiguration } : {}),
    ...providerFamily("baseten", key("baseten")),
    ...providerFamily("cerebras", key("cerebras")),
    ...providerFamily("deepinfra", key("deepinfra")),
    ...providerFamily("deepseek", key("deepseek")),
    ...providerFamily("fireworks", key("fireworks")),
    ...providerFamily("groq", key("groq")),
    ...providerFamily("opencode-go", key("opencode-go")),
    ...providerFamily("togetherai", key("togetherai")),
    ...(gateway?.key && (gateway.metadata?.baseURL || (gateway.metadata?.accountId && gateway.metadata.gatewayId))
      ? {
          "cloudflare-ai-gateway": {
            gatewayApiKey: gateway.key,
            ...(gateway.metadata.baseURL
              ? { baseURL: gateway.metadata.baseURL }
              : { accountId: gateway.metadata.accountId!, gatewayId: gateway.metadata.gatewayId! }),
          },
        }
      : {}),
    ...(workers?.key && (workers.metadata?.baseURL || workers.metadata?.accountId)
      ? {
          "cloudflare-workers-ai": {
            apiKey: workers.key,
            ...(workers.metadata.baseURL
              ? { baseURL: workers.metadata.baseURL }
              : { accountId: workers.metadata.accountId! }),
          },
        }
      : {}),
    ...(compatible?.metadata?.baseURL
      ? { "openai-compatible": { apiKey: compatible.key, baseURL: compatible.metadata.baseURL } }
      : {}),
  }
}

export const validateProviderCredential: (
  provider: ProviderID,
  credential: unknown,
) => asserts credential is ProviderCredential = (provider, credential) => {
  if (!isCredentialProviderId(provider)) throw new TypeError("Provider credentials are not supported")
  assertProviderCredential(credential)
  if (credential.type === "oauth" && provider !== "openai")
    throw new TypeError("OAuth credentials are not supported for this provider")
  if (credential.type === "api") assertProviderMetadata(provider, credential.metadata)
}

const environmentKey = (provider: ProviderID, environment: Readonly<Record<string, string | undefined>>) =>
  environmentVariables[provider].map((name) => environment[name]).find(Boolean)

const providerConfigured = (
  provider: ProviderID,
  credential: ProviderCredential | undefined,
  environment: Readonly<Record<string, string | undefined>>,
) => {
  const metadata = credential?.type === "api" ? credential.metadata : undefined
  if (provider === "azure")
    return Boolean(
      metadata?.resourceName ??
        metadata?.baseURL ??
        environment.AZURE_RESOURCE_NAME ??
        environment.AZURE_OPENAI_BASE_URL,
    )
  if (provider === "openai-compatible") return Boolean(metadata?.baseURL)
  if (provider === "cloudflare-ai-gateway")
    return Boolean(
      metadata?.baseURL ??
        ((metadata?.accountId ?? environment.CLOUDFLARE_ACCOUNT_ID) &&
          (metadata?.gatewayId ?? environment.CLOUDFLARE_GATEWAY_ID)),
    )
  if (provider === "cloudflare-workers-ai")
    return Boolean(metadata?.baseURL ?? metadata?.accountId ?? environment.CLOUDFLARE_ACCOUNT_ID)
  return true
}

const providerFamily = (provider: string, key: string | undefined) => (key ? { [provider]: { apiKey: key } } : {})

const environmentVariables: Record<ProviderID, ReadonlyArray<string>> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  xai: ["XAI_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  "cloudflare-ai-gateway": ["CLOUDFLARE_API_TOKEN", "CF_AIG_TOKEN"],
  "cloudflare-workers-ai": ["CLOUDFLARE_API_KEY", "CLOUDFLARE_WORKERS_AI_TOKEN"],
  deepinfra: ["DEEPINFRA_API_KEY"],
  togetherai: ["TOGETHER_AI_API_KEY", "TOGETHERAI_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  baseten: ["BASETEN_API_KEY"],
  "opencode-go": ["OPENCODE_API_KEY"],
  "openai-compatible": [],
}

const assertProviderMetadata = (provider: ProviderID, metadata: Readonly<Record<string, string>> | undefined) => {
  if (provider === "azure" && !metadata?.resourceName?.trim() && !metadata?.baseURL?.trim())
    throw new TypeError("Azure requires a resource name or base URL")
  if (provider === "openai-compatible" && !metadata?.baseURL?.trim())
    throw new TypeError("OpenAI-compatible requires a base URL")
  if (provider === "openai-compatible" && !configuredModels(metadata?.models).configuredModels?.length)
    throw new TypeError("OpenAI-compatible requires at least one model ID")
  if (
    provider === "cloudflare-ai-gateway" &&
    !metadata?.baseURL?.trim() &&
    (!metadata?.accountId?.trim() || !metadata?.gatewayId?.trim())
  )
    throw new TypeError("Cloudflare AI Gateway requires account and gateway IDs or a base URL")
  if (provider === "cloudflare-workers-ai" && !metadata?.baseURL?.trim() && !metadata?.accountId?.trim())
    throw new TypeError("Cloudflare Workers AI requires an account ID or base URL")
}

const configuredModels = (value: string | undefined) => {
  const models = value
    ?.split(",")
    .map((model) => model.trim())
    .filter(Boolean)
  return models?.length ? { configuredModels: models } : {}
}

const apiCredential = (credential: ProviderCredential | undefined) =>
  credential?.type === "api" ? credential : undefined
