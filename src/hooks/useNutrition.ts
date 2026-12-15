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
      setNote(p.error || m.error || w.error ? 'Couldn’t load everything. Pull to refresh in a moment.' : null)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [user, date, from, tick])

  function settle(error: { message?: string } | null, what: string): boolean {
    if (!error) { setNote(null); return true }
    setNote(`Couldn’t ${what}. Try again in a moment.`)
    refetch()
    return false
  }

  async function setStatus(m: Meal, status: Meal['status'], what: string) {
    const eaten_at = status === 'eaten' ? new Date().toISOString() : null
    setMeals(prev => prev.map(x => (x.id === m.id ? { ...x, status, eaten_at } : x)))
    const { error } = await supabase.from('meals').update({ status, eaten_at }).eq('id', m.id).eq('user_id', m.user_id)
    if (status === 'dropped') setMeals(prev => prev.filter(x => x.id !== m.id))
    return settle(error, what)
  }

  const markEaten = (m: Meal) => setStatus(m, 'eaten', 'mark that eaten')
  const markSkipped = (m: Meal) => setStatus(m, 'skipped', 'mark that skipped')
  const reopen = (m: Meal) => setStatus(m, 'planned', 'reopen that meal')
  const dropMeal = (m: Meal) => setStatus(m, 'dropped', 'remove that meal')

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

  /** Add (or, when negative, take away) water; never below zero. */
  async function addWater(ml: number): Promise<boolean> {
    if (!user) return false
    const next = Math.max(0, (water[date] ?? 0) + ml)
    setWater(prev => ({ ...prev, [date]: next }))
    const { error } = await supabase.from('water_logs').upsert(
      { user_id: user.id, date, ml: next, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,date' },
    )
    return settle(error, 'log water')
  }

  return {
    plan: planForDate(plans, date),
    plans,
    meals: meals.filter(m => m.date === date),
    history: meals,
    water: water[date] ?? 0,
    waterByDate: water,
    loading, note, refetch,
    markEaten, markSkipped, reopen, dropMeal, addMeal, addWater,
  }
}
