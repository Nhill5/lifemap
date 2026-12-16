// POST /v1/workouts: log a whole session (exercises, sets, reps, weight),
// detect personal records, and mark the day's gym block done. Mirrors useWorkout.

import { rows, svc, insertOwn, updateOwn, record, type Change } from "../core/db.ts"
import { bad, type Json } from "../core/http.ts"
import { allow, need, optText, optDate, plural, type Ctx } from "../core/context.ts"
import { BLOCK_SNAP } from "../core/queries.ts"
import { resolveBlock } from "../core/resolve.ts"
import { checkNumber, checkText } from "../next.ts"

interface SetIn { reps: number | null; weight: number | null; unit: "lb" | "kg" }

/**
 * Mirrors useWorkout: workouts → workout_exercises (0-based sort) →
 * workout_sets (1-based set_number). A block-linked workout marks the block
 * done. Exercises match by name, case-insensitively (yours, then the
 * library); an unknown name becomes your own custom exercise.
 */
export async function logWorkout(ctx: Ctx) {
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
