import { expect, test } from "vitest"
import { createConversationScroll, type ConversationScrollMetrics } from "../src/conversation-scroll"

const fixture = () => {
  let nextFrame = 0
  const frames = new Map<number, () => void>()
  const movements: Array<{ offset: number; animated: boolean }> = []
  const following: boolean[] = []
  const scroll = createConversationScroll({
    scrollToOffset: (offset, animated) => movements.push({ offset, animated }),
    onFollowingChange: (value) => following.push(value),
    requestFrame: (callback) => {
      const id = ++nextFrame
      frames.set(id, callback)
      return id
    },
    cancelFrame: (id) => {
      frames.delete(id)
    },
  })
  return {
    scroll,
    movements,
    following,
    frame: () => {
      const callbacks = [...frames.values()]
      frames.clear()
      callbacks.forEach((callback) => callback())
    },
    pending: () => frames.size,
  }
}
const metrics = (offset: number, contentHeight = 4000, viewportHeight = 600): ConversationScrollMetrics => ({
  offset,
  contentHeight,
  viewportHeight,
})

test("waits for viewport/content and aligns at actual native extent instead of a last-row estimate", () => {
  const f = fixture()
  f.scroll.reset()
  f.scroll.contentSize(4000)
  expect(f.pending()).toBe(0)
  f.scroll.layout(600)
  f.scroll.scroll(metrics(0))
  expect(f.movements).toEqual([])
  f.frame()
  expect(f.movements).toEqual([{ offset: 3400, animated: false }])
  f.scroll.scroll(metrics(1600))
  expect(f.following).toEqual([])
  f.scroll.scroll(metrics(3400))
  f.scroll.contentSize(14000)
  f.scroll.scroll(metrics(3400, 14000))
  f.frame()
  expect(f.movements.at(-1)).toEqual({ offset: 13400, animated: false })
  expect(f.following).toEqual([])
})

test("coalesces delayed Markdown/virtualized measurement and ignores stale layout scroll events", () => {
  const f = fixture()
  f.scroll.layout(600)
  f.scroll.contentSize(2000)
  f.scroll.contentSize(12000)
  f.scroll.layout(500)
  f.scroll.scroll(metrics(0, 2000, 600))
  expect(f.pending()).toBe(1)
  f.frame()
  expect(f.movements).toEqual([{ offset: 11500, animated: false }])
  f.scroll.scroll(metrics(8000, 12000, 500))
  expect(f.following).toEqual([])
  f.scroll.scroll(metrics(11500, 12000, 500))
  f.scroll.contentSize(12500)
  f.frame()
  expect(f.movements.at(-1)?.offset).toBe(12000)
})

test("a user drag cancels queued alignment and preserves older history across snapshots and layout changes", () => {
  const f = fixture()
  f.scroll.layout(600)
  f.scroll.contentSize(4000)
  f.scroll.beginDrag()
  f.scroll.scroll(metrics(1600))
  f.scroll.endDrag(metrics(1600))
  f.frame()
  f.frame()
  expect(f.movements).toEqual([])
  expect(f.following).toEqual([false])
  f.scroll.contentSize(9000)
  f.scroll.layout(500)
  f.scroll.scroll(metrics(1610, 9000, 500))
  f.frame()
  expect(f.movements).toEqual([])
  expect(f.following).toEqual([false])
})

test("keeps user momentum distinct from programmatic movement", () => {
  const f = fixture()
  f.scroll.layout(600)
  f.scroll.contentSize(4000)
  f.scroll.beginDrag()
  f.scroll.scroll(metrics(3380))
  f.scroll.endDrag(metrics(3380))
  f.scroll.beginMomentum()
  f.frame()
  expect(f.movements).toEqual([])
  f.scroll.scroll(metrics(2600))
  f.scroll.endMomentum(metrics(2000))
  f.frame()
  expect(f.following).toEqual([false])
  expect(f.movements).toEqual([])
  f.scroll.reset(true)
  f.frame()
  expect(f.movements).toEqual([{ offset: 3400, animated: true }])
  f.scroll.beginMomentum()
  f.scroll.scroll(metrics(2700))
  f.scroll.endMomentum(metrics(3400))
  expect(f.following).toEqual([false, true])
})

test("returning to the bottom resumes following, including viewport changes", () => {
  const f = fixture()
  f.scroll.layout(600)
  f.scroll.contentSize(4000)
  f.scroll.beginDrag()
  f.scroll.scroll(metrics(1000))
  f.scroll.endDrag(metrics(1000))
  f.frame()
  f.scroll.beginDrag()
  f.scroll.endDrag(metrics(3380))
  f.frame()
  f.frame()
  expect(f.following).toEqual([false, true])
  expect(f.movements.at(-1)?.offset).toBe(3400)
  f.scroll.scroll(metrics(3400))
  f.scroll.layout(300)
  f.frame()
  expect(f.movements.at(-1)).toEqual({ offset: 3700, animated: false })
})

test("explicit re-entry resets following without resetting cached conversation data", () => {
  const f = fixture()
  f.scroll.layout(600)
  f.scroll.contentSize(4000)
  f.scroll.beginDrag()
  f.scroll.endDrag(metrics(1000))
  f.frame()
  f.scroll.reset()
  f.frame()
  expect(f.following).toEqual([false, true])
  expect(f.movements).toEqual([{ offset: 3400, animated: false }])
})

test("stable-geometry accessibility scrolling changes intent, but geometry corrections do not", () => {
  const f = fixture()
  f.scroll.layout(600)
  f.scroll.contentSize(4000)
  f.frame()
  f.scroll.scroll(metrics(3400))
  f.scroll.scroll(metrics(1600))
  expect(f.following).toEqual([false])
  f.scroll.scroll(metrics(3400))
  expect(f.following).toEqual([false, true])
  f.scroll.contentSize(5000)
  f.scroll.scroll(metrics(3400, 5000))
  expect(f.following).toEqual([false, true])
  f.frame()
  expect(f.movements.at(-1)?.offset).toBe(4400)
})

test("short/empty content, no-op jumps, and disposal do not leave pending scrolls", () => {
  const f = fixture()
  f.scroll.layout(600)
  f.scroll.contentSize(0)
  expect(f.pending()).toBe(0)
  f.scroll.contentSize(200)
  f.frame()
  f.scroll.scroll(metrics(0, 200))
  f.scroll.reset()
  f.frame()
  expect(f.movements).toEqual([])
  f.scroll.contentSize(5000)
  f.scroll.layout(0)
  f.frame()
  expect(f.movements).toEqual([])
  f.scroll.layout(600)
  f.scroll.dispose()
  f.frame()
  expect(f.movements).toEqual([])
  expect(f.pending()).toBe(0)
})
