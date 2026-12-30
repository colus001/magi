import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import { AppState } from "react-native"
import { fetch } from "expo/fetch"
import { getRandomBytes } from "expo-crypto"
import { getItemAsync, setItemAsync, deleteItemAsync } from "expo-secure-store"
import { createConnectionState, selectionKey } from "./connection-state"
import { connectServer, type ServerConnection } from "./server-connection"
import { createNativeCloudSession } from "./native-auth"
import { createChatWorkspace, type ChatWorkspace } from "./chat-workspace"
import { createMobileApi } from "./mobile-api"

const ConnectionContext = createContext<ReturnType<typeof createConnectionState> | undefined>(undefined)
const WorkspaceContext = createContext<ChatWorkspace | undefined>(undefined)

export function ConnectionProvider({ children }: { readonly children: ReactNode }) {
  const [controller] = useState(() =>
    createConnectionState({
      getSelection: () => getItemAsync(selectionKey),
      saveSelection: (origin) => setItemAsync(selectionKey, origin),
      removeSelection: () => deleteItemAsync(selectionKey),
      connect: (origin, intent) => connectServer(origin, { fetch, cloudSession: createNativeCloudSession }, intent),
    }),
  )
  useEffect(() => {
    void controller.restore()
    return () => controller.dispose()
  }, [controller])
  return <ConnectionContext value={controller}>{children}</ConnectionContext>
}

export function useConnection() {
  const controller = useContext(ConnectionContext)
  if (!controller) throw new Error("ConnectionProvider is required")
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  return { controller, state }
}

export function ConnectedWorkspace({
  connection,
  children,
}: {
  readonly connection?: ServerConnection
  readonly children: ReactNode
}) {
  // Change server-bound state without remounting the navigator or an OAuth callback route.
  const createScope = () => ({
    connection,
    workspace: connection
      ? createChatWorkspace(createMobileApi(connection, fetch), () => getRandomBytes(10))
      : undefined,
  })
  const [scope, setScope] = useState(createScope)
  if (scope.connection !== connection) setScope(createScope())
  const workspace = scope.workspace
  useEffect(() => {
    if (!workspace) return
    void workspace.load()
    const lifecycle = AppState.addEventListener("change", (status) => {
      if (status === "active") void workspace.load()
      else workspace.suspend()
    })
    return () => {
      lifecycle.remove()
      workspace.dispose()
    }
  }, [workspace])
  return <WorkspaceContext value={workspace}>{children}</WorkspaceContext>
}

export function useChatWorkspace() {
  const workspace = useContext(WorkspaceContext)
  if (!workspace) throw new Error("ConnectedWorkspace is required")
  return workspace
}
