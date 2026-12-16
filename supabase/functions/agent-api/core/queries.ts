// Read queries shared by several endpoints: a day's blocks shaped for the API,
// committed days, weekly cadence for recurring sub-goals, and the column lists
// ("snapshots") each table is read and logged with.
//
// Each one mirrors an app hook (named on it) so the API and the app agree.

import { fmt12, toMin, trimTime, weekRange } from "../next.ts"
import { own, rows, mine, type Bucket } from "./db.ts"

export const BLOCK_SELECT =
  "id, title, date, start_time, end_time, status, description, source, sub_goal_id, task_id, " +
  "tasks(id, is_major, rollover_count, buckets(id, name, color, user_id)), " +
  "sub_goals(id, buckets(id, name, color, user_id))"

export interface ApiBlock {
  id: string; title: string; date: string; start: string | null; end: string | null
  status: string; description: string | null; source: string
  bucket: string | null; bucket_color: string | null; is_major: boolean; rollover_count: number
  sub_goal_id: string | null; task_id: string | null
}

// deno-lint-ignore no-explicit-any
export function toBlock(uid: string, r: any): ApiBlock {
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
export async function blocksBetween(uid: string, from: string, to: string): Promise<ApiBlock[]> {
  const res = await own(uid, "blocks", BLOCK_SELECT)
    .gte("date", from).lte("date", to)
    .in("status", ["planned", "done", "missed", "moved"])
    .order("date").order("start_time", { nullsFirst: false }).order("id")
  return rows(res).map(r => toBlock(uid, r))
}

export const timedFirst = (a: ApiBlock, b: ApiBlock) =>
  a.start && b.start ? toMin(a.start) - toMin(b.start) : a.start ? -1 : b.start ? 1 : 0

export async function committedDates(uid: string, from: string, to: string): Promise<Set<string>> {
  const res = await own(uid, "day_plans", "date, committed_at").gte("date", from).lte("date", to)
  return new Set(rows<{ date: string; committed_at: string | null }>(res).filter(p => p.committed_at).map(p => p.date))
}

export interface Cadence {
  id: string; title: string; bucket: string | null; chief_goal_id: string | null
  cadence: number; scheduled: number; done: number; behind: number; onDate: number
}

/** Weekly cadence for active schedule_it sub-goals (useProposals' rule). */
export async function cadenceFor(uid: string, date: string): Promise<Cadence[]> {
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

export async function primaryGoalIds(uid: string): Promise<Set<string>> {
  const res = await own(uid, "chief_goals", "id").eq("status", "active").eq("is_primary", true)
  return new Set(rows<{ id: string }>(res).map(g => g.id))
}

export const when = (b: ApiBlock) => (b.start ? `${fmt12(toMin(b.start))}` : "anytime")

/** Sub-goal kinds the API exposes. Valid enum values before and after the steps migration. */
export const SUB_GOAL_API_TYPES = ["schedule_it", "track_it", "step"]
/** Kinds a calendar block may belong to. Steps never go on the calendar. */
export const CALENDAR_SUB_TYPES = ["schedule_it", "track_it"]

export const BLOCK_SNAP = "id, title, description, date, start_time, end_time, status, source, task_id, sub_goal_id"
export const TASK_SNAP = "id, title, status, due_date, is_major, bucket_id, completed_at, rollover_count, chief_goal_id"

export const BUCKET_SNAP = "id, name, color, state, sort_order, archived_at"
export const GOAL_SNAP = "id, bucket_id, title, target_value, target_unit, baseline_value, deadline, status, is_primary, created_at"
export const SUB_SNAP = "id, bucket_id, chief_goal_id, title, type, cadence_per_week, daily_target, target_unit, " +
  "recurrence_days, recurrence_time, recurrence_duration_min, status, data_source, target_date, done_at"

// deno-lint-ignore no-explicit-any
export function apiBlock(r: any) {
  return {
    id: r.id, title: r.title, date: r.date, start: trimTime(r.start_time), end: trimTime(r.end_time),
    status: r.status, description: r.description ?? null, source: r.source, task_id: r.task_id, sub_goal_id: r.sub_goal_id,
  }
}
