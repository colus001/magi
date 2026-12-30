export const defaultDesign = {
  appearance: "soft",
  symbol: "m-counter",
  wordmark: "precision",
  color: "navy",
} as const

export const appearanceOptions = [
  { id: "precision", name: "Precision", description: "각진 컨트롤 · 인셋 입력면 · 정밀한 경계선" },
  { id: "monochrome", name: "Graphic", description: "굵은 제목 · 윤곽선 버블 · 오프셋 그림자" },
  { id: "soft", name: "Soft Precision", description: "둥근 형태 · 떠 있는 입력창 · 접촉 그림자" },
  { id: "quiet", name: "Quiet", description: "경계선을 덜어낸 화면 · 낮은 대비 · 편안한 집중" },
  { id: "lift", name: "Lift", description: "선명한 접촉 그림자 · 떠 있는 컨트롤 · 깊이 있는 표면" },
  { id: "frame", name: "Frame", description: "이중 프레임 · 단정한 모서리 · 구조적인 도구 영역" },
] as const
export const resolveAppearance = (value: string | null) =>
  appearanceOptions.find(({ id }) => id === value) ?? appearanceOptions[0]
