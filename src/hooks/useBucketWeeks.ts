/*
 * Done-block counts per bucket for the last N weeks.
 * Used by BucketsPage (the Goals tab) for the week-by-week bars. Reads done
 * blocks, resolving each block's bucket through its task or sub-goal; the
 * bucketing by week is the pure countByWeek in lib/weeks.ts.
 */
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToday, isoOffset } from '@/hooks/useToday'
import { mondayOf } from '@/lib/week'
import { countByWeek } from '@/lib/weeks'

type Row = { date: string; tasks: { bucket_id: string | null } | null; sub_goals: { bucket_id: string | null } | null }

/**
 * Done blocks per bucket for each of the last `weeks` weeks (oldest first,
 * the current week last). Feeds the week-by-week bars on Goals.
 */
export function useBucketWeeks(weeks = 12) {
  const { user } = useAuth()
  const today = useToday()
  const thisMonday = mondayOf(today)
  const firstMonday = isoOffset(thisMonday, -(weeks - 1) * 7)
  const [byBucket, setByBucket] = useState<Record<string, number[]>>({})
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    supabase
      .from('blocks')
      .select('date, tasks(bucket_id), sub_goals(bucket_id)')
      .eq('user_id', user.id)
      .eq('status', 'done')
      .gte('date', firstMonday).lte('date', today)
      .then(({ data }) => {
        if (cancelled) return
        const rows = ((data ?? []) as unknown as Row[]).map(r => ({
          date: r.date,
          bucketId: r.tasks?.bucket_id ?? r.sub_goals?.bucket_id ?? null,
        }))
        const out = countByWeek(rows, firstMonday, weeks)
        setByBucket(out)
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [user, firstMonday, today, weeks])

  return { byBucket, firstMonday, loading }
}
