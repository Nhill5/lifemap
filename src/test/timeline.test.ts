import { describe, it, expect } from 'vitest'
import { packOverlaps, visibleHourRange, snap, MIN_VISUAL_MIN, type Span } from '@/lib/timeline'

const span = (startMin: number, endMin: number): Span => ({ startMin, endMin })
const at = (h: number, m = 0) => h * 60 + m

/** Layout helper: pack plain spans and report [col, cols] per input order. */
function pack(spans: Span[]) {
  const placed = packOverlaps(spans, s => s)
  return spans.map(s => {
    const p = placed.find(x => x.item === s)!
    return { col: p.col, cols: p.cols }
  })
}

describe('packOverlaps', () => {
  it('gives sequential blocks a single full-width column', () => {
    const a = span(at(9), at(10))
    const b = span(at(10), at(11))
    expect(pack([a, b])).toEqual([{ col: 0, cols: 1 }, { col: 0, cols: 1 }])
  })

  it('puts two concurrent blocks side by side', () => {
    const a = span(at(9), at(11))
    const b = span(at(9, 30), at(10))
    expect(pack([a, b])).toEqual([{ col: 0, cols: 2 }, { col: 1, cols: 2 }])
  })

  it('shares one column count across a whole overlap cluster', () => {
    // a overlaps b, b overlaps c, a does not overlap c — still one cluster.
    const a = span(at(9), at(10))
    const b = span(at(9, 30), at(11))
    const c = span(at(10, 30), at(12))
    const [pa, pb, pc] = pack([a, b, c])
    expect(pa.cols).toBe(2)
    expect(pb.cols).toBe(2)
    expect(pc.cols).toBe(2)
    expect(pa.col).toBe(0)
    expect(pb.col).toBe(1)
    // c is free to reuse column 0 — a has already ended.
    expect(pc.col).toBe(0)
  })

  it('reuses a column once the earlier block ends, in a new cluster', () => {
    const a = span(at(9), at(10))
    const b = span(at(9), at(10))
    const c = span(at(14), at(15))
    const [, , pc] = pack([a, b, c])
    // c stands alone after the gap, so its cluster needs one column.
    expect(pc).toEqual({ col: 0, cols: 1 })
  })

  it('treats a sub-minimum block as MIN_VISUAL_MIN tall when testing overlap', () => {
    // 9:00–9:05 renders at minimum height, so it visually collides with 9:15.
    const a = span(at(9), at(9, 5))
    const b = span(at(9, 15), at(10))
    expect(at(9, 5) + MIN_VISUAL_MIN).toBeGreaterThan(at(9, 15))
    expect(pack([a, b])).toEqual([{ col: 0, cols: 2 }, { col: 1, cols: 2 }])
  })

  it('preserves the true end time, not the inflated one', () => {
    const a = span(at(9), at(9, 5))
    const [p] = packOverlaps([a], s => s)
    expect(p.endMin).toBe(at(9, 5))
  })

  it('handles an empty day', () => {
    expect(packOverlaps([], (s: Span) => s)).toEqual([])
  })
})

describe('visibleHourRange', () => {
  it('pads an hour either side of the day\'s blocks', () => {
    expect(visibleHourRange([span(at(9), at(10))])).toEqual({ from: 8, to: 14 })
  })

  it('never shows a window shorter than six hours', () => {
    const { from, to } = visibleHourRange([span(at(12), at(12, 30))])
    expect(to - from).toBeGreaterThanOrEqual(6)
  })

  it('always includes now on today', () => {
    const { from, to } = visibleHourRange([span(at(9), at(10))], { nowMin: at(21) })
    expect(from).toBeLessThanOrEqual(9)
    expect(to).toBeGreaterThanOrEqual(22)
  })

  it('stays inside the day bounds for a late block', () => {
    const { from, to } = visibleHourRange([span(at(23), at(23, 59))])
    expect(to).toBeLessThanOrEqual(24)
    expect(from).toBeGreaterThanOrEqual(5)
    expect(to - from).toBeGreaterThanOrEqual(6)
  })

  it('reaches back to midnight for blocks in the small hours', () => {
    const { from } = visibleHourRange([span(at(0), at(1, 30)), span(at(1, 30), at(2))])
    expect(from).toBe(0)
  })

  it('reaches back for "now" in the small hours', () => {
    expect(visibleHourRange([span(at(9), at(10))], { nowMin: at(2, 15) }).from).toBe(2)
  })

  it('keeps the usual 5 AM floor when nothing is that early', () => {
    expect(visibleHourRange([span(at(5, 30), at(6))]).from).toBe(5)
  })

  it('falls back to a working-day window when nothing is planned', () => {
    expect(visibleHourRange([])).toEqual({ from: 8, to: 18 })
  })
})

describe('snap', () => {
  it('rounds to the nearest quarter hour', () => {
    expect(snap(at(9, 7))).toBe(at(9, 0))
    expect(snap(at(9, 8))).toBe(at(9, 15))
    expect(snap(at(9, 38))).toBe(at(9, 45))
  })

  it('clamps into the day', () => {
    expect(snap(-30)).toBe(0)
    expect(snap(at(25))).toBe(at(23, 45))
  })
})
