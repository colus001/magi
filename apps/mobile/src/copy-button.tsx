import { useEffect, useRef, useState } from "react"
import { AccessibilityInfo, Alert, Pressable, StyleSheet } from "react-native"
import { setStringAsync } from "expo-clipboard"
import { impactAsync, ImpactFeedbackStyle } from "expo-haptics"
import { useI18n } from "@magi/i18n/react"
import { Icon, useMobileTheme } from "./ui"

export function CopyButton({ text, code = false }: { readonly text: string; readonly code?: boolean }) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  async function copy() {
    clearTimeout(timer.current)
    if (!(await setStringAsync(text).catch(() => false))) {
      setCopied(false)
      Alert.alert(t("Copy failed"))
      return
    }
    setCopied(true)
    timer.current = setTimeout(() => setCopied(false), 1500)
    AccessibilityInfo.announceForAccessibility(t("Copied"))
    void impactAsync(ImpactFeedbackStyle.Light).catch(() => undefined)
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(code ? "Copy code" : "Copy message")}
      onPress={copy}
      style={({ pressed }) => [styles.button, pressed && { opacity: 0.5 }]}
    >
      <Icon name={copied ? "checkmark" : "doc.on.doc"} color={copied ? theme.accent : theme.secondary} size={16} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
})
