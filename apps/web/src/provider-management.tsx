import { useEffect, useState } from "react"
import type { ProviderCatalogResponse, ProviderCredentialStatus, ResearchStatus } from "@magi/chat/contracts"
import { useI18n } from "@magi/i18n/react"
import { createApiClient, type ApiClient } from "./api"
import { ApiProvider, useApi } from "./api-context"
import { ProviderSettingsPanel } from "./app"
import { Button } from "./components/ui/button"
import { TooltipProvider } from "./components/ui/tooltip"
import { normalizeServerOrigin } from "./server-selection"

type Draft = { readonly key: string; readonly metadata: Readonly<Record<string, string>> }

export default function ProviderManagement() {
  const { t } = useI18n()
  const [scope, setScope] = useState<{ readonly api: ApiClient; readonly cloud: boolean; readonly name: string }>()
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    void (async () => {
      const requested = new URLSearchParams(window.location.search).get("api-origin")
      const origin = requested ? normalizeServerOrigin(requested) : window.location.origin
      if (
        origin !== window.location.origin &&
        (!["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) ||
          new URL(origin).hostname !== window.location.hostname)
      )
        throw new Error("Invalid Device Hub origin")
      const configuration = await createApiClient({ origin }).getAuthenticationConfiguration()
      if (configuration.mode === "cloud" && origin !== window.location.origin)
        throw new Error("Invalid management origin")
      if (active)
        setScope({
          api: createApiClient({ origin, providerManagement: configuration.mode === "cloud" }),
          cloud: configuration.mode === "cloud",
          name: configuration.server.name,
        })
    })().catch(() => {
      if (active) setError(t("Could not reach the selected server."))
    })
    return () => {
      active = false
    }
  }, [t])
  return (
    <main className="provider-management-page">
      <header>
        <h1>{t("Providers")}</h1>
        <p>{scope?.name ?? t("Selected server")}</p>
      </header>
      {scope ? (
        <ApiProvider client={scope.api}>
          <TooltipProvider>
            <ManagementPanel cloud={scope.cloud} />
          </TooltipProvider>
        </ApiProvider>
      ) : (
        <p role={error ? "alert" : "status"}>{error || t("Loading...")}</p>
      )}
    </main>
  )
}

function ManagementPanel({ cloud }: { readonly cloud: boolean }) {
  const api = useApi()
  const { t } = useI18n()
  const [data, setData] = useState<{
    catalog: ProviderCatalogResponse
    providers: ReadonlyArray<ProviderCredentialStatus>
    research: ResearchStatus
  }>()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [researchDraft, setResearchDraft] = useState("")
  const [saving, setSaving] = useState<string>()
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const refresh = async () => {
    const [catalog, providers, research] = await Promise.all([
      api.getCatalog(true),
      api.listProviders(),
      api.getResearchStatus(),
    ])
    setData({ catalog, providers: providers.providers, research })
  }
  useEffect(() => {
    let active = true
    setError("")
    void Promise.all([api.getCatalog(true), api.listProviders(), api.getResearchStatus()])
      .then(([catalog, providers, research]) => {
        if (active) setData({ catalog, providers: providers.providers, research })
      })
      .catch(() => {
        if (active) setError(t("Reopen provider management from the app."))
      })
    return () => {
      active = false
    }
  }, [api, revision, t])
  const perform = async (id: string, work: () => Promise<void>) => {
    setSaving(id)
    try {
      await work()
      await refresh()
    } finally {
      setSaving(undefined)
    }
  }
  return (
    <>
      <div className="provider-management-toolbar">
        <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>
          {t("Refresh models")}
        </Button>
      </div>
      {error ? (
        <p className="auth-form-error" role="alert">
          {error}
        </p>
      ) : !data ? (
        <p role="status">{t("Loading...")}</p>
      ) : null}
      {data ? (
        <ProviderSettingsPanel
          catalog={data.catalog}
          providers={data.providers}
          drafts={drafts}
          saving={saving}
          onDraftChange={(id, draft) => setDrafts((current) => ({ ...current, [id]: draft }))}
          onSave={(id) =>
            perform(id, async () => {
              const draft = drafts[id]
              if (!draft?.key.trim()) return
              await api.setProviderKey(id, { type: "api", key: draft.key.trim(), metadata: draft.metadata })
              setDrafts((current) => ({ ...current, [id]: { key: "", metadata: draft.metadata } }))
            })
          }
          onRemove={(id) => perform(id, () => api.removeProviderKey(id))}
          onProvidersChange={(providers) => {
            setData((current) => (current ? { ...current, providers } : current))
            void refresh().catch(() => setError(t("Reopen provider management from the app.")))
          }}
          research={data.research}
          researchDraft={researchDraft}
          researchSaving={saving === "exa"}
          onResearchDraftChange={setResearchDraft}
          onConnectionOpenChange={() => {}}
          onResearchSave={() =>
            perform("exa", async () => {
              await api.setResearchKey(researchDraft.trim())
              setResearchDraft("")
            })
          }
          onResearchRemove={() => perform("exa", () => api.removeResearchKey())}
          cloud={cloud}
          embedded
        />
      ) : null}
    </>
  )
}
