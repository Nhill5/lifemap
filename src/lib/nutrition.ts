/**
 * Nutrition logic (pure, unit tested): which diet phase applies on a date,
 * what's been eaten, and where the plan has you by now (the pace line).
 */

export interface Macros { kcal: number; protein_g: number; carbs_g: number; fat_g: number }
export type MacroKey = keyof Macros

export interface PlanLike {
  start_date: string
  end_date: string | null
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  water_ml: number | null
}

export interface MealLike {
  time: string | null
  status: string            // planned | eaten | skipped | dropped
  on_plan: boolean
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
}

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const n = (v: number | null | undefined) => (v == null ? 0 : Number(v))

/** The plan whose date range contains `date` (latest start wins), or null. */
export function planForDate<T extends PlanLike>(plans: T[], date: string): T | null {
  return plans
    .filter(p => p.start_date <= date && (p.end_date == null || date <= p.end_date))
    .sort((a, b) => b.start_date.localeCompare(a.start_date))[0] ?? null
}

/** What's been eaten: eaten meals only (on- or off-plan), null macros as 0. */
export function dayTotals(meals: MealLike[]): Macros {
  const out: Macros = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
  for (const m of meals) {
    if (m.status !== 'eaten') continue
    out.kcal += n(m.kcal); out.protein_g += n(m.protein_g); out.carbs_g += n(m.carbs_g); out.fat_g += n(m.fat_g)
  }
  return out
}

/**
 * Where the plan has you by `nowMin`, as a % of the target: on-plan meals
 * (planned, eaten or skipped; not dropped) whose time has come. Untimed meals
 * count only at the end of the day. Null when there's no target.
 */
export function macroPace(meals: MealLike[], key: MacroKey, nowMin: number, target: number | null): number | null {
  if (!target || target <= 0) return null
  let due = 0
  for (const m of meals) {
    if (!m.on_plan || m.status === 'dropped') continue
    const at = m.time ? toMin(m.time) : 24 * 60
    if (at <= nowMin) due += n(m[key])
  }
  return Math.max(0, Math.min(100, Math.round((due / target) * 100)))
}

/** Water: linear from wake to sleep time, clamped to 0–100. */
export function waterPace(nowMin: number, wake = '07:00', sleep = '22:00'): number {
  const a = toMin(wake), b = toMin(sleep)
  if (b <= a) return nowMin >= a ? 100 : 0
  return Math.max(0, Math.min(100, Math.round(((nowMin - a) / (b - a)) * 100)))
}

/** A day against the plan's calories: within ±10% is a hit. */
export function dayVsPlan(totals: Macros, plan: PlanLike | null): 'hit' | 'under' | 'over' | 'none' {
  const t = plan?.kcal
  if (!t || t <= 0) return 'none'
  if (totals.kcal > t * 1.1) return 'over'
  if (totals.kcal < t * 0.9) return 'under'
  return 'hit'
}

/** The next planned meal from now on; an untimed one once the timed ones have passed. */
export function nextMeal<T extends MealLike>(meals: T[], nowMin: number): T | null {
  const planned = meals.filter(m => m.status === 'planned')
  const timed = planned.filter(m => m.time && toMin(m.time) >= nowMin).sort((a, b) => a.time!.localeCompare(b.time!))
  return timed[0] ?? planned.find(m => !m.time) ?? null
}

/** A row of the last-7-days table: nothing to say without food, "so far" for today. */
export function weekVerdict(totals: Macros, plan: PlanLike | null, eatenCount: number, isToday: boolean): 'hit' | 'under' | 'over' | 'none' | 'sofar' {
  if (eatenCount === 0) return 'none'
  if (isToday) return 'sofar'
  return dayVsPlan(totals, plan)
}
