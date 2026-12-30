import { useEffect, useState } from "react"
import type { PreferenceMemory, UpdateChatSettingsRequest } from "@magi/chat/contracts"
import { useI18n } from "@magi/i18n/react"
import { Button } from "@/components/ui/button"
import { useApi } from "./api-context"

export function MemorySettings() {
  const { t } = useI18n()
  const api = useApi()
  const [memory, setMemory] = useState<PreferenceMemory>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [confirm, setConfirm] = useState<string>()

  useEffect(() => {
    let active = true
    setFailed(false)
    void api.getChatSettings().then(
      (settings) => {
        if (active) setMemory(settings.memory)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [api, reload])

  const save = async (input: UpdateChatSettingsRequest) => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      setMemory((await api.updateChatSettings(input)).memory)
      setConfirm(undefined)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  if (!memory)
    return failed ? (
      <div role="alert">
        {t("Could not load memory")}{" "}
        <Button variant="outline" onClick={() => setReload(reload + 1)}>
          {t("Try again")}
        </Button>
      </div>
    ) : null
  return (
    <section className="memory-settings" aria-label={t("Automatic memory")} aria-busy={busy}>
      <label>
        <input
          type="checkbox"
          role="switch"
          checked={memory.enabled}
          disabled={busy}
          onChange={(event) => void save({ memoryEnabled: event.target.checked })}
        />
        {t("Automatic memory")}
      </label>
      <p className="field-note">
        {t(
          "Remember preferences on this server and share them with the selected model in future chats. Turning this off pauses saving and use.",
        )}
      </p>
      {failed && <p role="alert">{t("Could not save the change")}</p>}
      {!memory.entries.length && <p className="field-note">{t("No saved preferences yet.")}</p>}
      {memory.entries.map(({ id, text }) => (
        <div key={id} className="memory-entry" role="group" aria-label={text}>
          <span dir="auto">{text}</span>
          {confirm === id ? (
            <>
              <p className="field-note">
                {t("Forget this preference?")} {t("Past messages will remain.")}
              </p>
              <Button disabled={busy} variant="outline" onClick={() => setConfirm(undefined)}>
                {t("Cancel")}
              </Button>
              <Button disabled={busy} variant="destructive" onClick={() => void save({ forgetMemory: id })}>
                {t("Forget")}
              </Button>
            </>
          ) : (
            <Button disabled={busy} variant="ghost" onClick={() => setConfirm(id)}>
              {t("Forget")}
            </Button>
          )}
        </div>
      ))}
    </section>
  )
}
