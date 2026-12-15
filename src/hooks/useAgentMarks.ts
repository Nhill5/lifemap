import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { agentMarks, type MarkAction, type Moved } from '@/lib/provenance'

/** Blocks assistants created on `date`, and where they moved blocks from. */
export function useAgentMarks(date: string, refreshKey = 0) {
  const { user } = useAuth()
  const [marks, setMarks] = useState<{ created: Map<string, string>; moved: Moved[] }>({ created: new Map(), moved: [] })

  useEffect(() => {
    if (!user) return
    let cancelled = false
    supabase
      .from('agent_actions')
      .select('summary, undone_at, changes, api_keys(name)')
      .eq('user_id', user.id)
      .eq('target_table', 'blocks')
      .order('created_at', { ascending: false })
      .limit(300)
      .then(({ data }) => {
        if (cancelled) return
        setMarks(agentMarks((data ?? []) as unknown as MarkAction[], date))
      })
    return () => { cancelled = true }
  }, [user, date, refreshKey])

  return marks
}
