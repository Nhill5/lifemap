import { describe, it, expect } from 'vitest'
import { isPastDeadline, achievementWeight, achievedLine, pastDeadlineLine } from '@/lib/goalLifecycle'

describe('isPastDeadline', () => {
  it('is true only for active goals whose deadline is before today', () => {
    expect(isPastDeadline({ status: 'active', deadline: '2026-12-01' }, '2026-12-15')).toBe(true)
    expect(isPastDeadline({ status: 'active', deadline: '2026-12-15' }, '2026-12-15')).toBe(false)
    expect(isPastDeadline({ status: 'active', deadline: null }, '2026-12-15')).toBe(false)
    expect(isPastDeadline({ status: 'achieved', deadline: '2026-01-01' }, '2026-12-15')).toBe(false)
  })
})

describe('achievementWeight', () => {
  it('starts at a full bloom and grows with earlier attempts, capped', () => {
    expect(achievementWeight(0)).toBe(3)
    expect(achievementWeight(2)).toBe(5)
    expect(achievementWeight(10)).toBe(6)
    expect(achievementWeight(-1)).toBe(3)
  })
})

describe('copy', () => {
  it('names the goal and the comeback when there were earlier attempts', () => {
    expect(achievedLine('Bench 225', 0)).toContain('Bench 225')
    expect(achievedLine('Bench 225', 2)).toContain('3 times')
  })
  it('never says failed', () => {
    expect(pastDeadlineLine('2026-12-01').toLowerCase()).not.toContain('fail')
  })
})
