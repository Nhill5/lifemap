// The agent API: lets an assistant (Muse, Claude, anything that speaks REST)
// read LifeMap with a personal key from Settings → Connected assistants.
//
//   GET /v1/me | today | next | week | goals | tasks | metrics | journal
//
// Auth is `Authorization: Bearer lm_live_…`. Only sha256(key) is stored
// (20261206_agent_api_keys.sql), so we hash and look it up. Deployed with
// verify_jwt=false — there's no Supabase JWT here; the key IS the auth.
//
// TENANT ISOLATION. This runs on the service-role client, which bypasses RLS.
// Every read goes through own(), which pins `.eq(user_id, uid)`; nested rows
// (workout sets, a block's bucket) are only reached through an owned parent,
// and embedded buckets are re-checked against uid before anything is shown.
// Nothing else may call svc.from() except the key lookup below.
//
// Server-to-server: no CORS. Every response carries a plain-English `summary`
// a voice assistant can read aloud, plus structured `data`, in the user's
// local time (profiles.timezone).
import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import {
  computeConsistency, computePace, decideNext, fmt12, hhmm, isIsoDate, isoAdd, localParts, toMin, trimTime,
  weekRange, weekdayOf, type BehindSubGoal, type NextBlock,
} from "./next.ts"

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const svc = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } })

const KEY_RE = /^lm_live_[A-Za-z0-9_-]{43}$/
const RATE_PER_MIN = 60
const LAST_USED_EVERY_MS = 60_000

type Json = Record<string, unknown>

const json = (b: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...extra } })

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}
const fail = (status: number, error: string, summary = error) => json({ error, summary }, status)

/* ------------------------------------------------------------------ */
/*  Auth & rate limit                                                   */
/* ------------------------------------------------------------------ */

interface Caller { keyId: string; uid: string; scopes: string[] }

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("")
}

async function authenticate(req: Request): Promise<Caller | null> {
  const key = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim()
  if (!KEY_RE.test(key)) return null
  const hash = await sha256Hex(key)
  const { data } = await svc
    .from("api_keys")
    .select("id, user_id, scopes, last_used_at")
    .eq("key_hash", hash)
    .is("revoked_at", null)
    .maybeSingle()
  if (!data) return null
  if (!data.last_used_at || Date.now() - Date.parse(data.last_used_at) > LAST_USED_EVERY_MS) {
    await svc.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", data.id)
  }
  return { keyId: data.id, uid: data.user_id, scopes: data.scopes ?? [] }
}

// Best-effort: per isolate, so a burst spread across isolates can exceed it.
const hits = new Map<string, number[]>()
function rateLimited(keyId: string): number | null {
  const now = Date.now()
  const recent = (hits.get(keyId) ?? []).filter(t => now - t < 60_000)
  if (recent.length >= RATE_PER_MIN) {
    hits.set(keyId, recent)
    return Math.ceil((60_000 - (now - recent[0])) / 1000)
  }
  recent.push(now)
  hits.set(keyId, recent)
  return null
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
  tz: string
  today: string
  nowMin: number
  profile: Json
  params: URLSearchParams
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

async function goals(ctx: Ctx) {
  const [buckets, goalRows, subs, progress, cadence] = await Promise.all([
    own(ctx.uid, "buckets", "id, name, color, state, sort_order").is("archived_at", null).order("sort_order"),
    own(ctx.uid, "chief_goals", "id, bucket_id, title, is_primary, target_value, target_unit, baseline_value, deadline, created_at")
      .eq("status", "active").order("is_primary", { ascending: false }).order("created_at"),
    own(ctx.uid, "sub_goals", "id, bucket_id, chief_goal_id, title, type, cadence_per_week, daily_target, target_unit, recurrence_days, recurrence_time")
      .eq("status", "active").order("created_at"),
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

const ROUTES: Record<string, (ctx: Ctx) => unknown> = {
  "/v1/me": me, "/v1/today": today, "/v1/next": next, "/v1/week": week,
  "/v1/goals": goals, "/v1/tasks": tasks, "/v1/metrics": metrics, "/v1/journal": journal,
}

/* ------------------------------------------------------------------ */
/*  Handler                                                             */
/* ------------------------------------------------------------------ */

Deno.serve(async (req: Request) => {
  const url = new URL(req.url)
  // Path arrives as /agent-api/v1/… (or /functions/v1/agent-api/v1/… locally).
  const i = url.pathname.indexOf("/agent-api")
  const path = (i >= 0 ? url.pathname.slice(i + "/agent-api".length) : url.pathname).replace(/\/+$/, "") || "/"

  if (req.method !== "GET") return fail(405, "method not allowed", "This API only reads for now.")

  const caller = await authenticate(req)
  if (!caller) return fail(401, "unauthorized", "That LifeMap key isn't valid. Create a new one in Settings → Connected assistants.")
  if (!caller.scopes.includes("read")) return fail(403, "forbidden", "This key can't read.")

  const retry = rateLimited(caller.keyId)
  if (retry) return json({ error: "rate limited", summary: "Too many requests — try again in a minute." }, 429, { "Retry-After": String(retry) })

  const route = ROUTES[path]
  if (!route) return fail(404, "not found", `No endpoint ${path}. Try /v1/next, /v1/today, /v1/week, /v1/goals, /v1/tasks, /v1/metrics, /v1/journal or /v1/me.`)

  try {
    const res = await own(caller.uid, "profiles", "timezone, wake_time, sleep_time, accountability_dial", "id").maybeSingle()
    if (res.error) throw new Error(res.error.message)
    const profile = (res.data ?? {}) as Json
    const tz = (profile.timezone as string) || "UTC"
    const local = localParts(tz)
    const ctx: Ctx = { uid: caller.uid, tz, today: local.date, nowMin: local.minutes, profile, params: url.searchParams }

    const out = (await route(ctx)) as { summary: string; data: unknown }
    return json({ summary: out.summary, data: out.data, timezone: tz, local: { date: local.date, time: hhmm(local.minutes) } })
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message)
    console.error("agent-api", path, e instanceof Error ? e.message : e)
    return fail(500, "server error", "Something went wrong on LifeMap's side.")
  }
})

