import type { Model } from "@magi/llm"
import { Anthropic, Azure, Cloudflare, Google, OpenAI, OpenAICompatible, OpenRouter, XAI } from "@magi/llm/providers"
import { isExecutableProviderId, type ModelSelection } from "./contracts"

export type { ModelSelection } from "./contracts"

export interface ProviderConfigurations {
  readonly openai?: OpenAI.Config
  readonly anthropic?: Anthropic.Config
  readonly google?: Google.Config
  readonly azure?: Azure.Config
  readonly baseten?: OpenAICompatible.FamilyModelOptions
  readonly cerebras?: OpenAICompatible.FamilyModelOptions
  readonly "cloudflare-ai-gateway"?: Cloudflare.AIGatewayOptions
  readonly "cloudflare-workers-ai"?: Cloudflare.WorkersAIOptions
  readonly deepinfra?: OpenAICompatible.FamilyModelOptions
  readonly deepseek?: OpenAICompatible.FamilyModelOptions
  readonly fireworks?: OpenAICompatible.FamilyModelOptions
  readonly groq?: OpenAICompatible.FamilyModelOptions
  readonly "openai-compatible"?: Parameters<typeof OpenAICompatible.configure>[0]
  readonly openrouter?: OpenRouter.ModelOptions
  readonly "opencode-go"?: OpenAICompatible.FamilyModelOptions
  readonly togetherai?: OpenAICompatible.FamilyModelOptions
  readonly xai?: XAI.ModelOptions
}

export const resolveModel = (
  selection: ModelSelection,
  configurations: ProviderConfigurations = {},
  conversationId?: string,
): Model => {
  if (!isExecutableProviderId(selection.provider))
    throw new Error(`Provider ${selection.provider} is catalog-visible but not executable by Magi`)
  switch (selection.provider) {
    case "openai": {
      const provider = OpenAI.configure(configurations.openai)
      if (selection.protocol === "chat") return provider.chat(selection.model)
      return provider.responses(selection.model)
    }
    case "anthropic":
      return Anthropic.configure(configurations.anthropic).model(selection.model)
    case "google":
      return Google.configure(configurations.google).model(selection.model)
    case "openrouter":
      return OpenRouter.configure(configurations.openrouter).model(selection.model)
    case "opencode-go": {
      const configuration = configurations["opencode-go"]
      return OpenAICompatible.opencodeGo
        .configure({
          ...configuration,
          headers: {
            ...configuration?.headers,
            ...(conversationId ? { "x-opencode-session": conversationId } : {}),
          },
        })
        .model(selection.model)
    }
    case "xai": {
      const provider = XAI.configure(configurations.xai)
      if (selection.protocol === "chat") return provider.chat(selection.model)
      return provider.responses(selection.model)
    }
    case "azure": {
      const configuration = configurations.azure
      if (!configuration) throw new Error("Azure requires a resource name or base URL")
      const provider = Azure.configure(configuration)
      if (selection.protocol === "chat") return provider.chat(selection.model)
      return provider.responses(selection.model)
    }
    case "openai-compatible": {
      const configuration = configurations["openai-compatible"]
      if (!configuration) throw new Error("OpenAI-compatible requires a base URL")
      return OpenAICompatible.configure(configuration).model(selection.model)
    }
    case "baseten":
      return OpenAICompatible.baseten.configure(configurations.baseten).model(selection.model)
    case "cerebras":
      return OpenAICompatible.cerebras.configure(configurations.cerebras).model(selection.model)
    case "cloudflare-ai-gateway": {
      const configuration = configurations["cloudflare-ai-gateway"]
      if (!configuration) throw new Error("Cloudflare AI Gateway requires account and gateway IDs or a base URL")
      return Cloudflare.CloudflareAIGateway.configure(configuration).model(selection.model)
    }
    case "cloudflare-workers-ai": {
      const configuration = configurations["cloudflare-workers-ai"]
      if (!configuration) throw new Error("Cloudflare Workers AI requires an account ID or base URL")
      return Cloudflare.CloudflareWorkersAI.configure(configuration).model(selection.model)
    }
    case "deepinfra":
      return OpenAICompatible.deepinfra.configure(configurations.deepinfra).model(selection.model)
    case "deepseek":
      return OpenAICompatible.deepseek.configure(configurations.deepseek).model(selection.model)
    case "fireworks":
      return OpenAICompatible.fireworks.configure(configurations.fireworks).model(selection.model)
    case "groq":
      return OpenAICompatible.groq.configure(configurations.groq).model(selection.model)
    case "togetherai":
      return OpenAICompatible.togetherai.configure(configurations.togetherai).model(selection.model)
  }
  throw new Error(`Unsupported provider: ${selection.provider}`)
}
