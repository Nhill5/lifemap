import { describe, it, expect } from 'vitest'
import { groupByDay } from '@/lib/activity'

// Local-time ISO strings so the test reads the same in any timezone
const at = (d: string, t = '10:00') => new Date(`${d}T${t}:00`).toISOString()

describe('groupByDay', () => {
  const today = '2026-12-14'

  it('groups same-day items together, newest day first', () => {
    const items = [
      { id: 'a', created_at: at('2026-12-14', '09:14') },
      { id: 'b', created_at: at('2026-12-13', '20:40') },
      { id: 'c', created_at: at('2026-12-14', '08:02') },
    ]
    const g = groupByDay(items, today)
    expect(g.map(x => x.items.map(i => i.id))).toEqual([['a', 'c'], ['b']])
  })

  it('labels today and yesterday by name', () => {
    const g = groupByDay([{ created_at: at('2026-12-14') }, { created_at: at('2026-12-13') }], today)
    expect(g.map(x => x.label)).toEqual(['Today', 'Yesterday'])
  })

  it('labels older days with weekday and date', () => {
    expect(groupByDay([{ created_at: at('2026-12-07') }], today)[0].label).toBe('Mon, Dec 7')
  })

  it('returns nothing for no items', () => {
    expect(groupByDay([], today)).toEqual([])
  })
})
