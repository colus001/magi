import { Link } from "expo-router"
import { StyleSheet, Text, useColorScheme } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { useI18n } from "@magi/i18n/react"

export default function InterruptedSignInScreen() {
  const dark = useColorScheme() === "dark"
  const { t } = useI18n()
  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: dark ? "#111722" : "#FFFFFF" }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: dark ? "#F4F5F7" : "#18212F" }]}>
        {t("Return to Magi")}
      </Text>
      <Text style={[styles.body, { color: dark ? "#B5BDC9" : "#5C6676" }]}>
        {t("If sign-in was interrupted when the app closed, start it again. This callback will not be replayed.")}
      </Text>
      <Link href="/" style={[styles.link, { color: dark ? "#A9C6F1" : "#2C4F86" }]}>
        {t("Back to cloud connection")}
      </Link>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: "center", padding: 28, gap: 20 },
  title: { fontSize: 28, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 26 },
  link: { fontSize: 17, paddingVertical: 14 },
})
