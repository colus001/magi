import { CloudSignInError } from "./cloud-auth"
import type { ServerConnection } from "./server-connection"

export const selectionKey = "magi.selected-cloud"
export interface ConnectionState {
  readonly phase: "restoring" | "onboarding" | "connected" | "recovery"
  readonly connection?: ServerConnection
  readonly savedOrigin?: string
  readonly busy: boolean
  readonly error?: unknown
}

export const createConnectionState = (platform: {
  readonly getSelection: () => Promise<string | null>
  readonly saveSelection: (origin: string) => Promise<void>
  readonly removeSelection: () => Promise<void>
  readonly connect: (origin: string, intent: "connect" | "restore") => Promise<ServerConnection | undefined>
}) => {
  let state: ConnectionState = { phase: "restoring", busy: true }
  let version = 0
  const listeners = new Set<() => void>()
  const update = (changes: Partial<ConnectionState>) => {
    state = { ...state, ...changes }
    listeners.forEach((listener) => listener())
  }
  const restore = async () => {
    if (state.connection) return
    const current = ++version
    update({ phase: "restoring", busy: true, error: undefined })
    try {
      const origin = state.savedOrigin ?? (await platform.getSelection())
      if (current !== version) return
      if (!origin) {
        update({ phase: "onboarding", busy: false })
        return
      }
      update({ savedOrigin: origin })
      const connection = await platform.connect(origin, "restore")
      if (current !== version) return
      if (!connection) throw new CloudSignInError("reconnect_required")
      update({ phase: "connected", connection, busy: false })
    } catch (error) {
      if (current === version) update({ phase: "recovery", busy: false, error })
    }
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    restore,
    connect: async (origin: string) => {
      if (state.busy || state.connection) return
      const current = ++version
      const previousError = state.error
      update({ busy: true, error: state.phase === "recovery" ? previousError : undefined })
      try {
        const connection = await platform.connect(origin, "connect")
        if (current !== version) return
        if (!connection) {
          update({ error: previousError })
          return
        }
        await platform.saveSelection(connection.origin)
        if (current === version)
          update({ phase: "connected", connection, savedOrigin: connection.origin, error: undefined })
      } catch (error) {
        if (current === version) update({ error })
      } finally {
        if (current === version) update({ busy: false })
      }
    },
    disconnect: async () => {
      const connection = state.connection
      if (state.busy || !connection) return
      const current = ++version
      update({ busy: true })
      try {
        if (connection.mode === "cloud") await connection.session.signOut()
        if (current !== version) return
        await platform.removeSelection()
        if (current === version)
          update({ phase: "onboarding", connection: undefined, savedOrigin: undefined, error: undefined })
      } finally {
        if (current === version) update({ busy: false })
      }
    },
    changeServer: async () => {
      if (state.busy) return
      const current = ++version
      update({ busy: true })
      try {
        await platform.removeSelection()
        if (current === version)
          update({ phase: "onboarding", connection: undefined, savedOrigin: undefined, error: undefined })
      } finally {
        if (current === version) update({ busy: false })
      }
    },
    dispose: () => {
      version++
    },
  }
}
