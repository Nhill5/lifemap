// Committing a day's plan: the "Commit" button on Now / Day, for assistants.
//
// Mirrors the app's handleCommit (NowPage / DayPage): first bring in the
// day's fixed-day recurring blocks that aren't on it yet
// (useProposals.materializeFixedDay), then stamp day_plans.committed_at
// (useDayPlan.commit). Consistency only counts blocks on committed days.
//
// Logged to Assistant activity but not undoable. The app has no "uncommit",
// and undo_agent_action() can't restore day_plans.

import { own, rows, svc, insertOwn, updateOwn, record, mine, type Row, type Change, type Bucket } from "../core/db.ts"
import { bad } from "../core/http.ts"
import { allow, optDate, dayLabel, plural, type Ctx } from "../core/context.ts"
import { BLOCK_SNAP } from "../core/queries.ts"
import { isUniqueViolation } from "../core/resolve.ts"
import { isoAdd, recurrenceTimes, weekdayOf } from "../next.ts"

const PLAN_SNAP = "id, date, committed_at"
/** How far a commit may reach: yesterday covers a nightly run that lands after midnight. */
const BACK_DAYS = 1
const AHEAD_DAYS = 7

type SubRow = { id: string; title: string; recurrence_days: number[] | null; recurrence_time: string | null; recurrence_duration_min: number | null; buckets: Bucket }

/** useProposals.materializeFixedDay: add the day's fixed-day recurring blocks it doesn't have yet. */
async function materializeFixedDay(ctx: Ctx, date: string, changes: Change[]): Promise<Row[]> {
  // !inner + archived_at keeps an archived bucket's sub-goals out, as the app does.
  const subs = rows<SubRow>(await own(ctx.uid, "sub_goals",
    "id, title, recurrence_days, recurrence_time, recurrence_duration_min, buckets!inner(id, name, color, user_id, archived_at)")
    .eq("status", "active").eq("type", "schedule_it").is("buckets.archived_at", null))
    .filter(s => mine(ctx.uid, s.buckets) && (s.recurrence_days ?? []).includes(weekdayOf(date)))
  if (!subs.length) return []

  // The app skips a sub-goal that already has a planned or done block on the day.
  const onDay = new Set(rows<{ sub_goal_id: string }>(await own(ctx.uid, "blocks", "sub_goal_id")
    .eq("date", date).in("status", ["planned", "done"]).in("sub_goal_id", subs.map(s => s.id))).map(b => b.sub_goal_id))
  const missing = subs.filter(s => !onDay.has(s.id))
  if (!missing.length) return []

  const { data, error } = await svc.from("blocks").insert(missing.map(s => {
    const t = recurrenceTimes(s.recurrence_time, s.recurrence_duration_min)
    return { user_id: ctx.uid, sub_goal_id: s.id, source: "sub_goal", title: s.title, date, start_time: t.start, end_time: t.end, status: "planned" }
  })).select(BLOCK_SNAP)
  if (error) throw new Error(error.message)
  const added = (data ?? []) as unknown as Row[]
  for (const b of added) changes.push({ table: "blocks", id: b.id, before: null, after: b })
  return added
}

/** POST /v1/today/commit, optional body { date }. */
export async function commitDay(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["date"])
  const date = optDate(b, "date") ?? ctx.today
  if (date < isoAdd(ctx.today, -BACK_DAYS) || date > isoAdd(ctx.today, AHEAD_DAYS)) {
    bad(`date must be from yesterday to ${AHEAD_DAYS} days ahead`)
  }
  const label = dayLabel(ctx, date)

  const existing = rows<Row>(await own(ctx.uid, "day_plans", PLAN_SNAP).eq("date", date).limit(1))[0] ?? null
  if (existing?.committed_at) {
    return { summary: `${cap(label)} is already committed.`, data: { date, committed: true, plan: existing, added_blocks: [] }, action_id: null }
  }

  const changes: Change[] = []
  const added = await materializeFixedDay(ctx, date, changes)

  const committed_at = new Date().toISOString()
  let plan: Row
  if (existing) {
    plan = await updateOwn(ctx, "day_plans", existing.id, { committed_at }, PLAN_SNAP)
  } else {
    try {
      plan = await insertOwn(ctx, "day_plans", { date, committed_at }, PLAN_SNAP)
    } catch (e) {
      // Committed in the app at the same moment (unique user_id + date): stamp that row.
      if (!isUniqueViolation(e instanceof Error ? e.message : String(e))) throw e
      const row = rows<Row>(await own(ctx.uid, "day_plans", PLAN_SNAP).eq("date", date).limit(1))[0]
      plan = row.committed_at ? row : await updateOwn(ctx, "day_plans", row.id, { committed_at }, PLAN_SNAP)
    }
  }
  changes.push({ table: "day_plans", id: plan.id, before: existing, after: plan })

  const summary = `Committed ${label}'s plan.` +
    (added.length ? ` Added ${plural(added.length, "recurring block")}: ${added.map(x => x.title).join(", ")}.` : "")
  const action_id = await record(ctx, { summary, table: "day_plans", id: plan.id, undoable: false, changes })
  return { summary, data: { date, committed: true, plan, added_blocks: added }, action_id }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
