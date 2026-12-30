import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync, getRandomBytes } from "expo-crypto"
import { fetch } from "expo/fetch"
import { deleteItemAsync, getItemAsync, setItemAsync, WHEN_UNLOCKED_THIS_DEVICE_ONLY } from "expo-secure-store"
import { openAuthSessionAsync } from "expo-web-browser"
import { getLocales } from "expo-localization"
import { isLanguagePreference, languageStorageKey, resolveLocale } from "@magi/i18n"
import { createCloudSession, normalizeCloudOrigin } from "./cloud-auth"

const storageOptions = { keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY }
// A single owner per origin serializes rotating refreshes across screen remounts.
const sessions = new Map<string, ReturnType<typeof createCloudSession>>()

export const createNativeCloudSession = (origin: string) => {
  const normalized = normalizeCloudOrigin(origin)
  const existing = sessions.get(normalized)
  if (existing) return existing
  const created = createCloudSession(normalized, {
    storage: {
      get: (key) => getItemAsync(key),
      set: (key, value) => setItemAsync(key, value, storageOptions),
      remove: (key) => deleteItemAsync(key),
    },
    randomToken: () => Array.from(getRandomBytes(32), (value) => value.toString(16).padStart(2, "0")).join(""),
    sha256: async (value) =>
      (await digestStringAsync(CryptoDigestAlgorithm.SHA256, value, { encoding: CryptoEncoding.BASE64 }))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, ""),
    openBrowser: async (url, callback) => {
      const saved = await getItemAsync(languageStorageKey).catch(() => undefined)
      const locale = resolveLocale(
        isLanguagePreference(saved) ? saved : "system",
        getLocales().map((item) => item.languageTag),
      )
      const authorization = new URL(url)
      authorization.searchParams.set("ui_locales", locale)
      const result = await openAuthSessionAsync(authorization.href, callback)
      return result.type === "success" ? result.url : undefined
    },
    fetch,
  })
  sessions.set(created.origin, created)
  return created
}
