import { attachmentExpired, createEntityId, type AttachmentRecord } from "@magi/chat/contracts"
import type { AttachmentUploadOptions } from "./api"

export interface PendingAttachment {
  readonly key: string
  readonly file: File
  readonly status: "queued" | "uploading" | "processing" | "ready" | "failed"
  readonly loaded?: number
  readonly total?: number
  readonly record?: AttachmentRecord
  readonly error?: string
  readonly restored?: boolean
}
type Job = {
  draftKey: string
  value: PendingAttachment
  controller?: AbortController
  restore?: (signal: AbortSignal) => Promise<{ file: File; record: AttachmentRecord }>
}

export const createAttachmentUploads = (options: {
  readonly upload: (file: File, options: AttachmentUploadOptions) => Promise<AttachmentRecord>
  readonly remove: (record: AttachmentRecord) => Promise<unknown>
  readonly changed: (drafts: Record<string, ReadonlyArray<PendingAttachment>>) => void
}) => {
  const jobs = new Map<string, Job>()
  const listeners = new Set<() => void>()
  let active = 0
  let closed = false
  const notify = () => {
    if (closed) return
    const drafts: Record<string, PendingAttachment[]> = {}
    for (const { draftKey, value } of jobs.values()) (drafts[draftKey] ??= []).push(value)
    options.changed(drafts)
    for (const listener of listeners) listener()
  }
  const pump = () => {
    if (closed) return
    for (const [key, job] of jobs) {
      if (active >= 2) break
      if (job.value.status !== "queued") continue
      const controller = new AbortController()
      job.controller = controller
      job.value = { ...job.value, status: "uploading", error: undefined, loaded: undefined, total: undefined }
      active++
      const update = (patch: Partial<PendingAttachment>) => {
        if (closed || jobs.get(key) !== job || controller.signal.aborted) return
        job.value = { ...job.value, ...patch }
        notify()
      }
      const work = job.restore
        ? job.restore(controller.signal).then(({ file, record }) => {
            update({ file })
            return record
          })
        : options.upload(job.value.file, {
            signal: controller.signal,
            onProgress: (loaded, total) => update({ loaded, total }),
            onProcessing: () => update({ status: "processing" }),
          })
      void work
        .then(
          (record) => {
            if (closed) return
            if (jobs.get(key) !== job) {
              if (!job.restore) void options.remove(record).catch(() => {})
              return
            }
            update({ status: "ready", record })
          },
          (error: unknown) =>
            update({ status: "failed", error: error instanceof Error ? error.message : "Upload failed" }),
        )
        .finally(() => {
          active--
          notify()
          pump()
        })
    }
    notify()
  }
  const remove = (key: string, erase = true) => {
    const job = jobs.get(key)
    if (!job) return
    jobs.delete(key)
    job.controller?.abort()
    if (erase && job.value.record && !job.restore) void options.remove(job.value.record).catch(() => {})
    notify()
    pump()
  }
  return {
    add: (draftKey: string, files: ReadonlyArray<File>) => {
      const keys = files.map((file) => {
        const key = createEntityId()
        jobs.set(key, { draftKey, value: { key, file, status: "queued" } })
        return key
      })
      pump()
      return keys
    },
    remove,
    restore: (draftKey: string, file: File, load: NonNullable<Job["restore"]>) => {
      const key = createEntityId()
      jobs.set(key, { draftKey, value: { key, file, status: "queued", restored: true }, restore: load })
      pump()
      return key
    },
    retry: (key: string) => {
      const job = jobs.get(key)
      if (!job || !["failed", "ready"].includes(job.value.status)) return
      job.value = { ...job.value, status: "queued", error: undefined, record: undefined }
      pump()
    },
    move: (from: string, to: string) => {
      for (const job of jobs.values()) if (job.draftKey === from) job.draftKey = to
      notify()
    },
    consume: (keys: ReadonlyArray<string>, used: ReadonlySet<string>) => {
      for (const key of keys) {
        const record = jobs.get(key)?.value.record
        remove(key, Boolean(record && !used.has(record.id)))
      }
    },
    clear: (draftKey: string) => {
      for (const [key, job] of jobs) if (job.draftKey === draftKey) remove(key)
    },
    wait: (keys: ReadonlyArray<string>, signal: AbortSignal) =>
      new Promise<ReadonlyArray<AttachmentRecord>>((resolve, reject) => {
        const check = () => {
          const values = keys.map((key) => jobs.get(key)?.value)
          const failed = values.find((value) => value?.status === "failed")
          if (closed || signal.aborted || values.some((value) => !value) || failed) {
            listeners.delete(check)
            signal.removeEventListener("abort", check)
            reject(
              failed
                ? new Error(`Attachment upload failed: ${failed.error ?? "Retry or remove the file."}`)
                : new DOMException("Pending send cancelled", "AbortError"),
            )
            return
          }
          if (values.every((value) => value?.status === "ready" && value.record)) {
            listeners.delete(check)
            signal.removeEventListener("abort", check)
            resolve(values.map((value) => value!.record!))
          }
        }
        for (const key of keys) {
          const job = jobs.get(key)
          if (job?.value.record && attachmentExpired(job.value.record))
            job.value = job.restore
              ? {
                  ...job.value,
                  status: "failed",
                  error: "This attachment has expired. Remove it and attach the file again.",
                }
              : { ...job.value, status: "queued", record: undefined }
        }
        listeners.add(check)
        signal.addEventListener("abort", check, { once: true })
        pump()
        check()
      }),
    dispose: () => {
      closed = true
      for (const job of jobs.values()) job.controller?.abort()
      for (const listener of listeners) listener()
      listeners.clear()
    },
  }
}
