/*
 * Food for a day: the active diet phase, meals, water and a 7-day history.
 * Used by NutritionPage, the NutritionCard on Today and AddFoodSheet. Reads
 * nutrition_plans, meals and water_logs; water goes through the add_water RPC.
 * Meals are often written by an assistant (Muse), so status changes are guarded
 * against stale screens.
 */
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { isoOffset } from '@/hooks/useToday'
import { planForDate } from '@/lib/nutrition'
import type { Meal, NutritionPlan } from '@/types'

export interface NewMeal {
  name: string
  items?: string | null
  time?: string | null
  kcal?: number | null
  protein_g?: number | null
  carbs_g?: number | null
  fat_g?: number | null
}

const HISTORY_DAYS = 7

/**
 * A day of food: the diet phase that applies, that day's meals and water,
 * plus the previous 6 days' meals for the "last 7 days" table.
 */
export function useNutrition(date: string) {
  const { user } = useAuth()
  const [plans, setPlans] = useState<NutritionPlan[]>([])
  const [meals, setMeals] = useState<Meal[]>([])      // the last 7 days, oldest first
  const [water, setWater] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [note, setNote] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [removed, setRemoved] = useState<Meal | null>(null)   // last meal removed, for Undo
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])
  const from = isoOffset(date, -(HISTORY_DAYS - 1))

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    Promise.all([
      supabase.from('nutrition_plans').select('*').eq('user_id', user.id).lte('start_date', date),
      supabase.from('meals').select('*').eq('user_id', user.id).gte('date', from).lte('date', date)
        .neq('status', 'dropped').order('date').order('time', { nullsFirst: false }),
      supabase.from('water_logs').select('date, ml').eq('user_id', user.id).gte('date', from).lte('date', date),
    ]).then(([p, m, w]) => {
      if (cancelled) return
      setPlans((p.data ?? []) as NutritionPlan[])
      setMeals((m.data ?? []) as Meal[])
      setWater(Object.fromEntries((w.data ?? []).map(r => [r.date, Number(r.ml)])))
      setLoadFailed(!!(p.error || m.error || w.error))
      setNote(null)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [user, date, from, tick])

  // A PWA left in the background misses Muse's changes: reload on return.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') refetch() }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [refetch])

  function settle(error: { message?: string } | null, what: string): boolean {
    if (!error) { setNote(null); return true }
    setNote(`Couldn’t ${what}. Try again in a moment.`)
    refetch()
    return false
  }

  /**
   * Change a meal's status only if it's still what this screen shows, so a
   * tap on a stale list can't revive a meal Muse already replaced or removed.
   */
  async function setStatus(m: Meal, status: Meal['status'], what: string): Promise<boolean> {
    const eaten_at = status === 'eaten' ? new Date().toISOString() : null
    setMeals(prev => status === 'dropped'
      ? prev.filter(x => x.id !== m.id)
      : prev.map(x => (x.id === m.id ? { ...x, status, eaten_at } : x)))
    const { data, error } = await supabase.from('meals').update({ status, eaten_at })
      .eq('id', m.id).eq('user_id', m.user_id).eq('status', m.status).select('id')
    if (!settle(error, what)) return false
    if (!data?.length) {
      setNote('That meal changed somewhere else — here’s the latest.')
      refetch()
      return false
    }
    return true
  }

  const markEaten = (m: Meal) => setStatus(m, 'eaten', 'mark that eaten')
  const markSkipped = (m: Meal) => setStatus(m, 'skipped', 'mark that skipped')
  const reopen = (m: Meal) => setStatus(m, 'planned', 'reopen that meal')
  async function dropMeal(m: Meal) {
    const ok = await setStatus(m, 'dropped', 'remove that meal')
    if (ok) setRemoved(m)
    return ok
  }
  /** Put back the meal just removed, as it was. */
  async function undoRemove() {
    const m = removed
    if (!m) return false
    setRemoved(null)
    const ok = await setStatus({ ...m, status: 'dropped' }, m.status, 'put that meal back')
    if (ok) refetch()
    return ok
  }

  /** Food added by hand: already eaten, off-plan. */
  async function addMeal(p: NewMeal): Promise<boolean> {
    if (!user || !p.name.trim()) return false
    const { error } = await supabase.from('meals').insert({
      user_id: user.id, date, name: p.name.trim(), items: p.items?.trim() || null,
      time: p.time || null, kcal: p.kcal ?? null, protein_g: p.protein_g ?? null,
      carbs_g: p.carbs_g ?? null, fat_g: p.fat_g ?? null,
      status: 'eaten', on_plan: false, eaten_at: new Date().toISOString(), added_by: 'you',
    })
    const ok = settle(error, 'add that food')
    if (ok) refetch()
    return ok
  }

  /** Add (or, when negative, take away) water — added in the database, so nothing gets overwritten. */
  async function addWater(ml: number): Promise<boolean> {
    if (!user) return false
    setWater(prev => ({ ...prev, [date]: Math.max(0, (prev[date] ?? 0) + ml) }))
    const { data, error } = await supabase.rpc('add_water', { p_user: user.id, p_date: date, p_delta: ml })
    if (!settle(error, 'log water')) return false
    setWater(prev => ({ ...prev, [date]: Number(data) }))
    return true
  }

  return {
    plan: planForDate(plans, date),
    plans,
    meals: meals.filter(m => m.date === date),
    history: meals,
    water: water[date] ?? 0,
    waterByDate: water,
    loading, note, refetch, loadFailed,
    markEaten, markSkipped, reopen, dropMeal, addMeal, addWater,
    removed, undoRemove, dismissRemoved: () => setRemoved(null),
  }
}
