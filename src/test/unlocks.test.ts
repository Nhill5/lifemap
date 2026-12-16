import { describe, it, expect } from 'vitest'
import { earnedFeatures, daysToGo, crossedToday } from '@/lib/unlocks'

describe('earnedFeatures', () => {
  it('opens Week at 5 committed days and Life GPA at 10', () => {
    expect(earnedFeatures(0)).toEqual([])
    expect(earnedFeatures(4)).toEqual([])
    expect(earnedFeatures(5)).toEqual(['week_zoom'])
    expect(earnedFeatures(12)).toEqual(['week_zoom', 'life_gpa'])
  })
})

describe('daysToGo', () => {
  it('counts down and never goes negative', () => {
    expect(daysToGo('week_zoom', 3)).toBe(2)
    expect(daysToGo('week_zoom', 9)).toBe(0)
    expect(daysToGo('life_gpa', 9)).toBe(1)
  })
})

describe('crossedToday', () => {
  const dates = ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15']
  it('is true when the threshold day is today', () => {
    expect(crossedToday('week_zoom', dates, '2026-12-15')).toBe(true)
  })
  it('is false for a user who crossed it earlier (granted quietly)', () => {
    expect(crossedToday('week_zoom', [...dates, '2026-12-16'], '2026-12-16')).toBe(false)
  })
  it('is false when not yet crossed', () => {
    expect(crossedToday('life_gpa', dates, '2026-12-15')).toBe(false)
  })
})
