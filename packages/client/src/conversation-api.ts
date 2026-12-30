import type {
  AdmitPromptRequest,
  AdmitPromptResponse,
  ChatSettings,
  McpConnection,
  ConversationID,
  ConversationListItem,
  ConversationRecord,
  ConversationSnapshot,
  CreateConversationRequest,
  CreateConversationResponse,
  ListProviderCredentialsResponse,
  ProviderCatalogResponse,
  RunID,
  RunRecord,
  ResumeRunRequest,
  ResumeRunResponse,
  TopicID,
  TopicRecord,
  CreateTopicRequest,
  UpdateTopicRequest,
  UpdateConversationRequest,
  UpdateChatSettingsRequest,
  ApiProviderCredential,
  ProviderID,
  ResearchStatus,
  OpenAIAuthMethod,
  OpenAIOAuthMethodID,
  OpenAIAuthorization,
  OpenAIAuthorizationStatus,
} from "@magi/chat/contracts"

export interface JsonRequest {
  <Result>(
    path: string,
    init?: { readonly method?: string; readonly body?: string; readonly signal?: AbortSignal },
  ): Promise<Result>
}

export const createConversationApi = (request: JsonRequest) => ({
  listMcp: () => request<McpConnection[]>("/api/mcp"),
  authorizeOpenFolio: async () => {
    const { url, state } = await request<{ url: string; state: string }>("/api/mcp", {
      method: "POST",
      body: JSON.stringify({ action: "authorize" }),
    })
    const target = new URL(url)
    if (
      target.origin !== "https://of.bvlt.run" ||
      target.pathname !== "/oauth/authorize" ||
      target.username ||
      target.password ||
      !state ||
      target.searchParams.get("state") !== state
    )
      throw new Error("Invalid OpenFolio URL")
    return { url: target.href, state }
  },
  updateMcp: (
    input:
      | { action: "finish"; state: string; pin: string }
      | { action: "disconnect"; id: string }
      | { action: "connect"; endpoint: string; token?: string; trustReads: boolean },
  ) => request<McpConnection[]>("/api/mcp", { method: "POST", body: JSON.stringify(input) }),
  createConversation: (input: CreateConversationRequest) =>
    request<CreateConversationResponse>("/api/conversations", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  listConversations: async () =>
    (await request<{ readonly conversations: ReadonlyArray<ConversationListItem> }>("/api/conversations"))
      .conversations,
  getConversation: (id: ConversationID, signal?: AbortSignal, page?: "recent" | "latest" | number) =>
    request<ConversationSnapshot>(
      `/api/conversations/${id}${page === undefined ? "" : typeof page === "number" ? `?history=recent&before=${page}` : `?history=${page}`}`,
      { signal },
    ),
  updateConversation: (id: ConversationID, input: UpdateConversationRequest) =>
    request<ConversationRecord>(`/api/conversations/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteConversation: (id: ConversationID) => request<void>(`/api/conversations/${id}`, { method: "DELETE" }),
  listTopics: async () => (await request<{ readonly topics: ReadonlyArray<TopicRecord> }>("/api/topics")).topics,
  createTopic: (input: CreateTopicRequest) =>
    request<TopicRecord>("/api/topics", { method: "POST", body: JSON.stringify(input) }),
  updateTopic: (id: TopicID, input: UpdateTopicRequest) =>
    request<TopicRecord>(`/api/topics/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteTopic: (id: TopicID) => request<void>(`/api/topics/${id}`, { method: "DELETE" }),
  admitPrompt: (input: AdmitPromptRequest) =>
    request<AdmitPromptResponse>(`/api/conversations/${input.conversationId}/branches/${input.branchId}/prompts`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  cancelRun: (id: RunID) =>
    request<{ readonly accepted: boolean; readonly run: RunRecord }>(`/api/runs/${id}/cancel`, { method: "POST" }),
  resumeRun: (input: ResumeRunRequest) =>
    request<ResumeRunResponse>(`/api/runs/${input.runId}/resume`, { method: "POST", body: JSON.stringify(input) }),
  getChatSettings: () => request<ChatSettings>("/api/chat/settings"),
  updateChatSettings: (input: UpdateChatSettingsRequest) =>
    request<ChatSettings>("/api/chat/settings", { method: "PATCH", body: JSON.stringify(input) }),
  listProviders: () => request<ListProviderCredentialsResponse>("/api/providers"),
  getCatalog: (refresh = false) => request<ProviderCatalogResponse>(`/api/catalog${refresh ? "?refresh=1" : ""}`),
  setProviderKey: (provider: ProviderID, credential: ApiProviderCredential) =>
    request<void>(`/api/auth/${encodeURIComponent(provider)}`, { method: "PUT", body: JSON.stringify(credential) }),
  removeProviderKey: (provider: ProviderID) =>
    request<void>(`/api/auth/${encodeURIComponent(provider)}`, { method: "DELETE" }),
  getResearchStatus: () => request<ResearchStatus>("/api/research"),
  setResearchKey: (exaApiKey: string) =>
    request<void>("/api/research", { method: "PUT", body: JSON.stringify({ exaApiKey }) }),
  removeResearchKey: () => request<void>("/api/research", { method: "DELETE" }),
  getOpenAIAuthMethods: async () =>
    (await request<{ readonly methods: ReadonlyArray<OpenAIAuthMethod> }>("/api/auth/openai/methods")).methods,
  startOpenAIAuthorization: (method: OpenAIOAuthMethodID) =>
    request<OpenAIAuthorization>("/api/auth/openai/oauth", { method: "POST", body: JSON.stringify({ method }) }),
  getOpenAIAuthorizationStatus: (id: string) =>
    request<OpenAIAuthorizationStatus>(`/api/auth/openai/oauth/${encodeURIComponent(id)}`),
  cancelOpenAIAuthorization: (id: string) =>
    request<{ readonly cancelled: boolean }>(`/api/auth/openai/oauth/${encodeURIComponent(id)}`, { method: "DELETE" }),
  getLocalSessionInstructions: (id: ConversationID) =>
    request<{ readonly sessionPrompt: string | null }>(
      `/api/local/conversations/${encodeURIComponent(id)}/instructions`,
    ),
  updateLocalSessionInstructions: (id: ConversationID, sessionPrompt: string | null) =>
    request<{ readonly sessionPrompt: string | null }>(
      `/api/local/conversations/${encodeURIComponent(id)}/instructions`,
      {
        method: "PATCH",
        body: JSON.stringify({ sessionPrompt }),
      },
    ),
})

type McpApi = Pick<ReturnType<typeof createConversationApi>, "listMcp" | "authorizeOpenFolio" | "updateMcp">

export function createMcpSettings(api: McpApi) {
  const listeners = new Set<() => void>()
  type State = {
    busy: boolean
    failed: boolean
    connections?: McpConnection[]
    attempt?: { url: string; state: string }
  }
  let state: State = { busy: false, failed: false }
  const update = (patch: Partial<State>) => {
    state = { ...state, ...patch }
    listeners.forEach((listener) => listener())
  }
  const perform = async (work: () => Promise<Partial<State>>) => {
    if (state.busy) return false
    update({ busy: true, failed: false })
    try {
      update(await work())
      return true
    } catch {
      update({ failed: true })
      return false
    } finally {
      update({ busy: false })
    }
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => state,
    load: () => perform(async () => ({ connections: await api.listMcp() })),
    start: (open: (url: string) => void | Promise<void>) =>
      perform(async () => {
        const attempt = await api.authorizeOpenFolio()
        update({ attempt })
        await open(attempt.url)
        return {}
      }),
    cancel: () => update({ attempt: undefined, failed: false }),
    finish: (pin: string) =>
      perform(async () => {
        const attempt = state.attempt!
        update({ attempt: undefined })
        return { connections: await api.updateMcp({ action: "finish", state: attempt.state, pin: pin.trim() }) }
      }),
    connect: (endpoint: string, token: string, trustReads: boolean) =>
      perform(async () => ({
        connections: await api.updateMcp({
          action: "connect",
          endpoint: endpoint.trim(),
          token: token.trim() || undefined,
          trustReads,
        }),
      })),
    disconnect: (id: string) =>
      perform(async () => ({ connections: await api.updateMcp({ action: "disconnect", id }) })),
  }
}
