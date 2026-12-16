/*
 * How full each bucket's vessel is: useBucketPanorama plus chief-goal progress,
 * folded through lib/pace and lib/fill. Used by BucketsPage, BucketDetailPage and
 * the BucketsPanel on Today. Reads chief_goal_progress for every chief goal.
 */
import { useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToday } from '@/hooks/useToday'
import { useBucketPanorama, type PanoramaBucket } from '@/hooks/useBucketPanorama'
import { computePace } from '@/lib/pace'
import { bucketFill, type BucketFill } from '@/lib/fill'
import type { ChiefGoalProgress } from '@/types'

export interface BucketFillRow extends PanoramaBucket {
  fill: BucketFill
}

/** Every active bucket with how full it is and where the plan has it by today. */
export function useBucketFills() {
  const { user } = useAuth()
  const today = useToday()
  const { rows, loading: panoLoading, refetch } = useBucketPanorama()
  const [progress, setProgress] = useState<ChiefGoalProgress[]>([])
  const [progLoading, setProgLoading] = useState(true)

  const chiefIds = useMemo(
    () => rows.map(r => r.chiefGoal?.id).filter((id): id is string => !!id),
    [rows],
  )
  const idsKey = chiefIds.join(',')

  useEffect(() => {
    if (!user || panoLoading) return
    if (chiefIds.length === 0) { setProgress([]); setProgLoading(false); return }
    let cancelled = false
    setProgLoading(true)
    supabase
      .from('chief_goal_progress')
      .select('*')
      .eq('user_id', user.id)
      .in('chief_goal_id', chiefIds)
      .order('date', { ascending: true })
      .then(({ data }) => {
        if (cancelled) return
        setProgress((data ?? []) as ChiefGoalProgress[])
        setProgLoading(false)
      })
    return () => { cancelled = true }
    // idsKey stands in for chiefIds
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, panoLoading, idsKey])

  const fills: BucketFillRow[] = useMemo(() => rows.map(r => {
    const entries = r.chiefGoal ? progress.filter(p => p.chief_goal_id === r.chiefGoal!.id) : []
    const goalPace = r.chiefGoal ? computePace(r.chiefGoal, entries, today) : null
    return { ...r, fill: bucketFill({ goalPace, weekDone: r.weekDone, weekTarget: r.weekTarget, today }) }
  }), [rows, progress, today])

  return { fills, loading: panoLoading || progLoading, refetch }
}
