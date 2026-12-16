/*
 * Bucket-colored dots for the date strip above the calendar.
 * Used by DayStrip. Reads planned and done blocks in a date range, resolving each
 * block's bucket color through its task or sub-goal.
 */
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { AccentSlot } from '@/types'

type BucketRef = { color: string } | null
type Row = { date: string; tasks: { buckets: BucketRef } | null; sub_goals: { buckets: BucketRef } | null }

/** For each date in [from, to], the bucket colours with something planned (for the day strip's dots). */
export function useWeekDots(from: string, to: string, refreshKey = 0) {
  const { user } = useAuth()
  const [dots, setDots] = useState<Record<string, AccentSlot[]>>({})

  useEffect(() => {
    if (!user) return
    let cancelled = false
    supabase
      .from('blocks')
      .select('date, tasks(buckets(color)), sub_goals(buckets(color))')
      .eq('user_id', user.id)
      .gte('date', from).lte('date', to)
      .in('status', ['planned', 'done'])
      .then(({ data }) => {
        if (cancelled) return
        const out: Record<string, AccentSlot[]> = {}
        for (const r of (data ?? []) as unknown as Row[]) {
          const c = (r.tasks?.buckets?.color ?? r.sub_goals?.buckets?.color) as AccentSlot | undefined
          if (!c) continue
          const list = (out[r.date] ??= [])
          if (!list.includes(c)) list.push(c)
        }
        setDots(out)
      })
    return () => { cancelled = true }
  }, [user, from, to, refreshKey])

  return dots
}
