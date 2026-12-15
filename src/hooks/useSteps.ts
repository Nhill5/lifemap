import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { nextSortOrder } from '@/lib/steps'
import type { SubGoal } from '@/types'

export interface NewStep {
  title: string
  goalId: string | null
  targetDate: string | null
}

/** A bucket's steps: sub-goals that stay off the calendar. */
export function useSteps(bucketId: string | undefined) {
  const { user } = useAuth()
  const [steps, setSteps] = useState<SubGoal[]>([])
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user || !bucketId) { setLoading(false); return }
    let cancelled = false
    supabase
      .from('sub_goals')
      .select('*')
      .eq('user_id', user.id)
      .eq('bucket_id', bucketId)
      .eq('type', 'step')
      .in('status', ['active', 'achieved'])
      .then(({ data }) => {
        if (cancelled) return
        setSteps((data ?? []) as SubGoal[])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [user, bucketId, tick])

  async function addStep(p: NewStep) {
    if (!user || !bucketId || !p.title.trim()) return
    await supabase.from('sub_goals').insert({
      user_id: user.id,
      bucket_id: bucketId,
      chief_goal_id: p.goalId,
      title: p.title.trim(),
      type: 'step',
      target_date: p.targetDate || null,
      sort_order: nextSortOrder(steps),
      data_source: 'manual',
      status: 'active',
    })
    refetch()
  }

  async function setDone(step: SubGoal, done: boolean) {
    // Optimistic, so the tick feels instant
    setSteps(prev => prev.map(s => s.id === step.id
      ? { ...s, status: done ? 'achieved' : 'active', done_at: done ? new Date().toISOString() : null }
      : s))
    await supabase.from('sub_goals')
      .update({ status: done ? 'achieved' : 'active', done_at: done ? new Date().toISOString() : null })
      .eq('id', step.id)
    refetch()
  }

  async function updateStep(step: SubGoal, p: Partial<NewStep>) {
    const patch: { title?: string; chief_goal_id?: string | null; target_date?: string | null } = {}
    if (p.title !== undefined) patch.title = p.title.trim()
    if (p.goalId !== undefined) patch.chief_goal_id = p.goalId
    if (p.targetDate !== undefined) patch.target_date = p.targetDate || null
    await supabase.from('sub_goals').update(patch).eq('id', step.id)
    refetch()
  }

  async function dropStep(step: SubGoal) {
    setSteps(prev => prev.filter(s => s.id !== step.id))
    await supabase.from('sub_goals').update({ status: 'abandoned' }).eq('id', step.id)
    refetch()
  }

  return { steps, loading, addStep, setDone, updateStep, dropStep, refetch }
}
