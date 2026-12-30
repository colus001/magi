import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useStickToBottomContext } from "use-stick-to-bottom"

export function EarlierTurns({
  before,
  load,
}: {
  before?: number
  load: (before: number, signal: AbortSignal) => Promise<void>
}) {
  const { scrollRef, contentRef, state } = useStickToBottomContext()
  const anchor = useRef<{ element: HTMLElement; top: number } | undefined>(undefined)
  const fetchPage = useEffectEvent(load)
  useLayoutEffect(() => {
    const viewport = scrollRef.current
    const content = contentRef.current
    if (!viewport || !content) return
    const previous = anchor.current
    if (previous?.element.isConnected && (!state.isAtBottom || state.escapedFromLock)) {
      state.scrollTop += previous.element.offsetTop - previous.top
    }
    anchor.current = undefined
    if (before === undefined) return
    const controller = new AbortController()
    let pending = false
    const check = () => {
      if (pending || !viewport.clientHeight || controller.signal.aborted) return
      const fits = viewport.scrollHeight <= viewport.clientHeight + 1
      if (!fits && (viewport.scrollTop > 240 || (state.isAtBottom && !state.escapedFromLock && viewport.scrollTop > 1)))
        return
      const first = content.querySelector<HTMLElement>(".transcript-message.is-user")
      if (first) anchor.current = { element: first, top: first.offsetTop }
      pending = true
      void fetchPage(before, controller.signal).catch(() => {
        pending = false
      })
    }
    const observer = new ResizeObserver(check)
    observer.observe(content)
    observer.observe(viewport)
    viewport.addEventListener("scroll", check, { passive: true })
    return () => {
      controller.abort()
      observer.disconnect()
      viewport.removeEventListener("scroll", check)
    }
  }, [before, scrollRef, contentRef, state])
  return null
}

// Keep measured space, but release distant Markdown, media and tool views.
export function AnswerWindow({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>()
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return
        if (entry.isIntersecting) setHeight(undefined)
        else if (!element.contains(document.activeElement) && entry.boundingClientRect.height > 0)
          setHeight(entry.boundingClientRect.height)
      },
      { root: element.closest(".conversation-viewport"), rootMargin: "1200px 0px" },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <div ref={ref} style={{ height, minWidth: 0, flexShrink: 0 }}>
      {height === undefined ? children : null}
    </div>
  )
}

export function ConversationScrollAnchor({
  restore,
}: {
  readonly restore?: { readonly top: number; readonly focusId: string }
}) {
  const { scrollRef, contentRef, state, stopScroll } = useStickToBottomContext()

  useLayoutEffect(() => {
    const viewport = scrollRef.current
    const content = contentRef.current
    if (!viewport || !content) return
    if (restore) {
      stopScroll()
      state.scrollTop = restore.top
      document.getElementById(restore.focusId)?.focus({ preventScroll: true })
    }
    let viewportHeight = viewport.clientHeight
    const ignoreViewportResizeScroll = () => {
      const height = viewport.clientHeight
      if (height !== viewportHeight && state.isAtBottom && !state.escapedFromLock)
        state.ignoreScrollToTop = state.scrollTop
      viewportHeight = height
    }
    // Native scroll clamping can precede resize observation when the composer
    // changes height. Mark it before the library interprets it as reader intent.
    viewport.addEventListener("scroll", ignoreViewportResizeScroll, { capture: true, passive: true })

    const align = () => {
      if (!state.isAtBottom || state.escapedFromLock) return
      const target = Math.max(0, state.calculatedTargetScrollTop)
      if (Math.abs(state.scrollTop - target) > 1) state.scrollTop = target
    }

    // The library's instant scroll still waits for an animation frame. Set the
    // initial position before paint, including late Markdown/image layout changes.
    // Its state setter marks this as programmatic; wheel/jump escapes stay intact.
    align()
    const observer = new ResizeObserver(align)
    observer.observe(viewport)
    observer.observe(content)

    let touch: { x: number; y: number } | undefined
    const startTouch = (event: TouchEvent) => {
      const point = event.touches.length === 1 ? event.touches[0] : undefined
      touch = point ? { x: point.clientX, y: point.clientY } : undefined
    }
    const moveTouch = (event: TouchEvent) => {
      const point = event.touches.length === 1 ? event.touches[0] : undefined
      if (!touch || !point) return
      const vertical = point.clientY - touch.y
      const horizontal = Math.abs(point.clientX - touch.x)
      // Escape before native scrolling: streaming resize observers must not
      // pull a touch reader back down while Safari is starting the gesture.
      if (vertical > 4 && vertical > horizontal && viewport.scrollHeight > viewport.clientHeight) stopScroll()
    }
    const endTouch = () => {
      touch = undefined
    }
    viewport.addEventListener("touchstart", startTouch, { passive: true })
    viewport.addEventListener("touchmove", moveTouch, { passive: true })
    viewport.addEventListener("touchend", endTouch, { passive: true })
    viewport.addEventListener("touchcancel", endTouch, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener("scroll", ignoreViewportResizeScroll, true)
      viewport.removeEventListener("touchstart", startTouch)
      viewport.removeEventListener("touchmove", moveTouch)
      viewport.removeEventListener("touchend", endTouch)
      viewport.removeEventListener("touchcancel", endTouch)
    }
  }, [scrollRef, contentRef, state, stopScroll, restore])

  return null
}
