import { expect, test } from "vitest"
import { createI18n, isLanguagePreference, locales, messages, resolveLocale, translator } from "./index"

test("negotiates ordered system languages, scripts, regions, and unsupported preferences", () => {
  expect(resolveLocale("system", ["fr-FR", "ko-KR", "en-US"])).toBe("ko")
  expect(resolveLocale("system", ["ja_JP"])).toBe("ja")
  expect(resolveLocale("system", ["zh-CN"])).toBe("zh-Hans")
  expect(resolveLocale("system", ["zh-Hans-SG"])).toBe("zh-Hans")
  expect(resolveLocale("system", ["zh-TW", "ja-JP"])).toBe("ja")
  expect(resolveLocale("system", ["zh-Hant-CN", "en"])).toBe("en")
  expect(resolveLocale("system", ["fr-FR"])).toBe("en")
  expect(resolveLocale("system", [])).toBe("en")
  expect(resolveLocale("ja", ["ko-KR"])).toBe("ja")
  for (const invalid of [null, "", "fr", "zh", "zh-Hant", "__proto__", {}, 1])
    expect(isLanguagePreference(invalid)).toBe(false)
})

test("every translation preserves interpolation variables and has complete nonempty text", () => {
  const variables = (text: string) => [...text.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort()
  for (const [key, translations] of Object.entries(messages)) {
    for (const text of translations) {
      expect(text.trim(), key).not.toBe("")
      expect(variables(text), key).toEqual(variables(key))
    }
  }
})

test("translates independently per runtime, changes live, and interpolates user content verbatim", async () => {
  const first = createI18n("ko")
  const second = createI18n("ja")
  expect(translator(first)("Settings")).toBe("설정")
  expect(translator(second)("Settings")).toBe("設定")
  await first.changeLanguage("zh-Hans")
  expect(translator(first)("Settings")).toBe("设置")
  expect(translator(second)("Settings")).toBe("設定")
  const title = '<img src=x onerror="alert(1)"> {{Settings}}'
  expect(translator(first)("Actions for {{title}}", { title })).toBe(`${title}的操作`)
  expect(translator(createI18n("en"))("{{count}} conversations", { count: 1 })).toBe("1 conversation")
  expect(translator(createI18n("en"))("{{count}} conversations", { count: 2 })).toBe("2 conversations")
  for (const locale of locales) expect(translator(createI18n(locale))("Language")).not.toContain("{{")
})

// Check the public type boundary without invoking invalid translations.
const checkTypes = (t: ReturnType<typeof translator>) => {
  // @ts-expect-error Unknown keys cannot enter application UI.
  t("missing.message")
  // @ts-expect-error Required interpolation variables must be supplied.
  t("Actions for {{title}}")
  // @ts-expect-error A differently named variable does not satisfy the message.
  t("Actions for {{title}}", { name: "Topic" })
}
void checkTypes
