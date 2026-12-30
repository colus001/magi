export interface ConversationScrollMetrics {
  readonly offset: number
  readonly contentHeight: number
  readonly viewportHeight: number
}

const sameGeometry = (left: ConversationScrollMetrics, right: ConversationScrollMetrics) =>
  Math.abs(left.contentHeight - right.contentHeight) < 1 && Math.abs(left.viewportHeight - right.viewportHeight) < 1

export const createConversationScroll = (options: {
  readonly scrollToOffset: (offset: number, animated: boolean) => void
  readonly onFollowingChange: (following: boolean) => void
  readonly requestFrame?: (callback: () => void) => number
  readonly cancelFrame?: (id: number) => void
}) => {
  const requestFrame = options.requestFrame ?? requestAnimationFrame
  const cancelFrame = options.cancelFrame ?? cancelAnimationFrame
  let following = true
  let contentHeight = 0
  let viewportHeight = 0
  let offset = 0
  let lastScroll: ConversationScrollMetrics | undefined
  let target: ConversationScrollMetrics | undefined
  let alignmentFrame: number | undefined
  let gestureFrame: number | undefined
  let dragging = false
  let momentum = false
  let allowMomentum = false
  let animate = false

  const setFollowing = (value: boolean) => {
    if (following === value) return
    following = value
    options.onFollowingChange(value)
  }
  const cancelAlignment = () => {
    if (alignmentFrame !== undefined) cancelFrame(alignmentFrame)
    alignmentFrame = undefined
    animate = false
  }
  const cancelGestureFrame = () => {
    if (gestureFrame !== undefined) cancelFrame(gestureFrame)
    gestureFrame = undefined
  }
  const align = (animated = false) => {
    if (!following || dragging || momentum || viewportHeight <= 0 || contentHeight <= 0) return
    animate ||= animated
    if (alignmentFrame !== undefined) return
    alignmentFrame = requestFrame(() => {
      alignmentFrame = undefined
      const animated = animate
      animate = false
      if (!following || dragging || momentum || viewportHeight <= 0 || contentHeight <= 0) return
      const destination = { offset: Math.max(0, contentHeight - viewportHeight), contentHeight, viewportHeight }
      if (Math.abs(offset - destination.offset) < 1) {
        target = undefined
        return
      }
      target = destination
      allowMomentum = false
      // Native content extent includes virtualized spacers. Re-align when their
      // estimates resolve; scrollToEnd's average last-cell estimate is not enough.
      options.scrollToOffset(destination.offset, animated)
    })
  }
  const scroll = (next: ConversationScrollMetrics) => {
    const previous = lastScroll
    lastScroll = next
    offset = next.offset
    if (next.viewportHeight <= 0) return
    if (!dragging && !momentum && target) {
      if (sameGeometry(next, target) && Math.abs(next.offset - target.offset) < 1) target = undefined
      return
    }
    // Geometry corrections and queued programmatic scrolls are not user intent.
    // Unmarked movement with stable geometry also covers accessibility/trackpad scrolling.
    const userMovement =
      dragging ||
      momentum ||
      (alignmentFrame === undefined &&
        gestureFrame === undefined &&
        previous &&
        sameGeometry(previous, next) &&
        sameGeometry(next, { offset, contentHeight, viewportHeight }) &&
        Math.abs(next.offset - previous.offset) >= 1)
    if (userMovement) setFollowing(next.contentHeight - next.offset - next.viewportHeight < 80)
  }
  const reset = (animated = false) => {
    cancelAlignment()
    cancelGestureFrame()
    dragging = false
    momentum = false
    allowMomentum = false
    target = undefined
    setFollowing(true)
    align(animated)
  }

  return {
    reset,
    layout: (height: number) => {
      viewportHeight = height
      align()
    },
    contentSize: (height: number) => {
      contentHeight = height
      align()
    },
    scroll,
    beginDrag: () => {
      cancelAlignment()
      cancelGestureFrame()
      target = undefined
      dragging = true
      momentum = false
      allowMomentum = true
    },
    endDrag: (metrics: ConversationScrollMetrics) => {
      scroll(metrics)
      dragging = false
      cancelGestureFrame()
      gestureFrame = requestFrame(() => {
        gestureFrame = undefined
        if (!momentum) {
          allowMomentum = false
          align()
        }
      })
    },
    beginMomentum: () => {
      if (!allowMomentum) return
      cancelAlignment()
      cancelGestureFrame()
      momentum = true
    },
    endMomentum: (metrics: ConversationScrollMetrics) => {
      scroll(metrics)
      momentum = false
      allowMomentum = false
      align()
    },
    dispose: () => {
      cancelAlignment()
      cancelGestureFrame()
      dragging = false
      momentum = false
      allowMomentum = false
      target = undefined
    },
  }
}
