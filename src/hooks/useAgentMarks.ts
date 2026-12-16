/*
 * Provenance marks for the Day view: which blocks an assistant created today,
 * and ghosts where it moved blocks from. Used by DayPage. Reads agent_actions for
 * blocks, then checks the moved blocks' current rows so stale ghosts are hidden.
 * The matching logic is pure and lives in lib/provenance.ts.
 */
import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { agentMarks, type BlockNow, type MarkAction, type Moved } from '@/lib/provenance'

/**
 * Blocks assistants created on `date`, and where they moved blocks from.
 * `refreshKey` should change whenever the day's blocks change (moves included).
 */
export function useAgentMarks(date: string, refreshKey: string | number = 0) {
  const { user } = useAuth()
  const [marks, setMarks] = useState<{ created: Map<string, string>; moved: Moved[] }>({ created: new Map(), moved: [] })

  useEffect(() => {
    if (!user) return
    let cancelled = false
    ;(async () => {
      const { data } = await supabase
        .from('agent_actions')
        .select('summary, undone_at, changes, api_keys(name)')
        .eq('user_id', user.id)
        .eq('target_table', 'blocks')
        .order('created_at', { ascending: false })
        .limit(300)
      if (cancelled) return
      const actions = (data ?? []) as unknown as MarkAction[]
      const first = agentMarks(actions, date)
      const ids = first.moved.map(m => m.id)
      if (ids.length === 0) { setMarks(first); return }
      // Where those blocks are now: no ghost for deleted, dropped or returned blocks.
      const { data: rows } = await supabase
        .from('blocks')
        .select('id, date, start_time, status')
        .eq('user_id', user.id)
        .in('id', ids)
      if (cancelled) return
      const current = new Map<string, BlockNow>(
        ((rows ?? []) as (BlockNow & { id: string })[]).map(r => [r.id, r]),
      )
      setMarks(agentMarks(actions, date, current))
    })()
    return () => { cancelled = true }
  }, [user, date, refreshKey])

  return marks
}
