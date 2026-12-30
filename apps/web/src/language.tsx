import { useEffect, useState, type ReactNode } from "react"
import { isLanguagePreference, languageNames, languageStorageKey, locales, type LanguagePreference } from "@magi/i18n"
import { LanguageProvider, useI18n } from "@magi/i18n/react"

const savedLanguage = (): LanguagePreference => {
  try {
    const value = localStorage.getItem(languageStorageKey)
    return isLanguagePreference(value) ? value : "system"
  } catch {
    return "system"
  }
}

export function WebLanguageProvider({ children }: { readonly children: ReactNode }) {
  const [preference, setPreference] = useState(() => {
    const query = new URLSearchParams(window.location.search)
    const hint = locales.find((locale) => locale === query.get("ui_locales"))
    return (query.get("magi-oauth") === "1" ||
      query.get("magi-connect") === "1" ||
      window.location.pathname === "/connect/providers") &&
      hint
      ? hint
      : savedLanguage()
  })
  const [languages, setLanguages] = useState(() => navigator.languages)
  useEffect(() => {
    const systemChanged = () => setLanguages([...navigator.languages])
    const storageChanged = (event: StorageEvent) => {
      if (event.key === languageStorageKey || event.key === null) setPreference(savedLanguage())
    }
    window.addEventListener("languagechange", systemChanged)
    window.addEventListener("storage", storageChanged)
    return () => {
      window.removeEventListener("languagechange", systemChanged)
      window.removeEventListener("storage", storageChanged)
    }
  }, [])
  return (
    <LanguageProvider
      preference={preference}
      languages={languages}
      onChange={(value) => {
        try {
          localStorage.setItem(languageStorageKey, value)
        } catch {}
        setPreference(value)
      }}
    >
      <DocumentLanguage />
      {children}
    </LanguageProvider>
  )
}

function DocumentLanguage() {
  const { locale } = useI18n()
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  return null
}

export function LanguageSettings() {
  const { t, preference, setPreference } = useI18n()
  return (
    <div className="conversation-form instructions-form">
      <label htmlFor="magi-language">{t("Language")}</label>
      <select
        id="magi-language"
        value={preference}
        onChange={(event) => {
          if (isLanguagePreference(event.target.value)) setPreference(event.target.value)
        }}
      >
        {(["system", ...locales] as const).map((value) => (
          <option key={value} value={value}>
            {value === "system" ? t("Follow system") : languageNames[value]}
          </option>
        ))}
      </select>
      <p className="field-note">
        {t("Language applies to this device. Conversation content stays in its original language.")}
      </p>
    </div>
  )
}
