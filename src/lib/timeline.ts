/* ------------------------------------------------------------------ */
/*  Timeline geometry — pure math for the Day view's time canvas.       */
/*                                                                      */
/*  The Day view is a continuous canvas, not a stack of hour rows: a     */
/*  block's top is its start time and its height is its duration, so     */
/*  the timeline tells the truth about the shape of a day. Overlapping   */
/*  blocks sit side by side so a conflict is visible instead of hidden.  */
/* ------------------------------------------------------------------ */

/** Canvas scale. 64px per hour keeps a 30-min block readable on mobile. */
export const PX_PER_HOUR = 64
export const PX_PER_MIN = PX_PER_HOUR / 60

/** Drag/resize granularity. */
export const SNAP_MIN = 15

/** Shortest block the canvas can render legibly; drives min height AND the
 *  overlap test, so two blocks that *look* overlapped are laid out as such. */
export const MIN_VISUAL_MIN = 25

/** Outer bounds of the canvas — the day never scrolls past these. */
export const HOUR_START = 5
export const HOUR_END = 24

export const minToPx = (min: number) => min * PX_PER_MIN
export const pxToMin = (px: number) => px / PX_PER_MIN

/** Round to the nearest SNAP_MIN step, clamped into the day. */
export function snap(min: number): number {
  const r = Math.round(min / SNAP_MIN) * SNAP_MIN
  return Math.max(0, Math.min(24 * 60 - SNAP_MIN, r))
}

export interface Span {
  startMin: number
  /** Exclusive end. Untimed blocks never reach the canvas, so this is always set. */
  endMin: number
}

export interface Placed<T> extends Span {
  item: T
  /** 0-based column within its overlap cluster. */
  col: number
  /** How many columns the cluster needs — the block's width is 1/cols. */
  cols: number
}

/**
 * Column-pack overlapping spans so concurrent blocks render side by side.
 *
 * Spans are grouped into clusters (runs of mutually-reachable overlaps); within
 * a cluster each span takes the lowest column free at its start. Every span in
 * a cluster shares the cluster's column count so the row edges line up.
 */
export function packOverlaps<T>(items: T[], spanOf: (t: T) => Span): Placed<T>[] {
  const spans = items
    .map(item => {
      const s = spanOf(item)
      return {
        item,
        startMin: s.startMin,
        // Treat a very short block as MIN_VISUAL_MIN tall for collision purposes.
        endMin: Math.max(s.endMin, s.startMin + MIN_VISUAL_MIN),
        trueEnd: s.endMin,
      }
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin)

  const out: Placed<T>[] = []
  // `padEnd` is the inflated end used for collision tests; `endMin` on the
  // emitted Placed stays the block's true end so the render is honest.
  let cluster: (Placed<T> & { padEnd: number })[] = []
  let clusterEnd = -Infinity

  const flush = () => {
    if (!cluster.length) return
    const cols = Math.max(...cluster.map(p => p.col)) + 1
    for (const { padEnd: _padEnd, ...p } of cluster) out.push({ ...p, cols })
    cluster = []
    clusterEnd = -Infinity
  }

  for (const s of spans) {
    // A gap with nothing running closes the cluster.
    if (s.startMin >= clusterEnd) flush()

    const taken = new Set(cluster.filter(p => p.padEnd > s.startMin).map(p => p.col))
    let col = 0
    while (taken.has(col)) col++

    cluster.push({ item: s.item, startMin: s.startMin, endMin: s.trueEnd, padEnd: s.endMin, col, cols: 1 })
    clusterEnd = Math.max(clusterEnd, s.endMin)
  }
  flush()

  return out
}

/**
 * The hours the canvas should show: the active part of the day plus an hour of
 * breathing room, always including "now" on today, never shorter than 6 hours.
 */
export function visibleHourRange(
  spans: Span[],
  opts: { nowMin?: number | null } = {},
): { from: number; to: number } {
  const { nowMin = null } = opts

  let lo = spans.length ? Math.min(...spans.map(s => Math.floor(s.startMin / 60))) - 1 : 8
  let hi = spans.length ? Math.max(...spans.map(s => Math.ceil(s.endMin / 60))) + 1 : 18

  if (nowMin !== null) {
    lo = Math.min(lo, Math.floor(nowMin / 60))
    hi = Math.max(hi, Math.floor(nowMin / 60) + 2)
  }

  // The window normally starts no earlier than HOUR_START, but anything planned
  // (or "now") before then pulls it back, down to midnight. Otherwise early
  // blocks would be drawn above the canvas.
  const earliest = Math.min(
    HOUR_START,
    ...spans.map(s => Math.floor(s.startMin / 60)),
    ...(nowMin !== null ? [Math.floor(nowMin / 60)] : []),
  )
  const floor = Math.max(0, earliest)

  lo = Math.max(floor, lo)
  hi = Math.min(HOUR_END, Math.max(hi, lo + 6))
  // Re-clamp lo in case the 6-hour floor pushed hi past HOUR_END.
  lo = Math.max(floor, Math.min(lo, hi - 6))

  return { from: lo, to: hi }
}

/** "9 AM" / "12 PM" — the gutter label for an hour line. */
export function formatHourLabel(h: number): string {
  const hour = h % 24
  if (hour === 0) return '12 AM'
  if (hour === 12) return '12 PM'
  return hour > 12 ? `${hour - 12} PM` : `${hour} AM`
}
