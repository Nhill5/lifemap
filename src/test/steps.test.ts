import { describe, it, expect } from 'vitest'
import { groupSteps, stepDateLabel, nextSortOrder, stepsNotReady, type StepLike } from '@/lib/steps'

let n = 0
const step = (p: Partial<StepLike>): StepLike => ({
  id: String(++n), title: 't', target_date: null, done_at: null, status: 'active',
  sort_order: 0, created_at: `2026-12-0${n % 9 + 1}T00:00:00Z`, ...p,
})

describe('groupSteps', () => {
  it('puts dated steps in next, soonest first', () => {
    const a = step({ target_date: '2027-01-25' }), b = step({ target_date: '2027-01-04' })
    expect(groupSteps([a, b]).next.map(s => s.id)).toEqual([b.id, a.id])
  })

  it('puts undated steps in later, in manual order', () => {
    const a = step({ sort_order: 2 }), b = step({ sort_order: 1 })
    expect(groupSteps([a, b]).later.map(s => s.id)).toEqual([b.id, a.id])
  })

  it('moves done steps out of next and later, newest first', () => {
    const old = step({ status: 'achieved', done_at: '2026-12-01T10:00:00Z', target_date: '2026-12-07' })
    const recent = step({ status: 'achieved', done_at: '2026-12-10T10:00:00Z' })
    const g = groupSteps([old, recent])
    expect(g.next).toEqual([])
    expect(g.later).toEqual([])
    expect(g.done.map(s => s.id)).toEqual([recent.id, old.id])
  })

  it('leaves dropped steps out entirely', () => {
    const g = groupSteps([step({ status: 'abandoned' })])
    expect(g.next.length + g.later.length + g.done.length).toBe(0)
  })
})

describe('stepDateLabel', () => {
  const today = '2026-12-14'
  it('reads relative for today and tomorrow', () => {
    expect(stepDateLabel('2026-12-14', today).text).toBe('today')
    expect(stepDateLabel('2026-12-15', today).text).toBe('tomorrow')
  })
  it('reads "by" for future dates', () => {
    expect(stepDateLabel('2027-01-04', today)).toEqual({ text: 'by Jan 4', past: false })
  })
  it('reads "was due" for past dates', () => {
    expect(stepDateLabel('2026-12-07', today)).toEqual({ text: 'was due Dec 7', past: true })
  })
})

describe('nextSortOrder', () => {
  it('appends after the highest order', () => {
    expect(nextSortOrder([{ sort_order: 3 }, { sort_order: 1 }])).toBe(4)
    expect(nextSortOrder([])).toBe(1)
  })
})

describe('stepsNotReady', () => {
  it('recognises the database not knowing the step type yet', () => {
    expect(stepsNotReady({ code: '22P02', message: 'invalid input value for enum sub_goal_type: "step"' })).toBe(true)
  })
  it('recognises the missing step columns', () => {
    expect(stepsNotReady({ code: 'PGRST204', message: "Could not find the 'target_date' column of 'sub_goals'" })).toBe(true)
  })
  it('treats other errors and no error as ready', () => {
    expect(stepsNotReady({ code: '42501', message: 'permission denied' })).toBe(false)
    expect(stepsNotReady(null)).toBe(false)
  })
})
