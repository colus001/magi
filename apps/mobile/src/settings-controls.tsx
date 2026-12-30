import type { ReactNode } from "react"
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native"
import { ui, useMobileTheme } from "./ui"

export function SettingsAction({
  label,
  onPress,
  disabled,
  danger = false,
  accessibilityLabel,
  selected,
}: {
  readonly label: string
  readonly onPress: () => void
  readonly disabled?: boolean
  readonly danger?: boolean
  readonly accessibilityLabel?: string
  readonly selected?: boolean
}) {
  const theme = useMobileTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: Boolean(disabled), selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        { backgroundColor: pressed ? theme.selection : theme.surface, opacity: disabled ? 0.45 : 1 },
      ]}
    >
      <Text style={{ color: danger ? theme.danger : theme.accent, fontSize: 16, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  )
}

export function SettingsField({ label, ...props }: TextInputProps & { readonly label: string }) {
  const theme = useMobileTheme()
  return (
    <View style={{ gap: 8 }}>
      <Text style={[ui.sectionLabel, { color: theme.secondary }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={theme.muted}
        autoCapitalize="none"
        autoCorrect={false}
        {...props}
        style={[
          styles.input,
          { color: theme.text, backgroundColor: theme.surface },
          props.multiline && styles.multiline,
          props.style,
        ]}
      />
    </View>
  )
}

export function SettingsNote({ children, error = false }: { readonly children: ReactNode; readonly error?: boolean }) {
  const theme = useMobileTheme()
  return (
    <Text
      accessibilityRole={error ? "alert" : undefined}
      selectable
      style={[ui.detail, { color: error ? theme.danger : theme.secondary }]}
    >
      {children}
    </Text>
  )
}

const styles = StyleSheet.create({
  action: { minHeight: 50, padding: 14, borderRadius: 14, justifyContent: "center" },
  input: { minHeight: 50, borderRadius: 14, padding: 14, fontSize: 16 },
  multiline: { minHeight: 160, textAlignVertical: "top", lineHeight: 24 },
})
