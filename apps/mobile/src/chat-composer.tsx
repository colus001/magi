import { useEffect, useRef, useState, type ComponentRef } from "react"
import {
  ActionSheetIOS,
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native"
import {
  attachmentExpired,
  modelSupportsAttachment,
  supportedModelVariants,
  type AttachmentPolicy,
  type ModelSelection,
  type ModelVariant,
} from "@magi/chat/contracts"
import { sameModel, type ModelOption } from "@magi/client/model-options"
import { useI18n } from "@magi/i18n/react"
import { GlassSurface, Icon, Sheet, ui, useMobileTheme } from "./ui"
import { pickImages } from "./pick-images"
import { chatErrorMessage } from "./conversation-view"
import {
  attachmentUploadMessages,
  canRetryAttachmentUpload,
  type PendingAttachment,
  type SelectedAttachment,
} from "./attachment-uploads"
import { pickFiles } from "./pick-files"

export function ModelPicker({
  open,
  models,
  selection,
  allowAutomatic = false,
  onSelect,
  onClose,
  onDismiss,
}: {
  readonly open: boolean
  readonly models: ReadonlyArray<ModelOption>
  readonly selection?: ModelSelection
  readonly allowAutomatic?: boolean
  readonly onSelect: (model?: ModelSelection) => void
  readonly onClose: () => void
  readonly onDismiss?: () => void
}) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const filtered = models.filter((model) =>
    `${model.label} ${model.providerLabel} ${model.selection.model}`.toLowerCase().includes(query),
  )
  return (
    <Sheet title={t("Choose a model")} open={open} onClose={onClose} onDismiss={onDismiss}>
      <View style={[styles.search, { backgroundColor: theme.surface }]}>
        <Icon name="magnifyingglass" color={theme.secondary} size={18} />
        <TextInput
          accessibilityLabel={t("Search models")}
          placeholder={t("Search models or providers")}
          placeholderTextColor={theme.muted}
          autoCapitalize="none"
          autoCorrect={false}
          value={search}
          onChangeText={setSearch}
          style={[styles.searchInput, { color: theme.text }]}
        />
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(model) =>
          `${model.selection.provider}:${model.selection.model}:${model.selection.protocol ?? ""}`
        }
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.modelList}
        ListHeaderComponent={
          allowAutomatic ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: !selection }}
              onPress={() => onSelect(undefined)}
              style={[styles.modelRow, { backgroundColor: !selection ? theme.selection : theme.paper }]}
            >
              <View style={styles.modelCopy}>
                <Text style={[styles.modelName, { color: theme.text }]}>{t("Automatic")}</Text>
                <Text style={[ui.detail, { color: theme.secondary }]}>
                  {t("Use the first available connected model")}
                </Text>
              </View>
              {!selection ? <Icon name="checkmark" color={theme.accent} size={18} /> : null}
            </Pressable>
          ) : undefined
        }
        ListEmptyComponent={
          <Text style={[styles.empty, ui.body, { color: theme.secondary }]}>
            {t(query ? "No matching models." : "No connected models available.")}
          </Text>
        }
        renderItem={({ item }) => {
          const selected = sameModel(item.selection, selection)
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${item.label}, ${item.providerLabel}`}
              accessibilityState={{ selected }}
              onPress={() => onSelect(item.selection)}
              style={({ pressed }) => [
                styles.modelRow,
                { backgroundColor: selected ? theme.selection : pressed ? theme.surface : theme.paper },
              ]}
            >
              <View style={styles.modelCopy}>
                <Text style={[styles.modelName, { color: theme.text }]}>{item.label}</Text>
                <Text style={[ui.detail, { color: theme.secondary }]}>{item.providerLabel}</Text>
              </View>
              {selected ? <Icon name="checkmark" color={theme.accent} size={18} /> : null}
            </Pressable>
          )
        }}
      />
    </Sheet>
  )
}

export function ChatComposer({
  text,
  onChangeText,
  model,
  models,
  onSelectModel,
  onSend,
  canSend,
  pending = false,
  onStop,
  focusToken,
  attachments = [],
  attachmentPolicy,
  onAddAttachments,
  onRemoveAttachment,
  onRetryAttachment,
  variant,
  onSelectVariant,
}: {
  readonly text: string
  readonly onChangeText: (text: string) => void
  readonly model?: ModelOption
  readonly models: ReadonlyArray<ModelOption>
  readonly onSelectModel: (model: ModelSelection, variant?: ModelVariant) => void
  readonly onSend: () => void
  readonly canSend: boolean
  readonly pending?: boolean
  readonly onStop?: () => Promise<void>
  readonly focusToken?: string
  readonly attachments?: ReadonlyArray<PendingAttachment>
  readonly attachmentPolicy?: AttachmentPolicy
  readonly onAddAttachments: (attachments: ReadonlyArray<SelectedAttachment>) => void
  readonly onRemoveAttachment: (key: string) => void
  readonly onRetryAttachment: (key: string) => void
  readonly variant?: ModelVariant
  readonly onSelectVariant: (variant?: ModelVariant) => void
}) {
  const theme = useMobileTheme()
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const { t, statusText } = useI18n()
  const restoreFocus = useRef(false)
  const [picker, setPicker] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [attachmentError, setAttachmentError] = useState("")
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const incompatible = attachments.some(
    ({ status, record }) =>
      status === "ready" &&
      record &&
      !attachmentExpired(record) &&
      (!model || !modelSupportsAttachment(model.selection, model.metadata, record.mediaType)),
  )
  const variants = model ? supportedModelVariants(model.selection, model.metadata) : (["default"] as const)
  const variantLabels = {
    default: "Default",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra high",
    max: "Max",
  } as const
  const selectAttachments = async (source: "photos" | "files") => {
    if (!mounted.current || selecting || !attachmentPolicy) return
    setSelecting(true)
    setAttachmentError("")
    try {
      const selected =
        source === "photos"
          ? await pickImages(attachmentPolicy.maxFiles - attachments.length, attachmentPolicy.maxImageBytes)
          : await pickFiles()
      if (!mounted.current) {
        selected.forEach((asset) => asset.release())
        return
      }
      if (selected.length) onAddAttachments(selected)
    } catch (reason) {
      if (mounted.current) setAttachmentError(chatErrorMessage(reason))
    } finally {
      if (mounted.current) setSelecting(false)
    }
  }
  useEffect(() => {
    if (!focusToken) return
    const timer = setTimeout(() => input.current?.focus(), 100)
    return () => clearTimeout(timer)
  }, [focusToken])
  return (
    <>
      <View style={styles.composerMargin}>
        <GlassSurface style={styles.composer}>
          {attachments.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photos}>
              {attachments.map(({ key, asset, status, record, uploadFailure }) => {
                const failed = status === "failed" || Boolean(record && attachmentExpired(record))
                const issue =
                  status === "failed"
                    ? t(attachmentUploadMessages[uploadFailure ?? "unconfirmed"])
                    : failed
                      ? t("This attachment has expired.")
                      : undefined
                return (
                  <View key={key} style={issue ? styles.attachmentWithIssue : undefined}>
                    <View
                      style={[
                        styles.photo,
                        { backgroundColor: theme.surface, width: asset.mediaType.startsWith("image/") ? 88 : 140 },
                      ]}
                    >
                      {asset.mediaType.startsWith("image/") ? (
                        <Image source={{ uri: asset.uri }} accessibilityLabel={asset.name} style={styles.thumbnail} />
                      ) : (
                        <View style={styles.document}>
                          <Icon
                            name={asset.mediaType.startsWith("video/") ? "film" : "doc.text"}
                            color={theme.accent}
                            size={24}
                          />
                          <Text numberOfLines={2} style={[styles.fileName, { color: theme.text }]}>
                            {asset.name}
                          </Text>
                          <Text style={[styles.fileSize, { color: theme.secondary }]}>
                            {(asset.file.size / 1024 / 1024).toFixed(1)} MB
                          </Text>
                        </View>
                      )}
                      {status === "queued" || status === "uploading" ? (
                        <View style={styles.photoOverlay}>
                          <ActivityIndicator
                            accessible
                            accessibilityLabel={t("Uploading attachments…")}
                            color="white"
                          />
                        </View>
                      ) : null}
                      {failed && canRetryAttachmentUpload(uploadFailure) ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("Retry attachment upload")}
                          disabled={pending}
                          onPress={() => onRetryAttachment(key)}
                          style={styles.photoOverlay}
                        >
                          <Icon name="arrow.clockwise" color="white" size={22} />
                          <Text style={styles.photoError}>{t("Try again")}</Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("Remove {{name}}", { name: asset.name })}
                        disabled={pending}
                        onPress={() => onRemoveAttachment(key)}
                        style={styles.removePhoto}
                      >
                        <Icon
                          name="xmark.circle.fill"
                          color={asset.mediaType.startsWith("image/") ? "white" : theme.secondary}
                          size={24}
                        />
                      </Pressable>
                    </View>
                    {issue ? (
                      <Text accessibilityRole="alert" style={[ui.detail, { color: theme.danger }]}>
                        {issue}
                      </Text>
                    ) : null}
                  </View>
                )
              })}
            </ScrollView>
          ) : null}
          <TextInput
            ref={input}
            accessibilityLabel={t("Message")}
            multiline
            maxLength={32_000}
            placeholder={t("Ask anything")}
            placeholderTextColor={theme.muted}
            value={text}
            onChangeText={onChangeText}
            editable={!pending}
            style={[styles.input, { color: theme.text }]}
          />
          <View style={styles.toolbar}>
            <View style={styles.leadingControls}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Attach files")}
                accessibilityState={{ disabled: pending || selecting || !attachmentPolicy }}
                disabled={pending || selecting || !attachmentPolicy}
                onPress={() =>
                  ActionSheetIOS.showActionSheetWithOptions(
                    {
                      options: [t("Photo library"), t("Choose files"), t("Cancel")],
                      cancelButtonIndex: 2,
                    },
                    (index) => {
                      if (index < 2) void selectAttachments(index === 0 ? "photos" : "files")
                    },
                  )
                }
                style={styles.attach}
              >
                {selecting ? (
                  <ActivityIndicator color={theme.secondary} />
                ) : (
                  <Icon name="paperclip" color={pending || !attachmentPolicy ? theme.muted : theme.accent} size={22} />
                )}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  model
                    ? t("Model: {{model}}, {{provider}}. Change model", {
                        model: model.label,
                        provider: model.providerLabel,
                      })
                    : t("Choose a model")
                }
                onPress={() => setPicker(true)}
                disabled={pending}
                style={({ pressed }) => [
                  styles.modelPill,
                  { backgroundColor: pressed ? theme.selection : "transparent" },
                ]}
              >
                <Icon name="circle.hexagongrid" color={theme.accent} size={17} />
                <Text numberOfLines={1} style={[styles.modelLabel, { color: theme.text }]}>
                  {model?.label ?? t("Choose a model")}
                </Text>
                <Icon name="chevron.down" color={theme.secondary} size={10} />
              </Pressable>
              {variants.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("Reasoning level: {{level}}", {
                    level: t(variantLabels[variant ?? "default"]),
                  })}
                  disabled={pending}
                  onPress={() =>
                    ActionSheetIOS.showActionSheetWithOptions(
                      {
                        title: t("Reasoning"),
                        options: [
                          ...variants.map(
                            (value) => `${value === (variant ?? "default") ? "✓ " : ""}${t(variantLabels[value])}`,
                          ),
                          t("Cancel"),
                        ],
                        cancelButtonIndex: variants.length,
                      },
                      (index) => {
                        const value = variants[index]
                        if (value && mounted.current) onSelectVariant(value === "default" ? undefined : value)
                      },
                    )
                  }
                  style={styles.modelPill}
                >
                  <Text style={[styles.modelLabel, { color: theme.secondary }]}>
                    {t(variantLabels[variant ?? "default"])}
                  </Text>
                  <Icon name="chevron.down" color={theme.secondary} size={10} />
                </Pressable>
              ) : null}
            </View>
            {onStop ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Stop response")}
                disabled={stopping}
                onPress={async () => {
                  setStopping(true)
                  try {
                    await onStop()
                  } finally {
                    setStopping(false)
                  }
                }}
                style={[styles.send, { backgroundColor: theme.button }]}
              >
                {stopping ? (
                  <ActivityIndicator size="small" color={theme.onButton} />
                ) : (
                  <Icon name="stop.fill" color={theme.onButton} size={15} />
                )}
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Send message")}
                accessibilityState={{ disabled: !canSend || selecting }}
                disabled={!canSend || selecting}
                onPress={onSend}
                style={[styles.send, { backgroundColor: canSend ? theme.button : theme.surface }]}
              >
                {pending ? (
                  <ActivityIndicator size="small" color={theme.secondary} />
                ) : (
                  <Icon name="arrow.up" color={canSend ? theme.onButton : theme.muted} size={21} />
                )}
              </Pressable>
            )}
          </View>
        </GlassSurface>
        {attachmentError || incompatible ? (
          <Text accessibilityRole="alert" style={[ui.detail, { color: theme.danger }]}>
            {statusText(attachmentError) || t("The selected model cannot read this attachment.")}
          </Text>
        ) : null}
      </View>
      <ModelPicker
        open={picker}
        models={models}
        selection={model?.selection}
        onClose={() => setPicker(false)}
        onDismiss={() => {
          if (restoreFocus.current) {
            restoreFocus.current = false
            input.current?.focus()
          }
        }}
        onSelect={(selection) => {
          if (selection) {
            const metadata = models.find((option) => sameModel(option.selection, selection))?.metadata
            onSelectModel(
              selection,
              variant && supportedModelVariants(selection, metadata).includes(variant) ? variant : undefined,
            )
          }
          restoreFocus.current = true
          setPicker(false)
        }}
      />
    </>
  )
}

const styles = StyleSheet.create({
  composerMargin: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4, gap: 10 },
  composer: { borderRadius: 28, padding: 10 },
  photos: { gap: 10, padding: 8 },
  attachmentWithIssue: { width: 168, gap: 4 },
  photo: { width: 88, height: 88, borderRadius: 16, overflow: "hidden" },
  thumbnail: { width: "100%", height: "100%" },
  document: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 8, gap: 2 },
  fileName: { fontSize: 11, textAlign: "center" },
  fileSize: { fontSize: 10 },
  photoOverlay: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "#00000070",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  photoError: { color: "white", fontSize: 11, fontWeight: "600" },
  removePhoto: {
    position: "absolute",
    right: 0,
    top: 0,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  attach: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  input: {
    minHeight: 52,
    maxHeight: 160,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 8,
    fontSize: 17,
    lineHeight: 25,
  },
  toolbar: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  leadingControls: { flex: 1, flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 2 },
  modelPill: {
    minHeight: 44,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 22,
    flexShrink: 1,
  },
  modelLabel: { fontSize: 14, fontWeight: "600", flexShrink: 1 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  search: {
    marginHorizontal: 24,
    marginBottom: 16,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 14,
  },
  searchInput: { flex: 1, minHeight: 48, fontSize: 16 },
  modelList: { paddingHorizontal: 12, paddingBottom: 32 },
  modelRow: {
    minHeight: 74,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  modelCopy: { flex: 1, gap: 4 },
  modelName: { fontSize: 17, fontWeight: "500" },
  empty: { padding: 24 },
})
