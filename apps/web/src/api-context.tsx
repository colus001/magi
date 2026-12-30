import { createContext, useContext, type ReactNode } from "react"
import { api, type ApiClient } from "./api"

const ApiContext = createContext<ApiClient>(api)

export function ApiProvider({ client, children }: { readonly client: ApiClient; readonly children: ReactNode }) {
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>
}

export const useApi = () => useContext(ApiContext)
