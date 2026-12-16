import { describe, it, expect } from 'vitest'
import {
  decideNext, localParts, weekRange, isIsoDate, isoAdd, toMin, fmt12, computePace, computeConsistency,
  rankMatches, isHHMM, checkText, checkNumber, checkDate, deriveRating, UUID_RE, stepColumns,
  mealColumns, planColumns, waterDelta, planForDateApi,
  type NextBlock, type NextInput,
} from '../../supabase/functions/agent-api/next.ts'

const at = (h: number, m = 0) => h * 60 + m
const blk = (id: string, start: string | null, end: string | null, status = 'planned', extra: Partial<NextBlock> = {}): NextBlock =>
  ({ id, title: id, start, end, status, ...extra })

function input(over: Partial<NextInput>): NextInput {
  return { nowMin: at(9), today: '2026-12-07', committed: true, blocks: [], triage: [], behind: [], ...over }
}

describe('decideNext — mirrors NowPage', () => {
  it('mid-block: keep going, with minutes left (start inclusive)', () => {
    const r = decideNext(input({ nowMin: at(9), blocks: [blk('Gym', '09:00:00', '10:00:00'), blk('Read', '11:00:00', '12:00:00')] }))
    expect(r.now?.id).toBe('Gym')
    expect(r.next?.id).toBe('Read')
    expect(r.suggestion.kind).toBe('continue')
    expect(r.suggestion.text).toContain('60 min left')
  })

  it('end is exclusive: at 10:00 the 9–10 block is over', () => {
    const r = decideNext(input({ nowMin: at(10), blocks: [blk('Gym', '09:00', '10:00')] }))
    expect(r.now).toBeNull()
  })

  it('a done current block is still "now" but no longer the suggestion', () => {
    const r = decideNext(input({
      nowMin: at(9, 30),
      blocks: [blk('Gym', '09:00', '10:00', 'done'), blk('Report', null, null, 'planned', { is_major: true })],
    }))
    expect(r.now?.id).toBe('Gym')
    expect(r.suggestion.kind).toBe('todo')
    expect(r.suggestion.ref?.id).toBe('Report')
  })

  it('missed and moved blocks never count as now or next', () => {
    const r = decideNext(input({
      nowMin: at(9, 30),
      blocks: [blk('A', '09:00', '10:00', 'missed'), blk('B', '11:00', '12:00', 'moved'), blk('C', '13:00', '14:00')],
    }))
    expect(r.now).toBeNull()
    expect(r.next?.id).toBe('C')
  })

  it('next within 15 min → get ready', () => {
    const r = decideNext(input({ nowMin: at(14, 50), blocks: [blk('Call', '15:00', '15:30')] }))
    expect(r.suggestion.kind).toBe('get_ready')
    expect(r.suggestion.text).toBe('Get ready for Call at 3pm.')
  })

  it('between blocks: a major untimed to-do beats a plain one', () => {
    const r = decideNext(input({
      nowMin: at(10),
      blocks: [blk('Lunch', '12:00', '13:00'), blk('Email', null, null), blk('Taxes', null, null, 'planned', { is_major: true })],
    }))
    expect(r.suggestion.ref?.id).toBe('Taxes')
    expect(r.reason).toContain('2h free before Lunch at 12pm')
  })

  it('under 15 min left in the day: nothing new is suggested', () => {
    // (Before a block, any gap ≤15 min is already "get ready" — end of day is the only short gap.)
    const r = decideNext(input({ nowMin: at(23, 50), blocks: [blk('Email', null, null)] }))
    expect(r.suggestion.kind).toBe('open')
  })

  it("yesterday's leftover comes after today's to-dos", () => {
    const r = decideNext(input({ triage: [blk('Essay', '18:00', '19:00')] }))
    expect(r.suggestion.kind).toBe('triage')
    const r2 = decideNext(input({ triage: [blk('Essay', '18:00', '19:00')], blocks: [blk('Email', null, null)] }))
    expect(r2.suggestion.ref?.id).toBe('Email')
  })

  it('behind sub-goal: the primary goal wins, then the biggest deficit', () => {
    const r = decideNext(input({
      behind: [
        { id: 'run', title: 'Run', bucket: 'Fitness', deficit: 3, isPrimaryGoal: false },
        { id: 'study', title: 'Study', bucket: 'School', deficit: 1, isPrimaryGoal: true },
        { id: 'piano', title: 'Piano', bucket: 'Hobby', deficit: 2, isPrimaryGoal: true },
      ],
    }))
    expect(r.suggestion.ref?.id).toBe('piano')
    expect(r.reason).toContain('2 short of its weekly target')
  })

  it('an overdue major task outranks one due today', () => {
    const r = decideNext(input({
      dueTasks: [
        { id: 't1', title: 'Due today', due_date: '2026-12-07', is_major: false },
        { id: 't2', title: 'Late', due_date: '2026-12-01', is_major: true },
        { id: 't3', title: 'Future', due_date: '2026-12-20', is_major: true },
      ],
    }))
    expect(r.suggestion.ref?.id).toBe('t2')
    expect(r.suggestion.text).toContain('overdue')
  })

  it('empty, uncommitted morning → commit the plan', () => {
    const r = decideNext(input({ nowMin: at(8), committed: false }))
    expect(r.suggestion.kind).toBe('commit')
  })

  it('empty, uncommitted afternoon → open time', () => {
    const r = decideNext(input({ nowMin: at(15), committed: false }))
    expect(r.suggestion.kind).toBe('open')
    expect(r.suggestion.text).toBe('Nothing scheduled — your time is open.')
  })
})

describe('time helpers', () => {
  it('localParts: the same instant is a different day in Chicago than UTC', () => {
    const instant = new Date('2026-12-07T03:30:00Z')   // 9:30pm Dec 6 in Chicago (CST, UTC−6)
    expect(localParts('UTC', instant)).toEqual({ date: '2026-12-07', minutes: at(3, 30) })
    expect(localParts('America/Chicago', instant)).toEqual({ date: '2026-12-06', minutes: at(21, 30) })
  })

  it('localParts: a bad timezone falls back to UTC instead of throwing', () => {
    expect(localParts('Not/AZone', new Date('2026-12-07T03:30:00Z')).date).toBe('2026-12-07')
  })

  it('weekRange is Monday–Sunday; a Sunday belongs to the week before', () => {
    expect(weekRange('2026-12-06')).toEqual({ start: '2026-11-30', end: '2026-12-06' })   // Sunday
    expect(weekRange('2026-12-07')).toEqual({ start: '2026-12-07', end: '2026-12-13' })   // Monday
  })

  it('isIsoDate rejects impossible dates; isoAdd crosses months', () => {
    expect(isIsoDate('2026-02-30')).toBe(false)
    expect(isIsoDate('2026-12-07')).toBe(true)
    expect(isIsoDate('12/07/2026')).toBe(false)
    expect(isoAdd('2026-11-30', 1)).toBe('2026-12-01')
  })

  it('toMin reads Postgres HH:MM:SS; fmt12 reads aloud', () => {
    expect(toMin('18:30:00')).toBe(at(18, 30))
    expect(fmt12(at(0))).toBe('12am')
    expect(fmt12(at(18, 5))).toBe('6:05pm')
  })
})

describe('ported math', () => {
  it('pace works for a losing goal (target below baseline)', () => {
    const p = computePace({ baseline_value: 200, target_value: 180, deadline: '2027-01-31', created_at: '2026-11-01T10:00:00Z' }, 190, '2026-12-01')
    expect(p.hasData).toBe(true)
    expect(p.pct).toBe(50)
    expect(p.onPace).toBe(true)        // 50% done, ~33% of the time gone
  })

  it('pace without a target has no data', () => {
    expect(computePace({ baseline_value: null, target_value: 10, deadline: null, created_at: '2026-11-01' }, null, '2026-12-01').hasData).toBe(false)
  })

  it('consistency only counts committed days in the window', () => {
    const c = computeConsistency({
      blocks: [
        { date: '2026-12-06', status: 'done', bucketId: 'b' },
        { date: '2026-12-06', status: 'missed', bucketId: 'b' },
        { date: '2026-12-05', status: 'done', bucketId: 'b' },     // not committed
        { date: '2026-11-01', status: 'done', bucketId: 'b' },     // outside window
      ],
      committedDates: new Set(['2026-12-06', '2026-11-01']),
      buckets: [{ id: 'b', state: 'steady' }],
      today: '2026-12-07',
    })
    expect(c.overall).toEqual({ done: 1, countable: 2, pct: 0.5 })
    expect(c.lifeGpa).toBe(2)
  })
})

describe('rankMatches — friendly references', () => {
  const items = [
    { id: '1', title: 'Gym', date: '2026-12-10' },
    { id: '2', title: 'Gym', date: '2026-12-07' },
    { id: '3', title: 'Gym class prep', date: '2026-12-07' },
    { id: '4', title: 'Read', date: '2026-12-07' },
  ]
  const today = '2026-12-07'

  it("an exact title beats a substring; today's wins a tie", () => {
    expect(rankMatches(items, 'gym', today)).toEqual({ kind: 'one', item: items[1] })
  })

  it('a unique substring resolves', () => {
    expect(rankMatches(items, 'class', today)).toEqual({ kind: 'one', item: items[2] })
  })

  it('no match → none; blank → none', () => {
    expect(rankMatches(items, 'swim', today).kind).toBe('none')
    expect(rankMatches(items, '   ', today).kind).toBe('none')
  })

  it('ambiguous → candidates, nearest first (upcoming before past)', () => {
    const r = rankMatches([
      { id: 'past', title: 'Call mom', date: '2026-12-05' },
      { id: 'soon', title: 'Call mom', date: '2026-12-08' },
      { id: 'later', title: 'Call mom', date: '2026-12-12' },
    ], 'call mom', today)
    expect(r.kind).toBe('many')
    if (r.kind === 'many') expect(r.candidates.map(c => c.id)).toEqual(['soon', 'later', 'past'])
  })

  it('undated items (tasks) with the same title are ambiguous', () => {
    expect(rankMatches([{ id: 'a', title: 'Taxes' }, { id: 'b', title: 'Taxes' }], 'taxes', today).kind).toBe('many')
  })

  it('UUID_RE tells ids from match text', () => {
    expect(UUID_RE.test('0d31fc22-74b0-4186-93af-3ec528c18075')).toBe(true)
    expect(UUID_RE.test('workout')).toBe(false)
  })
})

describe('body validation', () => {
  it('HH:MM is 24-hour and zero-padded', () => {
    expect(isHHMM('18:00')).toBe(true)
    expect(isHHMM('6:00')).toBe(false)
    expect(isHHMM('24:00')).toBe(false)
    expect(isHHMM('18:00:00')).toBe(false)
  })

  it('text, numbers and dates name the field', () => {
    expect(checkText('  ', 'title', 1, 200)).toBe("title can't be empty")
    expect(checkText('x'.repeat(201), 'title', 1, 200)).toBe('title must be at most 200 characters')
    expect(checkText(5, 'title', 1, 200)).toBe('title must be text')
    expect(checkNumber(Number.NaN, 'value')).toBe('value must be a number')
    expect(checkNumber('5', 'value')).toBe('value must be a number')
    expect(checkDate('2026-13-01', 'date')).toBe('date must be YYYY-MM-DD')
    expect(checkDate('2026-12-07', 'date')).toBeNull()
  })

  it('deriveRating: hit at target, close at 75%, else missed; no target → null', () => {
    expect(deriveRating(8, 8)).toBe('hit')
    expect(deriveRating(6, 8)).toBe('close')
    expect(deriveRating(5, 8)).toBe('missed')
    expect(deriveRating(5, null)).toBeNull()
  })
})

describe('openapi spec', () => {
  // Imported lazily so the pure-logic tests above don't depend on it.
  const load = async () => import('../../supabase/functions/agent-api/openapi.ts')
  const METHODS = ['get', 'post', 'patch', 'put', 'delete']

  it('is OpenAPI 3.1 with bearer auth and one unique operationId per operation', async () => {
    const { openapi } = await load()
    const spec = JSON.parse(JSON.stringify(openapi('https://example.test/functions/v1/agent-api')))
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers[0].url).toBe('https://example.test/functions/v1/agent-api')
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' })
    const ops = Object.values(spec.paths).flatMap((p: any) => METHODS.filter(m => p[m]).map(m => p[m]))
    const ids = ops.map((o: any) => o.operationId)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id: string) => /^[a-z][A-Za-z]+$/.test(id))).toBe(true)
  })

  it('documents exactly the routes the function serves', async () => {
    const { openapi, DOCUMENTED_ROUTES } = await load()
    const spec = openapi('https://x')
    const inSpec = Object.entries(spec.paths as Record<string, any>)
      .flatMap(([p, ops]) => METHODS.filter(m => ops[m]).map(m => `${m} ${p}`)).sort()
    expect(inSpec).toEqual(DOCUMENTED_ROUTES.map(([m, p]) => `${m} ${p}`).sort())

    // …and the router in index.ts, read as text (it's Deno code vitest can't import).
    const { readFileSync } = await import('fs')
    const src = readFileSync(new URL('../../supabase/functions/agent-api/index.ts', import.meta.url), 'utf8')
    const served = [...src.matchAll(/R\("(GET|POST|PATCH)", "([^"]+)"/g)]
      .map(m => `${m[1].toLowerCase()} ${m[2].replace(':ref', '{ref}')}`).sort()
    expect(served.length).toBeGreaterThan(15)
    expect(served).toEqual(inSpec)
  })

  it('every write documents 400/401/403/404; by-name writes document 409', async () => {
    const { openapi } = await load()
    const spec = openapi('https://x') as any
    for (const [p, ops] of Object.entries(spec.paths) as [string, any][]) {
      for (const m of ['post', 'patch']) {
        if (!ops[m]) continue
        for (const code of ['400', '401', '403', '404']) expect(ops[m].responses[code], `${m} ${p} ${code}`).toBeTruthy()
        expect(Boolean(ops[m].responses['409']), `${m} ${p} 409`).toBe(p.includes('{ref}'))
      }
    }
  })
})

describe('structure helpers', () => {
  it('recurrenceDates: matching weekdays across 57 days inclusive', async () => {
    const { recurrenceDates } = await import('../../supabase/functions/agent-api/next.ts')
    // 2026-12-07 is a Monday.
    const mwf = recurrenceDates('2026-12-07', [1, 3, 5])
    expect(mwf.slice(0, 4)).toEqual(['2026-12-07', '2026-12-09', '2026-12-11', '2026-12-14'])
    expect(mwf.at(-1)).toBe('2027-02-01')            // day 56 is a Monday — inclusive
    expect(mwf).toHaveLength(25)                      // 8 weeks × 3 + the final Monday
    expect(recurrenceDates('2026-12-07', [0, 1, 2, 3, 4, 5, 6])).toHaveLength(57)
    expect(recurrenceDates('2026-12-07', [])).toEqual([])
  })

  it('recurrenceTimes: start + duration, default an hour, wraps past midnight like the app', async () => {
    const { recurrenceTimes } = await import('../../supabase/functions/agent-api/next.ts')
    expect(recurrenceTimes('06:00:00', 45)).toEqual({ start: '06:00', end: '06:45' })
    expect(recurrenceTimes('18:30', null)).toEqual({ start: '18:30', end: '19:30' })
    expect(recurrenceTimes('23:30', 60)).toEqual({ start: '23:30', end: '00:30' })
    expect(recurrenceTimes(null, 60)).toEqual({ start: null, end: null })
  })

  it('parseDays: numbers, names, shorthands; junk is a message', async () => {
    const { parseDays } = await import('../../supabase/functions/agent-api/next.ts')
    expect(parseDays([5, 1, 3, 3])).toEqual([1, 3, 5])
    expect(parseDays(['Mon', 'wednesday', 'FRI'])).toEqual([1, 3, 5])
    expect(parseDays('weekdays')).toEqual([1, 2, 3, 4, 5])
    expect(parseDays('daily')).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(parseDays(['funday'])).toMatch(/isn't a weekday/)
    expect(parseDays([7])).toMatch(/isn't a weekday/)
    expect(parseDays([])).toMatch(/must be a list/)
  })

  it('pickSlot: requested if free, else first free, else none', async () => {
    const { pickSlot } = await import('../../supabase/functions/agent-api/next.ts')
    expect(pickSlot('hobby', ['school'])).toBe('hobby')
    expect(pickSlot('school', ['school'])).toBe('work')
    expect(pickSlot(undefined, [])).toBe('school')
    expect(pickSlot('looks', ['school', 'work', 'fitness', 'looks', 'hobby'])).toBeNull()
    // teal is only offered to accounts allowed six
    expect(pickSlot('teal', [])).toBe('school')
    expect(pickSlot(undefined, ['school', 'work', 'fitness', 'looks', 'hobby'], 6)).toBe('teal')
    expect(pickSlot('teal', [], 6)).toBe('teal')
  })

  it('daysLabel reads naturally', async () => {
    const { daysLabel } = await import('../../supabase/functions/agent-api/next.ts')
    expect(daysLabel([1, 3, 5])).toBe('Mon, Wed and Fri')
    expect(daysLabel([1, 2, 3, 4, 5])).toBe('weekdays')
    expect(daysLabel([6])).toBe('Sat')
  })
})

describe('stepColumns — steps stay off the calendar', () => {
  it('builds a dated step', () => {
    expect(stepColumns({ title: ' 195 lb bench ', type: 'step', target_date: '2027-01-04' }, null)).toEqual({
      cols: {
        type: 'step', title: '195 lb bench', target_date: '2027-01-04',
        cadence_per_week: null, recurrence_days: null, recurrence_time: null, recurrence_duration_min: null,
        daily_target: null, target_unit: null,
      },
    })
  })

  it('treats a missing or null date as later', () => {
    const r = stepColumns({ title: 'Learn barre chords', type: 'step' }, null)
    expect('cols' in r && r.cols.target_date).toBe(null)
  })

  it('keeps the existing date on edit when none is sent', () => {
    const r = stepColumns({ title: 'New name' }, { type: 'step', title: 'Old', target_date: '2027-02-01' })
    expect('cols' in r && r.cols.target_date).toBe('2027-02-01')
  })

  it('refuses calendar and tracking fields', () => {
    for (const f of ['days', 'time', 'cadence_per_week', 'end_time', 'duration_min', 'daily_target', 'target_unit']) {
      const r = stepColumns({ title: 'x', type: 'step', [f]: f === 'days' ? ['mon'] : 1 }, null)
      expect('error' in r && r.error).toMatch(/steps don’t go on the calendar/)
    }
  })

  it('refuses a malformed date', () => {
    expect(stepColumns({ title: 'x', type: 'step', target_date: 'Jan 4' }, null)).toEqual({ error: 'target_date must be YYYY-MM-DD' })
  })

  it('needs a title when creating', () => {
    expect('error' in stepColumns({ type: 'step' }, null)).toBe(true)
  })
})

describe('nutrition — meal, plan and water validation', () => {
  const today = '2026-12-15'

  it('mealColumns: a planned meal needs a name and defaults to today', () => {
    expect(mealColumns({ name: ' Chicken bowl ', time: '12:30', kcal: 640, protein_g: 52 }, null, today)).toEqual({
      cols: { name: 'Chicken bowl', date: today, time: '12:30', items: null, kcal: 640, protein_g: 52, carbs_g: null, fat_g: null, status: 'planned', on_plan: true, eaten_at: null },
    })
    expect(mealColumns({ kcal: 300 }, null, today)).toEqual({ error: 'name must be text' })
    expect(mealColumns({ name: '  ' }, null, today)).toEqual({ error: "name can't be empty" })
  })

  it('mealColumns: eaten: true adds off-plan food that is already eaten', () => {
    const r = mealColumns({ name: 'Protein bar', eaten: true, kcal: 210 }, null, today) as { cols: Record<string, unknown> }
    expect(r.cols.status).toBe('eaten')
    expect(r.cols.on_plan).toBe(false)
    expect(typeof r.cols.eaten_at).toBe('string')
  })

  it('mealColumns: refuses negative macros, bad times and bad dates', () => {
    expect(mealColumns({ name: 'x', kcal: -5 }, null, today)).toEqual({ error: 'kcal must be between 0 and 20000' })
    expect(mealColumns({ name: 'x', time: '7pm' }, null, today)).toEqual({ error: 'time must be HH:MM (24-hour)' })
    expect(mealColumns({ name: 'x', date: '12/15' }, null, today)).toEqual({ error: 'date must be YYYY-MM-DD' })
  })

  it('mealColumns: on edit, only the fields sent change', () => {
    const base = { name: 'Oats', date: '2026-12-14', time: '07:45', kcal: 500 }
    expect(mealColumns({ kcal: 540 }, base, today)).toEqual({ cols: { kcal: 540 } })
    expect(mealColumns({ time: null }, base, today)).toEqual({ cols: { time: null } })
  })

  it('planColumns: a phase needs a name; start defaults to today; end must not be before start', () => {
    expect(planColumns({ name: 'Lean cut', kcal: 2300, protein_g: 190 }, today)).toEqual({
      cols: { name: 'Lean cut', start_date: today, end_date: null, kcal: 2300, protein_g: 190, carbs_g: null, fat_g: null, water_ml: null },
    })
    expect(planColumns({ name: 'x', start_date: '2026-12-15', end_date: '2026-12-01' }, today)).toEqual({ error: 'end_date can’t be before start_date' })
  })

  it('waterDelta: ml or cups (240 ml), may be negative, never zero', () => {
    expect(waterDelta({ ml: 500 })).toEqual({ ml: 500 })
    expect(waterDelta({ cups: 2 })).toEqual({ ml: 480 })
    expect(waterDelta({ ml: -250 })).toEqual({ ml: -250 })
    expect(waterDelta({})).toEqual({ error: 'send ml or cups' })
    expect(waterDelta({ ml: 0 })).toEqual({ error: 'ml must not be 0' })
  })

  it('planForDateApi matches the app: the plan whose range contains the date, latest start wins', () => {
    const a = { start_date: '2026-10-01', end_date: '2026-11-21', kcal: 2500 }
    const b = { start_date: '2026-11-22', end_date: null, kcal: 2300 }
    expect(planForDateApi([a, b], '2026-11-01')?.kcal).toBe(2500)
    expect(planForDateApi([a, b], '2026-12-14')?.kcal).toBe(2300)
    expect(planForDateApi([a, b], '2026-01-01')).toBeNull()
  })
})
