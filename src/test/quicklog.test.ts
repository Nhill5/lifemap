import { describe, it, expect } from 'vitest'
import { nextQuarter } from '@/lib/time'

const at = (h: number, m: number) => new Date(2026, 11, 14, h, m)

describe('nextQuarter', () => {
  it('rounds up to the next quarter hour', () => {
    expect(nextQuarter(at(10, 42))).toBe('10:45')
    expect(nextQuarter(at(9, 1))).toBe('09:15')
  })
  it('keeps an exact quarter', () => {
    expect(nextQuarter(at(10, 45))).toBe('10:45')
  })
  it('never runs past the end of the day', () => {
    expect(nextQuarter(at(23, 55))).toBe('23:45')
  })
})
