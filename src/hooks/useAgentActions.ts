/*
 * Activity feed of what connected assistants (agent API keys) changed.
 * Used by ActivityPage (/activity) and the ChangesCard on Today. Reads
 * agent_actions (joined to api_keys for the key name) and undoes through the
 * undo_agent_action RPC, which only covers block and task writes.
 */
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { AgentAction } from '@/types'

const SHOWN = 50

/**
 * What connected assistants have changed, newest first, with Undo for
 * block/task changes. Undo is one RPC (undo_agent_action): it restores the
 * recorded "before" — or refuses if you've edited the row since.
 */
export function useAgentActions() {
  const { user } = useAuth()
  const [actions, setActions] = useState<AgentAction[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)   // id being undone
  const [message, setMessage] = useState<{ id: string; text: string; ok: boolean } | null>(null)
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    setLoading(true)
    supabase
      .from('agent_actions')
      .select('id, summary, method, path, target_table, undoable, undone_at, created_at, api_keys(name)')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(SHOWN)
      .then(({ data }) => {
        if (cancelled) return
        setActions((data ?? []) as unknown as AgentAction[])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [user, tick])

  async function undo(id: string) {
    setBusy(id)
    setMessage(null)
    try {
      const { data, error } = await supabase.rpc('undo_agent_action', { p_id: id })
      setMessage(error ? { id, text: error.message, ok: false } : { id, text: data ?? 'Undone', ok: true })
      refetch()
    } finally {
      setBusy(null)
    }
  }

  return { actions, loading, busy, message, undo, refetch }
}
