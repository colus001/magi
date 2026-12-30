import "./brand.css"

export const symbolVariants = [
  "precision",
  "monochrome",
  "soft",
  "orbit",
  "loop",
  "echo",
  "triad",
  "converge",
  "trialog",
  "forum",
  "chord",
  "m-cut",
  "m-join",
  "m-counter",
] as const
export const wordmarkVariants = ["precision", "monochrome", "soft", "air", "wide", "caps"] as const
export type SymbolVariant = (typeof symbolVariants)[number]
export type WordmarkVariant = (typeof wordmarkVariants)[number]
export const resolveSymbolVariant = (value: string | null): SymbolVariant =>
  symbolVariants.find((variant) => variant === value) ?? "precision"
export const resolveWordmarkVariant = (value: string | null): WordmarkVariant =>
  wordmarkVariants.find((variant) => variant === value) ?? "precision"

export function BrandSymbol({ variant }: { readonly variant?: SymbolVariant }) {
  return (
    <svg
      className="brand-symbol"
      data-magi-brand={variant}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g className="brand-glyph-precision" stroke="currentColor" strokeWidth="3" strokeLinejoin="miter">
        <path d="M4 26V7l12 7L28 7v19M16 14v12" />
      </g>
      <g className="brand-glyph-orbit" stroke="currentColor" strokeWidth="2.8">
        <ellipse cx="16" cy="16" rx="13" ry="7" transform="rotate(-38 16 16)" />
        <ellipse cx="16" cy="16" rx="13" ry="7" transform="rotate(38 16 16)" />
      </g>
      <g className="brand-glyph-loop" stroke="currentColor" strokeWidth="3.2" strokeLinejoin="round">
        <path d="M25 25H7V7h18v12H13v-6h6" />
      </g>
      <g className="brand-glyph-echo" fill="currentColor">
        <path d="M4 19v-6a9 9 0 0 1 9-9v5a4 4 0 0 0-4 4h6v10H4Zm24-6v6a9 9 0 0 1-9 9v-5a4 4 0 0 0 4-4h-6V9h11Z" />
      </g>
      <g className="brand-glyph-monochrome" fill="currentColor">
        <path d="M18 3H3v20h9v6h17V9H18v6h5v8h-5v-6H9V9h9V3Z" />
      </g>
      <g className="brand-glyph-soft" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
        <path d="M4 26V15a6 6 0 0 1 12 0v11m0-11a6 6 0 0 1 12 0v11" />
        <circle cx="16" cy="3.5" r="1.8" fill="currentColor" stroke="none" />
      </g>
      <g className="brand-glyph-triad" fill="currentColor">
        <path d="m3 6 6 4v16l-6-4Z" />
        <path d="M13 6h6v20h-6Z" fill="none" stroke="currentColor" strokeWidth="2.5" />
        <path d="m23 10 6-4v16l-6 4Z" />
      </g>
      <g
        className="brand-glyph-converge"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 6h5l10 10h7M5 16h22M5 26h5l10-10" />
      </g>
      <g className="brand-glyph-trialog" fill="currentColor">
        <path d="M7 4h21v5H12l-5 3ZM3 13h21v5H8l-5 3ZM7 22h21v5H12l-5 3Z" />
      </g>
      <g className="brand-glyph-forum" stroke="currentColor" strokeWidth="2.8">
        <rect x="3" y="4" width="17" height="9" rx="3" />
        <rect x="12" y="11" width="17" height="10" rx="3" />
        <rect x="3" y="19" width="17" height="9" rx="3" />
      </g>
      <g className="brand-glyph-chord" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
        {[9, 16, 23].map((y) => (
          <path key={y} d={`M4 ${y}c4-5 8-5 12 0s8 5 12 0`} />
        ))}
      </g>
      <g className="brand-glyph-m-cut" fill="currentColor">
        <path d="M3 27V8l7-4 6 10L22 4l7 4v19h-7V15l-6 9-6-9v12Z" />
      </g>
      <g className="brand-glyph-m-join" fill="currentColor">
        <path d="M3 27V12c0-5 3-8 7.5-8 2.5 0 4.5 1 5.5 3 1-2 3-3 5.5-3C26 4 29 7 29 12v15h-5V12c0-4-5-4-5 0v15l-3-3-3 3V12c0-4-5-4-5 0v15Z" />
      </g>
      <g className="brand-glyph-m-counter" fill="currentColor" fillRule="evenodd">
        <path d="M4 3h19l6 6v20H10l-6-6ZM8 24V9h4l4 6 4-6h4v15h-4v-8l-4 6-4-6v8Z" />
      </g>
    </svg>
  )
}

export function BrandLockup({
  symbol,
  wordmark,
}: {
  readonly symbol?: SymbolVariant
  readonly wordmark?: WordmarkVariant
}) {
  return (
    <span className="brand-lockup" data-magi-wordmark={wordmark}>
      <BrandSymbol variant={symbol} />
      <span className="brand-name">magi</span>
    </span>
  )
}
