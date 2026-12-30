import { createInstance, type i18n } from "i18next"
import { messages, type MessageKey } from "./messages"

export { messages, type MessageKey } from "./messages"
export const locales = ["en", "ko", "ja", "zh-Hans"] as const
export type Locale = (typeof locales)[number]
export type LanguagePreference = Locale | "system"
export const languageNames: Record<LanguagePreference, string> = {
  system: "Follow system",
  en: "English",
  ko: "한국어",
  ja: "日本語",
  "zh-Hans": "简体中文",
}
export const languageStorageKey = "magi.language"
export const isLanguagePreference = (value: unknown): value is LanguagePreference =>
  value === "system" || locales.some((locale) => locale === value)

export function resolveLocale(preference: LanguagePreference, languages: readonly string[]): Locale {
  if (preference !== "system") return preference
  for (const language of languages) {
    const tag = language.toLowerCase().replaceAll("_", "-")
    if (/^zh(?:-hant|-(?:tw|hk|mo))(?:-|$)/.test(tag)) continue
    if (/^zh(?:-|$)/.test(tag)) return "zh-Hans"
    const base = tag.split("-")[0]
    if (base === "en" || base === "ko" || base === "ja") return base
  }
  return "en"
}

const dictionary = (index?: 0 | 1 | 2) =>
  Object.fromEntries(
    Object.entries(messages).map(([key, translations]) => [key, index === undefined ? key : translations[index]]),
  )
export function createI18n(locale: Locale): i18n {
  const instance = createInstance()
  void instance.init({
    lng: locale,
    fallbackLng: "en",
    supportedLngs: [...locales],
    load: "currentOnly",
    initAsync: false,
    keySeparator: false,
    nsSeparator: false,
    interpolation: { escapeValue: false },
    resources: {
      en: {
        translation: {
          ...dictionary(),
          "{{count}} conversations_one": "{{count}} conversation",
          "{{count}} models_one": "{{count}} model",
          "{{count}} sources_one": "{{count}} source",
          "{{count}} searches_one": "{{count}} search",
          "{{count}} sources read_one": "{{count}} source read",
          "{{count}} reads_one": "{{count}} read",
          "{{count}} results_one": "{{count}} result",
          "{{count}} steps_one": "{{count}} step",
        },
      },
      ko: { translation: dictionary(0) },
      ja: { translation: dictionary(1) },
      "zh-Hans": { translation: dictionary(2) },
    },
  })
  return instance
}
type Variables<Text extends string> = Text extends `${string}{{${infer Variable}}}${infer Rest}`
  ? Variable | Variables<Rest>
  : never
type TranslationArgs<Key extends MessageKey> = [Variables<Key>] extends [never]
  ? [values?: Record<string, string | number>]
  : [values: Record<Variables<Key>, string | number>]
export type Translate = <Key extends MessageKey>(key: Key, ...args: TranslationArgs<Key>) => string
export const translator =
  (instance: i18n): Translate =>
  (key, ...args) =>
    instance.t(String(key), args[0] ?? {})
