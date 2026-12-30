import { magiApprovalProtocol } from "@magi/chat/contracts"
import type { ApiClient } from "./api"

export const requireMagiServer = async (api: Pick<ApiClient, "getAuthenticationConfiguration">) => {
  const configuration = await api.getAuthenticationConfiguration(AbortSignal.timeout(10_000))
  if (configuration.magi?.protocol === magiApprovalProtocol && configuration.magi.revisionFormat === "markdown-v1")
    return
  throw new Error(
    configuration.mode === "local"
      ? "The running local API does not support this app's MAGI format. Restart the local API with the current build, then try again."
      : "The selected Cloud server does not support this app's MAGI format. Update that server to the current build, then try again.",
  )
}
