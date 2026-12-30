import type { Components } from "streamdown"

function fitEquation(container: HTMLSpanElement | null) {
  const equation = container?.querySelector<HTMLElement>(":scope > .katex")
  if (!container || !equation) return

  const fit = () => {
    // offsetWidth reports the unzoomed width, even after a previous resize.
    const width = equation.offsetWidth
    const available = container.clientWidth
    if (width && available) equation.style.zoom = String(width > available ? (available - 1) / width : 1)
  }
  fit()
  // Zoom also changes the observed height. Apply it outside the resize callback.
  let frame = 0
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(fit)
  })
  observer.observe(container)
  observer.observe(equation)
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
  }
}

export const mathComponents = {
  span: ({ node: _node, ...props }) => (
    <span {...props} ref={props.className === "katex-display" ? fitEquation : undefined} />
  ),
} satisfies Components
