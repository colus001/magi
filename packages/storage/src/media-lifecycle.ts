import { randomUUID } from "node:crypto"
import { isTemporaryMedia, type AttachmentPolicy } from "@magi/chat/contracts"

// One cloud process owns execution. Old process pins cannot retain files after a restart.
export const mediaProcessId = randomUUID()
export const mediaExpiry = (policy: AttachmentPolicy, mediaType: string, at: string): string | undefined =>
  isTemporaryMedia(mediaType) ? new Date(Date.parse(at) + policy.mediaRetentionSeconds * 1000).toISOString() : undefined

export interface MediaCleanupResult {
  readonly expired: number
  readonly removed: number
  readonly failed: number
}

export class MediaFileLocks {
  readonly #pending = new Map<string, Promise<void>>()
  async use<T>(hash: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#pending.get(hash)
    let release!: () => void
    const next = new Promise<void>((resolve) => {
      release = resolve
    })
    this.#pending.set(hash, next)
    try {
      if (previous) await previous
      return await work()
    } finally {
      release()
      if (this.#pending.get(hash) === next) this.#pending.delete(hash)
    }
  }
  busy(hash: string): boolean {
    return this.#pending.has(hash)
  }
}
