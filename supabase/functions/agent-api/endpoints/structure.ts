// Structure writes: buckets, goals and sub-goals, the shape of the user's plan.
//
// Recurring (schedule-it) sub-goals put blocks on the calendar for the next
// 8 weeks (materialize) and rebuild them when edited (clearFuture + materialize),
// the same as the app's recurrence.ts. Everything here is undoable.

import { own, rows, svc, insertOwn, updateOwn, deleteOwn, record, type Row, type Change } from "../core/db.ts"
import { bad, HttpError, type Json } from "../core/http.ts"
import { allow, need, optText, optBool, plural, type Ctx } from "../core/context.ts"
import { BLOCK_SNAP, BUCKET_SNAP, GOAL_SNAP, SUB_SNAP } from "../core/queries.ts"
import {
  resolveBucket, resolveBucketRow, resolveGoal, resolveSubGoal, isUniqueViolation,
} from "../core/resolve.ts"
import {
  ACCENT_SLOTS, DEFAULT_BUCKET_NAMES, DEFAULT_MAX_BUCKETS, checkDate, checkNumber, checkText, checkTime, daysLabel, fmt12, parseDays, pickSlot, recurrenceDates, recurrenceTimes, stepColumns, toMin, trimTime,
} from "../next.ts"

/** clearFutureOccurrences: drop a sub-goal's still-planned recurring blocks from today on (recorded). */
export async function clearFuture(ctx: Ctx, subId: string, changes: Change[]): Promise<number> {
  // deno-lint-ignore no-explicit-any
  const gone = await deleteOwn(ctx, "blocks", (q: any) =>
    q.eq("sub_goal_id", subId).eq("source", "sub_goal").eq("status", "planned").gte("date", ctx.today))
  for (const r of gone) changes.push({ table: "blocks", id: r.id, before: r, after: null as unknown as Json })
  return gone.length
}

/** materializeRecurrence: fill the next 8 weeks on the sub-goal's days, skipping dates it already has. */
export async function materialize(ctx: Ctx, sub: Row, changes: Change[]): Promise<number> {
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

/* ---- buckets ---- */

/** Mirrors useBucketAdmin.createBucket (+ onboarding's first chief goal when `goal` is given). */
export async function createBucket(ctx: Ctx) {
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

export async function renameBucket(ctx: Ctx) {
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
export async function archiveBucket(ctx: Ctx) {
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
export async function createGoal(ctx: Ctx) {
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
export async function patchGoal(ctx: Ctx) {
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
export async function dropGoal(ctx: Ctx) {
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
export async function createSubGoal(ctx: Ctx) {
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
export async function patchSubGoal(ctx: Ctx) {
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
export async function completeStep(ctx: Ctx) {
  allow(ctx.body, [])
  const sub = await resolveSubGoal(ctx, ctx.ref!, "step", ["active", "achieved"])
  if (sub.status === "achieved") return { summary: `"${sub.title}" is already done.`, data: { sub_goal: sub }, action_id: null }
  const after = await updateOwn(ctx, "sub_goals", sub.id, { status: "achieved", done_at: new Date().toISOString() }, SUB_SNAP)
  const summary = `Ticked off "${sub.title}".`
  const action_id = await record(ctx, { summary, table: "sub_goals", id: sub.id, changes: [{ table: "sub_goals", id: sub.id, before: sub, after }], undoable: true })
  return { summary, data: { sub_goal: after }, action_id }
}

/** Mirrors useBucketDetail.deleteSubGoal: abandon + clear its future blocks. */
export async function dropSubGoal(ctx: Ctx) {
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
