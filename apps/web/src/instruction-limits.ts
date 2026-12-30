import { MAX_SYSTEM_PROMPT_BYTES } from "@magi/chat/contracts"

export const promptByteLength = (value: string) => new TextEncoder().encode(value).byteLength

export const isSystemPromptWithinLimit = (value: string) => promptByteLength(value) <= MAX_SYSTEM_PROMPT_BYTES
