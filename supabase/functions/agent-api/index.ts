// The agent API: lets an assistant (Muse, Claude, anything that speaks REST)
// read LifeHub with a personal key from Settings → Connected assistants.
//
//   GET   /v1/me | today | next | week | goals | tasks | metrics | journal
//   POST  /v1/blocks · /v1/tasks · /v1/track · /v1/journal · /v1/workouts
//   PATCH /v1/blocks/:id · /v1/tasks/:id
//   POST  /v1/blocks/:id/complete|drop · /v1/tasks/:id/complete|drop
//   POST  /v1/goals/:id/progress
//   POST  /v1/buckets · PATCH /v1/buckets/:id · POST /v1/buckets/:id/archive
//   POST  /v1/goals · PATCH /v1/goals/:id · POST /v1/goals/:id/drop
//   POST  /v1/sub-goals · PATCH /v1/sub-goals/:id · POST /v1/sub-goals/:id/drop
//
// Any :id may be a UUID or plain text ("workout") matched against titles;
// more than one match → 409 with candidates, so the assistant asks.
//
// Auth is `Authorization: Bearer lm_live_…`. Only sha256(key) is stored
// (20261206_agent_api_keys.sql), so we hash and look it up. Deployed with
// verify_jwt=false — there's no Supabase JWT here; the key IS the auth.
//
// TENANT ISOLATION. This runs on the service-role client, which bypasses RLS.
// Every read goes through own(), which pins `.eq(user_id, uid)`; nested rows
// (workout sets, a block's bucket) are only reached through an owned parent,
// and embedded buckets are re-checked against uid before anything is shown.
// Writes: inserts go through insertOwn() (user_id forced to the caller),
// updates through updateOwn() (`.eq(user_id, uid)` on every one), and every
// id a request names is first resolved through own() — another user's id is
// simply "not found". The few direct svc calls are the key lookup (agent_api_authenticate),
// the activity log, child rows of a workout this request just created, the
// exercise library (pinned to the caller or the shared library), and the
// PR history (inner-joined to the caller's workouts).
//
// Public, no key: GET /v1/openapi.json (the spec agents read) and GET /v1
// (a pointer to it). Both are static — no user data.
//
// Server-to-server: no CORS. Every response carries a plain-English `summary`
// a voice assistant can read aloud, plus structured `data`, in the user's
// local time (profiles.timezone).
import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import {
  ACCENT_SLOTS, DEFAULT_MAX_BUCKETS, checkDate, checkNumber, checkText, checkTime, computeConsistency, computePace, daysLabel, decideNext,
  DEFAULT_BUCKET_NAMES, deriveRating, fmt12, hhmm, isIsoDate, isoAdd, localParts, parseDays, pickSlot, rankMatches,
  recurrenceDates, recurrenceTimes, toMin, trimTime, UUID_RE, weekRange, weekdayOf,
  type BehindSubGoal, type Matchable, type NextBlock,
  stepColumns, mealColumns, planColumns, waterDelta, planForDateApi,
} from "./next.ts"
import { openapi } from "./openapi.ts"

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const svc = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } })

const KEY_RE = /^lm_live_[A-Za-z0-9_-]{43}$/
const RATE_PER_MIN = 60
const DOCS_URL = "https://github.com/Nhill5/lifemap/blob/main/docs/agent-api.md"

type Json = Record<string, unknown>

const json = (b: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...extra } })

class HttpError extends Error {
  constructor(public status: number, message: string, public summary = message, public extra: Json = {}) { super(message) }
}
const fail = (status: number, error: string, summary = error, extra: Json = {}) => json({ error, summary, ...extra }, status)
const bad = (msg: string): never => { throw new HttpError(400, msg) }

/* ------------------------------------------------------------------ */
/*  Auth & rate limit                                                   */
/* ------------------------------------------------------------------ */

interface Caller { keyId: string; uid: string; scopes: string[]; retryAfter: number }

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("")
}

/**
 * One atomic DB call (agent_api_authenticate, 20261207 migration): resolve an
 * unrevoked key by hash, stamp last_used_at, and count the request against a
 * 60-second window kept on the key row. The window lives in Postgres, not in
 * this isolate, so a burst spread across isolates is still limited.
 */
async function authenticate(req: Request): Promise<Caller | null> {
  const key = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim()
  if (!KEY_RE.test(key)) return null
  const { data, error } = await svc.rpc("agent_api_authenticate", { p_hash: await sha256Hex(key), p_limit: RATE_PER_MIN })
  if (error) { console.error("agent-api auth", error.message); return null }
  const row = (data as { key_id: string; user_id: string; scopes: string[] | null; retry_after: number }[] | null)?.[0]
  if (!row) return null
  return { keyId: row.key_id, uid: row.user_id, scopes: row.scopes ?? [], retryAfter: row.retry_after }
}

/* ------------------------------------------------------------------ */
/*  Tenant-scoped reads                                                 */
/* ------------------------------------------------------------------ */

/** The ONLY way to read user data: every query is pinned to the caller. */
function own(uid: string, table: string, cols: string, ownerCol = "user_id") {
  return svc.from(table).select(cols).eq(ownerCol, uid)
}

/** Throw on a Supabase error instead of silently returning partial data. */
function rows<T = Json>(res: { data: unknown; error: { message: string } | null }): T[] {
  if (res.error) throw new Error(res.error.message)
  return (res.data ?? []) as T[]
}

type Bucket = { id: string; name: string; color: string; user_id: string } | null

/** An embedded bucket, only if it's really the caller's (FKs don't check owner). */
function mine(uid: string, b: Bucket): Bucket {
  return b && b.user_id === uid ? b : null
}

const BLOCK_SELECT =
  "id, title, date, start_time, end_time, status, description, source, sub_goal_id, task_id, " +
  "tasks(id, is_major, rollover_count, buckets(id, name, color, user_id)), " +
  "sub_goals(id, buckets(id, name, color, user_id))"

interface ApiBlock {
  id: string; title: string; date: string; start: string | null; end: string | null
  status: string; description: string | null; source: string
  bucket: string | null; bucket_color: string | null; is_major: boolean; rollover_count: number
  sub_goal_id: string | null; task_id: string | null
}

// deno-lint-ignore no-explicit-any
function toBlock(uid: string, r: any): ApiBlock {
  const bucket = mine(uid, r.tasks?.buckets ?? null) ?? mine(uid, r.sub_goals?.buckets ?? null)
  return {
    id: r.id, title: r.title, date: r.date,
    start: trimTime(r.start_time), end: trimTime(r.end_time),
    status: r.status, description: r.description ?? null, source: r.source,
    bucket: bucket?.name ?? null, bucket_color: bucket?.color ?? null,
    is_major: !!r.tasks?.is_major, rollover_count: r.tasks?.rollover_count ?? 0,
    sub_goal_id: r.sub_goal_id, task_id: r.task_id,
  }
}

/** Blocks between two dates, as the app shows them (useBlocks: dropped excluded). */
async function blocksBetween(uid: string, from: string, to: string): Promise<ApiBlock[]> {
  const res = await own(uid, "blocks", BLOCK_SELECT)
    .gte("date", from).lte("date", to)
    .in("status", ["planned", "done", "missed", "moved"])
    .order("date").order("start_time", { nullsFirst: false }).order("id")
  return rows(res).map(r => toBlock(uid, r))
}

const timedFirst = (a: ApiBlock, b: ApiBlock) =>
  a.start && b.start ? toMin(a.start) - toMin(b.start) : a.start ? -1 : b.start ? 1 : 0

async function committedDates(uid: string, from: string, to: string): Promise<Set<string>> {
  const res = await own(uid, "day_plans", "date, committed_at").gte("date", from).lte("date", to)
  return new Set(rows<{ date: string; committed_at: string | null }>(res).filter(p => p.committed_at).map(p => p.date))
}

interface Cadence {
  id: string; title: string; bucket: string | null; chief_goal_id: string | null
  cadence: number; scheduled: number; done: number; behind: number; onDate: number
}

/** Weekly cadence for active schedule_it sub-goals (useProposals' rule). */
async function cadenceFor(uid: string, date: string): Promise<Cadence[]> {
  const { start, end } = weekRange(date)
  const subs = rows<{
    id: string; title: string; cadence_per_week: number | null; chief_goal_id: string | null
    buckets: Bucket & { archived_at: string | null }
  }>(await own(uid, "sub_goals", "id, title, cadence_per_week, chief_goal_id, buckets!inner(id, name, color, user_id, archived_at)")
    .eq("status", "active").eq("type", "schedule_it").is("buckets.archived_at", null))
  if (!subs.length) return []

  const wk = rows<{ sub_goal_id: string; date: string; status: string }>(
    await own(uid, "blocks", "sub_goal_id, date, status")
      .in("sub_goal_id", subs.map(s => s.id))
      .gte("date", start).lte("date", end)
      .in("status", ["planned", "done"]))

  return subs.map(s => {
    const mineBlocks = wk.filter(b => b.sub_goal_id === s.id)
    const cadence = s.cadence_per_week ?? 0
    return {
      id: s.id, title: s.title, bucket: mine(uid, s.buckets)?.name ?? null, chief_goal_id: s.chief_goal_id,
      cadence,
      scheduled: mineBlocks.length,
      done: mineBlocks.filter(b => b.status === "done").length,
      behind: Math.max(0, cadence - mineBlocks.length),
      onDate: mineBlocks.filter(b => b.date === date).length,
    }
  })
}

async function primaryGoalIds(uid: string): Promise<Set<string>> {
  const res = await own(uid, "chief_goals", "id").eq("status", "active").eq("is_primary", true)
  return new Set(rows<{ id: string }>(res).map(g => g.id))
}

/* ------------------------------------------------------------------ */
/*  Context: who, where, when                                           */
/* ------------------------------------------------------------------ */

interface Ctx {
  uid: string
  keyId: string
  tz: string
  today: string
  nowMin: number
  profile: Json
  params: URLSearchParams
  method: string
  path: string
  ref: string | null     // the :id segment, decoded (UUID or match text)
  body: Json             // parsed JSON body for POST/PATCH, {} for GET
}

function dateParam(ctx: Ctx): string {
  const d = ctx.params.get("date")
  if (d == null || d === "") return ctx.today
  if (!isIsoDate(d)) throw new HttpError(400, "date must be YYYY-MM-DD")
  return d
}

function daysParam(ctx: Ctx, def = 7): number {
  const raw = ctx.params.get("days")
  if (raw == null || raw === "") return def
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 90) throw new HttpError(400, "days must be a whole number from 1 to 90")
  return n
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`
const dayName = (iso: string) =>
  ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekdayOf(iso)]
const when = (b: ApiBlock) => (b.start ? `${fmt12(toMin(b.start))}` : "anytime")

/* ------------------------------------------------------------------ */
/*  Endpoints                                                           */
/* ------------------------------------------------------------------ */

function me(ctx: Ctx) {
  const p = ctx.profile
  return {
    summary: `It's ${fmt12(ctx.nowMin)} on ${dayName(ctx.today)}, ${ctx.today} (${ctx.tz}).`,
    data: {
      timezone: ctx.tz,
      wake_time: trimTime((p.wake_time as string) ?? null),
      sleep_time: trimTime((p.sleep_time as string) ?? null),
      accountability_dial: p.accountability_dial ?? "balanced",
    },
  }
}

async function today(ctx: Ctx) {
  const date = dateParam(ctx)
  const yesterday = isoAdd(date, -1)
  const [blocks, prev, committed, due] = await Promise.all([
    blocksBetween(ctx.uid, date, date),
    blocksBetween(ctx.uid, yesterday, yesterday),
    committedDates(ctx.uid, date, date),
    own(ctx.uid, "tasks", "id, title, due_date, is_major, status").eq("status", "todo").eq("due_date", date),
  ])
  blocks.sort(timedFirst)
  const isToday = date === ctx.today
  const overdue = isToday
    ? blocks.filter(b => b.start && b.end && b.status === "planned" && toMin(b.end) < ctx.nowMin)
    : []
  const done = blocks.filter(b => b.status === "done").length
  const remaining = blocks.filter(b => b.status === "planned").length
  const triage = prev.filter(b => b.status === "planned")

  const label = isToday ? "Today" : `${dayName(date)} ${date}`
  const first = blocks.find(b => b.status === "planned" && b.start && (!isToday || toMin(b.start) > ctx.nowMin))
  const summary = blocks.length === 0
    ? `${label}: nothing planned yet.`
    : `${label}: ${plural(blocks.length, "block")} — ${done} done, ${remaining} to go` +
      (overdue.length ? `, ${overdue.length} past their time` : "") +
      (first ? `. Next up: ${first.title} at ${when(first)}` : "") + "."

  return {
    summary: summary + (committed.has(date) ? "" : " The plan isn't committed."),
    data: {
      date,
      committed: committed.has(date),
      counts: { total: blocks.length, done, remaining, overdue: overdue.length },
      blocks,
      overdue_block_ids: overdue.map(b => b.id),
      leftover_from_yesterday: triage,
      tasks_due: rows(due),
    },
  }
}

async function next(ctx: Ctx) {
  const yesterday = isoAdd(ctx.today, -1)
  const [blocks, prev, committed, cadence, primaries, due] = await Promise.all([
    blocksBetween(ctx.uid, ctx.today, ctx.today),
    blocksBetween(ctx.uid, yesterday, yesterday),
    committedDates(ctx.uid, ctx.today, ctx.today),
    cadenceFor(ctx.uid, ctx.today),
    primaryGoalIds(ctx.uid),
    own(ctx.uid, "tasks", "id, title, due_date, is_major").eq("status", "todo").not("due_date", "is", null).lte("due_date", ctx.today),
  ])
  const asNext = (b: ApiBlock): NextBlock =>
    ({ id: b.id, title: b.title, start: b.start, end: b.end, status: b.status, is_major: b.is_major, bucket: b.bucket, date: b.date })
  const behind: BehindSubGoal[] = cadence
    .filter(c => c.cadence > 0 && c.behind > 0 && c.onDate === 0)
    .map(c => ({ id: c.id, title: c.title, bucket: c.bucket, deficit: c.behind, isPrimaryGoal: !!c.chief_goal_id && primaries.has(c.chief_goal_id) }))

  const r = decideNext({
    nowMin: ctx.nowMin, today: ctx.today, committed: committed.has(ctx.today),
    blocks: blocks.map(asNext), triage: prev.filter(b => b.status === "planned").map(asNext),
    behind, dueTasks: rows(due),
  })
  const pick = (b: NextBlock | null) => (b ? blocks.find(x => x.id === b.id) ?? null : null)
  return {
    summary: r.suggestion.text + (r.suggestion.kind === "open" ? "" : ` ${r.reason}`),
    data: { now: pick(r.now), next: pick(r.next), suggestion: r.suggestion, reason: r.reason },
  }
}

async function week(ctx: Ctx) {
  const { start, end } = weekRange(dateParam(ctx))
  const [blocks, committed, cadence] = await Promise.all([
    blocksBetween(ctx.uid, start, end),
    committedDates(ctx.uid, start, end),
    cadenceFor(ctx.uid, start),
  ])
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = isoAdd(start, i)
    const bs = blocks.filter(b => b.date === date).sort(timedFirst)
    return {
      date, weekday: dayName(date), committed: committed.has(date),
      done: bs.filter(b => b.status === "done").length,
      planned: bs.filter(b => b.status === "planned").length,
      missed: bs.filter(b => b.status === "missed").length,
      blocks: bs,
    }
  })
  const withCadence = cadence.filter(c => c.cadence > 0)
  // Furthest behind first; name three, count the rest — it gets read aloud.
  const behind = withCadence.filter(c => c.done < c.cadence)
    .sort((a, b) => (b.cadence - b.done) - (a.cadence - a.done))
  const named = behind.slice(0, 3).map(c => `${c.title} (${c.done} of ${c.cadence})`).join(", ")
  const more = behind.length > 3 ? `, and ${behind.length - 3} more` : ""
  const done = blocks.filter(b => b.status === "done").length
  const summary = `Week of ${start}: ${plural(blocks.length, "block")}, ${done} done.` +
    (withCadence.length
      ? behind.length
        ? ` Behind on ${named}${more}.`
        : " Every weekly target is met."
      : "")
  return {
    summary,
    data: {
      start, end, days,
      cadence: cadence.map(({ onDate: _o, chief_goal_id: _c, ...c }) => c),
    },
  }
}

/** Sub-goal kinds the API exposes. Valid enum values before and after the steps migration. */
const SUB_GOAL_API_TYPES = ["schedule_it", "track_it", "step"]
/** Kinds a calendar block may belong to. Steps never go on the calendar. */
const CALENDAR_SUB_TYPES = ["schedule_it", "track_it"]

async function goals(ctx: Ctx) {
  const [buckets, goalRows, subs, progress, cadence] = await Promise.all([
    own(ctx.uid, "buckets", "id, name, color, state, sort_order").is("archived_at", null).order("sort_order"),
    own(ctx.uid, "chief_goals", "id, bucket_id, title, is_primary, target_value, target_unit, baseline_value, deadline, created_at")
      .eq("status", "active").order("is_primary", { ascending: false }).order("created_at"),
    own(ctx.uid, "sub_goals", "id, bucket_id, chief_goal_id, title, type, cadence_per_week, daily_target, target_unit, recurrence_days, recurrence_time, target_date")
      // Open steps are listed too, with their target_date.
      .eq("status", "active").in("type", SUB_GOAL_API_TYPES).order("created_at"),
    own(ctx.uid, "chief_goal_progress", "chief_goal_id, date, value").order("date"),
    cadenceFor(ctx.uid, ctx.today),
  ])
  // deno-lint-ignore no-explicit-any
  const latest = new Map<string, any>()
  for (const p of rows<{ chief_goal_id: string; date: string; value: number }>(progress)) latest.set(p.chief_goal_id, p)
  const cad = new Map(cadence.map(c => [c.id, c]))

  // deno-lint-ignore no-explicit-any
  const subView = (s: any) => {
    const c = cad.get(s.id)
    return {
      id: s.id, title: s.title, type: s.type,
      cadence_per_week: s.cadence_per_week, daily_target: s.daily_target, target_unit: s.target_unit,
      recurrence_days: s.recurrence_days, recurrence_time: trimTime(s.recurrence_time),
      target_date: s.target_date ?? null,
      this_week: c ? { scheduled: c.scheduled, done: c.done } : null,
    }
  }
  // deno-lint-ignore no-explicit-any
  const allSubs = rows<any>(subs)
  // deno-lint-ignore no-explicit-any
  const allGoals = rows<any>(goalRows)

  // deno-lint-ignore no-explicit-any
  const out = rows<any>(buckets).map(b => ({
    id: b.id, name: b.name, color: b.color, state: b.state,
    goals: allGoals.filter(g => g.bucket_id === b.id).map(g => {
      const last = latest.get(g.id)
      return {
        id: g.id, title: g.title, is_chief: g.is_primary,
        current: last?.value ?? g.baseline_value, baseline: g.baseline_value,
        target: g.target_value, unit: g.target_unit, deadline: g.deadline,
        last_logged: last?.date ?? null,
        pace: computePace(g, last?.value ?? null, ctx.today),
        sub_goals: allSubs.filter(s => s.chief_goal_id === g.id).map(subView),
      }
    }),
    unlinked_sub_goals: allSubs.filter(s => s.bucket_id === b.id && !s.chief_goal_id).map(subView),
  }))

  const chiefs = out.flatMap(b => b.goals.filter(g => g.is_chief).map(g => ({ b, g })))
  const summary = out.length === 0
    ? "No buckets yet."
    : `${plural(out.length, "bucket")}. ` + chiefs.map(({ b, g }) =>
        `${b.name}: ${g.title}` + (g.pace.hasData ? ` — ${g.pace.pct}% there, ${g.pace.onPace ? "on pace" : "behind pace"}` : "")
      ).join(". ") + "."
  return { summary, data: { buckets: out } }
}

async function tasks(ctx: Ctx) {
  const status = ctx.params.get("status") ?? "todo"
  if (!["todo", "done", "dropped", "all"].includes(status)) throw new HttpError(400, "status must be todo, done, dropped or all")
  const dueBefore = ctx.params.get("due_before")
  if (dueBefore && !isIsoDate(dueBefore)) throw new HttpError(400, "due_before must be YYYY-MM-DD")

  let q = own(ctx.uid, "tasks", "id, title, status, due_date, is_major, rollover_count, completed_at, created_at, chief_goal_id, buckets(id, name, color, user_id)")
  if (status !== "all") q = q.eq("status", status)
  if (dueBefore) q = q.lt("due_date", dueBefore)
  // deno-lint-ignore no-explicit-any
  const list = rows<any>(await q.order("due_date", { nullsFirst: false }).order("created_at").limit(100))
    .map(({ buckets, ...t }) => ({ ...t, bucket: mine(ctx.uid, buckets)?.name ?? null }))
  const majors = list.filter(t => t.is_major).length
  return {
    summary: list.length === 0
      ? `No ${status === "all" ? "" : status + " "}tasks.`
      : `${plural(list.length, "task")}${status === "all" ? "" : ` (${status})`}` + (majors ? `, ${majors} major` : "") + ".",
    data: { tasks: list },
  }
}

async function metrics(ctx: Ctx) {
  const days = daysParam(ctx)
  const from = isoAdd(ctx.today, -(days - 1))
  const prevFrom = isoAdd(from, -days)
  const cFrom = isoAdd(ctx.today, -13)   // consistency: the app's 14-day window

  const [fit, workoutsRes, track, scoreBlocks, committed, buckets] = await Promise.all([
    own(ctx.uid, "fitbit_data", "date, metric, value").gte("date", prevFrom).lte("date", ctx.today),
    // Owned parent → its exercises and sets. History back a year, for PRs.
    own(ctx.uid, "workouts", "id, date, name, workout_exercises(exercise_id, exercises(name), workout_sets(reps, weight, unit))")
      .gte("date", isoAdd(ctx.today, -365)).lte("date", ctx.today).order("date"),
    own(ctx.uid, "track_logs", "rating, value, date").gte("date", from).lte("date", ctx.today),
    own(ctx.uid, "blocks", "date, status, tasks(buckets(id, user_id)), sub_goals(buckets(id, user_id))")
      .gte("date", cFrom).lte("date", ctx.today).in("status", ["done", "missed"]),
    committedDates(ctx.uid, cFrom, ctx.today),
    own(ctx.uid, "buckets", "id, name, state").is("archived_at", null),
  ])

  // Fitbit: average per metric, this window vs the one before.
  const fitRows = rows<{ date: string; metric: string; value: number }>(fit)
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null)
  const fitbit: Json = {}
  for (const m of ["steps", "sleep", "resting_hr", "active_minutes"]) {
    const cur = avg(fitRows.filter(r => r.metric === m && r.date >= from).map(r => Number(r.value)))
    const prev = avg(fitRows.filter(r => r.metric === m && r.date < from).map(r => Number(r.value)))
    fitbit[m] = { avg: cur, prev_avg: prev, trend: cur == null || prev == null ? null : cur > prev ? "up" : cur < prev ? "down" : "flat" }
  }

  // Workouts + PRs (useWorkout's rule: beats every earlier day's top weight
  // for that exercise; first-ever log isn't a PR; units compared raw).
  // deno-lint-ignore no-explicit-any
  const ws = rows<any>(workoutsRes)
  const best = new Map<string, number>()
  const prs: Json[] = []
  for (const date of [...new Set(ws.map(w => w.date as string))].sort()) {
    const dayBest = new Map<string, { weight: number; name: string; reps: number | null; unit: string }>()
    for (const w of ws.filter(x => x.date === date)) {
      for (const we of w.workout_exercises ?? []) {
        for (const s of we.workout_sets ?? []) {
          if (s.weight == null) continue
          const top = dayBest.get(we.exercise_id)
          if (!top || s.weight > top.weight) dayBest.set(we.exercise_id, { weight: Number(s.weight), name: we.exercises?.name ?? "exercise", reps: s.reps, unit: s.unit })
        }
      }
    }
    for (const [ex, top] of dayBest) {
      const prior = best.get(ex) ?? 0
      if (date >= from && prior > 0 && top.weight > prior) prs.push({ date, exercise: top.name, weight: top.weight, unit: top.unit, reps: top.reps, previous_best: prior })
      if (top.weight > prior) best.set(ex, top.weight)
    }
  }
  const inWindow = ws.filter(w => w.date >= from)

  // Track-it: hit rate over rated logs.
  const t = rows<{ rating: string | null }>(track)
  const rated = t.filter(x => x.rating)
  const hit = rated.filter(x => x.rating === "hit").length
  const close = rated.filter(x => x.rating === "close").length

  // Consistency (the app's engine, ported).
  const bks = rows<{ id: string; name: string; state: string }>(buckets)
  // deno-lint-ignore no-explicit-any
  const score = rows<any>(scoreBlocks).map(b => ({
    date: b.date, status: b.status,
    bucketId: (mine(ctx.uid, b.tasks?.buckets ?? null) ?? mine(ctx.uid, b.sub_goals?.buckets ?? null))?.id ?? null,
  }))
  const c = computeConsistency({ blocks: score, committedDates: committed, buckets: bks, today: ctx.today })
  const pct = (x: number | null) => (x == null ? null : Math.round(x * 100))

  const parts = [
    `Last ${plural(days, "day")}: ${plural(inWindow.length, "workout")}`,
    prs.length ? `${plural(prs.length, "PR")} (${prs.map(p => `${p.exercise} ${p.weight}`).join(", ")})` : null,
    (fitbit.steps as Json).avg != null ? `${Math.round((fitbit.steps as Json).avg as number).toLocaleString("en-US")} steps a day` : null,
    rated.length ? `track-it targets hit ${pct(hit / rated.length)}% of the time` : null,
    c.overall.pct != null ? `consistency ${pct(c.overall.pct)}% over 14 days` : "no committed days to score yet",
  ].filter(Boolean)

  return {
    summary: parts.join(", ") + ".",
    data: {
      window: { from, to: ctx.today, days },
      fitbit,
      workouts: { count: inWindow.length, recent: inWindow.slice(-5).reverse().map(w => ({ id: w.id, date: w.date, name: w.name })) },
      prs,
      track_it: { rated: rated.length, hit, close, missed: rated.length - hit - close, hit_rate: rated.length ? Math.round((hit / rated.length) * 100) / 100 : null },
      consistency: {
        window_days: 14,
        overall_pct: pct(c.overall.pct),
        life_gpa: c.lifeGpa,
        by_bucket: bks.map(b => ({ bucket: b.name, pct: pct(c.byBucket[b.id]?.pct ?? null), done: c.byBucket[b.id]?.done ?? 0, counted: c.byBucket[b.id]?.countable ?? 0 })),
      },
    },
  }
}

async function journal(ctx: Ctx) {
  const days = daysParam(ctx)
  const from = isoAdd(ctx.today, -(days - 1))
  const list = rows<{ date: string }>(await own(ctx.uid, "journal_entries", "id, date, scope, prompt, body, created_at")
    .gte("date", from).lte("date", ctx.today)
    .order("date", { ascending: false }).order("created_at", { ascending: false }).limit(100))
  return {
    summary: list.length ? `${plural(list.length, "journal entry", "journal entries")} in the last ${plural(days, "day")}.` : `No journal entries in the last ${plural(days, "day")}.`,
    data: { entries: list },
  }
}

/* ------------------------------------------------------------------ */
/*  Writes — shared                                                     */
/* ------------------------------------------------------------------ */

const BLOCK_SNAP = "id, title, description, date, start_time, end_time, status, source, task_id, sub_goal_id"
const TASK_SNAP = "id, title, status, due_date, is_major, bucket_id, completed_at, rollover_count, chief_goal_id"

type Row = Json & { id: string }
interface Change { table: string; id: string; before: Json | null; after: Json }

/** Write to the activity log. Every write lands here, undoable or not. */
async function record(ctx: Ctx, a: { summary: string; table: string; id: string; changes: Change[]; undoable: boolean }): Promise<string | null> {
  const { data, error } = await svc.from("agent_actions").insert({
    user_id: ctx.uid, api_key_id: ctx.keyId, method: ctx.method, path: ctx.path,
    summary: a.summary, target_table: a.table, target_id: a.id, changes: a.changes, undoable: a.undoable,
  }).select("id").single()
  if (error) { console.error("agent-api ledger", error.message); return null }
  return data.id
}

/** Insert one row for the caller and return its snapshot. */
async function insertOwn(ctx: Ctx, table: string, row: Json, snap: string): Promise<Row> {
  const { data, error } = await svc.from(table).insert({ ...row, user_id: ctx.uid }).select(snap).single()
  if (error) throw new Error(error.message)
  return data as unknown as Row
}

/** Update one of the caller's rows and return its new snapshot. */
async function updateOwn(ctx: Ctx, table: string, id: string, patch: Json, snap: string): Promise<Row> {
  const { data, error } = await svc.from(table).update(patch).eq("id", id).eq("user_id", ctx.uid).select(snap).single()
  if (error) throw new Error(error.message)
  return data as unknown as Row
}

/** Only the listed fields may appear — an unknown one is a mistake worth naming. */
function allow(body: Json, fields: string[]) {
  for (const k of Object.keys(body)) if (!fields.includes(k)) bad(`unknown field "${k}" (allowed: ${fields.join(", ")})`)
}
const need = (err: string | null) => { if (err) bad(err) }
const optText = (body: Json, f: string, min: number, max: number) => {
  if (body[f] === undefined) return undefined
  need(checkText(body[f], f, min, max))
  return (body[f] as string).trim()
}
const optDate = (body: Json, f: string) => {
  if (body[f] === undefined) return undefined
  need(checkDate(body[f], f))
  return body[f] as string
}
const optBool = (body: Json, f: string) => {
  if (body[f] === undefined) return undefined
  if (typeof body[f] !== "boolean") bad(`${f} must be true or false`)
  return body[f] as boolean
}

function dayLabel(ctx: Ctx, date: string): string {
  if (date === ctx.today) return "today"
  if (date === isoAdd(ctx.today, 1)) return "tomorrow"
  if (date === isoAdd(ctx.today, -1)) return "yesterday"
  return `${dayName(date)} ${date}`
}
function timeRange(start: string | null, end: string | null): string {
  if (!start) return "anytime"
  return end ? `${fmt12(toMin(start))}–${fmt12(toMin(end))}` : fmt12(toMin(start))
}

/* ---- resolving references ---- */

function settle<T extends Matchable>(r: ReturnType<typeof rankMatches<T>>, what: string, q: string, describe: (t: T) => string): T {
  if (r.kind === "one") return r.item
  if (r.kind === "none") throw new HttpError(404, "not found", `I couldn't find ${what} matching "${q}".`)
  throw new HttpError(409, "ambiguous",
    `Which one — ${r.candidates.map(describe).join(" or ")}?`,
    { candidates: r.candidates })
}

async function resolveBucket(ctx: Ctx, v: unknown): Promise<{ id: string; name: string } | null | undefined> {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== "string" || !v.trim()) bad("bucket must be a bucket id or name")
  const list = rows<{ id: string; name: string }>(await own(ctx.uid, "buckets", "id, name").is("archived_at", null))
  const s = (v as string).trim()
  if (UUID_RE.test(s)) {
    const hit = list.find(b => b.id === s)
    if (!hit) throw new HttpError(404, "not found", "That bucket doesn't exist.")
    return hit
  }
  const r = rankMatches(list.map(b => ({ ...b, title: b.name })), s, ctx.today)
  return settle(r, "a bucket", s, b => b.title)
}

async function resolveBlock(ctx: Ctx, ref: string): Promise<Row> {
  if (UUID_RE.test(ref)) {
    const res = await own(ctx.uid, "blocks", BLOCK_SNAP).eq("id", ref).neq("status", "dropped").maybeSingle()
    if (res.error) throw new Error(res.error.message)
    if (!res.data) throw new HttpError(404, "not found", "That block doesn't exist.")
    return res.data as unknown as Row
  }
  const list = rows<Row & Matchable>(await own(ctx.uid, "blocks", BLOCK_SNAP)
    .gte("date", isoAdd(ctx.today, -7)).lte("date", isoAdd(ctx.today, 7)).neq("status", "dropped").limit(500))
  return settle(rankMatches(list, ref, ctx.today), "a block in the last or next week", ref,
    b => `${b.title} ${timeRange(b.start_time as string | null, b.end_time as string | null)} ${dayLabel(ctx, b.date as string)}`)
}

async function resolveTask(ctx: Ctx, ref: string): Promise<Row> {
  if (UUID_RE.test(ref)) {
    const res = await own(ctx.uid, "tasks", TASK_SNAP).eq("id", ref).maybeSingle()
    if (res.error) throw new Error(res.error.message)
    if (!res.data) throw new HttpError(404, "not found", "That task doesn't exist.")
    return res.data as unknown as Row
  }
  const list = rows<Row & Matchable>(await own(ctx.uid, "tasks", TASK_SNAP).eq("status", "todo").limit(500))
  return settle(rankMatches(list.map(t => ({ ...t, date: t.due_date as string | null })), ref, ctx.today), "an open task", ref,
    t => `${t.title}${t.date ? ` (due ${t.date})` : ""}`)
}

async function resolveSubGoal(ctx: Ctx, v: unknown, type?: string | string[], statuses: string[] = ["active"]): Promise<Row> {
  if (typeof v !== "string" || !v.trim()) bad("sub_goal must be a sub-goal id or title")
  const s = (v as string).trim()
  let q = own(ctx.uid, "sub_goals", SUB_SNAP).in("status", statuses)
  q = typeof type === "string" ? q.eq("type", type) : q.in("type", type ?? SUB_GOAL_API_TYPES)
  const list = rows<Row & Matchable>(await q)
  if (UUID_RE.test(s)) {
    const hit = list.find(x => x.id === s)
    if (!hit) throw new HttpError(404, "not found", type === "track_it" ? "That isn't one of your track-it goals." : "That sub-goal doesn't exist.")
    return hit
  }
  return settle(rankMatches(list, s, ctx.today), type === "track_it" ? "a track-it goal" : "a sub-goal", s, x => x.title)
}

async function resolveGoal(ctx: Ctx, ref: string): Promise<Row> {
  const list = rows<Row & Matchable>(await own(ctx.uid, "chief_goals", GOAL_SNAP).eq("status", "active"))
  if (UUID_RE.test(ref)) {
    const hit = list.find(g => g.id === ref)
    if (!hit) throw new HttpError(404, "not found", "That goal doesn't exist.")
    return hit
  }
  return settle(rankMatches(list, ref, ctx.today), "a goal", ref, g => g.title)
}

/* ------------------------------------------------------------------ */
/*  Writes — blocks                                                     */
/* ------------------------------------------------------------------ */

/** Mirrors useBlocks.addBlock: a task row only when there's a bucket or it's major. */
async function createBlock(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "date", "start_time", "end_time", "description", "bucket", "is_major", "task_id", "sub_goal_id"])
  need(checkText(b.title, "title", 1, 200))
  const title = (b.title as string).trim()
  const date = optDate(b, "date") ?? ctx.today
  const description = b.description == null ? null : optText(b, "description", 0, 2000) || null
  const isMajor = optBool(b, "is_major") ?? false

  let start: string | null = null, end: string | null = null
  if (b.start_time != null) { need(checkTime(b.start_time, "start_time")); start = b.start_time as string }
  if (b.end_time != null) {
    need(checkTime(b.end_time, "end_time")); end = b.end_time as string
    if (!start) bad("end_time needs a start_time")
  }
  if (start && !end) {
    if (toMin(start) + 60 > 1439) bad("a block starting then would run past midnight — give an end_time")
    end = hhmm(toMin(start) + 60)
  }
  if (start && end && toMin(end) <= toMin(start)) bad("end_time must be after start_time")

  const changes: Change[] = []
  let source = "external"
  let taskId: string | null = null
  let subGoalId: string | null = null

  if (b.sub_goal_id != null) {
    if (b.task_id != null || b.bucket != null) bad("a sub-goal block takes its bucket from the sub-goal — leave out task_id and bucket")
    subGoalId = (await resolveSubGoal(ctx, b.sub_goal_id, CALENDAR_SUB_TYPES)).id
    source = "sub_goal"
  } else if (b.task_id != null) {
    if (typeof b.task_id !== "string" || !UUID_RE.test(b.task_id)) bad("task_id must be a task id")
    const task = await resolveTask(ctx, b.task_id as string)
    taskId = task.id
    source = task.bucket_id ? "task" : "external"
  } else {
    const bucket = await resolveBucket(ctx, b.bucket)
    if (bucket || isMajor) {
      const task = await insertOwn(ctx, "tasks",
        { bucket_id: bucket?.id ?? null, title, status: "todo", rollover_count: 0, is_major: isMajor }, TASK_SNAP)
      changes.push({ table: "tasks", id: task.id, before: null, after: task })
      taskId = task.id
    }
    source = bucket ? "task" : "external"
  }

  const block = await insertOwn(ctx, "blocks",
    { title, description, date, start_time: start, end_time: end, source, task_id: taskId, sub_goal_id: subGoalId, status: "planned" },
    BLOCK_SNAP)
  changes.push({ table: "blocks", id: block.id, before: null, after: block })

  const summary = `Added ${title} ${timeRange(start, end)} ${dayLabel(ctx, date)}.`
  const action_id = await record(ctx, { summary, table: "blocks", id: block.id, changes, undoable: true })
  return { summary, data: { block: apiBlock(block) }, action_id }
}

/** Mirrors useBlocks.editBlock / moveBlock: a new start keeps the duration. */
async function patchBlock(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "description", "date", "start_time", "end_time"])
  if (!Object.keys(b).length) bad("send at least one of: title, description, date, start_time, end_time")
  const blk = await resolveBlock(ctx, ctx.ref!)
  const patch: Json = {}

  const title = optText(b, "title", 1, 200)
  if (title !== undefined && title !== blk.title) patch.title = title
  if (b.description !== undefined) {
    const d = b.description === null ? null : (optText(b, "description", 0, 2000) || null)
    if (d !== blk.description) patch.description = d
  }
  const date = optDate(b, "date")
  if (date !== undefined && date !== blk.date) patch.date = date

  const curStart = blk.start_time as string | null, curEnd = blk.end_time as string | null
  if (b.start_time !== undefined || b.end_time !== undefined) {
    let start = curStart ? trimTime(curStart) : null
    let end = curEnd ? trimTime(curEnd) : null
    if (b.start_time === null || b.end_time === null) {
      if (!(b.start_time === null && (b.end_time === null || b.end_time === undefined))) bad("to make a block untimed, set start_time to null")
      start = null; end = null
    } else {
      if (b.start_time !== undefined) {
        need(checkTime(b.start_time, "start_time"))
        const dur = curStart && curEnd ? Math.max(15, toMin(curEnd) - toMin(curStart)) : 60
        start = b.start_time as string
        if (b.end_time === undefined) {
          if (toMin(start) + dur > 1439) bad("moving it there would run past midnight — give an end_time")
          end = hhmm(toMin(start) + dur)
        }
      }
      if (b.end_time !== undefined) {
        need(checkTime(b.end_time, "end_time"))
        if (!start) bad("end_time needs a start_time")
        end = b.end_time as string
      }
      if (toMin(end!) <= toMin(start!)) bad("end_time must be after start_time")
    }
    const same = (a: string | null, c: string | null) => (a == null && c == null) || (a != null && c != null && toMin(a) === toMin(c))
    if (!same(start, curStart) || !same(end, curEnd)) { patch.start_time = start; patch.end_time = end }
  }

  if (!Object.keys(patch).length) return { summary: `${blk.title} is already like that — nothing to change.`, data: { block: apiBlock(blk) }, action_id: null }

  const changes: Change[] = []
  if (patch.title && blk.task_id) {
    const task = await resolveTask(ctx, blk.task_id as string)
    const after = await updateOwn(ctx, "tasks", task.id, { title: patch.title }, TASK_SNAP)
    changes.push({ table: "tasks", id: task.id, before: task, after })
  }
  const after = await updateOwn(ctx, "blocks", blk.id, patch, BLOCK_SNAP)
  changes.push({ table: "blocks", id: blk.id, before: blk, after })

  const moved = "date" in patch || "start_time" in patch
  const summary = moved
    ? `Moved ${after.title} to ${timeRange(after.start_time as string | null, after.end_time as string | null)} ${dayLabel(ctx, after.date as string)}.`
    : patch.title ? `Renamed ${blk.title} to ${after.title}.` : `Updated ${after.title}.`
  const action_id = await record(ctx, { summary, table: "blocks", id: blk.id, changes, undoable: true })
  return { summary, data: { block: apiBlock(after) }, action_id }
}

/** Mirrors setStatus (done) and dropBlock (drops the task too). */
async function blockStatus(ctx: Ctx, to: "done" | "dropped") {
  allow(ctx.body, [])
  const blk = await resolveBlock(ctx, ctx.ref!)
  if (blk.status === to) return { summary: `${blk.title} is already ${to}.`, data: { block: apiBlock(blk) }, action_id: null }

  const changes: Change[] = []
  const after = await updateOwn(ctx, "blocks", blk.id, { status: to }, BLOCK_SNAP)
  changes.push({ table: "blocks", id: blk.id, before: blk, after })
  if (to === "dropped" && blk.task_id) {
    const task = await resolveTask(ctx, blk.task_id as string)
    if (task.status !== "dropped") {
      const tAfter = await updateOwn(ctx, "tasks", task.id, { status: "dropped" }, TASK_SNAP)
      changes.push({ table: "tasks", id: task.id, before: task, after: tAfter })
    }
  }
  const summary = to === "done" ? `Marked ${blk.title} done.` : `Dropped ${blk.title}.`
  const action_id = await record(ctx, { summary, table: "blocks", id: blk.id, changes, undoable: true })
  return { summary, data: { block: apiBlock(after) }, action_id }
}

// deno-lint-ignore no-explicit-any
function apiBlock(r: any) {
  return {
    id: r.id, title: r.title, date: r.date, start: trimTime(r.start_time), end: trimTime(r.end_time),
    status: r.status, description: r.description ?? null, source: r.source, task_id: r.task_id, sub_goal_id: r.sub_goal_id,
  }
}

/* ------------------------------------------------------------------ */
/*  Writes — tasks                                                      */
/* ------------------------------------------------------------------ */

/** A to-do the way the app makes one: a task plus an untimed block on its day. */
async function createTask(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "due_date", "bucket", "is_major"])
  need(checkText(b.title, "title", 1, 200))
  const title = (b.title as string).trim()
  const due = optDate(b, "due_date") ?? ctx.today
  const bucket = await resolveBucket(ctx, b.bucket)
  const isMajor = optBool(b, "is_major") ?? false

  const task = await insertOwn(ctx, "tasks",
    { bucket_id: bucket?.id ?? null, title, status: "todo", rollover_count: 0, is_major: isMajor, due_date: due }, TASK_SNAP)
  const block = await insertOwn(ctx, "blocks",
    { title, date: due, start_time: null, end_time: null, source: bucket ? "task" : "external", task_id: task.id, status: "planned" },
    BLOCK_SNAP)
  const summary = `Added ${isMajor ? "major " : ""}to-do ${title} for ${dayLabel(ctx, due)}${bucket ? ` in ${bucket.name}` : ""}.`
  const action_id = await record(ctx, {
    summary, table: "tasks", id: task.id, undoable: true,
    changes: [{ table: "tasks", id: task.id, before: null, after: task }, { table: "blocks", id: block.id, before: null, after: block }],
  })
  return { summary, data: { task, block: apiBlock(block) }, action_id }
}

async function patchTask(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "due_date", "is_major", "bucket"])
  if (!Object.keys(b).length) bad("send at least one of: title, due_date, is_major, bucket")
  const task = await resolveTask(ctx, ctx.ref!)
  const patch: Json = {}
  const title = optText(b, "title", 1, 200)
  if (title !== undefined && title !== task.title) patch.title = title
  const due = optDate(b, "due_date")
  if (due !== undefined && due !== task.due_date) patch.due_date = due
  const major = optBool(b, "is_major")
  if (major !== undefined && major !== task.is_major) patch.is_major = major
  const bucket = await resolveBucket(ctx, b.bucket)
  if (bucket !== undefined && (bucket?.id ?? null) !== task.bucket_id) patch.bucket_id = bucket?.id ?? null
  if (!Object.keys(patch).length) return { summary: `${task.title} is already like that — nothing to change.`, data: { task }, action_id: null }

  const changes: Change[] = []
  const after = await updateOwn(ctx, "tasks", task.id, patch, TASK_SNAP)
  changes.push({ table: "tasks", id: task.id, before: task, after })

  // Keep its blocks in step: the title everywhere; the day for planned
  // to-dos still sitting on the old due date; the source with the bucket.
  const blocks = rows<Row>(await own(ctx.uid, "blocks", BLOCK_SNAP).eq("task_id", task.id).neq("status", "dropped"))
  for (const blk of blocks) {
    const bp: Json = {}
    if (patch.title) bp.title = patch.title
    if (patch.due_date && blk.status === "planned" && blk.date === task.due_date) bp.date = patch.due_date
    if ("bucket_id" in patch) bp.source = patch.bucket_id ? "task" : "external"
    if (!Object.keys(bp).length) continue
    const bAfter = await updateOwn(ctx, "blocks", blk.id, bp, BLOCK_SNAP)
    changes.push({ table: "blocks", id: blk.id, before: blk, after: bAfter })
  }
  const summary = patch.due_date ? `Moved ${after.title} to ${dayLabel(ctx, after.due_date as string)}.`
    : patch.title ? `Renamed ${task.title} to ${after.title}.` : `Updated ${after.title}.`
  const action_id = await record(ctx, { summary, table: "tasks", id: task.id, changes, undoable: true })
  return { summary, data: { task: after }, action_id }
}

/** Done lives on blocks in the app, so completing a task also completes its planned blocks. */
async function taskStatus(ctx: Ctx, to: "done" | "dropped") {
  allow(ctx.body, [])
  const task = await resolveTask(ctx, ctx.ref!)
  if (task.status === to) return { summary: `${task.title} is already ${to}.`, data: { task }, action_id: null }

  const changes: Change[] = []
  const after = await updateOwn(ctx, "tasks", task.id,
    to === "done" ? { status: "done", completed_at: new Date().toISOString() } : { status: "dropped" }, TASK_SNAP)
  changes.push({ table: "tasks", id: task.id, before: task, after })
  const blocks = rows<Row>(await own(ctx.uid, "blocks", BLOCK_SNAP).eq("task_id", task.id).eq("status", "planned"))
  for (const blk of blocks) {
    const bAfter = await updateOwn(ctx, "blocks", blk.id, { status: to }, BLOCK_SNAP)
    changes.push({ table: "blocks", id: blk.id, before: blk, after: bAfter })
  }
  const summary = to === "done" ? `Done: ${task.title}.` : `Dropped ${task.title}.`
  const action_id = await record(ctx, { summary, table: "tasks", id: task.id, changes, undoable: true })
  return { summary, data: { task: after }, action_id }
}

/* ------------------------------------------------------------------ */
/*  Writes — logging (recorded, not undoable)                           */
/* ------------------------------------------------------------------ */

/** Mirrors useTrackIt.setRating: one log per sub-goal per day, updated in place. */
async function track(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["sub_goal", "date", "rating", "value"])
  const sg = await resolveSubGoal(ctx, b.sub_goal, "track_it")
  const date = optDate(b, "date") ?? ctx.today
  if (b.rating === undefined && b.value === undefined) bad("send a rating (hit, close, missed) and/or a value")
  if (b.rating !== undefined && !["hit", "close", "missed"].includes(b.rating as string)) bad("rating must be hit, close or missed")
  if (b.value !== undefined) need(checkNumber(b.value, "value", 0, 1e7))
  const value = (b.value as number | undefined) ?? null
  const target = sg.daily_target == null ? null : Number(sg.daily_target)
  const rating = (b.rating as string | undefined) ?? (value != null ? deriveRating(value, target) : null)

  const existing = rows<Row>(await own(ctx.uid, "track_logs", "id, date, rating, value, source")
    .eq("sub_goal_id", sg.id).eq("date", date).order("created_at", { ascending: false }).limit(1))[0] ?? null
  const fields = { rating, value, source: "manual" }
  const after = existing
    ? await updateOwn(ctx, "track_logs", existing.id, fields, "id, date, rating, value, source")
    : await insertOwn(ctx, "track_logs", { ...fields, sub_goal_id: sg.id, date }, "id, date, rating, value, source")

  const unit = sg.target_unit ? ` ${sg.target_unit}` : ""
  const summary = `Logged ${sg.title} for ${dayLabel(ctx, date)}: ` +
    (value != null ? `${value}${unit}${target ? ` of ${target}${unit}` : ""}` : "") +
    (rating ? `${value != null ? " — " : ""}${rating}` : value != null && !target ? " (no daily target, so it shows unrated)" : "") + "."
  const action_id = await record(ctx, { summary, table: "track_logs", id: after.id, undoable: false,
    changes: [{ table: "track_logs", id: after.id, before: existing, after }] })
  return { summary, data: { log: after }, action_id }
}

/** Mirrors useChiefGoalProgress: upsert on (chief_goal_id, date). */
async function goalProgress(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["value", "date"])
  need(checkNumber(b.value, "value"))
  const date = optDate(b, "date") ?? ctx.today
  const goal = await resolveGoal(ctx, ctx.ref!)

  const before = rows<Row>(await own(ctx.uid, "chief_goal_progress", "id, date, value").eq("chief_goal_id", goal.id).eq("date", date))[0] ?? null
  const { data, error } = await svc.from("chief_goal_progress")
    .upsert({ user_id: ctx.uid, chief_goal_id: goal.id, date, value: b.value }, { onConflict: "chief_goal_id,date" })
    .select("id, date, value").single()
  if (error) throw new Error(error.message)
  const after = data as unknown as Row

  const latest = rows<{ value: number }>(await own(ctx.uid, "chief_goal_progress", "value")
    .eq("chief_goal_id", goal.id).order("date", { ascending: false }).limit(1))[0]
  // deno-lint-ignore no-explicit-any
  const pace = computePace(goal as any, latest ? Number(latest.value) : null, ctx.today)
  const unit = goal.target_unit ? ` ${goal.target_unit}` : ""
  const summary = `Logged ${b.value}${unit} for ${goal.title}` +
    (pace.hasData ? ` — ${pace.pct}% of the way, ${pace.onPace ? "on pace" : "behind pace"}.` : ".")
  const action_id = await record(ctx, { summary, table: "chief_goal_progress", id: after.id, undoable: false,
    changes: [{ table: "chief_goal_progress", id: after.id, before, after }] })
  return { summary, data: { progress: after, pace }, action_id }
}

/** One entry per day (and scope); a second note appends rather than overwrites. */
async function journalWrite(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["body", "date", "scope"])
  need(checkText(b.body, "body", 1, 5000))
  const text = (b.body as string).trim()
  const date = optDate(b, "date") ?? ctx.today
  const scope = (b.scope as string | undefined) ?? "day"
  if (!["day", "week"].includes(scope)) bad("scope must be day or week")

  const existing = rows<Row>(await own(ctx.uid, "journal_entries", "id, date, scope, prompt, body")
    .eq("date", date).eq("scope", scope).order("created_at", { ascending: false }).limit(1))[0] ?? null
  let after: Row
  if (existing) {
    const prior = ((existing.body as string) ?? "").trim()
    if ((prior + "\n\n" + text).length > 20000) bad("that day's journal is full")
    after = await updateOwn(ctx, "journal_entries", existing.id, { body: prior ? `${prior}\n\n${text}` : text }, "id, date, scope, prompt, body")
  } else {
    after = await insertOwn(ctx, "journal_entries",
      { date, scope, prompt: scope === "day" ? "One honest line about today." : "", body: text }, "id, date, scope, prompt, body")
  }
  const summary = `Added to your journal for ${dayLabel(ctx, date)}.`
  const action_id = await record(ctx, { summary, table: "journal_entries", id: after.id, undoable: false,
    changes: [{ table: "journal_entries", id: after.id, before: existing, after }] })
  return { summary, data: { entry: after }, action_id }
}

/* ------------------------------------------------------------------ */
/*  Writes — workouts                                                   */
/* ------------------------------------------------------------------ */

interface SetIn { reps: number | null; weight: number | null; unit: "lb" | "kg" }

/**
 * Mirrors useWorkout: workouts → workout_exercises (0-based sort) →
 * workout_sets (1-based set_number). A block-linked workout marks the block
 * done. Exercises match by name, case-insensitively (yours, then the
 * library); an unknown name becomes your own custom exercise.
 */
async function logWorkout(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["date", "name", "block", "exercises"])
  const date = optDate(b, "date") ?? ctx.today
  const name = b.name == null ? null : optText(b, "name", 1, 100)
  if (!Array.isArray(b.exercises) || b.exercises.length === 0) bad("exercises must be a list with at least one exercise")
  const exIn = b.exercises as unknown[]
  if (exIn.length > 20) bad("at most 20 exercises per workout")

  const parsed = exIn.map((e, i) => {
    if (!e || typeof e !== "object") bad(`exercises[${i}] must be {exercise, sets}`)
    const o = e as Json
    allow(o, ["exercise", "sets"])
    need(checkText(o.exercise, `exercises[${i}].exercise`, 1, 100))
    if (!Array.isArray(o.sets) || o.sets.length === 0) bad(`exercises[${i}].sets must be a list with at least one set`)
    if ((o.sets as unknown[]).length > 20) bad(`at most 20 sets per exercise`)
    const sets: SetIn[] = (o.sets as unknown[]).map((s, j) => {
      const so = (s ?? {}) as Json
      const at = `exercises[${i}].sets[${j}]`
      allow(so, ["reps", "weight", "unit"])
      if (so.reps != null && !(Number.isInteger(so.reps) && (so.reps as number) >= 0 && (so.reps as number) <= 1000)) bad(`${at}.reps must be a whole number`)
      if (so.weight != null) need(checkNumber(so.weight, `${at}.weight`, 0, 5000))
      if (so.reps == null && so.weight == null) bad(`${at} needs reps or weight`)
      const unit = (so.unit ?? "lb") as string
      if (unit !== "lb" && unit !== "kg") bad(`${at}.unit must be lb or kg`)
      return { reps: (so.reps as number) ?? null, weight: (so.weight as number) ?? null, unit: unit as "lb" | "kg" }
    })
    return { name: (o.exercise as string).trim(), sets }
  })

  const blk = b.block == null ? null : await (async () => {
    if (typeof b.block !== "string") bad("block must be a block id or title")
    return resolveBlock(ctx, b.block as string)
  })()

  // Exercise library: global rows (user_id null) + the caller's own. The one
  // deliberate read outside own(): the filter still pins user_id to the caller.
  const libRes = await svc.from("exercises").select("id, name, user_id").or(`user_id.eq.${ctx.uid},user_id.is.null`)
  const lib = rows<{ id: string; name: string; user_id: string | null }>(libRes)
  const changes: Change[] = []
  const resolved: { id: string; name: string; created: boolean }[] = []
  for (const p of parsed) {
    const key = p.name.toLowerCase()
    const hit = lib.find(x => x.user_id === ctx.uid && x.name.trim().toLowerCase() === key)
      ?? lib.find(x => x.user_id == null && x.name.trim().toLowerCase() === key)
      ?? resolved.find(x => x.name.toLowerCase() === key)
    if (hit) { resolved.push({ id: hit.id, name: hit.name, created: false }); continue }
    const ex = await insertOwn(ctx, "exercises", { name: p.name }, "id, name")
    changes.push({ table: "exercises", id: ex.id, before: null, after: ex })
    resolved.push({ id: ex.id, name: ex.name as string, created: true })
  }

  // Best weight per exercise on earlier days — through the caller's workouts.
  const exIds = [...new Set(resolved.map(r => r.id))]
  const hist = rows<{ weight: number | null; workout_exercises: { exercise_id: string } }>(await svc.from("workout_sets")
    .select("weight, workout_exercises!inner(exercise_id, workouts!inner(user_id, date))")
    .eq("workout_exercises.workouts.user_id", ctx.uid)
    .lt("workout_exercises.workouts.date", date)
    .in("workout_exercises.exercise_id", exIds)
    .not("weight", "is", null))
  const prior = new Map<string, number>()
  for (const h of hist) prior.set(h.workout_exercises.exercise_id, Math.max(prior.get(h.workout_exercises.exercise_id) ?? 0, Number(h.weight)))

  const workout = await insertOwn(ctx, "workouts", { date, name, block_id: blk?.id ?? null }, "id, date, name, block_id")
  changes.push({ table: "workouts", id: workout.id, before: null, after: workout })

  const out: Json[] = []
  const prs: Json[] = []
  for (let i = 0; i < parsed.length; i++) {
    const ex = resolved[i]
    const { data: we, error: weErr } = await svc.from("workout_exercises")
      .insert({ workout_id: workout.id, exercise_id: ex.id, sort_order: i }).select("id").single()
    if (weErr) throw new Error(weErr.message)
    const { error: sErr } = await svc.from("workout_sets").insert(parsed[i].sets.map((s, j) =>
      ({ workout_exercise_id: we.id, set_number: j + 1, reps: s.reps, weight: s.weight, unit: s.unit })))
    if (sErr) throw new Error(sErr.message)

    const top = Math.max(...parsed[i].sets.map(s => s.weight ?? 0))
    const best = prior.get(ex.id) ?? 0
    if (top > 0 && best > 0 && top > best) prs.push({ exercise: ex.name, weight: top, unit: parsed[i].sets[0].unit, previous_best: best })
    if (top > (prior.get(ex.id) ?? 0)) prior.set(ex.id, top)
    out.push({ exercise: ex.name, exercise_id: ex.id, created: ex.created, sets: parsed[i].sets })
  }

  if (blk && blk.status !== "done") {
    const bAfter = await updateOwn(ctx, "blocks", blk.id, { status: "done" }, BLOCK_SNAP)
    changes.push({ table: "blocks", id: blk.id, before: blk, after: bAfter })
  }

  const describe = (p: { name: string; sets: SetIn[] }, ex: { name: string }) => {
    const s = p.sets
    const uniform = s.every(x => x.reps === s[0].reps && x.weight === s[0].weight)
    if (uniform) return `${ex.name} ${s.length}×${s[0].reps ?? "?"}${s[0].weight ? ` @ ${s[0].weight} ${s[0].unit}` : ""}`
    const top = Math.max(...s.map(x => x.weight ?? 0))
    return `${ex.name} ${plural(s.length, "set")}${top ? `, top ${top} ${s[0].unit}` : ""}`
  }
  const summary = `Logged ${name ? `${name}: ` : "a workout: "}${parsed.map((p, i) => describe(p, resolved[i])).join(", ")}.` +
    prs.map(p => ` New ${p.exercise} PR — ${p.weight} ${p.unit} (was ${p.previous_best}).`).join("") +
    (blk && blk.status !== "done" ? ` Marked ${blk.title} done.` : "")
  const action_id = await record(ctx, { summary, table: "workouts", id: workout.id, changes, undoable: false })
  return { summary, data: { workout, exercises: out, prs, block: blk ? blk.id : null }, action_id }
}

/* ------------------------------------------------------------------ */
/*  Writes — structure: buckets, goals, sub-goals (all undoable)        */
/* ------------------------------------------------------------------ */

const BUCKET_SNAP = "id, name, color, state, sort_order, archived_at"
const GOAL_SNAP = "id, bucket_id, title, target_value, target_unit, baseline_value, deadline, status, is_primary, created_at"
const SUB_SNAP = "id, bucket_id, chief_goal_id, title, type, cadence_per_week, daily_target, target_unit, " +
  "recurrence_days, recurrence_time, recurrence_duration_min, status, data_source, target_date, done_at"

/** Delete the caller's rows matching `where` and return them whole, for the log (and Undo's re-insert). */
async function deleteOwn(ctx: Ctx, table: string, where: (q: ReturnType<typeof svc.from>) => unknown): Promise<Row[]> {
  // deno-lint-ignore no-explicit-any
  const q: any = where(svc.from(table).delete().eq("user_id", ctx.uid) as any)
  const { data, error } = await q.select("*")
  if (error) throw new Error(error.message)
  return (data ?? []) as Row[]
}

/** clearFutureOccurrences: drop a sub-goal's still-planned recurring blocks from today on (recorded). */
async function clearFuture(ctx: Ctx, subId: string, changes: Change[]): Promise<number> {
  // deno-lint-ignore no-explicit-any
  const gone = await deleteOwn(ctx, "blocks", (q: any) =>
    q.eq("sub_goal_id", subId).eq("source", "sub_goal").eq("status", "planned").gte("date", ctx.today))
  for (const r of gone) changes.push({ table: "blocks", id: r.id, before: r, after: null as unknown as Json })
  return gone.length
}

/** materializeRecurrence: fill the next 8 weeks on the sub-goal's days, skipping dates it already has. */
async function materialize(ctx: Ctx, sub: Row, changes: Change[]): Promise<number> {
  const days = (sub.recurrence_days as number[] | null) ?? []
  if (sub.type !== "schedule_it" || sub.status !== "active" || !days.length) return 0
  const have = new Set(rows<{ date: string }>(await own(ctx.uid, "blocks", "date").eq("sub_goal_id", sub.id)).map(b => b.date))
  const dates = recurrenceDates(ctx.today, days).filter(d => !have.has(d))
  if (!dates.length) return 0
  const t = recurrenceTimes(sub.recurrence_time as string | null, sub.recurrence_duration_min as number | null)
  const { data, error } = await svc.from("blocks").insert(dates.map(date => ({
    user_id: ctx.uid, sub_goal_id: sub.id, source: "sub_goal", title: sub.title, description: null,
    date, start_time: t.start, end_time: t.end, status: "planned",
  }))).select(BLOCK_SNAP)
  if (error) throw new Error(error.message)
  for (const b of (data ?? []) as unknown as Row[]) changes.push({ table: "blocks", id: b.id, before: null, after: b })
  return dates.length
}

async function resolveBucketRow(ctx: Ctx, ref: string): Promise<Row> {
  const b = await resolveBucket(ctx, ref)
  const res = await own(ctx.uid, "buckets", BUCKET_SNAP).eq("id", b!.id).single()
  if (res.error) throw new Error(res.error.message)
  return res.data as unknown as Row
}

const isUniqueViolation = (msg: string) => /duplicate key|unique constraint/i.test(msg)

/* ---- buckets ---- */

/** Mirrors useBucketAdmin.createBucket (+ onboarding's first chief goal when `goal` is given). */
async function createBucket(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["name", "slot", "goal"])
  const name = b.name == null ? undefined : optText(b, "name", 1, 60)
  if (b.slot != null && !(ACCENT_SLOTS as readonly string[]).includes(b.slot as string)) bad(`slot must be one of ${ACCENT_SLOTS.join(", ")}`)
  const goal = b.goal == null ? null : goalFields(b.goal as Json, "goal.", true)

  const active = rows<{ color: string; sort_order: number }>(await own(ctx.uid, "buckets", "color, sort_order").is("archived_at", null))
  // The account's allowance: 5 by default, 6 when an admin has opened the teal slot.
  const max = (ctx.profile.max_buckets as number | undefined) ?? DEFAULT_MAX_BUCKETS
  const slot = active.length >= max ? null : pickSlot(b.slot as string | undefined, active.map(x => x.color), max)
  if (!slot) throw new HttpError(409, "full", `You already have ${max} buckets — archive one first.`)

  const { data, error } = await svc.from("buckets").insert({
    user_id: ctx.uid, name: name || DEFAULT_BUCKET_NAMES[slot], color: slot, state: "steady",
    sort_order: active.length ? Math.max(...active.map(x => x.sort_order)) + 1 : 0,
  }).select(BUCKET_SNAP).single()
  if (error) {
    if (isUniqueViolation(error.message)) throw new HttpError(409, "slot taken", "That colour was just taken — try again.")
    throw new Error(error.message)
  }
  const bucket = data as unknown as Row
  const changes: Change[] = [{ table: "buckets", id: bucket.id, before: null, after: bucket }]

  let g: Row | null = null
  if (goal) {
    g = await insertOwn(ctx, "chief_goals", { ...goal, bucket_id: bucket.id, status: "active", is_primary: true }, GOAL_SNAP)
    changes.push({ table: "chief_goals", id: g.id, before: null, after: g })
  }
  const left = max - active.length - 1
  const summary = `Created the ${bucket.name} bucket${g ? ` with the goal "${g.title}"` : ""}.` +
    (left ? ` Room for ${plural(left, "more bucket")}.` : ` That's all ${max}.`) +
    (b.slot && b.slot !== slot ? ` (${b.slot} was taken, so it's ${slot}.)` : "")
  const action_id = await record(ctx, { summary, table: "buckets", id: bucket.id, changes, undoable: true })
  return { summary, data: { bucket, goal: g }, action_id }
}

async function renameBucket(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["name"])
  need(checkText(b.name, "name", 1, 60))
  const bucket = await resolveBucketRow(ctx, ctx.ref!)
  const name = (b.name as string).trim()
  if (name === bucket.name) return { summary: `It's already called ${name}.`, data: { bucket }, action_id: null }
  const after = await updateOwn(ctx, "buckets", bucket.id, { name }, BUCKET_SNAP)
  const summary = `Renamed ${bucket.name} to ${name}.`
  const action_id = await record(ctx, { summary, table: "buckets", id: bucket.id, undoable: true,
    changes: [{ table: "buckets", id: bucket.id, before: bucket, after }] })
  return { summary, data: { bucket: after }, action_id }
}

/** Mirrors useBucketAdmin.archive: clear every sub-goal's future recurring blocks, then archive. */
async function archiveBucket(ctx: Ctx) {
  allow(ctx.body, [])
  const bucket = await resolveBucketRow(ctx, ctx.ref!)
  const changes: Change[] = []
  let cleared = 0
  for (const s of rows<{ id: string }>(await own(ctx.uid, "sub_goals", "id").eq("bucket_id", bucket.id))) {
    cleared += await clearFuture(ctx, s.id, changes)
  }
  const after = await updateOwn(ctx, "buckets", bucket.id, { archived_at: new Date().toISOString() }, BUCKET_SNAP)
  changes.push({ table: "buckets", id: bucket.id, before: bucket, after })
  const summary = `Archived ${bucket.name}${cleared ? ` and cleared ${plural(cleared, "upcoming recurring block")}` : ""}.`
  const action_id = await record(ctx, { summary, table: "buckets", id: bucket.id, changes, undoable: true })
  return { summary, data: { bucket: after, blocks_cleared: cleared }, action_id }
}

/* ---- goals ---- */

/** Goal fields as BucketDetailPage validates them; `required` for create. */
function goalFields(src: Json, prefix: string, required: boolean): Json {
  if (!src || typeof src !== "object" || Array.isArray(src)) bad(`${prefix || "goal"} must be an object`)
  const out: Json = {}
  if (required || src.title !== undefined) { need(checkText(src.title, `${prefix}title`, 1, 120)); out.title = (src.title as string).trim() }
  for (const f of ["target_value", "baseline_value"]) {
    if (src[f] === undefined) continue
    if (src[f] !== null) need(checkNumber(src[f], `${prefix}${f}`))
    out[f] = src[f]
  }
  if (src.target_unit !== undefined) {
    if (src.target_unit !== null) need(checkText(src.target_unit, `${prefix}target_unit`, 1, 16))
    out.target_unit = src.target_unit === null ? null : (src.target_unit as string).trim()
  }
  if (src.deadline !== undefined) {
    if (src.deadline !== null) need(checkDate(src.deadline, `${prefix}deadline`))
    out.deadline = src.deadline
  }
  return out
}

/** Make `goal` its bucket's chief: demote the current one, promote this (recorded both ways). */
async function makeChief(ctx: Ctx, goal: Row, changes: Change[]): Promise<Row> {
  const current = rows<Row>(await own(ctx.uid, "chief_goals", GOAL_SNAP)
    .eq("bucket_id", goal.bucket_id as string).eq("status", "active").eq("is_primary", true))
  for (const c of current) {
    if (c.id === goal.id) return goal
    const after = await updateOwn(ctx, "chief_goals", c.id, { is_primary: false }, GOAL_SNAP)
    changes.push({ table: "chief_goals", id: c.id, before: c, after })
  }
  const after = await updateOwn(ctx, "chief_goals", goal.id, { is_primary: true }, GOAL_SNAP)
  changes.push({ table: "chief_goals", id: goal.id, before: goal, after })
  return after
}

/** Mirrors useBucketDetail.addGoal: the chief only if the bucket has none (or make_chief). */
async function createGoal(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["bucket", "title", "target_value", "target_unit", "baseline_value", "deadline", "make_chief"])
  if (b.bucket == null) bad("bucket is required (id or name)")
  const fields = goalFields(b, "", true)
  const makeIt = optBool(b, "make_chief") ?? false
  const bucket = (await resolveBucket(ctx, b.bucket))!
  const existing = rows<Row>(await own(ctx.uid, "chief_goals", GOAL_SNAP).eq("bucket_id", bucket.id).eq("status", "active"))
  const hasChief = existing.some(g => g.is_primary)

  const changes: Change[] = []
  let goal = await insertOwn(ctx, "chief_goals", { ...fields, bucket_id: bucket.id, status: "active", is_primary: !hasChief }, GOAL_SNAP)
  changes.push({ table: "chief_goals", id: goal.id, before: null, after: goal })
  if (makeIt && hasChief) goal = await makeChief(ctx, goal, changes)

  const count = existing.length + 1
  const summary = `Added the goal "${goal.title}" to ${bucket.name}${goal.is_primary ? " as its chief goal" : ""}.` +
    (count > 3 ? ` That's ${count} goals in ${bucket.name} — LifeHub suggests 3 at most.` : "")
  const action_id = await record(ctx, { summary, table: "chief_goals", id: goal.id, changes, undoable: true })
  return { summary, data: { goal }, action_id }
}

/** Mirrors updateGoal (fields) and setPrimary (make_chief). */
async function patchGoal(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "target_value", "target_unit", "baseline_value", "deadline", "make_chief"])
  if (!Object.keys(b).length) bad("send at least one of: title, target_value, target_unit, baseline_value, deadline, make_chief")
  if (b.make_chief !== undefined && b.make_chief !== true) bad("make_chief can only be true — make another goal the chief instead")
  const goal = await resolveGoal(ctx, ctx.ref!)
  const fields = goalFields(b, "", false)
  const patch: Json = {}
  for (const [k, v] of Object.entries(fields)) if (String(v) !== String(goal[k])) patch[k] = v

  const changes: Change[] = []
  let cur = goal
  if (Object.keys(patch).length) {
    cur = await updateOwn(ctx, "chief_goals", goal.id, patch, GOAL_SNAP)
    changes.push({ table: "chief_goals", id: goal.id, before: goal, after: cur })
  }
  const promote = b.make_chief === true && !cur.is_primary
  if (promote) cur = await makeChief(ctx, cur, changes)
  if (!changes.length) return { summary: `"${goal.title}" is already like that — nothing to change.`, data: { goal }, action_id: null }

  const summary = promote && Object.keys(patch).length ? `Updated "${cur.title}" and made it the chief goal.`
    : promote ? `"${cur.title}" is now the chief goal.` : `Updated "${cur.title}".`
  const action_id = await record(ctx, { summary, table: "chief_goals", id: goal.id, changes, undoable: true })
  return { summary, data: { goal: cur }, action_id }
}

/** Mirrors useBucketDetail.deleteGoal: abandon, unlink its sub-goals, promote the next if it was the chief. */
async function dropGoal(ctx: Ctx) {
  allow(ctx.body, [])
  const goal = await resolveGoal(ctx, ctx.ref!)
  const changes: Change[] = []
  const after = await updateOwn(ctx, "chief_goals", goal.id, { status: "abandoned", is_primary: false }, GOAL_SNAP)
  changes.push({ table: "chief_goals", id: goal.id, before: goal, after })

  for (const s of rows<Row>(await own(ctx.uid, "sub_goals", SUB_SNAP).eq("chief_goal_id", goal.id))) {
    const sAfter = await updateOwn(ctx, "sub_goals", s.id, { chief_goal_id: null }, SUB_SNAP)
    changes.push({ table: "sub_goals", id: s.id, before: s, after: sAfter })
  }
  let promoted: Row | null = null
  if (goal.is_primary) {
    const next = rows<Row>(await own(ctx.uid, "chief_goals", GOAL_SNAP)
      .eq("bucket_id", goal.bucket_id as string).eq("status", "active").order("created_at").limit(1))[0]
    if (next) promoted = await makeChief(ctx, next, changes)
  }
  const summary = `Dropped the goal "${goal.title}".` + (promoted ? ` "${promoted.title}" is now the chief goal.` : "")
  const action_id = await record(ctx, { summary, table: "chief_goals", id: goal.id, changes, undoable: true })
  return { summary, data: { goal: after, new_chief: promoted }, action_id }
}

/* ---- sub-goals ---- */

const SUB_FIELDS = ["title", "type", "goal", "bucket", "days", "cadence_per_week", "time", "end_time", "duration_min", "daily_target", "target_unit", "target_date", "done"]

/**
 * Body → sub-goal columns, normalised the way BucketDetailPage saves them:
 * schedule-it keeps cadence/days/time (fixed days ⇒ cadence = #days; a time
 * runs end − start, min 15, else 60) and clears track fields; track-it keeps
 * daily_target/unit and clears schedule fields. `base` = the current row on edit.
 */
function subGoalColumns(b: Json, base: Row | null): Json {
  const out: Json = {}
  const type = (b.type ?? base?.type ?? "schedule_it") as string
  if (!["schedule_it", "track_it", "step"].includes(type)) bad("type must be schedule_it, track_it or step")
  if (type === "step") {
    const r = stepColumns(b, base)
    if ("error" in r) bad(r.error)
    return (r as { cols: Json }).cols
  }
  if (b.target_date != null) bad("target_date is for steps (type: step)")
  if (b.done !== undefined) bad("done is for steps (type: step)")
  out.target_date = null   // turning a step into a habit drops its "by" date
  out.type = type
  if (b.title !== undefined || !base) { need(checkText(b.title, "title", 1, 80)); out.title = (b.title as string).trim() }

  if (type === "track_it") {
    if (["days", "cadence_per_week", "time", "end_time", "duration_min"].some(f => b[f] != null)) bad("days, cadence and times are for schedule_it sub-goals")
    if (b.daily_target !== undefined && b.daily_target !== null) need(checkNumber(b.daily_target, "daily_target", 0, 1e7))
    if (b.target_unit !== undefined && b.target_unit !== null) need(checkText(b.target_unit, "target_unit", 1, 16))
    out.daily_target = b.daily_target !== undefined ? b.daily_target : (base?.daily_target ?? null)
    out.target_unit = b.target_unit !== undefined ? (b.target_unit === null ? null : (b.target_unit as string).trim()) : (base?.target_unit ?? null)
    Object.assign(out, { cadence_per_week: null, recurrence_days: null, recurrence_time: null, recurrence_duration_min: null })
    return out
  }

  if (b.daily_target != null || b.target_unit != null) bad("daily_target and target_unit are for track_it sub-goals")
  let days = (base?.recurrence_days as number[] | null) ?? null
  if (b.days !== undefined) {
    if (b.days === null) days = null
    else { const d = parseDays(b.days); if (typeof d === "string") bad(d); days = d as number[] }
  }
  let cadence = (base?.cadence_per_week as number | null) ?? null
  if (b.cadence_per_week !== undefined) {
    if (b.cadence_per_week !== null && !(Number.isInteger(b.cadence_per_week) && (b.cadence_per_week as number) >= 1 && (b.cadence_per_week as number) <= 21)) bad("cadence_per_week must be a whole number from 1 to 21")
    cadence = b.cadence_per_week as number | null
  }
  if (days && days.length) cadence = days.length
  else if (cadence == null && !base) cadence = 3

  let time = base?.recurrence_time ? trimTime(base.recurrence_time as string) : null
  let dur = (base?.recurrence_duration_min as number | null) ?? null
  if (b.time !== undefined) { if (b.time !== null) need(checkTime(b.time, "time")); time = b.time as string | null; if (b.time === null) dur = null }
  if (b.end_time != null) {
    need(checkTime(b.end_time, "end_time"))
    if (!time) bad("end_time needs a time")
    dur = Math.max(15, toMin(b.end_time as string) - toMin(time!))
  } else if (b.duration_min != null) {
    if (!(Number.isInteger(b.duration_min) && (b.duration_min as number) >= 15 && (b.duration_min as number) <= 720)) bad("duration_min must be a whole number of minutes from 15 to 720")
    dur = b.duration_min as number
  }
  if (time && dur == null) dur = 60
  if (!time) dur = null

  Object.assign(out, { cadence_per_week: cadence, recurrence_days: days && days.length ? days : null, recurrence_time: time, recurrence_duration_min: dur, daily_target: null, target_unit: null })
  return out
}

function describeSub(s: Row): string {
  if (s.type === "step") return s.target_date ? `a step due by ${s.target_date}` : "a step for later"
  if (s.type === "track_it") return s.daily_target != null ? `a daily target of ${s.daily_target}${s.target_unit ? ` ${s.target_unit}` : ""}` : "a daily tracker"
  const days = s.recurrence_days as number[] | null
  const t = recurrenceTimes(s.recurrence_time as string | null, s.recurrence_duration_min as number | null)
  const when = t.start ? ` at ${fmt12(toMin(t.start))}` : ""
  return days?.length ? `${daysLabel(days)}${when}` : `${s.cadence_per_week ?? 0}× a week${when}`
}

/** Mirrors useBucketDetail.addSubGoal: insert, then materialize its calendar. */
async function createSubGoal(ctx: Ctx) {
  const b = ctx.body
  allow(b, SUB_FIELDS)
  let bucketId: string, goalId: string | null = null, where = ""
  if (b.goal != null) {
    const g = await resolveGoal(ctx, b.goal as string)
    bucketId = g.bucket_id as string; goalId = g.id; where = `"${g.title}"`
    if (b.bucket != null) bad("give goal or bucket, not both — a goal already belongs to a bucket")
  } else if (b.bucket != null) {
    const bk = (await resolveBucket(ctx, b.bucket))!
    bucketId = bk.id; where = bk.name
    const chief = rows<Row>(await own(ctx.uid, "chief_goals", "id, title").eq("bucket_id", bk.id).eq("status", "active").eq("is_primary", true))[0]
    if (chief) { goalId = chief.id; where = `"${chief.title}"` }
  } else {
    return bad("say which goal (or bucket) this belongs to")
  }
  const cols = subGoalColumns(b, null)
  const changes: Change[] = []
  const sub = await insertOwn(ctx, "sub_goals", { ...cols, bucket_id: bucketId, chief_goal_id: goalId, data_source: "manual", status: "active" }, SUB_SNAP)
  changes.push({ table: "sub_goals", id: sub.id, before: null, after: sub })
  const added = await materialize(ctx, sub, changes)

  const summary = `Added "${sub.title}" (${describeSub(sub)}) to ${where}.` +
    (added ? ` Put ${plural(added, "block")} on your calendar for the next 8 weeks.` : "")
  const action_id = await record(ctx, { summary, table: "sub_goals", id: sub.id, changes, undoable: true })
  return { summary, data: { sub_goal: sub, blocks_added: added }, action_id }
}

/** Mirrors useBucketDetail.updateSubGoal: update, then clear and re-materialize its calendar. */
async function patchSubGoal(ctx: Ctx) {
  const b = ctx.body
  allow(b, SUB_FIELDS.filter(f => f !== "bucket"))
  if (!Object.keys(b).length) bad(`send at least one of: ${SUB_FIELDS.filter(f => f !== "bucket").join(", ")}`)
  // Done steps can be reopened, so look them up too.
  const sub = await resolveSubGoal(ctx, ctx.ref!, undefined, ["active", "achieved"])
  const cols = subGoalColumns(b, sub)
  if (b.done !== undefined) {
    if (typeof b.done !== "boolean") bad("done must be true or false")
    cols.status = b.done ? "achieved" : "active"
    cols.done_at = b.done ? new Date().toISOString() : null
    if ((sub.status === "achieved") === b.done) { delete cols.status; delete cols.done_at }
  }
  if (b.goal !== undefined) {
    if (b.goal === null) cols.chief_goal_id = null
    else {
      const g = await resolveGoal(ctx, b.goal as string)
      if (g.bucket_id !== sub.bucket_id) bad("that goal is in a different bucket")
      cols.chief_goal_id = g.id
    }
  }
  const patch: Json = {}
  for (const [k, v] of Object.entries(cols)) if (JSON.stringify(v ?? null) !== JSON.stringify(k === "recurrence_time" ? trimTime(sub[k] as string | null) : (sub[k] ?? null))) patch[k] = v
  if (!Object.keys(patch).length) return { summary: `"${sub.title}" is already like that — nothing to change.`, data: { sub_goal: sub }, action_id: null }

  const changes: Change[] = []
  const after = await updateOwn(ctx, "sub_goals", sub.id, patch, SUB_SNAP)
  changes.push({ table: "sub_goals", id: sub.id, before: sub, after })
  const cleared = await clearFuture(ctx, sub.id, changes)
  const added = await materialize(ctx, after, changes)

  const summary = (after.type === "step" && patch.status
    ? (after.status === "achieved" ? `Ticked off "${after.title}".` : `Reopened "${after.title}".`)
    : `Updated "${after.title}" — now ${describeSub(after)}.`) +
    (cleared || added ? ` Rebuilt your calendar (${added} upcoming ${added === 1 ? "block" : "blocks"}).` : "")
  const action_id = await record(ctx, { summary, table: "sub_goals", id: sub.id, changes, undoable: true })
  return { summary, data: { sub_goal: after, blocks_removed: cleared, blocks_added: added }, action_id }
}

/** Mirrors useSteps.setDone(true): tick off a step. */
async function completeStep(ctx: Ctx) {
  allow(ctx.body, [])
  const sub = await resolveSubGoal(ctx, ctx.ref!, "step", ["active", "achieved"])
  if (sub.status === "achieved") return { summary: `"${sub.title}" is already done.`, data: { sub_goal: sub }, action_id: null }
  const after = await updateOwn(ctx, "sub_goals", sub.id, { status: "achieved", done_at: new Date().toISOString() }, SUB_SNAP)
  const summary = `Ticked off "${sub.title}".`
  const action_id = await record(ctx, { summary, table: "sub_goals", id: sub.id, changes: [{ table: "sub_goals", id: sub.id, before: sub, after }], undoable: true })
  return { summary, data: { sub_goal: after }, action_id }
}

/** Mirrors useBucketDetail.deleteSubGoal: abandon + clear its future blocks. */
async function dropSubGoal(ctx: Ctx) {
  allow(ctx.body, [])
  const sub = await resolveSubGoal(ctx, ctx.ref!)
  const changes: Change[] = []
  const after = await updateOwn(ctx, "sub_goals", sub.id, { status: "abandoned" }, SUB_SNAP)
  changes.push({ table: "sub_goals", id: sub.id, before: sub, after })
  const cleared = await clearFuture(ctx, sub.id, changes)
  const summary = `Dropped "${sub.title}"${cleared ? ` and cleared ${plural(cleared, "upcoming block")}` : ""}.`
  const action_id = await record(ctx, { summary, table: "sub_goals", id: sub.id, changes, undoable: true })
  return { summary, data: { sub_goal: after, blocks_cleared: cleared }, action_id }
}

/* ------------------------------------------------------------------ */
/*  Nutrition                                                           */
/* ------------------------------------------------------------------ */

const MEAL_SNAP = "id, date, time, name, items, kcal, protein_g, carbs_g, fat_g, status, on_plan, eaten_at, added_by"
const PLAN_SNAP = "id, name, start_date, end_date, kcal, protein_g, carbs_g, fat_g, water_ml, bucket_id"
const MACROS = ["kcal", "protein_g", "carbs_g", "fat_g"] as const

// deno-lint-ignore no-explicit-any
const toMeal = (m: any) => ({ ...m, time: trimTime(m.time) })

/** The calling key's name, shown on meals it adds ("Muse"). */
async function keyName(ctx: Ctx): Promise<string> {
  const res = await own(ctx.uid, "api_keys", "name").eq("id", ctx.keyId).maybeSingle()
  return ((res.data as { name?: string } | null)?.name ?? "Assistant").slice(0, 60)
}

async function resolveMeal(ctx: Ctx, ref: string): Promise<Row> {
  if (UUID_RE.test(ref)) {
    const res = await own(ctx.uid, "meals", MEAL_SNAP).eq("id", ref).neq("status", "dropped").maybeSingle()
    if (res.error) throw new Error(res.error.message)
    if (!res.data) throw new HttpError(404, "not found", "That meal doesn't exist.")
    return res.data as unknown as Row
  }
  const list = rows<Row>(await own(ctx.uid, "meals", MEAL_SNAP)
    .gte("date", isoAdd(ctx.today, -7)).lte("date", isoAdd(ctx.today, 7)).neq("status", "dropped").limit(500))
  const named = list.map(m => ({ ...m, title: m.name as string, date: m.date as string, time: m.time as string | null }))
  return settle(rankMatches(named, ref, ctx.today), "a meal in the last or next week", ref,
    m => `${m.title} ${timeRange(m.time, null)} ${dayLabel(ctx, m.date)}`)
}

/** GET /v1/nutrition — the day's phase, targets, meals, eaten totals and water. */
async function nutrition(ctx: Ctx) {
  const date = dateParam(ctx)
  const [plans, meals, water] = await Promise.all([
    own(ctx.uid, "nutrition_plans", PLAN_SNAP).lte("start_date", date),
    own(ctx.uid, "meals", MEAL_SNAP).eq("date", date).neq("status", "dropped").order("time", { nullsFirst: false }),
    own(ctx.uid, "water_logs", "ml").eq("date", date).maybeSingle(),
  ])
  if (water.error) throw new Error(water.error.message)
  const plan = planForDateApi(rows<Row & { start_date: string; end_date: string | null }>(plans), date)
  const list = rows<Row>(meals).map(toMeal)
  const eaten: Record<string, number> = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
  for (const m of list) if (m.status === "eaten") for (const k of MACROS) eaten[k] += Number(m[k] ?? 0)
  const water_ml = Number((water.data as { ml?: number } | null)?.ml ?? 0)
  const planned = list.filter(m => m.status === "planned").length
  const summary = `${dayLabel(ctx, date)[0].toUpperCase()}${dayLabel(ctx, date).slice(1)}: ${Math.round(eaten.kcal)}` +
    (plan?.kcal != null ? ` of ${Math.round(plan.kcal as number)}` : "") + ` kcal, ${Math.round(eaten.protein_g)}` +
    (plan?.protein_g != null ? ` of ${Math.round(plan.protein_g as number)}` : "") + ` g protein eaten; ${plural(planned, "meal")} still planned.` +
    (plan ? "" : " No diet phase set.")
  return { summary, data: { date, plan, meals: list, eaten, water_ml } }
}

/** POST /v1/nutrition/plan — start a diet phase; the open one before it ends the day before. */
async function setPlan(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["name", "start_date", "end_date", "kcal", "protein_g", "carbs_g", "fat_g", "water_ml", "bucket"])
  const r = planColumns(b, ctx.today)
  if ("error" in r) bad(r.error)
  const cols = (r as { cols: Json }).cols
  const bucket = await resolveBucket(ctx, b.bucket)
  cols.bucket_id = bucket?.id ?? null
  const start = cols.start_date as string
  const changes: Change[] = []
  const existing = rows<Row>(await own(ctx.uid, "nutrition_plans", PLAN_SNAP))
  let after: Row
  const sameDay = existing.find(p => p.start_date === start)
  for (const p of existing) {
    if (p === sameDay) continue
    if ((p.start_date as string) < start && (p.end_date == null || (p.end_date as string) >= start)) {
      const closed = await updateOwn(ctx, "nutrition_plans", p.id, { end_date: isoAdd(start, -1) }, PLAN_SNAP)
      changes.push({ table: "nutrition_plans", id: p.id, before: p, after: closed })
    }
  }
  if (sameDay) {
    after = await updateOwn(ctx, "nutrition_plans", sameDay.id, cols, PLAN_SNAP)
    changes.push({ table: "nutrition_plans", id: sameDay.id, before: sameDay, after })
  } else {
    after = await insertOwn(ctx, "nutrition_plans", cols, PLAN_SNAP)
    changes.push({ table: "nutrition_plans", id: after.id, before: null, after })
  }
  const targets = [cols.kcal != null && `${cols.kcal} kcal`, cols.protein_g != null && `${cols.protein_g} g protein`].filter(Boolean).join(", ")
  const summary = `Set your diet phase "${cols.name}" from ${dayLabel(ctx, start)}${targets ? ` (${targets})` : ""}.`
  const action_id = await record(ctx, { summary, table: "nutrition_plans", id: after.id, changes, undoable: false })
  return { summary, data: { plan: after }, action_id }
}

const MEAL_FIELDS = ["name", "date", "time", "items", "kcal", "protein_g", "carbs_g", "fat_g"]

/** POST /v1/meals — one meal, or { meals: [...], replace? } (up to 50). */
async function createMeals(ctx: Ctx) {
  const b = ctx.body
  const batch = b.meals !== undefined
  if (batch) allow(b, ["meals", "replace"])
  else allow(b, [...MEAL_FIELDS, "eaten"])
  const input = (batch ? b.meals : [b]) as unknown
  if (!Array.isArray(input) || input.length === 0 || input.length > 50) bad("meals must be a list of 1 to 50 meals")
  const replace = batch ? optBool(b, "replace") ?? false : false
  const colsList = (input as unknown[]).map((m, i) => {
    if (!m || typeof m !== "object" || Array.isArray(m)) bad(`meals[${i}] must be an object`)
    const mj = m as Json
    for (const k of Object.keys(mj)) if (![...MEAL_FIELDS, "eaten"].includes(k)) bad(`meals[${i}]: unknown field "${k}" (allowed: ${[...MEAL_FIELDS, "eaten"].join(", ")})`)
    const r = mealColumns(mj, null, ctx.today)
    if ("error" in r) bad(batch ? `meals[${i}]: ${r.error}` : r.error)
    return (r as { cols: Json }).cols
  })
  const added_by = await keyName(ctx)
  const changes: Change[] = []
  let replaced = 0
  if (replace) {
    const dates = [...new Set(colsList.map(c => c.date as string))]
    const old = rows<Row>(await own(ctx.uid, "meals", MEAL_SNAP).in("date", dates).eq("status", "planned"))
    for (const m of old) {
      const after = await updateOwn(ctx, "meals", m.id, { status: "dropped" }, MEAL_SNAP)
      changes.push({ table: "meals", id: m.id, before: m, after })
      replaced++
    }
  }
  const created: Row[] = []
  for (const cols of colsList) {
    const after = await insertOwn(ctx, "meals", { ...cols, added_by }, MEAL_SNAP)
    created.push(after)
    changes.push({ table: "meals", id: after.id, before: null, after })
  }
  const first = created[0]
  const summary = created.length === 1
    ? `${first.status === "eaten" ? "Logged" : "Planned"} ${first.name} ${timeRange(first.time as string | null, null)} ${dayLabel(ctx, first.date as string)}.`
    : `Planned ${plural(created.length, "meal")}${replaced ? `, replacing ${plural(replaced, "planned meal")}` : ""}.`
  const action_id = await record(ctx, { summary, table: "meals", id: first.id, changes, undoable: false })
  return { summary, data: { meals: created.map(toMeal), replaced }, action_id }
}

/** PATCH /v1/meals/{ref} — change a meal's details. */
async function patchMeal(ctx: Ctx) {
  allow(ctx.body, MEAL_FIELDS)
  if (!Object.keys(ctx.body).length) bad(`send at least one of: ${MEAL_FIELDS.join(", ")}`)
  const meal = await resolveMeal(ctx, ctx.ref!)
  const r = mealColumns(ctx.body, meal, ctx.today)
  if ("error" in r) bad(r.error)
  const after = await updateOwn(ctx, "meals", meal.id, (r as { cols: Json }).cols, MEAL_SNAP)
  const summary = `Updated ${after.name} ${dayLabel(ctx, after.date as string)}.`
  const action_id = await record(ctx, { summary, table: "meals", id: meal.id, changes: [{ table: "meals", id: meal.id, before: meal, after }], undoable: false })
  return { summary, data: { meal: toMeal(after) }, action_id }
}

/** POST /v1/meals/{ref}/eaten | skipped | drop — mirrors useNutrition's buttons. */
async function mealStatus(ctx: Ctx, status: "eaten" | "skipped" | "dropped") {
  allow(ctx.body, [])
  const meal = await resolveMeal(ctx, ctx.ref!)
  if (meal.status === status) return { summary: `${meal.name} is already ${status}.`, data: { meal: toMeal(meal) }, action_id: null }
  const after = await updateOwn(ctx, "meals", meal.id, { status, eaten_at: status === "eaten" ? new Date().toISOString() : null }, MEAL_SNAP)
  const verb = status === "eaten" ? "Marked" : status === "skipped" ? "Skipped" : "Removed"
  const summary = status === "eaten" ? `${verb} ${meal.name} eaten.` : `${verb} ${meal.name} ${dayLabel(ctx, meal.date as string)}.`
  const action_id = await record(ctx, { summary, table: "meals", id: meal.id, changes: [{ table: "meals", id: meal.id, before: meal, after }], undoable: false })
  return { summary, data: { meal: toMeal(after) }, action_id }
}

/** POST /v1/water — add (or, negative, take away) water for a day; never below 0. */
async function logWater(ctx: Ctx) {
  allow(ctx.body, ["ml", "cups", "date"])
  const r = waterDelta(ctx.body)
  if ("error" in r) bad(r.error)
  const date = optDate(ctx.body, "date") ?? ctx.today
  const cur = await own(ctx.uid, "water_logs", "date, ml").eq("date", date).maybeSingle()
  if (cur.error) throw new Error(cur.error.message)
  const before = (cur.data as Json | null) ?? null
  // Added in one statement (add_water), so two writers can't overwrite each other.
  const { data: total, error } = await svc.rpc("add_water", { p_user: ctx.uid, p_date: date, p_delta: (r as { ml: number }).ml })
  if (error) throw new Error(error.message)
  const ml = Number(total)
  const data = { date, ml }
  const delta = (r as { ml: number }).ml
  const summary = `${delta > 0 ? "Added" : "Took away"} ${Math.abs(delta)} ml water ${dayLabel(ctx, date)} — ${(ml / 1000).toFixed(2)} L so far.`
  const action_id = await record(ctx, { summary, table: "water_logs", id: ctx.uid, changes: [{ table: "water_logs", id: date, before, after: data as Json }], undoable: false })
  return { summary, data: { date, water_ml: ml }, action_id }
}

/* ------------------------------------------------------------------ */
/*  Routing                                                             */
/* ------------------------------------------------------------------ */

type Handler = (ctx: Ctx) => unknown
interface Route { method: "GET" | "POST" | "PATCH"; re: RegExp; run: Handler; write: boolean }

const R = (method: Route["method"], pattern: string, run: Handler): Route => ({
  method, run, write: method !== "GET",
  re: new RegExp("^" + pattern.replace(":ref", "([^/]+)") + "$"),
})

const ROUTES: Route[] = [
  R("GET", "/v1/me", me), R("GET", "/v1/today", today), R("GET", "/v1/next", next), R("GET", "/v1/week", week),
  R("GET", "/v1/goals", goals), R("GET", "/v1/tasks", tasks), R("GET", "/v1/metrics", metrics), R("GET", "/v1/journal", journal),
  R("POST", "/v1/blocks", createBlock),
  R("PATCH", "/v1/blocks/:ref", patchBlock),
  R("POST", "/v1/blocks/:ref/complete", ctx => blockStatus(ctx, "done")),
  R("POST", "/v1/blocks/:ref/drop", ctx => blockStatus(ctx, "dropped")),
  R("POST", "/v1/tasks", createTask),
  R("PATCH", "/v1/tasks/:ref", patchTask),
  R("POST", "/v1/tasks/:ref/complete", ctx => taskStatus(ctx, "done")),
  R("POST", "/v1/tasks/:ref/drop", ctx => taskStatus(ctx, "dropped")),
  R("POST", "/v1/track", track),
  R("POST", "/v1/goals/:ref/progress", goalProgress),
  R("POST", "/v1/journal", journalWrite),
  R("POST", "/v1/workouts", logWorkout),
  R("POST", "/v1/buckets", createBucket),
  R("PATCH", "/v1/buckets/:ref", renameBucket),
  R("POST", "/v1/buckets/:ref/archive", archiveBucket),
  R("POST", "/v1/goals", createGoal),
  R("PATCH", "/v1/goals/:ref", patchGoal),
  R("POST", "/v1/goals/:ref/drop", dropGoal),
  R("POST", "/v1/sub-goals", createSubGoal),
  R("PATCH", "/v1/sub-goals/:ref", patchSubGoal),
  R("POST", "/v1/sub-goals/:ref/drop", dropSubGoal),
  R("POST", "/v1/sub-goals/:ref/complete", completeStep),
  R("GET", "/v1/nutrition", nutrition),
  R("POST", "/v1/nutrition/plan", setPlan),
  R("POST", "/v1/meals", createMeals),
  R("PATCH", "/v1/meals/:ref", patchMeal),
  R("POST", "/v1/meals/:ref/eaten", ctx => mealStatus(ctx, "eaten")),
  R("POST", "/v1/meals/:ref/skipped", ctx => mealStatus(ctx, "skipped")),
  R("POST", "/v1/meals/:ref/drop", ctx => mealStatus(ctx, "dropped")),
  R("POST", "/v1/water", logWater),
]

const MAX_BODY = 16_384

async function readBody(req: Request): Promise<Json> {
  const text = await req.text()
  if (text.length > MAX_BODY) bad("body too large (16 KB max)")
  if (!text.trim()) return {}
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { bad("body must be valid JSON") }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) bad("body must be a JSON object")
  return parsed as Json
}

/* ------------------------------------------------------------------ */
/*  Handler                                                             */
/* ------------------------------------------------------------------ */

Deno.serve(async (req: Request) => {
  const url = new URL(req.url)
  // Path arrives as /agent-api/v1/… (or /functions/v1/agent-api/v1/… locally).
  const i = url.pathname.indexOf("/agent-api")
  const path = (i >= 0 ? url.pathname.slice(i + "/agent-api".length) : url.pathname).replace(/\/+$/, "") || "/"

  // Public, static, before auth: the spec and a pointer to it.
  if (req.method === "GET" && (path === "/v1/openapi.json" || path === "/v1")) {
    const base = `${SUPABASE_URL}/functions/v1/agent-api`
    const body = path === "/v1"
      ? { name: "LifeHub Agent API", summary: "Read and update your LifeHub plan. Start with the OpenAPI spec.", openapi: `${base}/v1/openapi.json`, docs: DOCS_URL }
      : openapi(base)
    return json(body, 200, { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" })
  }

  const matches = ROUTES.map(r => ({ r, m: r.re.exec(path) })).filter(x => x.m)
  const hit = matches.find(x => x.r.method === req.method)

  const caller = await authenticate(req)
  if (!caller) return fail(401, "unauthorized", "That LifeHub key isn't valid. Create a new one in Settings → Connected assistants.")

  if (!hit) {
    if (matches.length) return fail(405, "method not allowed", `Use ${matches.map(x => x.r.method).join(" or ")} for ${path}.`)
    return fail(404, "not found", `No endpoint ${path}. Try GET /v1/next, /v1/today, /v1/week, /v1/goals, /v1/tasks, /v1/metrics, /v1/journal, /v1/nutrition or /v1/me.`)
  }
  const needScope = hit.r.write ? "write" : "read"
  if (!caller.scopes.includes(needScope)) {
    return fail(403, "forbidden", needScope === "write"
      ? "This key is read-only. Create one with \"Allow changes\" on to make changes."
      : "This key can't read.")
  }

  if (caller.retryAfter > 0) {
    return json({ error: "rate limited", summary: `Too many requests — try again in ${plural(caller.retryAfter, "second")}.` },
      429, { "Retry-After": String(caller.retryAfter) })
  }

  try {
    const body = hit.r.write ? await readBody(req) : {}
    let ref: string | null = null
    if (hit.m![1] !== undefined) {
      try { ref = decodeURIComponent(hit.m![1]).trim() } catch { bad("bad id in the path") }
      if (!ref) bad("missing id in the path")
      if (ref!.length > 200) bad("id or match text too long")
    }
    const res = await own(caller.uid, "profiles", "timezone, wake_time, sleep_time, accountability_dial, max_buckets", "id").maybeSingle()
    if (res.error) throw new Error(res.error.message)
    const profile = (res.data ?? {}) as Json
    const tz = (profile.timezone as string) || "UTC"
    const local = localParts(tz)
    const ctx: Ctx = {
      uid: caller.uid, keyId: caller.keyId, tz, today: local.date, nowMin: local.minutes, profile,
      params: url.searchParams, method: req.method, path, ref, body,
    }

    const out = (await hit.r.run(ctx)) as { summary: string; data: unknown; action_id?: string | null }
    return json({
      summary: out.summary, data: out.data,
      ...(hit.r.write ? { action_id: out.action_id ?? null } : {}),
      timezone: tz, local: { date: local.date, time: hhmm(local.minutes) },
    }, hit.r.write && out.action_id ? 201 : 200)
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message, e.summary, e.extra)
    console.error("agent-api", req.method, path, e instanceof Error ? e.message : e)
    return fail(500, "server error", "Something went wrong on LifeHub's side.")
  }
})
