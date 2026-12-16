/*
 * Every active bucket with its goals, sub-goals and this week's schedule-it
 * progress (done vs. summed cadence). Only consumed by useBucketFills, which adds
 * pace on top. Reads buckets, chief_goals, sub_goals and this week's done blocks.
 */
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToday } from '@/hooks/useToday'
import { weekRange } from '@/lib/week'
import type { Bucket, ChiefGoal, SubGoal } from '@/types'

export interface PanoramaBucket {
  bucket: Bucket
  /** the chief goal (is_primary) — headline outcome for the bucket */
  chiefGoal: ChiefGoal | null
  /** every active goal in the bucket, chief first */
  goals: ChiefGoal[]
  subGoals: SubGoal[]
  chiefPct: number    // weekly input adherence, 0–100
  paceLabel: string
  weekDone: number    // schedule-it blocks done this week
  weekTarget: number  // sum of schedule-it cadences per week
}

export function useBucketPanorama() {
  const { user } = useAuth()
  const today = useToday()
  const { start, end } = weekRange(today)

  const [rows, setRows] = useState<PanoramaBucket[]>([])
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    setLoading(true)

    ;(async () => {
      const [bucketsRes, chiefRes, subRes] = await Promise.all([
        supabase.from('buckets').select('*').eq('user_id', user.id).is('archived_at', null).order('sort_order'),
        supabase.from('chief_goals').select('*').eq('user_id', user.id).eq('status', 'active')
          .order('is_primary', { ascending: false }).order('created_at'),
        supabase.from('sub_goals').select('*').eq('user_id', user.id).eq('status', 'active'),
      ])
      if (cancelled) return

      const buckets = (bucketsRes.data ?? []) as Bucket[]
      const chiefs = (chiefRes.data ?? []) as ChiefGoal[]
      const subs = (subRes.data ?? []) as SubGoal[]

      // This week's done blocks, mapped to their sub-goal's bucket
      const subIds = subs.map(s => s.id)
      const blocksRes = subIds.length
        ? await supabase.from('blocks').select('sub_goal_id, status')
            .eq('user_id', user.id).gte('date', start).lte('date', end)
            .eq('status', 'done').in('sub_goal_id', subIds)
        : { data: [] as { sub_goal_id: string | null; status: string }[] }
      if (cancelled) return

      const subToBucket: Record<string, string> = {}
      for (const s of subs) subToBucket[s.id] = s.bucket_id
      const doneByBucket: Record<string, number> = {}
      for (const b of (blocksRes.data ?? []) as { sub_goal_id: string | null }[]) {
        if (!b.sub_goal_id) continue
        const bid = subToBucket[b.sub_goal_id]
        if (bid) doneByBucket[bid] = (doneByBucket[bid] ?? 0) + 1
      }

      const panorama: PanoramaBucket[] = buckets.map(bucket => {
        // The query is ordered chief-first, so `goals` lists the chief first;
        // the chief itself is still found by is_primary, not by position.
        const bucketGoals = chiefs.filter(c => c.bucket_id === bucket.id)
        const chiefGoal = bucketGoals.find(c => c.is_primary) ?? null
        const subGoals = subs.filter(s => s.bucket_id === bucket.id)
        const target = subGoals
          .filter(s => s.type === 'schedule_it' && s.cadence_per_week)
          .reduce((sum, s) => sum + (s.cadence_per_week ?? 0), 0)
        const done = doneByBucket[bucket.id] ?? 0

        let chiefPct = 0
        let paceLabel: string
        if (target > 0) {
          chiefPct = Math.min(100, Math.round((done / target) * 100))
          paceLabel = `${done} / ${target} this week`
        } else {
          // Chief's deadline leads; otherwise the soonest deadline in the bucket.
          const deadline = chiefGoal?.deadline
            ?? bucketGoals.map(g => g.deadline).filter((d): d is string => !!d).sort()[0]
          paceLabel = deadline ? daysLeftLabel(deadline, today) : 'No cadence yet'
        }

        return { bucket, chiefGoal, goals: bucketGoals, subGoals, chiefPct, paceLabel, weekDone: done, weekTarget: target }
      })

      setRows(panorama)
      setLoading(false)
    })()

    return () => { cancelled = true }
  }, [user, today, start, end, tick])

  return { rows, loading, refetch }
}

function daysLeftLabel(deadline: string, today: string): string {
  const d = new Date(deadline + 'T12:00:00').getTime()
  const t = new Date(today + 'T12:00:00').getTime()
  const days = Math.round((d - t) / 86_400_000)
  if (days < 0) return 'Past deadline'
  if (days === 0) return 'Due today'
  if (days < 14) return `${days} days left`
  if (days < 60) return `${Math.round(days / 7)} weeks left`
  return `${Math.round(days / 30)} months left`
}
