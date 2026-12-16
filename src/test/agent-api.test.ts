/**
 * Agent API — end-to-end against the deployed agent-api edge function.
 *
 * Two throwaway users (A, B), each with a bucket, a chief goal, a track-it and
 * a schedule-it sub-goal, and blocks. Keys are minted the way create_api_key
 * does (sha256 of lm_live_…), inserted with the service role.
 *
 * Covers: every write path, the activity log, Undo (incl. the "changed since"
 * guard), scopes, validation, ambiguous matches, and tenant isolation — A's
 * key must get "not found" for anything of B's, and B's rows must not change.
 *
 * Run:  npx vitest run src/test/agent-api.test.ts
 * Env:  VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createHash, randomBytes } from 'crypto'
import { config } from 'dotenv'
import { resolve } from 'path'
import { isoAdd, localParts, recurrenceDates } from '../../supabase/functions/agent-api/next.ts'

config({ path: resolve(process.cwd(), '.env') })

const URL  = process.env.VITE_SUPABASE_URL!
const ANON = process.env.VITE_SUPABASE_ANON_KEY!
const SVC  = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()
if (!URL || !ANON || !SVC) throw new Error('Missing VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY in .env')

const API = `${URL}/functions/v1/agent-api`
// deno-lint-ignore no-explicit-any
type Any = any

const admin: SupabaseClient<Any> = createClient(URL, SVC, { auth: { autoRefreshToken: false, persistSession: false } })

const TS = Date.now()
const PASSWORD = `AgentApi-${TS}!`
// Test users keep the default 'UTC' profile timezone, so "today" is the UTC date.
const TODAY = new Date().toISOString().slice(0, 10)

interface User { id: string; email: string; client: SupabaseClient<Any>; bucket: string; goal: string; water: string; run: string; gym: string }
const A = {} as User
const B = {} as User
let keyA = '', keyAro = '', keyB = ''

function newKey() { return 'lm_live_' + randomBytes(32).toString('base64url') }
const sha = (k: string) => createHash('sha256').update(k).digest('hex')

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() as Any, type: res.headers.get('content-type') }
}

async function seed(u: User, label: string) {
  const { data: user, error } = await admin.auth.admin.createUser({ email: `agent-${label}-${TS}@test.lifehub.local`, password: PASSWORD, email_confirm: true })
  if (error) throw new Error(`createUser ${label}: ${error.message}`)
  u.id = user.user!.id
  u.email = user.user!.email!
  const base = createClient(URL, ANON, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: s, error: sErr } = await base.auth.signInWithPassword({ email: u.email, password: PASSWORD })
  if (sErr) throw new Error(`signIn ${label}: ${sErr.message}`)
  u.client = createClient(URL, ANON, { global: { headers: { Authorization: `Bearer ${s.session!.access_token}` } }, auth: { autoRefreshToken: false, persistSession: false } })

  const one = async (table: string, row: Any) => {
    const { data, error: e } = await admin.from(table).insert({ user_id: u.id, ...row }).select('id').single()
    if (e) throw new Error(`seed ${table}: ${e.message}`)
    return data!.id as string
  }
  u.bucket = await one('buckets', { name: `${label}-Fitness`, color: 'fitness', state: 'steady', sort_order: 0 })
  u.goal = await one('chief_goals', { bucket_id: u.bucket, title: `${label} cut to 180`, status: 'active', is_primary: true, baseline_value: 200, target_value: 180, target_unit: 'lb', deadline: isoAdd(TODAY, 90) })
  u.water = await one('sub_goals', { bucket_id: u.bucket, chief_goal_id: u.goal, title: `${label} water`, type: 'track_it', data_source: 'manual', status: 'active', daily_target: 8, target_unit: 'cups' })
  u.run = await one('sub_goals', { bucket_id: u.bucket, chief_goal_id: u.goal, title: `${label} run`, type: 'schedule_it', data_source: 'manual', status: 'active', cadence_per_week: 3 })
  u.gym = await one('blocks', { title: `${label} gym`, date: TODAY, start_time: '18:00', end_time: '19:00', source: 'external', status: 'planned' })
}

beforeAll(async () => {
  await Promise.all([seed(A, 'a'), seed(B, 'b')])
  // Two same-titled blocks for A, so a match is ambiguous.
  await admin.from('blocks').insert([
    { user_id: A.id, title: 'Call mom', date: isoAdd(TODAY, 1), start_time: '12:00', end_time: '12:30', source: 'external', status: 'planned' },
    { user_id: A.id, title: 'Call mom', date: isoAdd(TODAY, 3), start_time: '12:00', end_time: '12:30', source: 'external', status: 'planned' },
  ])
  keyA = newKey(); keyAro = newKey(); keyB = newKey()
  const { error } = await admin.from('api_keys').insert([
    { user_id: A.id, name: 'A rw', prefix: keyA.slice(0, 16), key_hash: sha(keyA), scopes: ['read', 'write'] },
    { user_id: A.id, name: 'A ro', prefix: keyAro.slice(0, 16), key_hash: sha(keyAro), scopes: ['read'] },
    { user_id: B.id, name: 'B rw', prefix: keyB.slice(0, 16), key_hash: sha(keyB), scopes: ['read', 'write'] },
  ])
  if (error) throw new Error(`seed keys: ${error.message}`)
}, 60_000)

afterAll(async () => {
  if (A.id) await admin.auth.admin.deleteUser(A.id)
  if (B.id) await admin.auth.admin.deleteUser(B.id)
})

const actions: Record<string, string> = {}

describe('writes — blocks', () => {
  let blockId = ''

  it('creates a block like the app: bucket → a task row, source=task, start+60', async () => {
    const r = await call(keyA, 'POST', '/v1/blocks', { title: 'Deep work', start_time: '09:00', bucket: 'a-fitness' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.type).toContain('charset=utf-8')
    expect(r.body.data.block).toMatchObject({ title: 'Deep work', date: TODAY, start: '09:00', end: '10:00', source: 'task', status: 'planned' })
    expect(r.body.data.block.task_id).toBeTruthy()
    expect(r.body.summary).toBe('Added Deep work 9am–10am today.')
    blockId = r.body.data.block.id
    actions.create = r.body.action_id
  })

  it('reschedules by match text, keeping the duration', async () => {
    const r = await call(keyA, 'PATCH', '/v1/blocks/deep%20work', { start_time: '14:00' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.block).toMatchObject({ id: blockId, start: '14:00', end: '15:00' })
    expect(r.body.summary).toBe('Moved Deep work to 2pm–3pm today.')
    actions.move = r.body.action_id
  })

  it('completes it; completing again is a no-op', async () => {
    const r = await call(keyA, 'POST', '/v1/blocks/Deep work/complete')
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.block.status).toBe('done')
    actions.complete = r.body.action_id
    const again = await call(keyA, 'POST', `/v1/blocks/${blockId}/complete`)
    expect(again.status).toBe(200)
    expect(again.body.action_id).toBeNull()
  })

  it('an ambiguous match answers 409 with candidates, nearest first', async () => {
    const r = await call(keyA, 'POST', '/v1/blocks/call%20mom/complete')
    expect(r.status).toBe(409)
    expect(r.body.candidates).toHaveLength(2)
    expect(r.body.candidates[0].date).toBe(isoAdd(TODAY, 1))
    expect(r.body.summary).toMatch(/^Which one — Call mom/)
  })

  it('no match → 404', async () => {
    expect((await call(keyA, 'POST', '/v1/blocks/underwater%20basket/complete')).status).toBe(404)
  })
})

describe('writes — tasks', () => {
  it('a new task is a to-do: task + untimed block today; completing it completes the block', async () => {
    const r = await call(keyA, 'POST', '/v1/tasks', { title: 'File taxes', is_major: true })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.task).toMatchObject({ title: 'File taxes', status: 'todo', is_major: true, due_date: TODAY })
    expect(r.body.data.block).toMatchObject({ start: null, end: null, date: TODAY, status: 'planned' })
    const blockId = r.body.data.block.id

    const c = await call(keyA, 'POST', '/v1/tasks/file%20taxes/complete')
    expect(c.status, JSON.stringify(c.body)).toBe(201)
    expect(c.body.data.task.status).toBe('done')
    expect(c.body.data.task.completed_at).toBeTruthy()
    const { data: blk } = await admin.from('blocks').select('status').eq('id', blockId).single()
    expect(blk!.status).toBe('done')
    actions.taskDone = c.body.action_id
  })
})

describe('writes — logging', () => {
  it('track-it: a value derives the rating; a second log updates the same row', async () => {
    const r = await call(keyA, 'POST', '/v1/track', { sub_goal: 'a water', value: 6 })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.log).toMatchObject({ rating: 'close', value: 6 })
    actions.track = r.body.action_id
    const r2 = await call(keyA, 'POST', '/v1/track', { sub_goal: A.water, value: 8 })
    expect(r2.body.data.log).toMatchObject({ id: r.body.data.log.id, rating: 'hit', value: 8 })
    const { count } = await admin.from('track_logs').select('id', { count: 'exact', head: true }).eq('sub_goal_id', A.water)
    expect(count).toBe(1)
  })

  it('track-it rejects a schedule-it sub-goal', async () => {
    expect((await call(keyA, 'POST', '/v1/track', { sub_goal: 'a run', rating: 'hit' })).status).toBe(404)
  })

  it('goal progress upserts one row per day and reports pace', async () => {
    await call(keyA, 'POST', `/v1/goals/${A.goal}/progress`, { value: 195 })
    const r = await call(keyA, 'POST', '/v1/goals/a%20cut/progress', { value: 190 })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.pace).toMatchObject({ hasData: true, pct: 50 })
    expect(r.body.summary).toMatch(/^Logged 190 lb for a cut to 180 — 50% of the way/)
    const { data } = await admin.from('chief_goal_progress').select('value').eq('chief_goal_id', A.goal)
    expect(data).toEqual([{ value: 190 }])
  })

  it('journal appends instead of overwriting', async () => {
    await call(keyA, 'POST', '/v1/journal', { body: 'Good focus morning.' })
    const r = await call(keyA, 'POST', '/v1/journal', { body: 'Skipped the gym.' })
    expect(r.status).toBe(201)
    expect(r.body.data.entry.body).toBe('Good focus morning.\n\nSkipped the gym.')
    expect(r.body.data.entry.prompt).toBe('One honest line about today.')
  })

  it('workouts: new exercise created once, matched case-insensitively after; PR; linked block done', async () => {
    const first = await call(keyA, 'POST', '/v1/workouts', {
      date: isoAdd(TODAY, -1),
      exercises: [{ exercise: 'Zercher Squat', sets: [{ reps: 5, weight: 135 }, { reps: 5, weight: 135 }] }],
    })
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    expect(first.body.data.exercises[0].created).toBe(true)
    expect(first.body.data.prs).toEqual([])

    const second = await call(keyA, 'POST', '/v1/workouts', {
      name: 'Legs', block: 'a gym',
      exercises: [{ exercise: 'zercher squat', sets: [{ reps: 5, weight: 145 }, { reps: 3, weight: 145 }] }],
    })
    expect(second.status, JSON.stringify(second.body)).toBe(201)
    expect(second.body.data.exercises[0].created).toBe(false)
    expect(second.body.data.prs).toEqual([{ exercise: 'Zercher Squat', weight: 145, unit: 'lb', previous_best: 135 }])
    expect(second.body.summary).toContain('New Zercher Squat PR — 145 lb (was 135).')
    expect(second.body.summary).toContain('Marked a gym done.')

    const { count } = await admin.from('exercises').select('id', { count: 'exact', head: true }).eq('user_id', A.id).ilike('name', 'zercher squat')
    expect(count).toBe(1)
    const { data: gym } = await admin.from('blocks').select('status').eq('id', A.gym).single()
    expect(gym!.status).toBe('done')
    const { data: sets } = await admin.from('workout_sets').select('set_number, reps, weight, unit, workout_exercises!inner(workout_id)')
      .eq('workout_exercises.workout_id', second.body.data.workout.id).order('set_number')
    expect(sets!.map((s: Any) => [s.set_number, s.reps, Number(s.weight), s.unit])).toEqual([[1, 5, 145, 'lb'], [2, 3, 145, 'lb']])
  })
})

describe('writes — commit the day', () => {
  let k = ''                                        // own key: keeps keyA under its rate limit
  const TOMORROW = isoAdd(TODAY, 1)
  let stretch = ''

  beforeAll(async () => {
    k = newKey()
    const { error } = await admin.from('api_keys').insert({ user_id: A.id, name: 'A commit', prefix: k.slice(0, 16), key_hash: sha(k), scopes: ['read', 'write'] })
    if (error) throw new Error(error.message)
    // A fixed-day recurring sub-goal on tomorrow's weekday, with no block yet:
    // committing should bring it in, as the app's materializeFixedDay does.
    const wd = new Date(TOMORROW + 'T00:00:00Z').getUTCDay()
    const { data, error: e } = await admin.from('sub_goals').insert({
      user_id: A.id, bucket_id: A.bucket, chief_goal_id: A.goal, title: 'Evening stretch', type: 'schedule_it', data_source: 'manual',
      status: 'active', cadence_per_week: 1, recurrence_days: [wd], recurrence_time: '21:00', recurrence_duration_min: 20,
    }).select('id').single()
    if (e) throw new Error(e.message)
    stretch = data!.id
  })

  it('commits a day: adds its missing fixed-day blocks, then stamps committed_at', async () => {
    expect((await call(k, 'GET', `/v1/today?date=${TOMORROW}`)).body.data.committed).toBe(false)
    const r = await call(k, 'POST', '/v1/today/commit', { date: TOMORROW })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.summary).toBe("Committed tomorrow's plan. Added 1 recurring block: Evening stretch.")
    expect(r.body.data.added_blocks).toHaveLength(1)
    expect(r.body.data.added_blocks[0]).toMatchObject({ sub_goal_id: stretch, date: TOMORROW, start_time: '21:00:00', end_time: '21:20:00', status: 'planned', source: 'sub_goal' })
    expect(r.body.action_id).toBeTruthy()

    const { data: plans } = await admin.from('day_plans').select('date, committed_at').eq('user_id', A.id).eq('date', TOMORROW)
    expect(plans).toHaveLength(1)
    expect(plans![0].committed_at).toBeTruthy()
    expect((await call(k, 'GET', `/v1/today?date=${TOMORROW}`)).body.data.committed).toBe(true)

    // Logged, but not undoable (the app has no "uncommit").
    const { data: act } = await admin.from('agent_actions').select('undoable, target_table').eq('id', r.body.action_id).single()
    expect(act).toMatchObject({ undoable: false, target_table: 'day_plans' })
  })

  it('committing again is a no-op: 200, nothing added', async () => {
    const r = await call(k, 'POST', '/v1/today/commit', { date: TOMORROW })
    expect(r.status).toBe(200)
    expect(r.body.summary).toBe('Tomorrow is already committed.')
    expect(r.body.action_id).toBeNull()
    const { data } = await admin.from('blocks').select('id').eq('sub_goal_id', stretch).eq('date', TOMORROW)
    expect(data).toHaveLength(1)
  })

  it('no body commits today; an existing uncommitted row is stamped, not duplicated', async () => {
    await admin.from('day_plans').insert({ user_id: A.id, date: TODAY, committed_at: null })
    const r = await call(k, 'POST', '/v1/today/commit')
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.date).toBe(TODAY)
    const { data } = await admin.from('day_plans').select('committed_at').eq('user_id', A.id).eq('date', TODAY)
    expect(data).toHaveLength(1)
    expect(data![0].committed_at).toBeTruthy()
  })

  it('rejects dates outside yesterday…7 days ahead and unknown fields; a read-only key is 403', async () => {
    expect((await call(k, 'POST', '/v1/today/commit', { date: isoAdd(TODAY, -2) })).status).toBe(400)
    expect((await call(k, 'POST', '/v1/today/commit', { date: isoAdd(TODAY, 8) })).status).toBe(400)
    expect((await call(k, 'POST', '/v1/today/commit', { day: TODAY })).status).toBe(400)
    expect((await call(keyAro, 'POST', '/v1/today/commit')).status).toBe(403)
  })

  it("A's commit never touches B's day", async () => {
    const { data } = await admin.from('day_plans').select('id').eq('user_id', B.id)
    expect(data).toHaveLength(0)
  })
})

describe('scopes and validation', () => {
  it('a read-only key cannot write (403) but can read', async () => {
    expect((await call(keyAro, 'POST', '/v1/blocks', { title: 'Nope' })).status).toBe(403)
    expect((await call(keyAro, 'GET', '/v1/today')).status).toBe(200)
  })

  it('malformed bodies → 400 naming the problem', async () => {
    const cases: [unknown, RegExp][] = [
      [{ title: 'X', start_time: '9am' }, /start_time must be HH:MM/],
      [{ title: '' }, /title can't be empty/],
      [{ title: 'X', colour: 'red' }, /unknown field "colour"/],
      [{ title: 'X', start_time: '10:00', end_time: '09:00' }, /end_time must be after start_time/],
      [{ title: 'X', date: '2026-02-30' }, /date must be YYYY-MM-DD/],
      ['{not json', /valid JSON/],
      [[1, 2], /JSON object/],
    ]
    for (const [body, msg] of cases) {
      const r = await call(keyA, 'POST', '/v1/blocks', body)
      expect(r.status, JSON.stringify(body)).toBe(400)
      expect(r.body.error).toMatch(msg)
    }
    const w = await call(keyA, 'POST', '/v1/workouts', { exercises: [{ exercise: 'Bench', sets: [{}] }] })
    expect(w.status).toBe(400)
    expect(w.body.error).toMatch(/needs reps or weight/)
  })

  it('wrong method on a real path → 405; unknown path → 404', async () => {
    expect((await call(keyA, 'DELETE', `/v1/blocks/${A.gym}`)).status).toBe(405)
    expect((await call(keyA, 'POST', '/v1/nope', {})).status).toBe(404)
  })
})

describe("isolation — A's key against B's rows", () => {
  it('every id of B\'s is "not found", and B\'s rows are untouched', async () => {
    const tries: [string, string, unknown][] = [
      ['POST', `/v1/blocks/${B.gym}/complete`, undefined],
      ['POST', `/v1/blocks/${B.gym}/drop`, undefined],
      ['PATCH', `/v1/blocks/${B.gym}`, { start_time: '06:00' }],
      ['POST', `/v1/goals/${B.goal}/progress`, { value: 1 }],
      ['POST', '/v1/track', { sub_goal: B.water, value: 1 }],
      ['POST', '/v1/blocks', { title: 'x', bucket: B.bucket }],
      ['POST', '/v1/blocks', { title: 'x', sub_goal_id: B.run }],
      ['POST', '/v1/tasks', { title: 'x', bucket: B.bucket }],
      ['POST', '/v1/workouts', { block: B.gym, exercises: [{ exercise: 'Row', sets: [{ reps: 1 }] }] }],
      // …and by name: B's titles simply aren't there for A.
      ['POST', '/v1/blocks/b%20gym/complete', undefined],
      ['POST', '/v1/goals/b%20cut/progress', { value: 1 }],
      ['POST', '/v1/track', { sub_goal: 'b water', value: 1 }],
    ]
    for (const [method, path, body] of tries) {
      const r = await call(keyA, method, path, body)
      expect(r.status, `${method} ${path}`).toBe(404)
    }
    const { data: gym } = await admin.from('blocks').select('status, start_time').eq('id', B.gym).single()
    expect(gym).toEqual({ status: 'planned', start_time: '18:00:00' })
    const { count: prog } = await admin.from('chief_goal_progress').select('id', { count: 'exact', head: true }).eq('chief_goal_id', B.goal)
    expect(prog).toBe(0)
    const { count: logs } = await admin.from('track_logs').select('id', { count: 'exact', head: true }).eq('sub_goal_id', B.water)
    expect(logs).toBe(0)
  })

  it("B's task id is not found for A", async () => {
    const t = await call(keyB, 'POST', '/v1/tasks', { title: 'B secret task' })
    expect(t.status).toBe(201)
    expect((await call(keyA, 'POST', `/v1/tasks/${t.body.data.task.id}/complete`)).status).toBe(404)
    expect((await call(keyA, 'PATCH', `/v1/tasks/${t.body.data.task.id}`, { title: 'pwned' })).status).toBe(404)
    const { data } = await admin.from('tasks').select('status, title').eq('id', t.body.data.task.id).single()
    expect(data).toEqual({ status: 'todo', title: 'B secret task' })
  })

  it("A's reads never show B's rows", async () => {
    const r = await call(keyA, 'GET', '/v1/today')
    expect(JSON.stringify(r.body)).not.toContain('b gym')
    expect(JSON.stringify(r.body)).not.toContain('B secret task')
    const g = await call(keyA, 'GET', '/v1/goals')
    expect(JSON.stringify(g.body)).not.toContain('b cut')
  })
})

// ─────────────────────────────────────────────────────────────
// Read isolation sweep — B's data in every table the reads touch,
// marked so any leak into A's responses is unmissable.
// ─────────────────────────────────────────────────────────────
describe("isolation — every read endpoint, A's key vs B's data", () => {
  const MARK = `zz-b-only-${TS}`
  // B lives at UTC+14, so B's "today" may differ from A's — a leaked
  // profile would show up as the wrong timezone/date too.
  const B_TZ = 'Pacific/Kiritimati'
  const bToday = localParts(B_TZ).date
  const bIds: string[] = []

  beforeAll(async () => {
    const ins = async (table: string, rows: Any | Any[], withUser = true) => {
      const list = (Array.isArray(rows) ? rows : [rows]).map(r => (withUser ? { user_id: B.id, ...r } : r))
      const { data, error } = await admin.from(table).insert(list).select('id')
      if (error) throw new Error(`seed B ${table}: ${error.message}`)
      for (const r of data ?? []) bIds.push(r.id)
      return (data ?? []).map((r: Any) => r.id as string)
    }
    await admin.from('profiles').update({ timezone: B_TZ }).eq('id', B.id)

    const [taskId] = await ins('tasks', { bucket_id: B.bucket, title: `${MARK} task`, status: 'todo', due_date: bToday, is_major: true })
    await ins('blocks', [
      { title: `${MARK} today`, date: bToday, start_time: '09:00', end_time: '10:00', source: 'external', status: 'planned' },
      { title: `${MARK} todo`, date: bToday, source: 'task', task_id: taskId, status: 'planned' },
      { title: `${MARK} yesterday`, date: isoAdd(bToday, -1), source: 'external', status: 'planned' },
      { title: `${MARK} run`, date: isoAdd(bToday, -2), sub_goal_id: B.run, source: 'sub_goal', status: 'done' },
    ])
    await ins('day_plans', [{ date: bToday, committed_at: new Date().toISOString() }, { date: isoAdd(bToday, -2), committed_at: new Date().toISOString() }])
    await ins('track_logs', { sub_goal_id: B.water, date: bToday, rating: 'hit', value: 9, source: 'manual' })
    await ins('chief_goal_progress', { chief_goal_id: B.goal, date: bToday, value: 191 })
    await ins('journal_entries', { date: bToday, scope: 'day', prompt: 'p', body: `${MARK} journal` })
    await ins('fitbit_data', { date: bToday, metric: 'steps', value: 12345 })

    const [exId] = await ins('exercises', { name: `${MARK} press` })
    for (const [d, w] of [[isoAdd(bToday, -3), 100], [isoAdd(bToday, -1), 110]] as const) {
      const [wo] = await ins('workouts', { date: d, name: `${MARK} session` })
      const [we] = await ins('workout_exercises', { workout_id: wo, exercise_id: exId, sort_order: 0 }, false)
      await ins('workout_sets', { workout_exercise_id: we, set_number: 1, reps: 5, weight: w, unit: 'lb' }, false)
    }
    bIds.push(B.id, B.bucket, B.goal, B.water, B.run, B.gym)
  }, 60_000)

  const reads = () => [
    '/v1/me', '/v1/today', `/v1/today?date=${bToday}`, `/v1/today?date=${isoAdd(bToday, -1)}`, '/v1/next',
    '/v1/week', `/v1/week?date=${bToday}`, '/v1/goals', '/v1/tasks?status=all',
    `/v1/tasks?status=todo&due_before=${isoAdd(bToday, 30)}`, '/v1/metrics?days=90', '/v1/journal?days=90',
  ]

  it("positive control: B's own key sees the marked data", async () => {
    const seen = async (p: string) => JSON.stringify((await call(keyB, 'GET', p)).body)
    expect(await seen('/v1/today')).toContain(`${MARK} today`)
    expect(await seen('/v1/today')).toContain(`${MARK} yesterday`)          // as leftover
    expect(await seen('/v1/tasks?status=all')).toContain(`${MARK} task`)
    expect(await seen('/v1/journal?days=90')).toContain(`${MARK} journal`)
    expect(await seen(`/v1/week?date=${isoAdd(bToday, -2)}`)).toContain(`${MARK} run`)   // its own week
    const m = (await call(keyB, 'GET', '/v1/metrics?days=90')).body.data
    expect(m.workouts.count).toBe(2)
    expect(m.prs).toEqual([expect.objectContaining({ exercise: `${MARK} press`, weight: 110, previous_best: 100 })])
    expect(m.fitbit.steps.avg).toBe(12345)
    expect(m.track_it.hit).toBe(1)
    expect(m.consistency.overall_pct).toBe(100)
    const g = (await call(keyB, 'GET', '/v1/goals')).body.data
    expect(g.buckets[0].goals[0].current).toBe(191)
    expect((await call(keyB, 'GET', '/v1/me')).body.timezone).toBe(B_TZ)
  })

  it("A's key: no read response contains B's marker, user id or row ids", async () => {
    for (const p of reads()) {
      const r = await call(keyA, 'GET', p)
      expect(r.status, p).toBe(200)
      const text = JSON.stringify(r.body)
      expect(text, `${p} leaked the marker`).not.toContain(MARK)
      for (const id of bIds) expect(text, `${p} leaked a B id`).not.toContain(id)
    }
  })

  it("A's numbers aren't B's: profile, metrics and goals stay A's own", async () => {
    expect((await call(keyA, 'GET', '/v1/me')).body.timezone).toBe('UTC')
    const m = (await call(keyA, 'GET', '/v1/metrics?days=90')).body.data
    expect(m.fitbit.steps.avg).toBeNull()
    expect(m.prs.map((p: Any) => p.exercise)).not.toContain(`${MARK} press`)
    const g = (await call(keyA, 'GET', '/v1/goals')).body.data
    expect(g.buckets.map((b: Any) => b.id)).toEqual([A.bucket])
  })
})

// ─────────────────────────────────────────────────────────────
// Keys: last_used_at, revocation, junk credentials, rate limit
// ─────────────────────────────────────────────────────────────
describe('public discovery routes', () => {
  it('GET /v1/openapi.json needs no key and points at this function', async () => {
    const r = await fetch(`${API}/v1/openapi.json`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toContain('application/json')
    const spec = await r.json() as Any
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers[0].url).toBe(API)
    expect(Object.keys(spec.paths)).toContain('/v1/next')
  })

  it('GET /v1 needs no key and links the spec', async () => {
    const r = await fetch(`${API}/v1`)
    expect(r.status).toBe(200)
    expect((await r.json() as Any).openapi).toBe(`${API}/v1/openapi.json`)
  })

  it('nothing else became public: /v1/me without a key is still 401', async () => {
    expect((await fetch(`${API}/v1/me`)).status).toBe(401)
    expect((await fetch(`${API}/v1/openapi.json`, { method: 'POST' })).status).toBe(401)
  })
})

describe('key lifecycle', () => {
  it('a request stamps last_used_at', async () => {
    await call(keyA, 'GET', '/v1/me')
    const { data } = await admin.from('api_keys').select('last_used_at').eq('key_hash', sha(keyA)).single()
    expect(data!.last_used_at).not.toBeNull()
  })

  it('a revoked key is refused at once (401)', async () => {
    expect((await call(keyAro, 'GET', '/v1/me')).status).toBe(200)
    await admin.from('api_keys').update({ revoked_at: new Date().toISOString() }).eq('key_hash', sha(keyAro))
    const r = await call(keyAro, 'GET', '/v1/me')
    expect(r.status).toBe(401)
    expect(r.body.summary).toMatch(/isn't valid/)
  })

  it('junk credentials are 401: malformed, wrong prefix, a Supabase JWT, none', async () => {
    for (const k of ['lm_live_short', 'sk_live_' + randomBytes(32).toString('base64url'), ANON]) {
      expect((await call(k, 'GET', '/v1/me')).status).toBe(401)
    }
    const none = await fetch(`${API}/v1/me`)
    expect(none.status).toBe(401)
  })

  it('rate limit: a burst past 60/min gets 429 with Retry-After', async () => {
    const k = newKey()
    const { error } = await admin.from('api_keys').insert({ user_id: A.id, name: 'A burst', prefix: k.slice(0, 16), key_hash: sha(k), scopes: ['read'] })
    if (error) throw new Error(error.message)
    const res = await Promise.all(Array.from({ length: 80 }, () => fetch(`${API}/v1/me`, { headers: { Authorization: `Bearer ${k}` } })))
    const limited = res.filter(r => r.status === 429)
    expect(limited.length, 'no 429 in a burst of 80').toBeGreaterThan(0)
    expect(Number(limited[0].headers.get('retry-after'))).toBeGreaterThan(0)
    expect(res.every(r => r.status === 200 || r.status === 429)).toBe(true)
  }, 60_000)
})

describe('activity log + undo', () => {
  it('every write is logged with before/after; the browser can read it but not write it', async () => {
    const { data } = await A.client.from('agent_actions').select('id, summary, undoable, changes, api_keys(name)').eq('id', actions.move).single()
    expect(data!.summary).toBe('Moved Deep work to 2pm–3pm today.')
    expect(data!.undoable).toBe(true)
    expect((data!.api_keys as Any).name).toBe('A rw')
    const change = (data!.changes as Any[]).find(c => c.table === 'blocks')
    expect(change.before.start_time).toBe('09:00:00')
    expect(change.after.start_time).toBe('14:00:00')

    const { error } = await A.client.from('agent_actions').insert({ user_id: A.id, method: 'POST', path: '/x', summary: 'forged' })
    expect(error, 'browser insert should be refused').not.toBeNull()
    const { data: none } = await B.client.from('agent_actions').select('id').eq('id', actions.move)
    expect(none).toEqual([])
  })

  it('refuses to undo the move while the later "complete" still stands (changed since)', async () => {
    const { error } = await A.client.rpc('undo_agent_action', { p_id: actions.move })
    expect(error?.message).toMatch(/Changed since/)
  })

  it('B cannot undo A\'s action; non-undoable actions refuse', async () => {
    expect((await B.client.rpc('undo_agent_action', { p_id: actions.complete })).error).not.toBeNull()
    expect((await A.client.rpc('undo_agent_action', { p_id: actions.track })).error?.message).toMatch(/can't be undone/)
  })

  it('undo complete → undo move → undo create walks it all the way back', async () => {
    const u1 = await A.client.rpc('undo_agent_action', { p_id: actions.complete })
    expect(u1.error).toBeNull()
    expect(u1.data).toBe('Undone: Marked Deep work done.')

    const u2 = await A.client.rpc('undo_agent_action', { p_id: actions.move })
    expect(u2.error).toBeNull()
    const { data: blk } = await admin.from('agent_actions').select('target_id').eq('id', actions.create).single()
    const { data: moved } = await admin.from('blocks').select('start_time, end_time, status, task_id').eq('id', blk!.target_id).single()
    expect(moved).toMatchObject({ start_time: '09:00:00', end_time: '10:00:00', status: 'planned' })

    const u3 = await A.client.rpc('undo_agent_action', { p_id: actions.create })
    expect(u3.error).toBeNull()
    const { data: gone } = await admin.from('blocks').select('status').eq('id', blk!.target_id).single()
    expect(gone!.status).toBe('dropped')
    const { data: task } = await admin.from('tasks').select('status').eq('id', moved!.task_id).single()
    expect(task!.status).toBe('dropped')

    expect((await A.client.rpc('undo_agent_action', { p_id: actions.create })).error?.message).toMatch(/Already undone/)
  })

  it('undoing a completed task puts the task and its block back to planned', async () => {
    const u = await A.client.rpc('undo_agent_action', { p_id: actions.taskDone })
    expect(u.error).toBeNull()
    const { data } = await admin.from('tasks').select('status, completed_at, blocks(status)').eq('title', 'File taxes').eq('user_id', A.id).single()
    expect(data).toMatchObject({ status: 'todo', completed_at: null })
    expect((data!.blocks as Any[]).map(b => b.status)).toEqual(['planned'])
  })
})

// ─────────────────────────────────────────────────────────────
// Structure: buckets, goals, sub-goals — and undoing all of it
// ─────────────────────────────────────────────────────────────
describe('structure — buckets, goals, sub-goals', () => {
  let k = ''                                        // own key: keeps keyA under its rate limit
  const ids: Record<string, string> = {}
  const acts: Record<string, string> = {}
  const undo = (id: string) => A.client.rpc('undo_agent_action', { p_id: id })
  const blocksOf = async (sub: string) => {
    const { data } = await admin.from('blocks').select('id, date, start_time, end_time, status').eq('sub_goal_id', sub).order('date')
    return (data ?? []) as Any[]
  }
  const MWF = recurrenceDates(TODAY, [1, 3, 5])

  beforeAll(async () => {
    k = newKey()
    const { error } = await admin.from('api_keys').insert({ user_id: A.id, name: 'A structure', prefix: k.slice(0, 16), key_hash: sha(k), scopes: ['read', 'write'] })
    if (error) throw new Error(error.message)
  })

  it('creates a bucket with its chief goal; a taken slot falls back to the first free one', async () => {
    const r = await call(k, 'POST', '/v1/buckets', { name: 'Reading', slot: 'hobby', goal: { title: 'Read 12 books', target_value: 12, baseline_value: 0, target_unit: 'books', deadline: isoAdd(TODAY, 200) } })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.bucket).toMatchObject({ name: 'Reading', color: 'hobby', state: 'steady', archived_at: null })
    expect(r.body.data.goal).toMatchObject({ title: 'Read 12 books', is_primary: true, status: 'active' })
    ids.reading = r.body.data.bucket.id; ids.goal1 = r.body.data.goal.id; acts.createBucket = r.body.action_id

    const fb = await call(k, 'POST', '/v1/buckets', { slot: 'hobby' })                   // hobby is taken
    expect(fb.body.data.bucket).toMatchObject({ color: 'school', name: 'School' })         // first free + default name
    expect(fb.body.summary).toContain('hobby was taken')
  })

  it('a life holds 5 buckets — the sixth is a 409', async () => {
    await call(k, 'POST', '/v1/buckets', { name: 'Work stuff' })
    const fifth = await call(k, 'POST', '/v1/buckets', { name: 'Glow up' })
    expect(fifth.body.summary).toContain("That's all 5")
    const sixth = await call(k, 'POST', '/v1/buckets', { name: 'One too many' })
    expect(sixth.status).toBe(409)
    expect(sixth.body.summary).toMatch(/already have 5 buckets/)
  })

  it('renames a bucket by name', async () => {
    const r = await call(k, 'PATCH', '/v1/buckets/reading', { name: 'Books' })
    expect(r.status).toBe(201)
    expect(r.body.summary).toBe('Renamed Reading to Books.')
  })

  it('a recurring sub-goal fills 8 weeks on its days; a track-it one adds none', async () => {
    const r = await call(k, 'POST', '/v1/sub-goals', { title: 'Morning read', goal: 'read 12 books', days: ['mon', 'wed', 'fri'], time: '06:00', duration_min: 45 })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.sub_goal).toMatchObject({ type: 'schedule_it', recurrence_days: [1, 3, 5], cadence_per_week: 3, recurrence_duration_min: 45, chief_goal_id: ids.goal1 })
    expect(r.body.data.blocks_added).toBe(MWF.length)
    expect(r.body.summary).toContain('Mon, Wed and Fri at 6am')
    ids.morning = r.body.data.sub_goal.id
    const bl = await blocksOf(ids.morning)
    expect(bl.map(b => b.date)).toEqual(MWF)
    expect(bl[0]).toMatchObject({ start_time: '06:00:00', end_time: '06:45:00', status: 'planned' })

    const t = await call(k, 'POST', '/v1/sub-goals', { title: 'Pages', bucket: 'books', type: 'track_it', daily_target: 30, target_unit: 'pages' })
    expect(t.body.data.blocks_added).toBe(0)
    expect(t.body.data.sub_goal).toMatchObject({ chief_goal_id: ids.goal1, daily_target: 30, recurrence_days: null })
    ids.pages = t.body.data.sub_goal.id

    expect((await call(k, 'POST', '/v1/sub-goals', { title: 'x', bucket: 'books', type: 'track_it', days: ['mon'] })).status).toBe(400)
    expect((await call(k, 'POST', '/v1/sub-goals', { title: 'x', bucket: 'books', days: ['funday'] })).body.error).toMatch(/isn't a weekday/)
  })

  it('editing the time rebuilds upcoming blocks, keeps done ones; Undo puts the old ones back', async () => {
    const before = await blocksOf(ids.morning)
    await admin.from('blocks').update({ status: 'done' }).eq('id', before[0].id)          // history to keep

    const r = await call(k, 'PATCH', '/v1/sub-goals/morning%20read', { time: '07:00' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.blocks_removed).toBe(MWF.length - 1)
    expect(r.body.data.blocks_added).toBe(MWF.length - 1)
    const after = await blocksOf(ids.morning)
    expect(after.find(b => b.id === before[0].id)).toMatchObject({ status: 'done', start_time: '06:00:00' })
    expect(after.filter(b => b.status === 'planned').every(b => b.start_time === '07:00:00' && b.end_time === '07:45:00')).toBe(true)

    const u = await undo(r.body.action_id)
    expect(u.error, u.error?.message).toBeNull()
    const restored = await blocksOf(ids.morning)
    const planned = restored.filter(b => b.status === 'planned')
    expect(planned).toHaveLength(MWF.length - 1)
    expect(planned.every(b => b.start_time === '06:00:00')).toBe(true)
    expect(restored.filter(b => b.status === 'dropped').every(b => b.start_time === '07:00:00')).toBe(true)
    const { data: sub } = await admin.from('sub_goals').select('recurrence_time').eq('id', ids.morning).single()
    expect(sub!.recurrence_time).toBe('06:00:00')
  })

  it('make_chief swaps the chief; Undo swaps it back', async () => {
    const g = await call(k, 'POST', '/v1/goals', { bucket: 'Books', title: 'Finish the trilogy' })
    expect(g.body.data.goal.is_primary).toBe(false)
    ids.goal2 = g.body.data.goal.id
    const r = await call(k, 'PATCH', '/v1/goals/finish%20the%20trilogy', { make_chief: true })
    expect(r.body.summary).toBe('"Finish the trilogy" is now the chief goal.')
    const chief = async () => (await admin.from('chief_goals').select('id').eq('bucket_id', ids.reading).eq('status', 'active').eq('is_primary', true)).data!.map((x: Any) => x.id)
    expect(await chief()).toEqual([ids.goal2])
    expect((await undo(r.body.action_id)).error).toBeNull()
    expect(await chief()).toEqual([ids.goal1])
  })

  it('dropping the chief unlinks its sub-goals and promotes the next; Undo restores it all', async () => {
    const r = await call(k, 'POST', '/v1/goals/read%2012%20books/drop')
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.summary).toBe('Dropped the goal "Read 12 books". "Finish the trilogy" is now the chief goal.')
    const { data: subs } = await admin.from('sub_goals').select('chief_goal_id').in('id', [ids.morning, ids.pages])
    expect(subs!.every((x: Any) => x.chief_goal_id === null)).toBe(true)

    expect((await undo(r.body.action_id)).error).toBeNull()
    const { data: g1 } = await admin.from('chief_goals').select('status, is_primary').eq('id', ids.goal1).single()
    expect(g1).toEqual({ status: 'active', is_primary: true })
    const { data: g2 } = await admin.from('chief_goals').select('is_primary').eq('id', ids.goal2).single()
    expect(g2!.is_primary).toBe(false)
    const { data: relinked } = await admin.from('sub_goals').select('chief_goal_id').in('id', [ids.morning, ids.pages])
    expect(relinked!.every((x: Any) => x.chief_goal_id === ids.goal1)).toBe(true)
  })

  it('archiving clears upcoming recurring blocks (history kept); Undo needs the colour free', async () => {
    const r = await call(k, 'POST', '/v1/buckets/books/archive')
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.data.blocks_cleared).toBe(MWF.length - 1)
    expect((await blocksOf(ids.morning)).filter(b => b.status === 'planned')).toHaveLength(0)
    acts.archive = r.body.action_id

    const taker = await call(k, 'POST', '/v1/buckets', { name: 'Art', slot: 'hobby' })   // the slot is free again
    expect(taker.body.data.bucket.color).toBe('hobby')
    expect((await undo(acts.archive)).error?.message).toMatch(/colour is in use/)

    await call(k, 'POST', '/v1/buckets/art/archive')
    const u = await undo(acts.archive)
    expect(u.error, u.error?.message).toBeNull()
    const { data: books } = await admin.from('buckets').select('archived_at, name').eq('id', ids.reading).single()
    expect(books).toEqual({ archived_at: null, name: 'Books' })
    expect((await blocksOf(ids.morning)).filter(b => b.status === 'planned')).toHaveLength(MWF.length - 1)
  })

  it("A's key can't touch B's buckets, goals or sub-goals (404) — and B's rows don't change", async () => {
    const tries: [string, string, unknown][] = [
      ['PATCH', `/v1/buckets/${B.bucket}`, { name: 'pwned' }],
      ['POST', `/v1/buckets/${B.bucket}/archive`, undefined],
      ['PATCH', `/v1/goals/${B.goal}`, { title: 'pwned' }],
      ['POST', `/v1/goals/${B.goal}/drop`, undefined],
      ['POST', '/v1/goals', { bucket: B.bucket, title: 'pwned' }],
      ['PATCH', `/v1/sub-goals/${B.run}`, { title: 'pwned' }],
      ['POST', `/v1/sub-goals/${B.run}/drop`, undefined],
      ['POST', '/v1/sub-goals', { title: 'pwned', goal: B.goal }],
      ['POST', '/v1/sub-goals', { title: 'pwned', bucket: B.bucket }],
      ['PATCH', '/v1/buckets/b-fitness', { name: 'pwned' }],
    ]
    for (const [m, p, body] of tries) expect((await call(k, m, p, body)).status, `${m} ${p}`).toBe(404)
    const { data: bk } = await admin.from('buckets').select('name, archived_at').eq('id', B.bucket).single()
    expect(bk).toEqual({ name: 'b-Fitness', archived_at: null })
    const { data: gl } = await admin.from('chief_goals').select('title, status').eq('id', B.goal).single()
    expect(gl).toMatchObject({ title: 'b cut to 180', status: 'active' })
    const { data: sg } = await admin.from('sub_goals').select('title, status').eq('id', B.run).single()
    expect(sg).toMatchObject({ title: 'b run', status: 'active' })
  })

  it('undoing the creation is refused once the bucket was renamed since — and works on an untouched one', async () => {
    expect((await undo(acts.createBucket)).error?.message).toMatch(/Changed since/)    // Reading → Books
    await call(k, 'POST', '/v1/buckets/glow%20up/archive')                               // all 5 are in use again
    const fresh = await call(k, 'POST', '/v1/buckets', { name: 'Temp' })
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(201)
    expect((await undo(fresh.body.action_id)).error).toBeNull()
    const { data } = await admin.from('buckets').select('archived_at').eq('id', fresh.body.data.bucket.id).single()
    expect(data!.archived_at).not.toBeNull()
  })
})
