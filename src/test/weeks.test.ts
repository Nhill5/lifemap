import { describe, it, expect } from 'vitest'
import { countByWeek } from '@/lib/weeks'

describe('countByWeek', () => {
  const monday = '2026-11-30'

  it('counts done blocks into the right week, oldest first', () => {
    const out = countByWeek([
      { date: '2026-11-30', bucketId: 'a' },  // week 0, Monday
      { date: '2026-12-06', bucketId: 'a' },  // week 0, Sunday
      { date: '2026-12-14', bucketId: 'a' },  // week 2
    ], monday, 3)
    expect(out.a).toEqual([2, 0, 1])
  })

  it('keeps buckets apart and skips rows without a bucket', () => {
    const out = countByWeek([
      { date: '2026-12-01', bucketId: 'a' },
      { date: '2026-12-01', bucketId: 'b' },
      { date: '2026-12-01', bucketId: null },
    ], monday, 2)
    expect(out).toEqual({ a: [1, 0], b: [1, 0] })
  })

  it('ignores dates outside the window', () => {
    const out = countByWeek([
      { date: '2026-11-29', bucketId: 'a' },  // day before the window
      { date: '2026-12-14', bucketId: 'a' },  // week 2, outside a 2-week window
    ], monday, 2)
    expect(out).toEqual({})
  })
})
