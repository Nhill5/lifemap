// Nutrition: the day's diet phase and meals (GET /v1/nutrition), setting a
// diet phase, planning or logging meals, and water. Mirrors useNutrition.

import { own, rows, svc, insertOwn, updateOwn, record, type Row, type Change } from "../core/db.ts"
import { bad, HttpError, type Json } from "../core/http.ts"
import { allow, optDate, optBool, dateParam, plural, dayLabel, timeRange, type Ctx } from "../core/context.ts"
import { resolveBucket, settle } from "../core/resolve.ts"
import {
  UUID_RE, isoAdd, rankMatches, trimTime, mealColumns, planColumns, waterDelta, planForDateApi,
} from "../next.ts"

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
export async function nutrition(ctx: Ctx) {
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
export async function setPlan(ctx: Ctx) {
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
export async function createMeals(ctx: Ctx) {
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
export async function patchMeal(ctx: Ctx) {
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
export async function mealStatus(ctx: Ctx, status: "eaten" | "skipped" | "dropped") {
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
export async function logWater(ctx: Ctx) {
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
