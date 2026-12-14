import { describe, it, expect } from 'vitest'
import { bucketFill, fillStatus, fillSummary, weekElapsedPct } from '@/lib/fill'

describe('weekElapsedPct', () => {
  it('counts Monday as the first of seven days', () => {
    expect(weekElapsedPct('2026-12-14')).toBe(14)   // Monday
  })
  it('counts Sunday as the whole week', () => {
    expect(weekElapsedPct('2026-12-20')).toBe(100)  // Sunday
  })
})

describe('fillStatus', () => {
  it('treats a small gap as on pace', () => {
    expect(fillStatus(71, 70)).toEqual({ status: 'on', statusLabel: 'On pace' })
  })
  it('labels ahead and behind with the gap', () => {
    expect(fillStatus(62, 55)).toEqual({ status: 'ahead', statusLabel: 'Ahead 7%' })
    expect(fillStatus(64, 72)).toEqual({ status: 'behind', statusLabel: 'Behind 8%' })
  })
  it('has no status without a pace line', () => {
    expect(fillStatus(40, null).status).toBe('idle')
  })
})

describe('bucketFill', () => {
  const today = '2026-12-16' // Wednesday, 3/7 of the week

  it('prefers outcome pace when the goal has data', () => {
    const f = bucketFill({ goalPace: { hasData: true, pct: 62, expectedPct: 55 }, weekDone: 0, weekTarget: 4, today })
    expect(f).toMatchObject({ source: 'goal', pct: 62, pace: 55, status: 'ahead' })
  })

  it('falls back to this week’s sessions', () => {
    const f = bucketFill({ goalPace: { hasData: false, pct: 0, expectedPct: 0 }, weekDone: 1, weekTarget: 4, today })
    expect(f).toMatchObject({ source: 'week', pct: 25, pace: 43, status: 'behind' })
  })

  it('caps an over-delivered week at full', () => {
    expect(bucketFill({ goalPace: null, weekDone: 6, weekTarget: 4, today }).pct).toBe(100)
  })

  it('is empty and idle with nothing to measure', () => {
    expect(bucketFill({ goalPace: null, weekDone: 0, weekTarget: 0, today })).toMatchObject({ source: 'none', pct: 0, pace: null, status: 'idle' })
  })
})

describe('fillSummary', () => {
  const f = (pct: number, pace: number | null) => bucketFill({ goalPace: pace == null ? null : { hasData: true, pct, expectedPct: pace }, weekDone: 0, weekTarget: 0, today: '2026-12-14' })

  it('counts on-pace buckets and names the one furthest behind', () => {
    const s = fillSummary([
      { name: 'Fitness', fill: f(62, 55) },
      { name: 'School', fill: f(64, 72) },
      { name: 'Hobby', fill: f(22, 45) },
      { name: 'Looks', fill: f(0, null) },
    ])
    expect(s).toEqual({ line: '1 of 3 on pace', needsYou: 'Hobby' })
  })

  it('nudges setup when nothing is tracked', () => {
    expect(fillSummary([{ name: 'Work', fill: f(0, null) }]).needsYou).toBeNull()
  })
})
