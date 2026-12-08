import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToday } from '@/hooks/useToday'
import { weekRange } from '@/lib/week'
import { materializeRecurrence, clearFutureOccurrences } from '@/lib/recurrence'
import type { Bucket, ChiefGoal, SubGoal, SubGoalType, TrackRating } from '@/types'

export interface ChiefGoalParams {
  title: string
  targetValue: number | null
  targetUnit: string | null
  baselineValue: number | null
  deadline: string | null
}

/** Soft cap: warn past this many active goals in one bucket, but never block. */
export const GOAL_SOFT_CAP = 3

export interface SubGoalParams {
  title: string
  type: SubGoalType
  /** which goal in the bucket this input serves; null = bucket-level only */
  chiefGoalId: string | null
  cadencePerWeek: number | null
  dailyTarget: number | null
  targetUnit: string | null
  recurrenceDays: number[] | null   // schedule_it: 0=Sun..6=Sat; null = flexible cadence
  recurrenceTime: string | null     // schedule_it: HH:MM; null = untimed
  recurrenceDurationMin: number | null
}

export interface TrackToday {
  value: number | null
  rating: TrackRating | null
}

export interface BucketDetail {
  bucket: Bucket | null
  /** the chief goal (is_primary) — the hero outcome. null if the bucket has none */
  chiefGoal: ChiefGoal | null
  /** every active goal, chief first then oldest-first */
  goals: ChiefGoal[]
  /** active goals other than the chief */
  supportingGoals: ChiefGoal[]
  subGoals: SubGoal[]
  loading: boolean
  /** today's track_log per track-it sub-goal id */
  trackToday: Record<string, TrackToday>
  /** this week's blocks scheduled (planned+done) per schedule-it sub-goal id */
  weekScheduled: Record<string, number>
  /** this week's blocks completed (done) per schedule-it sub-goal id */
  weekDone: Record<string, number>
  /** create/update the chief goal (hero editor) */
  createOrUpdateChiefGoal(params: ChiefGoalParams): Promise<void>
  /** add another goal to the bucket; becomes chief only if none exists yet */
  addGoal(params: ChiefGoalParams): Promise<void>
  updateGoal(id: string, params: ChiefGoalParams): Promise<void>
  /** soft-delete; promotes the next oldest goal to chief if this was chief */
  deleteGoal(id: string): Promise<void>
  /** atomic chief swap via RPC */
  setPrimaryGoal(id: string): Promise<void>
  addSubGoal(params: SubGoalParams): Promise<void>
  editSubGoal(id: string, params: SubGoalParams): Promise<void>
  deleteSubGoal(id: string): Promise<void>
  refetch(): void
}

export function useBucketDetail(bucketId: string | undefined): BucketDetail {
  const { user } = useAuth()
  const today = useToday()
  const { start, end } = weekRange(today)

  const [bucket, setBucket] = useState<Bucket | null>(null)
  const [goals, setGoals] = useState<ChiefGoal[]>([])
  const [subGoals, setSubGoals] = useState<SubGoal[]>([])
  const [trackToday, setTrackToday] = useState<Record<string, TrackToday>>({})
  const [weekScheduled, setWeekScheduled] = useState<Record<string, number>>({})
  const [weekDone, setWeekDone] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user || !bucketId) { setLoading(false); return }
    let cancelled = false
    setLoading(true)

    ;(async () => {
      const [bucketRes, chiefRes, subRes] = await Promise.all([
        supabase.from('buckets').select('*').eq('id', bucketId).maybeSingle(),
        supabase.from('chief_goals').select('*').eq('bucket_id', bucketId).eq('status', 'active')
          .order('is_primary', { ascending: false }).order('created_at'),
        supabase.from('sub_goals').select('*').eq('bucket_id', bucketId).eq('status', 'active').order('created_at'),
      ])
      if (cancelled) return

      const subs = (subRes.data ?? []) as SubGoal[]
      const subIds = subs.map(s => s.id)

      // Today's track logs + this week's blocks for these sub-goals (only if any exist)
      const [trackRes, blocksRes] = await Promise.all([
        subIds.length
          ? supabase.from('track_logs').select('sub_goal_id, value, rating')
              .eq('user_id', user.id).eq('date', today).in('sub_goal_id', subIds)
          : Promise.resolve({ data: [] as { sub_goal_id: string; value: number | null; rating: TrackRating | null }[] }),
        subIds.length
          ? supabase.from('blocks').select('sub_goal_id, status')
              .eq('user_id', user.id).gte('date', start).lte('date', end)
              .in('status', ['planned', 'done', 'missed']).in('sub_goal_id', subIds)
          : Promise.resolve({ data: [] as { sub_goal_id: string | null; status: string }[] }),
      ])
      if (cancelled) return

      const track: Record<string, TrackToday> = {}
      for (const t of (trackRes.data ?? []) as { sub_goal_id: string; value: number | null; rating: TrackRating | null }[]) {
        track[t.sub_goal_id] = { value: t.value, rating: t.rating }
      }

      const scheduled: Record<string, number> = {}
      const done: Record<string, number> = {}
      for (const b of (blocksRes.data ?? []) as { sub_goal_id: string | null; status: string }[]) {
        if (!b.sub_goal_id) continue
        if (b.status === 'planned' || b.status === 'done') {
          scheduled[b.sub_goal_id] = (scheduled[b.sub_goal_id] ?? 0) + 1
        }
        if (b.status === 'done') {
          done[b.sub_goal_id] = (done[b.sub_goal_id] ?? 0) + 1
        }
      }

      setBucket((bucketRes.data ?? null) as Bucket | null)
      setGoals((chiefRes.data ?? []) as ChiefGoal[])
      setSubGoals(subs)
      setTrackToday(track)
      setWeekScheduled(scheduled)
      setWeekDone(done)
      setLoading(false)
    })()

    return () => { cancelled = true }
  }, [user, bucketId, today, start, end, tick])

  const chiefGoal = goals.find(g => g.is_primary) ?? null
  const supportingGoals = goals.filter(g => !g.is_primary)

  function goalFields(p: ChiefGoalParams) {
    return {
      title: p.title,
      target_value: p.targetValue,
      target_unit: p.targetUnit,
      baseline_value: p.baselineValue,
      deadline: p.deadline,
    }
  }

  /** The hero editor: edits the chief goal, or creates it if the bucket has none. */
  async function createOrUpdateChiefGoal(p: ChiefGoalParams) {
    if (!user || !bucketId) return
    if (chiefGoal) {
      await supabase.from('chief_goals').update(goalFields(p)).eq('id', chiefGoal.id)
    } else {
      await supabase.from('chief_goals').insert({
        user_id: user.id, bucket_id: bucketId, status: 'active',
        is_primary: true, ...goalFields(p),
      })
    }
    refetch()
  }

  /**
   * Add a further goal. It only claims chief when the bucket has none, so the
   * partial unique index (one active primary per bucket) can never be violated.
   */
  async function addGoal(p: ChiefGoalParams) {
    if (!user || !bucketId) return
    await supabase.from('chief_goals').insert({
      user_id: user.id, bucket_id: bucketId, status: 'active',
      is_primary: !chiefGoal, ...goalFields(p),
    })
    refetch()
  }

  async function updateGoal(id: string, p: ChiefGoalParams) {
    if (!user) return
    await supabase.from('chief_goals').update(goalFields(p)).eq('id', id)
    refetch()
  }

  /**
   * Soft-delete a goal (status 'abandoned', matching how sub-goals retire).
   * Its inputs survive under the bucket with the link cleared, and if the chief
   * was removed the oldest remaining goal is promoted so the hero is never empty.
   */
  async function deleteGoal(id: string) {
    if (!user) return
    const wasPrimary = goals.find(g => g.id === id)?.is_primary ?? false

    await supabase.from('chief_goals')
      .update({ status: 'abandoned', is_primary: false }).eq('id', id)
    await supabase.from('sub_goals')
      .update({ chief_goal_id: null }).eq('chief_goal_id', id)

    if (wasPrimary) {
      const next = goals.filter(g => g.id !== id)[0]
      if (next) await supabase.rpc('set_primary_chief_goal', { p_goal_id: next.id })
    }
    refetch()
  }

  /** Promote a supporting goal to chief. Demote+promote is atomic in the RPC. */
  async function setPrimaryGoal(id: string) {
    if (!user) return
    await supabase.rpc('set_primary_chief_goal', { p_goal_id: id })
    refetch()
  }

  async function addSubGoal(p: SubGoalParams) {
    if (!user || !bucketId) return
    const schedule = p.type === 'schedule_it'
    const { data: inserted } = await supabase.from('sub_goals').insert({
      user_id: user.id,
      bucket_id: bucketId,
      chief_goal_id: p.chiefGoalId,
      title: p.title,
      type: p.type,
      cadence_per_week: schedule ? p.cadencePerWeek : null,
      daily_target: p.type === 'track_it' ? p.dailyTarget : null,
      target_unit: p.type === 'track_it' ? p.targetUnit : null,
      recurrence_days: schedule ? p.recurrenceDays : null,
      recurrence_time: schedule ? p.recurrenceTime : null,
      recurrence_duration_min: schedule ? p.recurrenceDurationMin : null,
      data_source: 'manual',
      status: 'active',
    }).select('id').single()

    // Fill the calendar across the horizon so it shows on every chosen day.
    if (inserted && schedule && p.recurrenceDays && p.recurrenceDays.length > 0) {
      await materializeRecurrence({
        userId: user.id, subGoalId: inserted.id, title: p.title,
        days: p.recurrenceDays, time: p.recurrenceTime, durationMin: p.recurrenceDurationMin, fromDate: today,
      })
    }
    refetch()
  }

  async function editSubGoal(id: string, p: SubGoalParams) {
    if (!user) return
    const schedule = p.type === 'schedule_it'
    await supabase.from('sub_goals').update({
      title: p.title,
      type: p.type,
      chief_goal_id: p.chiefGoalId,
      cadence_per_week: schedule ? p.cadencePerWeek : null,
      daily_target: p.type === 'track_it' ? p.dailyTarget : null,
      target_unit: p.type === 'track_it' ? p.targetUnit : null,
      recurrence_days: schedule ? p.recurrenceDays : null,
      recurrence_time: schedule ? p.recurrenceTime : null,
      recurrence_duration_min: schedule ? p.recurrenceDurationMin : null,
    }).eq('id', id)

    // Re-sync future occurrences to the edited pattern (done/missed kept).
    await clearFutureOccurrences(id, today)
    if (schedule && p.recurrenceDays && p.recurrenceDays.length > 0) {
      await materializeRecurrence({
        userId: user.id, subGoalId: id, title: p.title,
        days: p.recurrenceDays, time: p.recurrenceTime, durationMin: p.recurrenceDurationMin, fromDate: today,
      })
    }
    refetch()
  }

  async function deleteSubGoal(id: string) {
    // Soft-delete: keep the row for history, drop it from active views,
    // and clear its future (un-done) occurrences from the calendar.
    await supabase.from('sub_goals').update({ status: 'abandoned' }).eq('id', id)
    await clearFutureOccurrences(id, today)
    refetch()
  }

  return {
    bucket, chiefGoal, goals, supportingGoals, subGoals, loading,
    trackToday, weekScheduled, weekDone,
    createOrUpdateChiefGoal, addGoal, updateGoal, deleteGoal, setPrimaryGoal,
    addSubGoal, editSubGoal, deleteSubGoal, refetch,
  }
}
