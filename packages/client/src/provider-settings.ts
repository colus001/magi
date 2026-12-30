import type { ProviderCatalogEntry } from "@magi/chat/contracts"

export const credentialMetadataFields = (provider: ProviderCatalogEntry) => {
  const id = provider.id.toLowerCase()
  const fields: Array<{ readonly key: string; readonly label: string; readonly placeholder: string }> = []
  if (id.includes("openai-compatible") || id.includes("openai_compatible"))
    fields.push(
      { key: "baseURL", label: "Base URL", placeholder: "http://127.0.0.1:11434/v1" },
      { key: "models", label: "Model IDs", placeholder: "model-one, model-two" },
    )
  if (id.includes("azure")) {
    fields.push({ key: "resourceName", label: "Azure resource", placeholder: "my-resource" })
    fields.push({ key: "baseURL", label: "Azure base URL", placeholder: "https://my-resource.openai.azure.com" })
  }
  if (id === "cloudflare-ai-gateway") {
    fields.push({ key: "accountId", label: "Cloudflare account ID", placeholder: "1234567890abcdef" })
    fields.push({ key: "gatewayId", label: "Cloudflare AI Gateway ID", placeholder: "my-gateway" })
    fields.push({ key: "baseURL", label: "Custom base URL", placeholder: "https://gateway.example.com/v1/compat" })
  }
  if (id === "cloudflare-workers-ai") {
    fields.push({ key: "accountId", label: "Cloudflare account ID", placeholder: "1234567890abcdef" })
    fields.push({ key: "baseURL", label: "Custom base URL", placeholder: "https://api.example.com/ai/v1" })
  }
  return fields
}

export const credentialMetadataReady = (provider: ProviderCatalogEntry, metadata: Readonly<Record<string, string>>) => {
  if (provider.id === "openai-compatible") return Boolean(metadata.baseURL?.trim() && metadata.models?.trim())
  if (provider.id === "azure") return Boolean(metadata.resourceName?.trim() || metadata.baseURL?.trim())
  if (provider.id === "cloudflare-ai-gateway")
    return Boolean(metadata.baseURL?.trim() || (metadata.accountId?.trim() && metadata.gatewayId?.trim()))
  if (provider.id === "cloudflare-workers-ai") return Boolean(metadata.baseURL?.trim() || metadata.accountId?.trim())
  return true
}
