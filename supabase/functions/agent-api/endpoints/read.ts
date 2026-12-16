// Read endpoints: GET /v1/me, today, next, week, goals, tasks, metrics, journal.
//
// Nothing here writes. Each returns { summary, data }: `summary` is one or two
// plain sentences an assistant can read aloud; `data` is the structure behind it.

import { own, rows, mine } from "../core/db.ts"
import { HttpError, type Json } from "../core/http.ts"
import { dateParam, daysParam, plural, dayName, type Ctx } from "../core/context.ts"
import {
  blocksBetween, committedDates, cadenceFor, primaryGoalIds, timedFirst, when, SUB_GOAL_API_TYPES, type ApiBlock,
} from "../core/queries.ts"
import {
  computeConsistency, computePace, decideNext, fmt12, isIsoDate, isoAdd, toMin, trimTime, weekRange, type BehindSubGoal, type NextBlock,
} from "../next.ts"

export function me(ctx: Ctx) {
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

export async function today(ctx: Ctx) {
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

export async function next(ctx: Ctx) {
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

export async function week(ctx: Ctx) {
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

export async function goals(ctx: Ctx) {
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

export async function tasks(ctx: Ctx) {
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

export async function metrics(ctx: Ctx) {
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

export async function journal(ctx: Ctx) {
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
