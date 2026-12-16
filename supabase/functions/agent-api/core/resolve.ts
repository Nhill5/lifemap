// Turning what an assistant says into one of the caller's rows.
//
// Any reference may be a UUID or plain text ("workout"). Text is matched
// against titles with rankMatches (next.ts): an exact title beats a partial
// one, today's item wins a tie, and anything still ambiguous is a 409 with
// candidates, so the assistant asks the user instead of guessing.
// Every lookup goes through own(), so it can only ever find the caller's rows.

import { isoAdd, rankMatches, UUID_RE, type Matchable } from "../next.ts"
import { own, rows, type Row } from "./db.ts"
import { dayLabel, timeRange, type Ctx } from "./context.ts"
import { bad, HttpError } from "./http.ts"
import { BLOCK_SNAP, TASK_SNAP, GOAL_SNAP, SUB_SNAP, BUCKET_SNAP, SUB_GOAL_API_TYPES } from "./queries.ts"

export function settle<T extends Matchable>(r: ReturnType<typeof rankMatches<T>>, what: string, q: string, describe: (t: T) => string): T {
  if (r.kind === "one") return r.item
  if (r.kind === "none") throw new HttpError(404, "not found", `I couldn't find ${what} matching "${q}".`)
  throw new HttpError(409, "ambiguous",
    `Which one — ${r.candidates.map(describe).join(" or ")}?`,
    { candidates: r.candidates })
}

export async function resolveBucket(ctx: Ctx, v: unknown): Promise<{ id: string; name: string } | null | undefined> {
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

export async function resolveBlock(ctx: Ctx, ref: string): Promise<Row> {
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

export async function resolveTask(ctx: Ctx, ref: string): Promise<Row> {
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

export async function resolveSubGoal(ctx: Ctx, v: unknown, type?: string | string[], statuses: string[] = ["active"]): Promise<Row> {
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

export async function resolveGoal(ctx: Ctx, ref: string): Promise<Row> {
  const list = rows<Row & Matchable>(await own(ctx.uid, "chief_goals", GOAL_SNAP).eq("status", "active"))
  if (UUID_RE.test(ref)) {
    const hit = list.find(g => g.id === ref)
    if (!hit) throw new HttpError(404, "not found", "That goal doesn't exist.")
    return hit
  }
  return settle(rankMatches(list, ref, ctx.today), "a goal", ref, g => g.title)
}

export async function resolveBucketRow(ctx: Ctx, ref: string): Promise<Row> {
  const b = await resolveBucket(ctx, ref)
  const res = await own(ctx.uid, "buckets", BUCKET_SNAP).eq("id", b!.id).single()
  if (res.error) throw new Error(res.error.message)
  return res.data as unknown as Row
}

export const isUniqueViolation = (msg: string) => /duplicate key|unique constraint/i.test(msg)
