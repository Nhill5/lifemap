// Logging writes: track-it values, goal progress and journal notes.
// Recorded in Assistant activity but not undoable (they're measurements, and
// logging again simply replaces or appends).

import { own, rows, svc, insertOwn, updateOwn, record, type Row } from "../core/db.ts"
import { bad } from "../core/http.ts"
import { allow, need, optDate, dayLabel, type Ctx } from "../core/context.ts"
import { resolveGoal, resolveSubGoal } from "../core/resolve.ts"
import { checkNumber, checkText, computePace, deriveRating } from "../next.ts"

/** Mirrors useTrackIt.setRating: one log per sub-goal per day, updated in place. */
export async function track(ctx: Ctx) {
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
export async function goalProgress(ctx: Ctx) {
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
export async function journalWrite(ctx: Ctx) {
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
