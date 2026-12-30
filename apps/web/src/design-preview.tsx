import { useEffect, useRef, useState } from "react"
import { ArrowLeft, Check, ChevronDown, Copy, Monitor, Smartphone } from "lucide-react"
import {
  BrandLockup,
  BrandSymbol,
  resolveSymbolVariant,
  resolveWordmarkVariant,
  type SymbolVariant,
  type WordmarkVariant,
} from "./brand"
import {
  applyColorTheme,
  colorThemes,
  customColorTheme,
  resolveColorTheme,
  type ColorFamily,
  type ColorTheme,
} from "./color-themes"
import { appearanceOptions as styles, defaultDesign, resolveAppearance } from "./design-options"
import { previewConversationId, previewResearchId } from "./design-preview-fixtures"
import "./design-preview.css"

const symbolStudies = [
  {
    id: "converge",
    name: "Converge",
    description: "세 갈래의 생각이 하나의 흐름으로 합류하는 형태. 검토에서 판단으로 이어지는 방향입니다.",
  },
  {
    id: "trialog",
    name: "Trialog",
    description: "서로 어긋난 세 개의 대화 조각. 질문과 반론이 쌓이는 과정을 표현합니다.",
  },
  { id: "forum", name: "Forum", description: "겹쳐진 세 개의 열린 대화 공간. 관점이 만나는 공통 영역을 남깁니다." },
  {
    id: "chord",
    name: "Chord",
    description: "세 개의 독립적인 곡선이 하나의 리듬을 만드는 형태. 부드럽게 조율되는 관점입니다.",
  },
] as const
const monogramStudies = [
  {
    id: "m-cut",
    name: "M Cut",
    description: "어깨를 비스듬히 깎고 안쪽을 깊게 연 M. 각진 외곽선과 세 축이 분명하게 남는 형태입니다.",
  },
  {
    id: "m-join",
    name: "M Join",
    description:
      "두 곡선을 하나의 중심 획으로 잇고 가운데 끝을 접은 M. 세 축이 한 글자로 이어지는 부드러운 형태입니다.",
  },
  {
    id: "m-counter",
    name: "M Counter",
    description: "모서리를 깎은 덩어리에서 M을 파낸 음각. 작은 아이콘에서도 강한 명암 대비가 남는 형태입니다.",
  },
] as const
const symbols = [
  { id: "precision", name: "Fold", description: "펼쳐진 두 면과 하나의 중심. 여러 관점을 한 대화로 잇는 열린 M." },
  { id: "monochrome", name: "Link", description: "서로 맞물리는 두 고리. 모델이 바뀌어도 연결되는 대화의 맥락." },
  { id: "soft", name: "Companion", description: "이어진 두 아치와 작은 점. 마주 보는 관점과 다음 생각의 시작." },
  { id: "orbit", name: "Orbit", description: "교차하는 두 궤도. 서로 다른 관점이 만나는 지점." },
  { id: "loop", name: "Loop", description: "안으로 이어지는 열린 고리. 대화를 따라 깊어지는 생각." },
  { id: "echo", name: "Echo", description: "서로 응답하는 두 인용 부호. 질문과 답변의 리듬." },
  {
    id: "triad",
    name: "Triad",
    description:
      "나란히 펼쳐진 세 개의 면. 하나의 질문을 서로 다른 관점에서 바라보고, 가운데에는 판단의 여백을 남깁니다.",
  },
  ...symbolStudies,
  ...monogramStudies,
] as const
const wordmarks = [
  { id: "precision", name: "Regular", description: "절제된 굵기와 촘촘한 자간" },
  { id: "monochrome", name: "Bold", description: "무게감 있는 굵기와 강한 인상" },
  { id: "soft", name: "Soft", description: "부드러운 굵기와 여유 있는 자간" },
  { id: "air", name: "Air", description: "가벼운 획과 차분한 여백" },
  { id: "wide", name: "Wide", description: "넓은 자간의 수평적인 인상" },
  { id: "caps", name: "Caps", description: "대문자와 분명한 자간의 단단한 인상" },
] as const
const colorFamilies = [
  { id: "all", name: "전체" },
  { id: "blue", name: "블루" },
  { id: "green", name: "그린" },
  { id: "warm", name: "웜" },
  { id: "purple", name: "퍼플" },
  { id: "neutral", name: "무채색" },
] as const
function visibleOptions<Option extends { readonly id: string }>(
  options: readonly Option[],
  selected: string,
  expanded: boolean,
) {
  return options.filter((option, index) => expanded || index < 3 || option.id === selected)
}
type Appearance = (typeof styles)[number]["id"]
type Scene = "conversation" | "research" | "empty"

export default function DesignPreview() {
  const [appearance, setAppearance] = useState<Appearance>(() => {
    return resolveAppearance(new URLSearchParams(window.location.search).get("style") ?? defaultDesign.appearance).id
  })
  const [symbol, setSymbol] = useState<SymbolVariant>(() =>
    resolveSymbolVariant(new URLSearchParams(window.location.search).get("symbol") ?? defaultDesign.symbol),
  )
  const [wordmark, setWordmark] = useState<WordmarkVariant>(() =>
    resolveWordmarkVariant(new URLSearchParams(window.location.search).get("wordmark") ?? defaultDesign.wordmark),
  )
  const [color, setColor] = useState<ColorTheme>(() =>
    resolveColorTheme(new URLSearchParams(window.location.search).get("color") ?? defaultDesign.color),
  )
  const [expandedStyles, setExpandedStyles] = useState(false)
  const [expandedSymbols, setExpandedSymbols] = useState(false)
  const [expandedWordmarks, setExpandedWordmarks] = useState(false)
  const [expandedColors, setExpandedColors] = useState(false)
  const [colorFamily, setColorFamily] = useState<ColorFamily | "all">("all")
  const [customHex, setCustomHex] = useState(() => color.accent)
  const customTheme = customColorTheme(customHex)
  const visibleColors = colorThemes.filter((theme, index) =>
    colorFamily === "all" ? expandedColors || index < 6 || theme.id === color.id : theme.family === colorFamily,
  )
  const [scene, setScene] = useState<Scene>("conversation")
  const [symbolBoard, setSymbolBoard] = useState<"symbols" | "monograms" | undefined>(() => {
    const view = new URLSearchParams(window.location.search).get("view")
    return view === "symbols" || view === "monograms" ? view : undefined
  })
  const [mobile, setMobile] = useState(false)
  const [copiedUrl, setCopiedUrl] = useState("")
  const [copyFailed, setCopyFailed] = useState(false)
  const lab = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const styleOption = styles.find(({ id }) => id === appearance) ?? styles[0]
  const symbolOption = symbols.find(({ id }) => id === symbol) ?? symbols[0]
  const wordmarkOption = wordmarks.find(({ id }) => id === wordmark) ?? wordmarks[0]
  const boardStudies = symbolBoard === "monograms" ? monogramStudies : symbolStudies
  const path = scene === "empty" ? "/" : `/s/${scene === "research" ? previewResearchId : previewConversationId}`
  // Only scene changes reload the frame. Independent visual choices preserve drafts and open controls.
  const frameSource = `${path}?designPreview=1`
  const url = new URL(window.location.href)
  url.searchParams.set("style", appearance)
  url.searchParams.set("symbol", symbol)
  url.searchParams.set("wordmark", wordmark)
  url.searchParams.set("color", color.id)
  if (symbolBoard) url.searchParams.set("view", symbolBoard)
  else url.searchParams.delete("view")
  const shareUrl = url.href
  function applyConfiguration() {
    const root = frame.current?.contentDocument?.documentElement
    if (!root) return
    root.dataset.appearance = appearance
    root.dataset.symbol = symbol
    root.dataset.wordmark = wordmark
    applyColorTheme(root, color)
  }
  useEffect(() => {
    const root = frame.current?.contentDocument?.documentElement
    if (root) {
      root.dataset.appearance = appearance
      root.dataset.symbol = symbol
      root.dataset.wordmark = wordmark
      applyColorTheme(root, color)
    }
    if (lab.current) applyColorTheme(lab.current, color)
    window.history.replaceState(null, "", shareUrl)
  }, [appearance, symbol, wordmark, color, shareUrl])
  async function copyCombination() {
    try {
      await navigator.clipboard.writeText(shareUrl)
      setCopiedUrl(shareUrl)
      setCopyFailed(false)
    } catch {
      setCopyFailed(true)
    }
  }
  function chooseCustomColor(value: string) {
    setCustomHex(value)
    const theme = customColorTheme(value)
    if (theme) setColor(theme)
  }
  return (
    <div className="design-lab dl-configurator" ref={lab}>
      <header className="dl-toolbar">
        <a href="/" className="dl-back">
          <ArrowLeft size={15} /> Magi <span>/ Design configurator</span>
        </a>
        <span className="dl-prototype">실제 앱 컴포넌트 · 예시 데이터 · AI 호출 없음</span>
      </header>
      <div className="dl-config-intro">
        <div>
          <span className="dl-kicker">MAKE IT YOUR MAGI</span>
          <h1>하나씩 골라, 함께 보기.</h1>
          <p>UI 스타일 · 심볼 · 워드마크 · 컬러를 자유롭게 조합하세요.</p>
        </div>
        <a href="#design-live" className="dl-preview-jump">
          현재 조합 미리보기 ↓
        </a>
      </div>
      <div className="dl-config-layout">
        <aside className="dl-config-controls" aria-label="디자인 조합 설정">
          <section className="dl-control-section" aria-label="UI 스타일 선택">
            <div className="dl-control-heading">
              <span>01</span>
              <h2>UI 스타일</h2>
              <small>{styles.length}</small>
            </div>
            <div className="dl-options" id="style-options">
              {visibleOptions(styles, appearance, expandedStyles).map((item) => (
                <button
                  key={item.id}
                  aria-label={`${item.name} UI 스타일`}
                  aria-pressed={appearance === item.id}
                  onClick={() => setAppearance(item.id)}
                >
                  <span className={`dl-option-mark dl-option-${item.id}`} aria-hidden="true" />
                  <span>{item.name}</span>
                </button>
              ))}
            </div>
            <button
              className="dl-expand"
              aria-expanded={expandedStyles}
              aria-controls="style-options"
              onClick={() => setExpandedStyles(!expandedStyles)}
            >
              {expandedStyles ? "기본 옵션만 보기" : `스타일 ${styles.length}개 모두 보기`}
              <ChevronDown size={12} />
            </button>
            <p className="dl-control-note">{styleOption.description}</p>
          </section>
          <section className="dl-control-section" aria-label="심볼 선택">
            <div className="dl-control-heading">
              <span>02</span>
              <h2>심볼</h2>
              <small>{symbols.length}</small>
            </div>
            <div className="dl-symbol-options" id="symbol-options">
              {visibleOptions(symbols, symbol, expandedSymbols).map((item) => (
                <button
                  key={item.id}
                  aria-label={`${item.name} 심볼`}
                  aria-pressed={symbol === item.id}
                  onClick={() => setSymbol(item.id)}
                >
                  <span className="dl-symbol-choice">
                    <BrandSymbol variant={item.id} />
                  </span>
                  <span>{item.name}</span>
                </button>
              ))}
            </div>
            <button
              className="dl-expand"
              aria-expanded={expandedSymbols}
              aria-controls="symbol-options"
              onClick={() => setExpandedSymbols(!expandedSymbols)}
            >
              {expandedSymbols ? "기본 옵션만 보기" : `심볼 ${symbols.length}개 모두 보기`}
              <ChevronDown size={12} />
            </button>
            <p className="dl-control-note">{symbolOption.description}</p>
          </section>
          <section className="dl-control-section" aria-label="워드마크 선택">
            <div className="dl-control-heading">
              <span>03</span>
              <h2>워드마크</h2>
              <small>{wordmarks.length}</small>
            </div>
            <div className="dl-wordmark-options" id="wordmark-options">
              {visibleOptions(wordmarks, wordmark, expandedWordmarks).map((item) => (
                <button
                  key={item.id}
                  data-magi-wordmark={item.id}
                  aria-label={`${item.name} 워드마크`}
                  aria-pressed={wordmark === item.id}
                  onClick={() => setWordmark(item.id)}
                >
                  <span className="brand-name">magi</span>
                  <small>{item.name}</small>
                </button>
              ))}
            </div>
            <button
              className="dl-expand"
              aria-expanded={expandedWordmarks}
              aria-controls="wordmark-options"
              onClick={() => setExpandedWordmarks(!expandedWordmarks)}
            >
              {expandedWordmarks ? "기본 옵션만 보기" : `워드마크 ${wordmarks.length}개 모두 보기`}
              <ChevronDown size={12} />
            </button>
            <p className="dl-control-note">{wordmarkOption.description} · 모두 산세리프</p>
          </section>
          <section className="dl-control-section" aria-label="컬러 테마 선택">
            <div className="dl-control-heading">
              <span>04</span>
              <h2>컬러 테마</h2>
              <small>{colorThemes.length} + 직접 입력</small>
            </div>
            <div className="dl-color-families" aria-label="색상 계열 필터">
              {colorFamilies.map((family) => (
                <button
                  key={family.id}
                  aria-pressed={colorFamily === family.id}
                  onClick={() => setColorFamily(family.id)}
                >
                  {family.name}
                </button>
              ))}
            </div>
            <div className="dl-color-options" id="color-options">
              {visibleColors.map((theme) => (
                <button
                  key={theme.id}
                  aria-label={`${theme.name} 컬러 테마`}
                  aria-pressed={color.id === theme.id}
                  onClick={() => setColor(theme)}
                >
                  <span className="dl-color-swatch" style={{ backgroundColor: theme.accent }} />
                  <span>
                    <strong>{theme.name}</strong>
                    <small>{theme.accent.toUpperCase()}</small>
                  </span>
                </button>
              ))}
            </div>
            {colorFamily === "all" && (
              <button
                className="dl-expand"
                aria-expanded={expandedColors}
                aria-controls="color-options"
                onClick={() => setExpandedColors(!expandedColors)}
              >
                {expandedColors ? "기본 컬러만 보기" : `컬러 ${colorThemes.length}개 모두 보기`}
                <ChevronDown size={12} />
              </button>
            )}
            <div className="dl-custom-color" data-active={color.id.startsWith("custom-") || undefined}>
              <label>
                사용자 지정
                <input
                  type="color"
                  aria-label="사용자 지정 색상 선택"
                  value={customTheme?.accent ?? color.accent}
                  onChange={(event) => chooseCustomColor(event.target.value)}
                />
              </label>
              <input
                type="text"
                aria-label="사용자 지정 HEX 색상"
                aria-invalid={!customTheme}
                value={customHex}
                maxLength={7}
                placeholder="#RRGGBB"
                spellCheck={false}
                onChange={(event) => chooseCustomColor(event.target.value)}
              />
            </div>
            <p className="dl-control-note">버튼 · 링크 · 심볼에 적용. 배경은 백색으로 유지합니다.</p>
          </section>
        </aside>
        <section className="dl-live-preview" id="design-live" aria-label="조합 미리보기">
          <div className="dl-combination">
            <div className="dl-combination-brand">
              <BrandLockup symbol={symbol} wordmark={wordmark} />
              <div className="dl-combination-sizes">
                <span>
                  <BrandSymbol variant={symbol} />
                </span>
                <span>
                  <BrandSymbol variant={symbol} />
                </span>
                <span className="dl-combination-reverse">
                  <BrandSymbol variant={symbol} />
                </span>
              </div>
            </div>
            <div className="dl-combination-footer">
              <p>
                {styleOption.name}
                <span>/</span>
                {symbolOption.name}
                <span>/</span>
                {wordmarkOption.name}
                <span>/</span>
                {color.name}
              </p>
              <button className="dl-share" onClick={() => void copyCombination()}>
                <Copy size={13} />
                {copiedUrl === shareUrl ? (
                  <>
                    <Check size={13} /> 복사됨
                  </>
                ) : (
                  "조합 링크 복사"
                )}
              </button>
            </div>
            {copyFailed && (
              <p className="dl-copy-error" role="status">
                주소 표시줄의 URL을 복사하면 이 조합을 공유할 수 있어요.
              </p>
            )}
          </div>
          <div className="dl-stage-tools">
            <div className="dl-scenes" aria-label="예시 화면">
              <button aria-pressed={symbolBoard === "monograms"} onClick={() => setSymbolBoard("monograms")}>
                M 모노그램
              </button>
              <button aria-pressed={symbolBoard === "symbols"} onClick={() => setSymbolBoard("symbols")}>
                심볼 비교
              </button>
              {(
                [
                  { id: "conversation", label: "대화" },
                  { id: "research", label: "출처가 있는 답변" },
                  { id: "empty", label: "새 대화" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  aria-pressed={!symbolBoard && scene === item.id}
                  onClick={() => {
                    setSymbolBoard(undefined)
                    setScene(item.id)
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="dl-devices" aria-label="미리보기 너비">
              <button aria-label="데스크톱 너비" aria-pressed={!mobile} onClick={() => setMobile(false)}>
                <Monitor size={16} />
              </button>
              <button aria-label="모바일 너비" aria-pressed={mobile} onClick={() => setMobile(true)}>
                <Smartphone size={16} />
              </button>
            </div>
          </div>
          {symbolBoard && (
            <section
              className={`dl-symbol-board ${mobile ? "dl-board-mobile" : ""}`}
              aria-label={symbolBoard === "monograms" ? "M 모노그램 세 가지 비교" : "심볼 네 가지 비교"}
            >
              <div className="dl-symbol-board-heading">
                <h2>{symbolBoard === "monograms" ? "직접 그린 M, 세 가지 방향." : "세 관점, 네 가지 표현."}</h2>
                <p>선택한 컬러와 워드마크로 비교합니다. 카드를 누르면 조합에 적용됩니다.</p>
              </div>
              <div className={`dl-symbol-study-grid ${symbolBoard === "monograms" ? "dl-monogram-grid" : ""}`}>
                {boardStudies.map((item, index) => (
                  <button
                    key={item.id}
                    className="dl-symbol-study-card"
                    aria-label={`${item.name} 심볼 시안`}
                    aria-pressed={symbol === item.id}
                    onClick={() => setSymbol(item.id)}
                  >
                    <span className="dl-symbol-study-heading">
                      <span>
                        0{index + 1} / {item.name}
                      </span>
                      {symbol === item.id && <Check size={15} />}
                    </span>
                    <span className="dl-study-lockup">
                      <BrandLockup symbol={item.id} wordmark={wordmark} />
                    </span>
                    <span className="dl-symbol-study-description">{item.description}</span>
                    <span className="dl-study-sizes">
                      <span>
                        <BrandSymbol variant={item.id} />
                      </span>
                      <small>16</small>
                      <span>
                        <BrandSymbol variant={item.id} />
                      </span>
                      <small>24</small>
                      <span className="dl-study-reverse">
                        <BrandSymbol variant={item.id} />
                      </span>
                      <small>반전</small>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
          <div className={`dl-stage ${mobile ? "dl-mobile" : ""}`} hidden={Boolean(symbolBoard)}>
            <iframe ref={frame} src={frameSource} title="현재 Magi UI 디자인 미리보기" onLoad={applyConfiguration} />
          </div>
        </section>
      </div>
    </div>
  )
}
