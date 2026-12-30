import { useState } from "react"
import { App } from "./app"
import { ApiProvider } from "./api-context"
import { createDesignPreviewClient } from "./design-preview-fixtures"

export default function DesignPreviewApp() {
  const [client] = useState(createDesignPreviewClient)
  const server = { id: "design-preview", mode: "local" as const, name: "Local Magi", origin: window.location.origin }
  return (
    <ApiProvider client={client}>
      <App
        server={server}
        servers={[server]}
        homeOrigin={server.origin}
        onRemoveServer={() => undefined}
        onSelectServer={async () => {
          throw new Error("디자인 미리보기에서는 서버를 변경하지 않습니다.")
        }}
      />
    </ApiProvider>
  )
}
