import { useEffect, useState, type ReactNode } from "react"
import { ActionSheetIOS, Pressable, Text } from "react-native"
import { getItemAsync, setItemAsync } from "expo-secure-store"
import { useLocales } from "expo-localization"
import { isLanguagePreference, languageNames, languageStorageKey, locales, type LanguagePreference } from "@magi/i18n"
import { LanguageProvider, useI18n } from "@magi/i18n/react"
import { Icon, useMobileTheme } from "./ui"

export function MobileLanguageProvider({ children }: { readonly children: ReactNode }) {
  const systemLocales = useLocales()
  const [preference, setPreference] = useState<LanguagePreference>("system")
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let active = true
    void getItemAsync(languageStorageKey)
      .then((value) => {
        if (active && isLanguagePreference(value)) setPreference(value)
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setReady(true)
      })
    return () => {
      active = false
    }
  }, [])
  if (!ready) return null
  return (
    <LanguageProvider
      preference={preference}
      languages={systemLocales.map((locale) => locale.languageTag)}
      onChange={(value) => {
        setPreference(value)
        void setItemAsync(languageStorageKey, value).catch(() => undefined)
      }}
    >
      {children}
    </LanguageProvider>
  )
}

export function LanguageButton() {
  const { t, preference, setPreference } = useI18n()
  const theme = useMobileTheme()
  const choices = ["system", ...locales] as const
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("Language")}
      onPress={() =>
        ActionSheetIOS.showActionSheetWithOptions(
          {
            title: t("Language"),
            options: [
              ...choices.map((choice) => (choice === "system" ? t("Follow system") : languageNames[choice])),
              t("Cancel"),
            ],
            cancelButtonIndex: choices.length,
          },
          (index) => {
            const choice = choices[index]
            if (choice) setPreference(choice)
          },
        )
      }
      style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8 }}
    >
      <Icon name="globe" color={theme.secondary} size={18} />
      <Text style={{ color: theme.secondary, fontSize: 14 }}>
        {preference === "system" ? t("Language") : languageNames[preference]}
      </Text>
    </Pressable>
  )
}
