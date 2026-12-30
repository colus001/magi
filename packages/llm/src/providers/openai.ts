import { Effect } from "effect"
import { Headers } from "effect/unstable/http"
import { Auth } from "../route/auth"
import { AuthOptions, type ProviderAuthOption } from "../route/auth-options"
import type { Route, RouteDefaultsInput } from "../route/client"
import { AuthenticationReason, LLMError, ProviderID, TransportReason, type ModelID } from "../schema"
import * as OpenAIChat from "../protocols/openai-chat"
import * as OpenAIResponses from "../protocols/openai-responses"
import { withOpenAIOptions, type OpenAIProviderOptionsInput } from "./openai-options"

export type { OpenAIOptionsInput, OpenAIResponseIncludable } from "./openai-options"

export const id = ProviderID.make("openai")

export const chatGPTBaseURL = "https://chatgpt.com/backend-api/codex"

export interface ChatGPTCredential {
  readonly access: string
  readonly accountId?: string
}

export const chatGPTAuth = (load: () => Promise<ChatGPTCredential>) =>
  Auth.custom((input) =>
    Effect.tryPromise({
      try: load,
      catch: (error) =>
        error instanceof LLMError
          ? error
          : new LLMError({
              module: "OpenAI",
              method: "chatGPTAuth",
              reason:
                error instanceof TypeError ||
                (error instanceof DOMException && ["AbortError", "TimeoutError", "NetworkError"].includes(error.name))
                  ? new TransportReason({
                      message: "Could not reach the ChatGPT authentication server",
                      kind: "credential-refresh",
                    })
                  : new AuthenticationReason({
                      message: "Failed to load ChatGPT credentials",
                      kind: "invalid",
                    }),
            }),
    }).pipe(
      Effect.map((credential) =>
        Headers.setAll(Headers.remove(input.headers, "authorization"), {
          authorization: `Bearer ${credential.access}`,
          ...(credential.accountId ? { "ChatGPT-Account-Id": credential.accountId } : {}),
        }),
      ),
    ),
  )

export const routes = [OpenAIResponses.route, OpenAIResponses.webSocketRoute, OpenAIChat.route]

// This provider facade wraps the lower-level Responses and Chat model factories
// with OpenAI-specific conveniences: typed options, API-key sugar, env fallback,
// and default option normalization.
export type Config = RouteDefaultsInput &
  ProviderAuthOption<"optional"> & {
    readonly baseURL?: string
    readonly queryParams?: Record<string, string>
    readonly providerOptions?: OpenAIProviderOptionsInput
    readonly chatgpt?: boolean
  }

const auth = (options: ProviderAuthOption<"optional">) => AuthOptions.bearer(options, "OPENAI_API_KEY")

const defaults = (input: Config) => {
  const { apiKey: _, auth: _auth, baseURL: _baseURL, queryParams: _queryParams, chatgpt: _chatgpt, ...rest } = input
  return rest
}

const configuredRoute = <Body, Prepared>(route: Route<Body, Prepared>, input: Config) =>
  route.with({
    auth: auth(input),
    endpoint: { baseURL: input.baseURL, query: input.queryParams },
  })

export const configure = (input: Config = {}) => {
  const responsesRoute = configuredRoute(OpenAIResponses.route, input)
  const responsesWebSocketRoute = configuredRoute(OpenAIResponses.webSocketRoute, input)
  const chatRoute = configuredRoute(OpenAIChat.route, input)
  const modelDefaults = defaults(input)
  const responses = (id: string | ModelID) =>
    responsesRoute.with(withOpenAIOptions(id, modelDefaults, { textVerbosity: true })).model({ id })
  const responsesWebSocket = (id: string | ModelID) =>
    responsesWebSocketRoute.with(withOpenAIOptions(id, modelDefaults, { textVerbosity: true })).model({ id })
  const chat = (id: string | ModelID) =>
    input.chatgpt ? responses(id) : chatRoute.with(withOpenAIOptions(id, modelDefaults)).model({ id })

  return {
    id,
    model: responses,
    responses,
    responsesWebSocket,
    chat,
    configure,
  }
}

export const chatGPT = (load: () => Promise<ChatGPTCredential>): Config => ({
  auth: chatGPTAuth(load),
  baseURL: chatGPTBaseURL,
  chatgpt: true,
  headers: { originator: "opencode" },
  providerOptions: { openai: { omitMaxOutputTokens: true } },
})

export const provider = configure()

export const model = provider.model
export const responses = provider.responses
export const responsesWebSocket = provider.responsesWebSocket
export const chat = provider.chat
