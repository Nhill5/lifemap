import { describe, it, expect } from 'vitest'
import { planForDate, dayTotals, macroPace, waterPace, dayVsPlan, nextMeal, weekVerdict, type PlanLike, type MealLike } from '@/lib/nutrition'

const plan = (p: Partial<PlanLike>): PlanLike => ({ start_date: '2026-11-22', end_date: null, kcal: 2300, protein_g: 190, carbs_g: 240, fat_g: 65, water_ml: 3000, ...p })
const meal = (p: Partial<MealLike>): MealLike => ({ time: '12:30', status: 'planned', on_plan: true, kcal: 640, protein_g: 52, carbs_g: 70, fat_g: 15, ...p })
const at = (h: number, m = 0) => h * 60 + m

describe('planForDate', () => {
  it('picks the plan whose range contains the date', () => {
    const a = plan({ start_date: '2026-10-01', end_date: '2026-11-21', kcal: 2500 })
    const b = plan({ start_date: '2026-11-22', end_date: null, kcal: 2300 })
    expect(planForDate([a, b], '2026-11-01')?.kcal).toBe(2500)
    expect(planForDate([a, b], '2026-12-14')?.kcal).toBe(2300)
  })
  it('returns null before any plan starts', () => {
    expect(planForDate([plan({})], '2026-01-01')).toBeNull()
  })
  it('prefers the latest start when ranges overlap', () => {
    const a = plan({ start_date: '2026-11-01', kcal: 1 })
    const b = plan({ start_date: '2026-12-01', kcal: 2 })
    expect(planForDate([a, b], '2026-12-14')?.kcal).toBe(2)
  })
})

describe('dayTotals', () => {
  it('counts eaten meals only, nulls as zero, on- and off-plan', () => {
    const t = dayTotals([
      meal({ status: 'eaten', kcal: 540, protein_g: 42 }),
      meal({ status: 'eaten', on_plan: false, kcal: 60, protein_g: null }),
      meal({ status: 'planned' }), meal({ status: 'skipped' }), meal({ status: 'dropped' }),
    ])
    expect(t).toEqual({ kcal: 600, protein_g: 42, carbs_g: 140, fat_g: 30 })
  })
})

describe('macroPace', () => {
  const day = [
    meal({ time: '07:45', kcal: 540 }),
    meal({ time: '12:30', kcal: 640 }),
    meal({ time: '19:00', kcal: 720, status: 'skipped' }),
    meal({ time: null, kcal: 400 }),
    meal({ time: '09:10', kcal: 60, on_plan: false, status: 'eaten' }),
    meal({ time: '08:00', kcal: 999, status: 'dropped' }),
  ]
  it('sums on-plan, non-dropped meals due by now, as % of target', () => {
    expect(macroPace(day, 'kcal', at(10, 42), 2300)).toBe(23)     // 540 / 2300
    expect(macroPace(day, 'kcal', at(20), 2300)).toBe(83)         // (540+640+720) / 2300, skipped still planned
  })
  it('counts untimed meals only at the end of the day', () => {
    expect(macroPace(day, 'kcal', 24 * 60, 2300)).toBe(100)       // 2300 / 2300
  })
  it('has no line without a target', () => {
    expect(macroPace(day, 'kcal', at(12), null)).toBeNull()
    expect(macroPace(day, 'kcal', at(12), 0)).toBeNull()
  })
  it('treats null macros as zero', () => {
    expect(macroPace([meal({ time: '08:00', protein_g: null })], 'protein_g', at(9), 190)).toBe(0)
  })
})

describe('waterPace', () => {
  it('rises linearly from wake to sleep', () => {
    expect(waterPace(at(7))).toBe(0)
    expect(waterPace(at(14, 30))).toBe(50)
    expect(waterPace(at(22))).toBe(100)
  })
  it('clamps outside waking hours and honours custom times', () => {
    expect(waterPace(at(5))).toBe(0)
    expect(waterPace(at(23, 30))).toBe(100)
    expect(waterPace(at(12), '09:00', '21:00')).toBe(25)
  })
})

describe('dayVsPlan', () => {
  it('calls a day within 10% of the calorie target a hit', () => {
    expect(dayVsPlan({ kcal: 2240, protein_g: 0, carbs_g: 0, fat_g: 0 }, plan({}))).toBe('hit')
    expect(dayVsPlan({ kcal: 2610, protein_g: 0, carbs_g: 0, fat_g: 0 }, plan({}))).toBe('over')
    expect(dayVsPlan({ kcal: 1500, protein_g: 0, carbs_g: 0, fat_g: 0 }, plan({}))).toBe('under')
  })
  it('has nothing to compare without a calorie target', () => {
    expect(dayVsPlan({ kcal: 2000, protein_g: 0, carbs_g: 0, fat_g: 0 }, null)).toBe('none')
    expect(dayVsPlan({ kcal: 2000, protein_g: 0, carbs_g: 0, fat_g: 0 }, plan({ kcal: null }))).toBe('none')
  })
})

describe('nextMeal', () => {
  const day = [
    { ...meal({ time: '07:45' }), name: 'Oats' },
    { ...meal({ time: '12:30' }), name: 'Bowl' },
    { ...meal({ time: '19:00', status: 'eaten' }), name: 'Dinner' },
    { ...meal({ time: null }), name: 'Shake' },
  ]
  it('is the first planned meal from now on, not one already past', () => {
    expect(nextMeal(day, at(10))?.name).toBe('Bowl')
  })
  it('falls back to an untimed planned meal once the timed ones have passed', () => {
    expect(nextMeal(day, at(15))?.name).toBe('Shake')
  })
  it('is null when nothing is left', () => {
    expect(nextMeal([day[0]], at(15))).toBeNull()
  })
})

describe('weekVerdict', () => {
  const t = (kcal: number) => ({ kcal, protein_g: 0, carbs_g: 0, fat_g: 0 })
  it('says nothing for a day with no food logged', () => {
    expect(weekVerdict(t(0), plan({}), 0, false)).toBe('none')
  })
  it('calls today "so far" instead of judging it', () => {
    expect(weekVerdict(t(900), plan({}), 2, true)).toBe('sofar')
  })
  it('judges finished days against the plan', () => {
    expect(weekVerdict(t(2250), plan({}), 3, false)).toBe('hit')
    expect(weekVerdict(t(1500), plan({}), 2, false)).toBe('under')
  })
})
