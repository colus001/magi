import { createContext, useContext, useEffect, useState, type ComponentProps, type ReactNode } from "react"
import {
  AccessibilityInfo,
  Appearance,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect"
import { useI18n } from "@magi/i18n/react"
import { SymbolView } from "expo-symbols"
import { getItemAsync, setItemAsync } from "expo-secure-store"

export type AppearancePreference = "system" | "light" | "dark"
const colors = (dark: boolean) => ({
  dark,
  paper: dark ? "#10151D" : "#FFFFFF",
  drawer: dark ? "#151C26" : "#F7F8FA",
  surface: dark ? "#1E2835" : "#F2F4F7",
  text: dark ? "#EDF1F7" : "#202B3A",
  secondary: dark ? "#A1ADBE" : "#748093",
  muted: dark ? "#758295" : "#9BA4B2",
  accent: dark ? "#A9C6F1" : "#2C4F86",
  selection: dark ? "#233650" : "#EAF0F8",
  border: dark ? "#2B3543" : "#E8ECF1",
  danger: dark ? "#FFB4AC" : "#B54038",
  success: dark ? "#9ABFA7" : "#537F64",
  button: "#2C4F86",
  onButton: "#FFFFFF",
  glassTint: dark ? "#23334A24" : "#FFFFFF30",
})
export type Theme = ReturnType<typeof colors> & {
  readonly appearance: AppearancePreference
  readonly reduceTransparency: boolean
  readonly reduceMotion: boolean
  readonly setAppearance: (appearance: AppearancePreference) => Promise<void>
}

const ThemeContext = createContext<Theme | undefined>(undefined)

export function MobileThemeProvider({ children }: { readonly children: ReactNode }) {
  const system = useColorScheme()
  const [appearance, setPreference] = useState<AppearancePreference>("system")
  const [reduceTransparency, setReduceTransparency] = useState(true)
  const [reduceMotion, setReduceMotion] = useState(true)
  useEffect(() => {
    Appearance.setColorScheme(appearance === "system" ? "auto" : appearance)
    return () => Appearance.setColorScheme("auto")
  }, [appearance])
  useEffect(() => {
    let active = true
    void getItemAsync("magi.appearance")
      .then((value) => {
        if (active && (value === "system" || value === "light" || value === "dark")) setPreference(value)
      })
      .catch(() => undefined)
    void AccessibilityInfo.isReduceTransparencyEnabled()
      .then((value) => {
        if (active) setReduceTransparency(value)
      })
      .catch(() => undefined)
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (active) setReduceMotion(value)
      })
      .catch(() => undefined)
    const transparency = AccessibilityInfo.addEventListener("reduceTransparencyChanged", setReduceTransparency)
    const motion = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion)
    return () => {
      active = false
      transparency.remove()
      motion.remove()
    }
  }, [])
  const dark = appearance === "system" ? system === "dark" : appearance === "dark"
  return (
    <ThemeContext
      value={{
        ...colors(dark),
        appearance,
        reduceTransparency,
        reduceMotion,
        setAppearance: async (value) => {
          await setItemAsync("magi.appearance", value)
          setPreference(value)
        },
      }}
    >
      {children}
    </ThemeContext>
  )
}

export const useMobileTheme = () => {
  const theme = useContext(ThemeContext)
  if (!theme) throw new Error("MobileThemeProvider is required")
  return theme
}

export type IconName = ComponentProps<typeof SymbolView>["name"]
export function Icon({
  name,
  color,
  size = 20,
}: {
  readonly name: IconName
  readonly color: string
  readonly size?: number
}) {
  return (
    <SymbolView
      name={name}
      tintColor={color}
      size={size}
      weight="regular"
      style={{ width: size, height: size }}
      accessible={false}
    />
  )
}

export function GlassSurface({
  children,
  style,
  interactive = false,
}: {
  readonly children: ReactNode
  readonly style?: StyleProp<ViewStyle>
  readonly interactive?: boolean
}) {
  const theme = useMobileTheme()
  if (!theme.reduceTransparency && isGlassEffectAPIAvailable() && isLiquidGlassAvailable())
    return (
      <GlassView
        glassEffectStyle="regular"
        colorScheme={theme.dark ? "dark" : "light"}
        tintColor={theme.glassTint}
        isInteractive={interactive}
        style={style}
      >
        {children}
      </GlassView>
    )
  return (
    <View
      style={[
        { backgroundColor: theme.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border },
        style,
      ]}
    >
      {children}
    </View>
  )
}

export function IconButton({
  name,
  label,
  onPress,
  disabled = false,
  plain = false,
}: {
  readonly name: IconName
  readonly label: string
  readonly onPress: () => void
  readonly disabled?: boolean
  readonly plain?: boolean
}) {
  const theme = useMobileTheme()
  const button = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        ui.iconButton,
        { backgroundColor: pressed && !disabled ? theme.selection : "transparent" },
      ]}
    >
      <Icon name={name} color={disabled ? theme.muted : theme.text} size={21} />
    </Pressable>
  )
  return plain ? (
    button
  ) : (
    <GlassSurface style={ui.iconGlass} interactive={!disabled}>
      {button}
    </GlassSurface>
  )
}

export function Sheet({
  title,
  open,
  onClose,
  onDismiss,
  children,
}: {
  readonly title: string
  readonly open: boolean
  readonly onClose: () => void
  readonly onDismiss?: () => void
  readonly children: ReactNode
}) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  return (
    <Modal
      visible={open}
      presentationStyle="pageSheet"
      animationType={theme.reduceMotion ? "none" : "slide"}
      onRequestClose={onClose}
      onDismiss={onDismiss}
    >
      <SafeAreaView
        edges={["top", "bottom"]}
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        style={[ui.screen, { backgroundColor: theme.paper }]}
      >
        <View style={ui.sheetHeader}>
          <Text accessibilityRole="header" style={[ui.sheetTitle, { color: theme.text }]}>
            {title}
          </Text>
          <IconButton name="xmark" label={t("Close {{title}}", { title })} onPress={onClose} />
        </View>
        {children}
      </SafeAreaView>
    </Modal>
  )
}

export function Notice({
  text,
  action,
  onAction,
}: {
  readonly text: string
  readonly action?: string
  readonly onAction?: () => void
}) {
  const theme = useMobileTheme()
  return (
    <View style={[ui.notice, { backgroundColor: theme.surface }]}>
      <View style={ui.noticeText}>
        <Icon name="exclamationmark.circle" color={theme.danger} size={17} />
        <Text accessibilityRole="alert" style={[ui.detail, { color: theme.text, flex: 1 }]}>
          {text}
        </Text>
      </View>
      {action && onAction ? (
        <Pressable accessibilityRole="button" onPress={onAction} style={ui.noticeAction}>
          <Text style={{ color: theme.accent, fontSize: 15, fontWeight: "600" }}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

export const ui = StyleSheet.create({
  screen: { flex: 1 },
  iconButton: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
  iconGlass: { width: 46, height: 46, borderRadius: 23, overflow: "hidden" },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    paddingHorizontal: 24,
    paddingVertical: 16,
  },
  sheetTitle: { fontSize: 24, fontWeight: "600", letterSpacing: -0.6, flexShrink: 1 },
  section: { paddingHorizontal: 24, paddingVertical: 16, gap: 12 },
  sectionLabel: { fontSize: 13, fontWeight: "600", letterSpacing: 0.2 },
  body: { fontSize: 17, lineHeight: 27 },
  detail: { fontSize: 14, lineHeight: 21 },
  row: {
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  notice: { marginHorizontal: 20, marginVertical: 8, paddingHorizontal: 16, paddingTop: 14, borderRadius: 16 },
  noticeText: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  noticeAction: {
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "flex-start",
    paddingLeft: 27,
    paddingVertical: 8,
  },
})
