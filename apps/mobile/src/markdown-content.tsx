import { Component, isValidElement, useMemo, type ReactNode } from "react"
import {
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native"
import { Renderer, useMarkdown, type useMarkdownHookOptions } from "react-native-marked"
import { EnrichedMarkdownText } from "react-native-enriched-markdown"
import { SvgXml } from "react-native-svg"
import { useI18n } from "@magi/i18n/react"
import { safeExternalUrl } from "./external-links"
import { CopyButton } from "./copy-button"
import { createMarkdownTokenizer, markdownSections, mathMarker } from "./markdown-parser"
import { mathSvg } from "./math-svg"
import { useMobileTheme, type Theme } from "./ui"

const monospace = Platform.OS === "ios" ? "Menlo" : "monospace"

class MessageMarkdownRenderer extends Renderer {
  constructor(
    private readonly theme: Theme,
    private readonly columnWidth: number,
    private readonly labels: { readonly code: string; readonly table: string; readonly image: string },
  ) {
    super({ selectable: true })
  }

  override heading(children: string | ReactNode[], style?: TextStyle) {
    return (
      <Text key={this.getKey()} selectable accessibilityRole="header" style={style}>
        {children}
      </Text>
    )
  }

  override link(children: string | ReactNode[], href: string, style?: TextStyle) {
    const url = safeExternalUrl(href)
    return (
      <Text
        key={this.getKey()}
        selectable
        accessibilityRole={url ? "link" : undefined}
        onPress={
          url
            ? () => {
                void Linking.openURL(url).catch(() => undefined)
              }
            : undefined
        }
        style={[style, { color: url ? this.theme.accent : this.theme.text, fontStyle: "normal" }]}
      >
        {children}
      </Text>
    )
  }

  // Model-provided image URLs are not attachment authorization or permission to fetch.
  override image(uri: string, alt?: string) {
    return this.link(alt || this.labels.image, uri, { color: this.theme.accent })
  }

  override linkImage(href: string, _imageUrl: string, alt?: string) {
    return this.link(alt || this.labels.image, href, { color: this.theme.accent })
  }

  override codespan(text: string, style?: TextStyle) {
    if (!text.startsWith(mathMarker)) return super.codespan(text, style)
    const source = text.slice(mathMarker.length)
    const svg = mathSvg(source, false)
    if (!svg || svg.width > this.columnWidth * 2) return super.codespan(source, style)
    return <SvgXml key={this.getKey()} {...svg} color={this.theme.text} accessibilityLabel={source} />
  }

  override code(text: string, language?: string, containerStyle?: ViewStyle, textStyle?: TextStyle) {
    if (language === mathMarker) {
      const svg = mathSvg(text, true)
      return (
        <View key={this.getKey()} style={styles.equation}>
          {svg ? (
            <View style={{ width: "100%", maxWidth: svg.width, aspectRatio: svg.width / svg.height }}>
              <SvgXml xml={svg.xml} width="100%" height="100%" color={this.theme.text} accessibilityLabel={text} />
            </View>
          ) : (
            <Text selectable style={textStyle}>
              {text}
            </Text>
          )}
        </View>
      )
    }
    return (
      <View key={this.getKey()} style={[styles.code, { backgroundColor: this.theme.surface }]}>
        <View style={styles.codeHeader}>
          <Text numberOfLines={1} style={[styles.codeLanguage, { color: this.theme.secondary }]}>
            {language?.split(/\s/)[0]?.slice(0, 32) || this.labels.code}
          </Text>
          {text ? <CopyButton code text={text} /> : null}
        </View>
        <ScrollView
          horizontal
          directionalLockEnabled
          nestedScrollEnabled
          accessibilityLabel={this.labels.code}
          contentContainerStyle={containerStyle}
        >
          <Text selectable style={textStyle}>
            {text}
          </Text>
        </ScrollView>
      </View>
    )
  }

  override table(header: ReactNode[][], rows: ReactNode[][][]) {
    return (
      <ScrollView
        key={this.getKey()}
        horizontal
        directionalLockEnabled
        nestedScrollEnabled
        accessibilityLabel={this.labels.table}
        style={styles.tableScroll}
      >
        <View style={[styles.table, { borderColor: this.theme.border }]}>
          {[header, ...rows].map((row, rowIndex) => (
            <View key={rowIndex} style={styles.tableRow}>
              {row.map((content, columnIndex) => {
                const first = content[0]
                const alignment = isValidElement<{ style?: StyleProp<TextStyle> }>(first)
                  ? StyleSheet.flatten(first.props.style)?.textAlign
                  : undefined
                return (
                  <View
                    key={columnIndex}
                    style={[
                      styles.tableCell,
                      {
                        width: this.columnWidth,
                        borderColor: this.theme.border,
                        borderLeftWidth: columnIndex ? StyleSheet.hairlineWidth : 0,
                        borderTopWidth: rowIndex ? StyleSheet.hairlineWidth : 0,
                        backgroundColor: rowIndex ? this.theme.paper : this.theme.surface,
                      },
                    ]}
                  >
                    <Text
                      selectable
                      accessibilityRole={rowIndex === 0 ? "header" : undefined}
                      style={[
                        styles.body,
                        { color: this.theme.text, fontWeight: rowIndex === 0 ? "600" : "400", textAlign: alignment },
                      ]}
                    >
                      {content}
                    </Text>
                  </View>
                )
              })}
            </View>
          ))}
        </View>
      </ScrollView>
    )
  }
}

export function MarkdownContent({ text }: { readonly text: string }) {
  const theme = useMobileTheme()
  return (
    <MarkdownFallback text={text} color={theme.text}>
      <SelectableMarkdown text={text} />
    </MarkdownFallback>
  )
}

function SelectableMarkdown({ text }: { readonly text: string }) {
  const theme = useMobileTheme()
  const sections = useMemo(() => markdownSections(text), [text])
  const body = { ...styles.body, color: theme.text, marginTop: 0, marginBottom: 12 }
  return (
    <View style={styles.markdown}>
      {sections.map((section, index) =>
        section.native ? (
          <EnrichedMarkdownText
            key={index}
            markdown={section.text}
            flavor="github"
            selectable
            allowTrailingMargin={false}
            enableTaskListItemToggle={false}
            enableLinkPreview={false}
            resolveImageSource={() => ({ uri: "" })}
            md4cFlags={{ latexMath: false, hardSoftBreaks: true, admonitions: false }}
            onLinkPress={({ url }) => {
              const safe = safeExternalUrl(url)
              if (safe) void Linking.openURL(safe).catch(() => undefined)
            }}
            markdownStyle={{
              paragraph: body,
              list: body,
              h1: { ...body, fontSize: 26, lineHeight: 35, fontWeight: "700" },
              h2: { ...body, fontSize: 23, lineHeight: 32, fontWeight: "600" },
              h3: { ...body, fontSize: 20, lineHeight: 29, fontWeight: "600" },
              h4: { ...body, fontWeight: "600" },
              h5: { ...body, fontWeight: "600" },
              h6: { ...body, fontWeight: "600" },
              blockquote: { ...body, backgroundColor: theme.surface, borderColor: theme.border },
              link: { color: theme.accent },
              code: { color: theme.text, backgroundColor: theme.surface, fontFamily: monospace, fontSize: 15 },
            }}
          />
        ) : (
          <MarkdownBody key={index} text={section.text} />
        ),
      )}
    </View>
  )
}

function MarkdownBody({ text }: { readonly text: string }) {
  const theme = useMobileTheme()
  const { t } = useI18n()
  const { width } = useWindowDimensions()
  const codeLabel = t("Code block")
  const tableLabel = t("Table")
  const imageLabel = t("Image")
  // Unchanged answers should not be re-lexed when the composer changes. A fresh
  // renderer per text revision also resets the library's generated element keys.
  const options = useMemo<useMarkdownHookOptions>(() => {
    const body = { ...styles.body, color: theme.text }
    return {
      colorScheme: theme.dark ? "dark" : "light",
      selectable: true,
      tokenizer: createMarkdownTokenizer(),
      renderer: new MessageMarkdownRenderer(theme, Math.max(160, Math.min(220, (width - 48) / 2)), {
        code: codeLabel,
        table: tableLabel,
        image: imageLabel,
      }),
      styles: {
        text: body,
        strong: { ...body, fontWeight: "700" },
        em: { ...body, fontStyle: "italic" },
        strikethrough: { ...body, textDecorationLine: "line-through" },
        paragraph: { paddingVertical: 0 },
        link: { ...body, color: theme.accent, fontStyle: "normal" },
        li: { ...body, flexShrink: 1 },
        h1: {
          color: theme.text,
          fontSize: 26,
          lineHeight: 35,
          fontWeight: "700",
          marginVertical: 0,
          paddingBottom: 0,
          borderBottomWidth: 0,
        },
        h2: {
          color: theme.text,
          fontSize: 23,
          lineHeight: 32,
          fontWeight: "600",
          marginVertical: 0,
          paddingBottom: 0,
          borderBottomWidth: 0,
        },
        h3: { color: theme.text, fontSize: 20, lineHeight: 29, fontWeight: "600", marginVertical: 0 },
        h4: { ...body, fontWeight: "600", marginVertical: 0 },
        h5: { ...body, fontWeight: "600", marginVertical: 0 },
        h6: { ...body, fontWeight: "600", marginVertical: 0 },
        blockquote: {
          backgroundColor: theme.surface,
          borderLeftWidth: 0,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 12,
          opacity: 1,
        },
        codespan: {
          color: theme.text,
          fontFamily: monospace,
          fontSize: 15,
          fontStyle: "normal",
          fontWeight: "400",
          backgroundColor: theme.surface,
        },
        code: { padding: 14, backgroundColor: theme.surface },
        codeText: { color: theme.text, fontFamily: monospace, fontSize: 14, lineHeight: 22 },
        hr: { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth },
      },
    }
  }, [text, theme, width, codeLabel, tableLabel, imageLabel])
  const elements = useMarkdown(text, options)
  return <View style={styles.markdown}>{elements}</View>
}

class MarkdownFallback extends Component<
  { readonly text: string; readonly color: string; readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidUpdate(previous: { readonly text: string }) {
    if (this.state.failed && previous.text !== this.props.text) this.setState({ failed: false })
  }
  override render() {
    return this.state.failed ? (
      <Text selectable style={[styles.body, { color: this.props.color }]}>
        {this.props.text}
      </Text>
    ) : (
      this.props.children
    )
  }
}

const styles = StyleSheet.create({
  body: { fontSize: 17, lineHeight: 28 },
  equation: { alignItems: "center", paddingVertical: 6, maxWidth: "100%" },
  markdown: { gap: 12, minWidth: 0, maxWidth: "100%" },
  code: { borderRadius: 12, overflow: "hidden", maxWidth: "100%" },
  codeHeader: { flexDirection: "row", alignItems: "center", paddingLeft: 14 },
  codeLanguage: { flex: 1, fontSize: 12 },
  tableScroll: { maxWidth: "100%" },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: "hidden" },
  tableRow: { flexDirection: "row" },
  tableCell: { padding: 12 },
})
