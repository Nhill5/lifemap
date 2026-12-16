/*
 * A bucket's steps: one-off sub-goals (type 'step') that stay off the calendar.
 * Used by StepsSection on the bucket screens. Reads and writes sub_goals. notReady
 * flags a database that doesn't have the step type yet (see lib/steps.ts).
 */
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { nextSortOrder, stepsNotReady } from '@/lib/steps'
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
  const [notReady, setNotReady] = useState(false)
  const [note, setNote] = useState<string | null>(null)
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
      .then(({ data, error }) => {
        if (cancelled) return
        setNotReady(stepsNotReady(error))
        setSteps((data ?? []) as SubGoal[])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [user, bucketId, tick])

  /** After a write: on failure, say so warmly and reload so the list shows the truth. */
  function settle(error: { code?: string; message?: string } | null, what: string): boolean {
    if (!error) { setNote(null); return true }
    if (stepsNotReady(error)) setNotReady(true)
    setNote(`Couldn’t ${what}. Try again in a moment.`)
    refetch()
    return false
  }

  async function addStep(p: NewStep): Promise<boolean> {
    if (!user || !bucketId || !p.title.trim()) return false
    const { error } = await supabase.from('sub_goals').insert({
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
    return settle(error, 'save that step')
  }

  async function setDone(step: SubGoal, done: boolean) {
    // Optimistic, so the tick feels instant
    setSteps(prev => prev.map(s => s.id === step.id
      ? { ...s, status: done ? 'achieved' : 'active', done_at: done ? new Date().toISOString() : null }
      : s))
    const { error } = await supabase.from('sub_goals')
      .update({ status: done ? 'achieved' : 'active', done_at: done ? new Date().toISOString() : null })
      .eq('id', step.id)
    refetch()
    settle(error, done ? 'tick that off' : 'reopen that step')
  }

  async function updateStep(step: SubGoal, p: Partial<NewStep>) {
    const patch: { title?: string; chief_goal_id?: string | null; target_date?: string | null } = {}
    if (p.title !== undefined) patch.title = p.title.trim()
    if (p.goalId !== undefined) patch.chief_goal_id = p.goalId
    if (p.targetDate !== undefined) patch.target_date = p.targetDate || null
    const { error } = await supabase.from('sub_goals').update(patch).eq('id', step.id)
    refetch()
    settle(error, 'change that step')
  }

  async function dropStep(step: SubGoal) {
    setSteps(prev => prev.filter(s => s.id !== step.id))
    const { error } = await supabase.from('sub_goals').update({ status: 'abandoned' }).eq('id', step.id)
    refetch()
    settle(error, 'remove that step')
  }

  return { steps, loading, notReady, note, addStep, setDone, updateStep, dropStep, refetch }
}
