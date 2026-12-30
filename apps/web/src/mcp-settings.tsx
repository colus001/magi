import { useEffect, useState, useSyncExternalStore } from "react"
import { createMcpSettings } from "@magi/client/conversation-api"
import { useI18n } from "@magi/i18n/react"
import { Button } from "@/components/ui/button"
import { useApi } from "./api-context"
import { prepareCloudOAuthWindow } from "./auth"

export function McpSettings() {
  const api = useApi()
  const { t } = useI18n()
  const [settings] = useState(() => createMcpSettings(api))
  const { connections, busy, failed, attempt } = useSyncExternalStore(settings.subscribe, settings.snapshot)
  const [confirm, setConfirm] = useState<string>()
  const [pin, setPin] = useState("")
  useEffect(() => {
    void settings.load()
  }, [settings])
  const authorize = () => {
    const browser = prepareCloudOAuthWindow()
    setPin("")
    void settings.start(browser.open).then((ok) => {
      if (!ok) browser.close()
    })
  }
  return (
    <>
      <header className="settings-panel-header">
        <h2>MCP</h2>
        <p>
          {t(
            "Connect only trusted services. Tool arguments go to the service and results go to the selected model. Changes require approval.",
          )}
        </p>
      </header>
      <div className="mcp-settings" aria-busy={busy}>
        {failed && (
          <div className="auth-form-error" role="alert">
            {t("MCP connection failed. Check the server and authorization, then reconnect.")}{" "}
            <Button variant="ghost" onClick={() => void settings.load()} disabled={busy}>
              {t("Try again")}
            </Button>
          </div>
        )}
        {busy && (
          <p className="field-note" role="status">
            {t("Loading...")}
          </p>
        )}
        {connections?.map((connection) => (
          <section key={connection.id}>
            <div className="mcp-row">
              <strong>
                {connection.id.startsWith("openfolio_") ? "OpenFolio" : new URL(connection.endpoint).hostname}
              </strong>
              {confirm !== connection.id && (
                <Button variant="outline" disabled={busy} onClick={() => setConfirm(connection.id)}>
                  {t("Disconnect")}
                </Button>
              )}
            </div>
            <p className="field-note">{connection.endpoint}</p>
            {confirm === connection.id && (
              <div className="mcp-row">
                {t("Disconnect this service?")}
                <Button variant="ghost" disabled={busy} onClick={() => setConfirm(undefined)}>
                  {t("Cancel")}
                </Button>
                <Button variant="destructive" disabled={busy} onClick={() => void settings.disconnect(connection.id)}>
                  {t("Disconnect")}
                </Button>
              </div>
            )}
            <details>
              <summary>
                {t("Tools")} · {connection.tools.length}
              </summary>
              {connection.tools.map((tool) => (
                <div key={tool.name} className="mcp-row">
                  <code>{tool.name}</code>
                  <span className="field-note">{t(tool.automatic ? "Automatic" : "Ask every time")}</span>
                </div>
              ))}
            </details>
          </section>
        ))}
        {connections && connections.length < 5 && !connections.some((c) => c.id.startsWith("openfolio_")) && (
          <section>
            <div className="mcp-row">
              <strong>OpenFolio</strong>
              {!attempt && (
                <Button disabled={busy} onClick={authorize}>
                  {t("Connect")}
                </Button>
              )}
            </div>
            <p className="field-note">{t("Choose a project and permissions in OpenFolio. Reads run automatically.")}</p>
            {attempt && (
              <form
                className="provider-connect-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void settings.finish(pin)
                }}
              >
                <p>
                  {t("Enter the 8-digit code shown after authorization.")}{" "}
                  <a className="underline" href={attempt.url} target="_blank" rel="noreferrer">
                    {t("Open browser")}
                  </a>
                </p>
                <label>
                  {t("Confirmation code")}
                  <input
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    pattern="[0-9]{8}"
                    maxLength={8}
                  />
                </label>
                <div className="provider-connect-actions">
                  <Button type="button" variant="ghost" disabled={busy} onClick={settings.cancel}>
                    {t("Cancel")}
                  </Button>
                  <Button disabled={busy || !/^\d{8}$/.test(pin)}>{t("Continue")}</Button>
                </div>
              </form>
            )}
          </section>
        )}
        {connections && connections.length < 5 && (
          <section>
            <strong>{t("Remote MCP server")}</strong>
            <form
              className="provider-connect-form"
              onSubmit={(event) => {
                event.preventDefault()
                const form = event.currentTarget
                const fields = new FormData(form)
                void settings
                  .connect(String(fields.get("endpoint")), String(fields.get("token")), fields.has("trust"))
                  .then((ok) => {
                    if (ok) form.reset()
                  })
              }}
            >
              <label>
                {t("HTTPS endpoint")}
                <input
                  name="endpoint"
                  type="url"
                  autoComplete="off"
                  required
                  placeholder="https://example.com/mcp"
                  maxLength={512}
                />
              </label>
              <label>
                {t("Bearer token (optional)")}
                <input name="token" type="password" autoComplete="new-password" maxLength={8192} />
              </label>
              <div>
                <label className="mcp-trust">
                  <input name="trust" type="checkbox" />
                  {t("Trust this server to identify read-only tools for automatic use")}
                </label>
              </div>
              <div className="provider-connect-actions">
                <Button type="submit" disabled={busy}>
                  {t("Add server")}
                </Button>
              </div>
            </form>
          </section>
        )}
      </div>
    </>
  )
}
