// Pure logic for the agent API — no Deno APIs, no network, no imports — so
// vitest can run it (src/test/next.test.ts) and the edge function can ship it
// beside index.ts. Every rule here mirrors the app; the source each one ports
// is named on it, so the API and the Now screen never disagree.

/* ------------------------------------------------------------------ */
/*  Time & dates                                                        */
/* ------------------------------------------------------------------ */

/** 'HH:MM' or Postgres 'HH:MM:SS' → minutes from midnight (seconds ignored). */
export function toMin(t: string): number {
  const [h, m] = t.split(':')
  return Number(h) * 60 + Number(m)
}

/** minutes → 'HH:MM', clamped to the day (useClock.minutesToTime). */
export function hhmm(min: number): string {
  const m = Math.max(0, Math.min(1439, Math.round(min)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** 'HH:MM[:SS]' | null → 'HH:MM' | null — the API never leaks seconds. */
export function trimTime(t: string | null): string | null {
  return t ? t.slice(0, 5) : null
}

/** minutes → '3:00pm' — for summaries a voice assistant reads aloud. */
export function fmt12(min: number): string {
  const h = Math.floor(min / 60) % 24
  const m = min % 60
  const ap = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return m === 0 ? `${h12}${ap}` : `${h12}:${String(m).padStart(2, '0')}${ap}`
}

/** The user's local date + minutes-from-midnight (port of notify-dispatch). */
export function localParts(tz: string, now: Date = new Date()): { date: string; minutes: number } {
  let date: string, time: string
  try {
    date = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now)
    time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(now)
  } catch {
    date = now.toISOString().slice(0, 10)
    time = now.toISOString().slice(11, 16)
  }
  // Some ICU builds format midnight as 24:00.
  const minutes = toMin(time) % 1440
  return { date, minutes }
}

/** A real calendar date in YYYY-MM-DD (rejects 2026-02-30). */
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(s + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** ISO date + n days. UTC math, so the host's timezone can't shift it. */
export function isoAdd(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Whole days from a to b (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b.slice(0, 10) + 'T00:00:00Z') - Date.parse(a.slice(0, 10) + 'T00:00:00Z')) / 86_400_000)
}

/** 0=Sun … 6=Sat (src/lib/week.ts weekdayOf). */
export function weekdayOf(iso: string): number {
  return new Date(iso + 'T00:00:00Z').getUTCDay()
}

/** Monday–Sunday week containing iso (src/lib/week.ts weekRange). */
export function weekRange(iso: string): { start: string; end: string } {
  const day = weekdayOf(iso)
  const start = isoAdd(iso, day === 0 ? -6 : 1 - day)
  return { start, end: isoAdd(start, 6) }
}

/* ------------------------------------------------------------------ */
/*  Now / Next                                                          */
/* ------------------------------------------------------------------ */

export interface NextBlock {
  id: string
  title: string
  start: string | null   // 'HH:MM[:SS]'
  end: string | null
  status: string         // planned | done | missed | moved
  is_major?: boolean
  bucket?: string | null
  date?: string
}

export interface BehindSubGoal {
  id: string
  title: string
  bucket: string | null
  deficit: number        // cadence_per_week − this week's planned/done
  isPrimaryGoal: boolean // belongs to a bucket's chief (is_primary) goal
}

export interface DueTask {
  id: string
  title: string
  due_date: string
  is_major: boolean
}

export interface NextInput {
  nowMin: number
  today: string
  committed: boolean
  blocks: NextBlock[]      // today's, dropped already excluded
  triage: NextBlock[]      // yesterday's still-planned
  behind: BehindSubGoal[]
  dueTasks?: DueTask[]     // tasks.due_date — unused by the app today
}

export type SuggestionKind =
  | 'continue' | 'get_ready' | 'todo' | 'task' | 'triage' | 'sub_goal' | 'commit' | 'open'

export interface Suggestion {
  kind: SuggestionKind
  text: string
  ref?: { type: 'block' | 'task' | 'sub_goal'; id: string; title: string }
}

export interface NextResult {
  now: NextBlock | null
  next: NextBlock | null
  suggestion: Suggestion
  reason: string
}

/** Lead time that turns "next" into "get ready". */
export const GET_READY_MIN = 15
/** Smallest free window worth filling with something. */
export const MIN_FREE_MIN = 15
/** Before this, an uncommitted day gets "commit today's plan". */
export const COMMIT_BY_MIN = 12 * 60

const isTimed = (b: NextBlock) => !!b.start && !!b.end
const live = (b: NextBlock) => b.status !== 'missed' && b.status !== 'moved'
const byStart = (a: NextBlock, b: NextBlock) => toMin(a.start!) - toMin(b.start!)

/**
 * What to do right now. current/next follow NowPage.tsx:247-270 exactly:
 * timed blocks only, missed/moved never count, start inclusive, end
 * exclusive, a done block can still be "now". Then, in order: keep going →
 * get ready (≤15 min) → fill free time (major to-do → to-do → task due →
 * yesterday's leftover → sub-goal furthest behind its week) → commit the day
 * (before noon) → open time.
 */
export function decideNext(input: NextInput): NextResult {
  const { nowMin, committed } = input
  const timed = input.blocks.filter(b => isTimed(b) && live(b)).sort(byStart)

  const now = timed.find(b => toMin(b.start!) <= nowMin && nowMin < toMin(b.end!)) ?? null
  const next = timed.find(b => toMin(b.start!) > nowMin) ?? null

  // 1. Mid-block and it isn't done yet — stay with it.
  if (now && now.status === 'planned') {
    const left = toMin(now.end!) - nowMin
    return {
      now, next,
      suggestion: { kind: 'continue', text: `Keep going on ${now.title} — ${left} min left.`, ref: blockRef(now) },
      reason: `${now.title} runs until ${fmt12(toMin(now.end!))}.`,
    }
  }

  // 2. Something starts soon.
  if (next) {
    const gap = toMin(next.start!) - nowMin
    if (gap <= GET_READY_MIN) {
      return {
        now, next,
        suggestion: { kind: 'get_ready', text: `Get ready for ${next.title} at ${fmt12(toMin(next.start!))}.`, ref: blockRef(next) },
        reason: `${next.title} starts in ${gap} min.`,
      }
    }
  }

  // 3. Free time: fill it with the best open item.
  const free = (next ? toMin(next.start!) : 24 * 60) - nowMin
  const until = next ? ` before ${next.title} at ${fmt12(toMin(next.start!))}` : ''
  if (free >= MIN_FREE_MIN) {
    const fill = pickFill(input)
    if (fill) {
      return {
        now, next, suggestion: fill.suggestion,
        reason: `You have ${spanMin(free)} free${until}; ${fill.why}.`,
      }
    }
  }

  // 4. The day isn't committed yet and it's still morning.
  if (!committed && nowMin < COMMIT_BY_MIN) {
    return {
      now, next,
      suggestion: { kind: 'commit', text: "Commit today's plan." },
      reason: 'Nothing is pressing yet and today isn\'t committed — two minutes to lock it in.',
    }
  }

  // 5. Nothing to do.
  return {
    now, next,
    suggestion: {
      kind: 'open',
      text: next ? `Nothing to do until ${next.title} at ${fmt12(toMin(next.start!))}.` : 'Nothing scheduled — your time is open.',
    },
    reason: next ? `Your next block is ${next.title}.` : 'No blocks, to-dos or catch-up items are left for today.',
  }
}

function pickFill(input: NextInput): { suggestion: Suggestion; why: string } | null {
  const untimed = input.blocks.filter(b => !b.start && b.status === 'planned')

  const major = untimed.find(b => b.is_major)
  if (major) return { suggestion: todo(major), why: `${major.title} is a major to-do for today` }

  if (untimed[0]) return { suggestion: todo(untimed[0]), why: `${untimed[0].title} is on today's to-do list` }

  const tasks = [...(input.dueTasks ?? [])]
    .filter(t => t.due_date <= input.today)
    .sort((a, b) => Number(b.is_major) - Number(a.is_major) || a.due_date.localeCompare(b.due_date))
  if (tasks[0]) {
    const t = tasks[0]
    const when = t.due_date < input.today ? 'overdue' : 'due today'
    return {
      suggestion: { kind: 'task', text: `Do ${t.title} (${when}).`, ref: { type: 'task', id: t.id, title: t.title } },
      why: `${t.title} is ${when}`,
    }
  }

  const left = input.triage.find(b => b.status === 'planned')
  if (left) {
    return {
      suggestion: { kind: 'triage', text: `Finish ${left.title} from yesterday — or let it go.`, ref: blockRef(left) },
      why: `${left.title} was left planned yesterday`,
    }
  }

  const behind = [...input.behind]
    .filter(s => s.deficit > 0)
    .sort((a, b) => Number(b.isPrimaryGoal) - Number(a.isPrimaryGoal) || b.deficit - a.deficit)
  if (behind[0]) {
    const s = behind[0]
    return {
      suggestion: { kind: 'sub_goal', text: `Fit in ${s.title}.`, ref: { type: 'sub_goal', id: s.id, title: s.title } },
      why: `${s.title} is ${s.deficit} short of its weekly target`,
    }
  }
  return null
}

function todo(b: NextBlock): Suggestion {
  return { kind: 'todo', text: `Knock out ${b.title}.`, ref: blockRef(b) }
}

function blockRef(b: NextBlock) {
  return { type: 'block' as const, id: b.id, title: b.title }
}

function spanMin(min: number): string {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60), m = min % 60
  return m ? `${h}h ${m}m` : `${h}h`
}

/* ------------------------------------------------------------------ */
/*  Consistency — port of src/lib/consistency.ts (keep in step)         */
/* ------------------------------------------------------------------ */

export interface ScoreBlock { date: string; status: string; bucketId: string | null }
export interface BucketScore { done: number; countable: number; pct: number | null }

export function computeConsistency(params: {
  blocks: ScoreBlock[]
  committedDates: Set<string>
  buckets: { id: string; state: string }[]
  today: string
  windowDays?: number
}) {
  const { blocks, committedDates, buckets, today, windowDays = 14 } = params
  const start = isoAdd(today, -(windowDays - 1))
  const finalize = (done: number, countable: number): BucketScore =>
    ({ done, countable, pct: countable === 0 ? null : done / countable })

  const countable = blocks.filter(b =>
    b.date >= start && b.date <= today && committedDates.has(b.date) &&
    (b.status === 'done' || b.status === 'missed'))

  const overall = finalize(countable.filter(b => b.status === 'done').length, countable.length)

  const byBucket: Record<string, BucketScore> = {}
  for (const bucket of buckets) {
    const bs = countable.filter(b => b.bucketId === bucket.id)
    byBucket[bucket.id] = finalize(bs.filter(b => b.status === 'done').length, bs.length)
  }

  let wSum = 0, wTotal = 0
  for (const bucket of buckets) {
    if (bucket.state === 'parked') continue
    const s = byBucket[bucket.id]
    if (s.pct == null) continue
    wSum += s.pct * s.countable
    wTotal += s.countable
  }
  const lifeGpa = wTotal === 0 ? null : Math.round((wSum / wTotal) * 4 * 10) / 10

  return { overall, byBucket, lifeGpa, windowDays }
}

/* ------------------------------------------------------------------ */
/*  Goal pace — the math of src/lib/pace.ts computePace (no UI text)    */
/* ------------------------------------------------------------------ */

export interface PaceInput {
  baseline_value: number | null
  target_value: number | null
  deadline: string | null
  created_at: string
}

export interface Pace {
  hasData: boolean
  current: number | null
  pct: number           // 0–100, progress baseline → target
  expectedPct: number   // where you'd be on a straight line to the deadline
  onPace: boolean
  daysLeft: number | null
}

export function computePace(goal: PaceInput, latest: number | null, today: string): Pace {
  const { target_value: target, baseline_value: baseline, deadline } = goal
  const current = latest ?? baseline
  const none: Pace = { hasData: false, current, pct: 0, expectedPct: 0, onPace: true, daysLeft: deadline ? daysBetween(today, deadline) : null }
  if (target == null || baseline == null || !deadline || target === baseline) return none

  const cur = current ?? baseline
  const pct = Math.max(0, Math.min(100, ((cur - baseline) / (target - baseline)) * 100))
  const totalDays = daysBetween(goal.created_at, deadline)
  const elapsed = daysBetween(goal.created_at, today)
  const expectedPct = totalDays > 0 ? Math.max(0, Math.min(100, (elapsed / totalDays) * 100)) : 0

  return {
    hasData: true, current: cur,
    pct: Math.round(pct), expectedPct: Math.round(expectedPct),
    onPace: pct + 0.5 >= expectedPct,
    daysLeft: daysBetween(today, deadline),
  }
}

/* ------------------------------------------------------------------ */
/*  Friendly references — "the workout block", not a UUID               */
/* ------------------------------------------------------------------ */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface Matchable { id: string; title: string; date?: string | null }

export type MatchResult<T> =
  | { kind: 'one'; item: T }
  | { kind: 'none' }
  | { kind: 'many'; candidates: T[] }

/**
 * Resolve free text to one item. An exact (case-insensitive) title beats a
 * substring match. Within the best tier, a single item dated today wins;
 * otherwise more than one candidate is ambiguous — the caller answers 409 so
 * the assistant asks which one instead of guessing. Candidates come back
 * nearest-to-today first (today, then upcoming, then past).
 */
export function rankMatches<T extends Matchable>(items: T[], query: string, today: string): MatchResult<T> {
  const q = query.trim().toLowerCase()
  if (!q) return { kind: 'none' }
  const exact = items.filter(i => i.title.trim().toLowerCase() === q)
  const partial = items.filter(i => i.title.toLowerCase().includes(q))
  const tier = exact.length ? exact : partial
  if (tier.length === 0) return { kind: 'none' }
  if (tier.length === 1) return { kind: 'one', item: tier[0] }

  const onToday = tier.filter(i => i.date === today)
  if (onToday.length === 1) return { kind: 'one', item: onToday[0] }

  const distance = (d?: string | null) => {
    if (!d) return 0
    const n = daysBetween(today, d)
    return n >= 0 ? n : 1000 - n          // upcoming before past
  }
  return { kind: 'many', candidates: [...tier].sort((a, b) => distance(a.date) - distance(b.date)).slice(0, 5) }
}

/* ------------------------------------------------------------------ */
/*  Body validation — each returns an error message or null             */
/* ------------------------------------------------------------------ */

export const isHHMM = (s: unknown): s is string =>
  typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s)

export function checkText(v: unknown, field: string, min: number, max: number): string | null {
  if (typeof v !== 'string') return `${field} must be text`
  const n = v.trim().length
  if (n < min) return min === 1 ? `${field} can't be empty` : `${field} must be at least ${min} characters`
  if (n > max) return `${field} must be at most ${max} characters`
  return null
}

export function checkTime(v: unknown, field: string): string | null {
  return isHHMM(v) ? null : `${field} must be HH:MM (24-hour)`
}

export function checkDate(v: unknown, field: string): string | null {
  return typeof v === 'string' && isIsoDate(v) ? null : `${field} must be YYYY-MM-DD`
}

export function checkNumber(v: unknown, field: string, min = -1e9, max = 1e9): string | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return `${field} must be a number`
  if (v < min || v > max) return `${field} must be between ${min} and ${max}`
  return null
}

/**
 * A track-it value → the hit/close/missed the app shows. The app only ever
 * writes ratings, so a bare value needs one to be visible there.
 * ≥ target → hit, ≥ 75% → close, else missed. No target → no rating.
 */
export const CLOSE_RATIO = 0.75
export function deriveRating(value: number, target: number | null): 'hit' | 'close' | 'missed' | null {
  if (target == null || target <= 0) return null
  if (value >= target) return 'hit'
  if (value >= target * CLOSE_RATIO) return 'close'
  return 'missed'
}

/* ------------------------------------------------------------------ */
/*  Structure: recurrence + bucket slots                                */
/* ------------------------------------------------------------------ */

/** How far ahead a recurring sub-goal fills the calendar (src/lib/recurrence.ts). */
export const RECUR_HORIZON_DAYS = 56

/**
 * The accent slots: a bucket's colour is its identity (src/lib/accent.ts).
 * The first five are everyone's; 'teal' is a 6th slot that only accounts with
 * profiles.max_buckets = 6 get (the database enforces it too).
 */
export const ACCENT_SLOTS = ['school', 'work', 'fitness', 'looks', 'hobby', 'teal'] as const
export type AccentSlot = typeof ACCENT_SLOTS[number]

/** Default bucket allowance; profiles.max_buckets can raise it to 6. */
export const DEFAULT_MAX_BUCKETS = 5

/** The slots an allowance opens: the first five, plus teal at six (slotsFor in accent.ts). */
export function slotsFor(maxBuckets: number): readonly AccentSlot[] {
  return ACCENT_SLOTS.slice(0, Math.max(5, Math.min(6, maxBuckets)))
}

/** Name offered when a bucket claims a slot (DEFAULT_BUCKET_NAMES). */
export const DEFAULT_BUCKET_NAMES: Record<AccentSlot, string> = {
  school: 'School', work: 'Work', fitness: 'Physical Fitness', looks: 'Looks', hobby: 'Hobby',
  teal: 'New bucket',
}

/**
 * Dates a recurring sub-goal lands on: from `from` through `from + horizon`
 * (inclusive — 57 days by default), on the given weekdays (0=Sun…6=Sat).
 * Port of materializeRecurrence's loop; the caller skips dates it already has.
 */
export function recurrenceDates(from: string, days: number[], horizon = RECUR_HORIZON_DAYS): string[] {
  if (!days.length) return []
  const out: string[] = []
  for (let i = 0; i <= horizon; i++) {
    const d = isoAdd(from, i)
    if (days.includes(weekdayOf(d))) out.push(d)
  }
  return out
}

/** A recurrence's block times: 'HH:MM' start, end = start + duration, wrapping at midnight like useClock.addMinutes. */
export function recurrenceTimes(time: string | null, durationMin: number | null): { start: string | null; end: string | null } {
  if (!time) return { start: null, end: null }
  const start = time.slice(0, 5)
  const end = (toMin(start) + (durationMin ?? 60)) % 1440
  return { start, end: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}` }
}

const DAY_NAMES: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
}

/**
 * Weekdays from an assistant: [1,3,5], ["mon","wed","fri"], "weekdays",
 * "weekends" or "daily". Returns sorted unique 0–6, or an error message.
 */
export function parseDays(input: unknown): number[] | string {
  if (input === 'daily' || input === 'everyday' || input === 'every day') return [0, 1, 2, 3, 4, 5, 6]
  if (input === 'weekdays') return [1, 2, 3, 4, 5]
  if (input === 'weekends') return [0, 6]
  if (!Array.isArray(input) || input.length === 0 || input.length > 7) {
    return 'days must be a list of weekdays (e.g. ["mon","wed","fri"] or [1,3,5]), or "daily", "weekdays", "weekends"'
  }
  const out = new Set<number>()
  for (const d of input) {
    if (typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6) { out.add(d); continue }
    if (typeof d === 'string' && d.trim().toLowerCase() in DAY_NAMES) { out.add(DAY_NAMES[d.trim().toLowerCase()]); continue }
    return `"${String(d)}" isn't a weekday — use 0–6 (Sunday = 0) or names like "mon"`
  }
  return [...out].sort((a, b) => a - b)
}

/** The slot a new bucket gets: the one asked for if free, else the first free one (useBucketAdmin.createBucket). */
export function pickSlot(requested: string | null | undefined, used: string[], maxBuckets = DEFAULT_MAX_BUCKETS): AccentSlot | null {
  const free = slotsFor(maxBuckets).filter(s => !used.includes(s))
  if (requested && (free as readonly string[]).includes(requested)) return requested as AccentSlot
  return free[0] ?? null
}

/** Human list of weekdays: "Mon, Wed and Fri" / "every day" / "weekdays". */
export function daysLabel(days: number[]): string {
  const key = days.join(',')
  if (key === '0,1,2,3,4,5,6') return 'every day'
  if (key === '1,2,3,4,5') return 'weekdays'
  if (key === '0,6') return 'weekends'
  const names = days.map(d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d])
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]
}

/* ------------------------------------------------------------------ */
/*  Steps: sub-goals that never go on the calendar                      */
/* ------------------------------------------------------------------ */

const CALENDAR_FIELDS = ['days', 'cadence_per_week', 'time', 'end_time', 'duration_min', 'daily_target', 'target_unit']

/**
 * Body → sub-goal columns for a step (type 'step'): a title and an optional
 * "by" date (null = later). Calendar and tracking fields are refused, and
 * cleared, so a step never generates blocks. `base` = current row on edit.
 */
export function stepColumns(
  b: Record<string, unknown>,
  base: Record<string, unknown> | null,
): { cols: Record<string, unknown> } | { error: string } {
  if (CALENDAR_FIELDS.some(f => b[f] != null)) {
    return { error: 'steps don’t go on the calendar: days, times, cadence and daily targets are for schedule_it and track_it sub-goals' }
  }
  const cols: Record<string, unknown> = { type: 'step' }
  if (b.title !== undefined || !base) {
    const e = checkText(b.title, 'title', 1, 80)
    if (e) return { error: e }
    cols.title = (b.title as string).trim()
  }
  if (b.target_date !== undefined && b.target_date !== null) {
    const e = checkDate(b.target_date, 'target_date')
    if (e) return { error: e }
  }
  cols.target_date = b.target_date !== undefined ? (b.target_date ?? null) : ((base?.target_date as string | null) ?? null)
  Object.assign(cols, {
    cadence_per_week: null, recurrence_days: null, recurrence_time: null, recurrence_duration_min: null,
    daily_target: null, target_unit: null,
  })
  return { cols }
}

/* ------------------------------------------------------------------ */
/*  Nutrition                                                           */
/* ------------------------------------------------------------------ */

const MACRO_FIELDS = ['kcal', 'protein_g', 'carbs_g', 'fat_g'] as const

function macro(v: unknown, field: string): { v: number | null } | { error: string } {
  if (v === null) return { v: null }
  const e = checkNumber(v, field, 0, 20000)
  return e ? { error: e } : { v: Math.round((v as number) * 10) / 10 }
}

/**
 * Body → meal columns. Create (base null): name required, date defaults to
 * today, planned and on-plan unless `eaten: true` (food already eaten,
 * off-plan). Edit: only the fields sent.
 */
export function mealColumns(
  b: Record<string, unknown>,
  base: Record<string, unknown> | null,
  today: string,
): { cols: Record<string, unknown> } | { error: string } {
  const cols: Record<string, unknown> = {}
  if (b.name !== undefined || !base) {
    const e = checkText(b.name, 'name', 1, 120)
    if (e) return { error: e }
    cols.name = (b.name as string).trim()
  }
  if (b.date !== undefined || !base) {
    const d = b.date ?? today
    const e = checkDate(d, 'date')
    if (e) return { error: e }
    cols.date = d
  }
  if (b.time !== undefined || !base) {
    if (b.time != null) { const e = checkTime(b.time, 'time'); if (e) return { error: e } }
    cols.time = b.time ?? null
  }
  if (b.items !== undefined || !base) {
    if (b.items != null) { const e = checkText(b.items, 'items', 1, 500); if (e) return { error: e } }
    cols.items = b.items == null ? null : (b.items as string).trim()
  }
  for (const f of MACRO_FIELDS) {
    if (b[f] === undefined && base) continue
    const r = macro(b[f] ?? null, f)
    if ('error' in r) return r
    cols[f] = r.v
  }
  if (!base) {
    const eaten = b.eaten === true
    Object.assign(cols, { status: eaten ? 'eaten' : 'planned', on_plan: !eaten, eaten_at: eaten ? new Date().toISOString() : null })
  }
  return { cols }
}

/** Body → diet phase columns (bucket is resolved by the caller). */
export function planColumns(b: Record<string, unknown>, today: string): { cols: Record<string, unknown> } | { error: string } {
  const e1 = checkText(b.name, 'name', 1, 80)
  if (e1) return { error: e1 }
  const start = b.start_date ?? today
  const e2 = checkDate(start, 'start_date')
  if (e2) return { error: e2 }
  if (b.end_date != null) {
    const e3 = checkDate(b.end_date, 'end_date')
    if (e3) return { error: e3 }
    if ((b.end_date as string) < (start as string)) return { error: 'end_date can’t be before start_date' }
  }
  const cols: Record<string, unknown> = { name: (b.name as string).trim(), start_date: start, end_date: b.end_date ?? null }
  for (const f of [...MACRO_FIELDS, 'water_ml']) {
    const r = macro(b[f] ?? null, f)
    if ('error' in r) return r
    cols[f] = r.v
  }
  return { cols }
}

export const CUP_ML = 240

/** Body → millilitres to add (negative corrects). */
export function waterDelta(b: Record<string, unknown>): { ml: number } | { error: string } {
  const field = b.ml !== undefined ? 'ml' : b.cups !== undefined ? 'cups' : null
  if (!field) return { error: 'send ml or cups' }
  const e = checkNumber(b[field], field, field === 'ml' ? -5000 : -20, field === 'ml' ? 5000 : 20)
  if (e) return { error: e }
  const ml = Math.round((b[field] as number) * (field === 'cups' ? CUP_ML : 1))
  if (ml === 0) return { error: `${field} must not be 0` }
  return { ml }
}

/** Same rule as the app's planForDate (src/lib/nutrition.ts). */
export function planForDateApi<T extends { start_date: string; end_date: string | null }>(plans: T[], date: string): T | null {
  return plans
    .filter(p => p.start_date <= date && (p.end_date == null || date <= p.end_date))
    .sort((a, b) => b.start_date.localeCompare(a.start_date))[0] ?? null
}
