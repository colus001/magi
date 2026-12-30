import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import { I18nextProvider, useTranslation } from "react-i18next"
import { createI18n, locales, messages, resolveLocale, translator, type LanguagePreference } from "./index"

const english = createI18n("en")
const LanguageContext = createContext<
  | {
      readonly instance: typeof english
      readonly preference: LanguagePreference
      readonly setPreference: (value: LanguagePreference) => void
    }
  | undefined
>(undefined)

export function LanguageProvider({
  preference,
  languages,
  onChange,
  children,
}: {
  readonly preference: LanguagePreference
  readonly languages: readonly string[]
  readonly onChange: (value: LanguagePreference) => void
  readonly children: ReactNode
}) {
  const locale = resolveLocale(preference, languages)
  const [instance] = useState(() => createI18n(locale))
  useEffect(() => {
    void instance.changeLanguage(locale)
  }, [instance, locale])
  return (
    <LanguageContext value={{ instance, preference, setPreference: onChange }}>
      <I18nextProvider i18n={instance}>{children}</I18nextProvider>
    </LanguageContext>
  )
}

export function useI18n() {
  const context = useContext(LanguageContext)
  const { i18n } = useTranslation(undefined, { i18n: context?.instance ?? english })
  const locale = locales.find((locale) => locale === i18n.resolvedLanguage) ?? "en"
  // Translation functions are effect dependencies in consumers; keep their identity stable within a locale.
  const t = useMemo(() => translator(i18n), [i18n, locale])
  return {
    preference: context?.preference ?? "system",
    setPreference:
      context?.setPreference ??
      (() => {
        throw new Error("LanguageProvider is required to change language")
      }),
    locale,
    t,
    // Existing pure client helpers return English application status messages.
    // Do not use this boundary for user text, model output, or upstream error details.
    statusText: (message: string) => (Object.hasOwn(messages, message) ? i18n.t(message, {}) : message),
  }
}
