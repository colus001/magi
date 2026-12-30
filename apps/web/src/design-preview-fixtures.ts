import {
  createEntityId,
  defaultAttachmentPolicy,
  type BranchID,
  type ConversationID,
  type ConversationSnapshot,
  type MessageID,
  type PartID,
  type ProviderCatalogResponse,
} from "@magi/chat/contracts"
import { api, ApiError, type ApiClient } from "./api"

export const previewConversationId = "01ARZ3NDEKTSV4RRFFQ69G5FAV" as ConversationID
export const previewResearchId = "01ARZ3NDEKTSV4RRFFQ69G5FAW" as ConversationID
const createdAt = "2026-10-28T09:00:00.000Z"

function conversation(id: ConversationID, title: string, research = false): ConversationSnapshot {
  const branchId = createEntityId<BranchID>()
  const messages = [
    { role: "user", text: "유행을 타지 않고 오래 쓰게 되는 물건에는 어떤 공통점이 있을까?" },
    {
      role: "assistant",
      provider: "anthropic",
      model: "claude-sonnet-4-20250514",
      text: "오래 곁에 두는 물건을 떠올려 보면, 처음의 강한 인상보다 **매일의 작은 만족이 쌓인다**는 공통점이 있어요.\n\n### 쓰임이 형태를 설명합니다\n설명 없이도 손이 가는 손잡이, 읽는 데 방해가 없는 조명. 좋은 디자인은 쓰는 사람의 행동을 편하게 만듭니다.\n\n### 사용한 시간이 흔적이 됩니다\n가죽의 윤기나 나무의 결처럼, 오래 쓸수록 그 물건만의 표정이 생깁니다.",
    },
    {
      role: "user",
      text: research
        ? "디지털 도구에도 적용할 수 있을까? 참고할 자료도 찾아 줘."
        : "디지털 도구에도 같은 원칙을 적용할 수 있을까?",
    },
    {
      role: "assistant",
      provider: "openai",
      model: "gpt-5",
      text:
        "물론이죠. 물건의 ‘손에 익는 감각’은 디지털 도구에서 **예측 가능한 동작과 내 데이터에 대한 주도권**으로 이어집니다.\n\n> 좋은 도구는 사용자를 붙잡는 대신, 사용자의 생각이 앞으로 나아가게 합니다.\n\n익숙한 버튼의 위치, 편하게 읽히는 글자, 필요할 때만 드러나는 정보가 중요해요." +
        (research
          ? "\n\n### 참고할 자료\n- [Dieter Rams: Ten principles for good design](https://www.vitsoe.com/us/about/good-design) — 쓰임과 절제에 대한 원칙\n- [Principles of Calm Technology](https://calmtech.com/) — 주의를 존중하는 기술\n- [Local-first software](https://www.inkandswitch.com/local-first/) — 사용자가 데이터를 소유하는 도구"
          : ""),
    },
  ] as const
  return {
    conversation: { id, title, syncMode: "local", createdAt, updatedAt: createdAt },
    branches: [{ id: branchId, conversationId: id, createdAt }],
    messages: messages.map((item, sequence) => {
      const messageId = createEntityId<MessageID>()
      return {
        message: {
          id: messageId,
          branchId,
          sequence,
          role: item.role,
          status: "complete",
          ...("provider" in item ? { provider: item.provider, model: item.model } : {}),
          createdAt,
          completedAt: createdAt,
        },
        parts: [
          {
            id: createEntityId<PartID>(),
            messageId,
            sequence: 0,
            content: { type: "text", text: item.text },
            createdAt,
          },
        ],
      }
    }),
    runs: [],
  }
}

const snapshots = [
  conversation(previewConversationId, "오래 쓰는 물건의 공통점"),
  conversation(previewResearchId, "좋은 디지털 도구를 위한 원칙", true),
  conversation("01ARZ3NDEKTSV4RRFFQ69G5FAX" as ConversationID, "작은 작업실을 위한 조명"),
]
const catalog: ProviderCatalogResponse = {
  source: "built-in",
  fetchedAt: createdAt,
  stale: false,
  providers: [
    { id: "anthropic", name: "Anthropic", models: [{ id: "claude-sonnet-4-20250514", name: "Claude Sonnet 4" }] },
    { id: "openai", name: "OpenAI", models: [{ id: "gpt-5", name: "GPT-5" }] },
    { id: "google", name: "Google", models: [{ id: "gemini-2.5-flash", name: "Gemini 2.5 Flash" }] },
  ].map((provider) => ({
    ...provider,
    environmentVariables: [],
    capabilities: { catalog: true, credentials: true, execution: true, protocols: ["responses"] },
    models: provider.models.map((model) => ({
      ...model,
      inputModalities: ["text"],
      outputModalities: ["text"],
      reasoning: true,
      toolCalling: true,
      attachment: false,
    })),
  })),
}

export function createDesignPreviewClient(): ApiClient {
  const unavailable = async () => {
    throw new ApiError(400, "design_preview", "디자인 미리보기에서는 저장·전송·연결을 실행하지 않습니다.")
  }
  const reads: Partial<ApiClient> = {
    origin: window.location.origin,
    subscribeConnectionRecovery: (listener) => {
      listener(false)
      return () => {}
    },
    retryConnection: () => {},
    listConversations: async () => snapshots.map(({ conversation }) => conversation),
    listTopics: async () => [],
    getConversation: async (id) => {
      const snapshot = snapshots.find(({ conversation }) => conversation.id === id)
      if (!snapshot) throw new Error("예시 대화를 찾을 수 없습니다.")
      return snapshot
    },
    getCatalog: async () => catalog,
    listProviders: async () => ({ providers: catalog.providers.map(({ id }) => ({ provider: id, configured: true })) }),
    getAttachmentPolicy: async () => defaultAttachmentPolicy,
    getChatSettings: async () => ({ updatedAt: createdAt }),
    getLocalSessionInstructions: async () => ({ sessionPrompt: null }),
    getResearchStatus: async () => ({ search: { provider: "exa", configured: true } }),
    getOpenAIAuthMethods: async () => [],
    streamConversation: async (id, _cursor, signal, onOpen, onEvent) => {
      if (signal.aborted) return
      const snapshot = snapshots.find(({ conversation }) => conversation.id === id)
      if (!snapshot) throw new Error("예시 대화를 찾을 수 없습니다.")
      onOpen()
      onEvent({ event: "snapshot", data: JSON.stringify({ cursor: 0, conversation: snapshot, progress: [] }) })
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
    },
  }
  // Missing operations fail locally. No preview action can reach the real API client.
  return new Proxy(api, { get: (_target, key) => Reflect.get(reads, key) ?? unavailable })
}
