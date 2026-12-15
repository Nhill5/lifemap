import { describe, it, expect } from 'vitest'
import { agentMarks, type MarkAction } from '@/lib/provenance'

const D = '2026-12-14'
const block = (p: Record<string, unknown>) => ({ date: D, start_time: '14:00', end_time: '15:30', ...p })
const act = (changes: MarkAction['changes'], extra: Partial<MarkAction> = {}): MarkAction =>
  ({ summary: 's', undone_at: null, api_keys: { name: 'Muse' }, changes, ...extra })

describe('agentMarks', () => {
  it('marks a block the assistant created', () => {
    const m = agentMarks([act([{ table: 'blocks', id: 'b1', before: null, after: block({}) }])], D)
    expect([...m.created.keys()]).toEqual(['b1'])
    expect(m.created.get('b1')).toBe('Muse')
  })

  it('records a time move with the old start and end', () => {
    const m = agentMarks([act([{ table: 'blocks', id: 'b1', before: block({}), after: block({ start_time: '15:00', end_time: '16:30' }) }])], D)
    expect(m.moved).toEqual([{ id: 'b1', who: 'Muse', fromStart: '14:00', fromEnd: '15:30' }])
  })

  it('ignores undone actions', () => {
    const m = agentMarks([act([{ table: 'blocks', id: 'b1', before: null, after: block({}) }], { undone_at: '2026-12-14T10:00:00Z' })], D)
    expect(m.created.size).toBe(0)
  })

  it('ignores other tables and other days', () => {
    const m = agentMarks([
      act([{ table: 'tasks', id: 't1', before: null, after: { title: 'x' } }]),
      act([{ table: 'blocks', id: 'b2', before: block({ date: '2026-12-13' }), after: block({ date: '2026-12-13', start_time: '09:00' }) }]),
    ], D)
    expect(m.created.size).toBe(0)
    expect(m.moved).toEqual([])
  })

  it('does not draw a ghost when only the title changed', () => {
    const m = agentMarks([act([{ table: 'blocks', id: 'b1', before: block({ title: 'a' }), after: block({ title: 'b' }) }])], D)
    expect(m.moved).toEqual([])
  })

  it('keeps only the oldest origin when a block was moved twice', () => {
    // actions arrive newest first
    const m = agentMarks([
      act([{ table: 'blocks', id: 'b1', before: block({ start_time: '15:00', end_time: '16:30' }), after: block({ start_time: '16:00', end_time: '17:30' }) }]),
      act([{ table: 'blocks', id: 'b1', before: block({}), after: block({ start_time: '15:00', end_time: '16:30' }) }]),
    ], D)
    expect(m.moved).toEqual([{ id: 'b1', who: 'Muse', fromStart: '14:00', fromEnd: '15:30' }])
  })
  it('drops a ghost when the moved block is gone, dropped or back in its old spot', () => {
    const moves = [
      act([{ table: 'blocks', id: 'gone', before: block({}), after: block({ start_time: '15:00' }) }]),
      act([{ table: 'blocks', id: 'dropped', before: block({}), after: block({ start_time: '15:00' }) }]),
      act([{ table: 'blocks', id: 'back', before: block({}), after: block({ start_time: '15:00' }) }]),
      act([{ table: 'blocks', id: 'live', before: block({}), after: block({ start_time: '15:00' }) }]),
    ]
    const now = new Map([
      ['dropped', { date: D, start_time: '15:00', status: 'dropped' }],
      ['back', { date: D, start_time: '14:00', status: 'planned' }],
      ['live', { date: D, start_time: '15:00', status: 'planned' }],
    ])
    expect(agentMarks(moves, D, now).moved.map(m => m.id)).toEqual(['live'])
  })
})
