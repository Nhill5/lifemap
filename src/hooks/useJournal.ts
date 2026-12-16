/*
 * The light journal behind the evening and weekly mirrors.
 * Used by EveningMirrorPage and WeeklyMirrorPage. Reads and writes journal_entries,
 * one per date and scope ('day' or 'week').
 */
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { Json } from '@/lib/database.types'
import type { JournalEntry, JournalScope } from '@/types'

/**
 * Light journal (§17): one short entry per day (evening mirror) or per week
 * (weekly mirror). Never a blank box: every entry is saved with the prompt it
 * answered, and optionally a `linked_context` tying it to that moment's data
 * (e.g. which bucket was the week's gap) so the mirror can bring it back later.
 */

export function useJournal(date: string, scope: JournalScope) {
  const { user } = useAuth()
  const [entry, setEntry] = useState<JournalEntry | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    setLoading(true)
    supabase
      .from('journal_entries')
      .select('*')
      .eq('user_id', user.id).eq('date', date).eq('scope', scope)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return
        setEntry((data ?? null) as JournalEntry | null)
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [user, date, scope, tick])

  async function save(prompt: string, body: string, linkedContext?: Json) {
    if (!user) return
    setSaving(true)
    try {
      const context = linkedContext === undefined ? {} : { linked_context: linkedContext }
      if (entry?.id) {
        await supabase.from('journal_entries').update({ prompt, body, ...context }).eq('id', entry.id)
      } else {
        await supabase.from('journal_entries').insert({ user_id: user.id, date, scope, prompt, body, ...context })
      }
      refetch()
    } finally { setSaving(false) }
  }

  return { entry, loading, saving, save }
}

/**
 * "What you wrote last time this slipped" (§17): the most recent weekly entry,
 * from before `beforeDate`, that was written when `bucketId` was the gap.
 * Returns null when there isn't one (or no bucket is given).
 */
export function usePastReflection(bucketId: string | null, beforeDate: string) {
  const { user } = useAuth()
  const [past, setPast] = useState<JournalEntry | null>(null)

  useEffect(() => {
    if (!user || !bucketId || !beforeDate) { setPast(null); return }
    let cancelled = false
    supabase
      .from('journal_entries')
      .select('*')
      .eq('user_id', user.id).eq('scope', 'week').lt('date', beforeDate)
      .eq('linked_context->>gap_bucket_id', bucketId)
      .neq('body', '')
      .order('date', { ascending: false }).limit(1)
      .maybeSingle()
      .then(({ data }) => { if (!cancelled) setPast((data ?? null) as JournalEntry | null) })
    return () => { cancelled = true }
  }, [user, bucketId, beforeDate])

  return past
}
