/*
 * Personal agent API keys (lm_live_...) for Settings, Connected assistants.
 * Used by SettingsPage. Lists api_keys (never key_hash) and mints or revokes keys
 * only through the create_api_key / revoke_api_key RPCs.
 */
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { ApiKey, ApiScope } from '@/types'

/* Explicit columns, never '*': key_hash has no SELECT grant, so '*' would be
   refused outright — and listing them keeps the hash out by construction. */
const COLUMNS = 'id, name, prefix, scopes, last_used_at, created_at, revoked_at'

/** How many revoked keys to keep showing (dimmed) under the active ones. */
const REVOKED_SHOWN = 5

/**
 * Connected-assistant keys (agent API). Keys are minted and revoked only via
 * RPC; the plaintext comes back from create() once and is never stored here.
 */
export function useApiKeys() {
  const { user } = useAuth()
  const [keys, setKeys] = useState<ApiKey[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    setLoading(true)
    supabase
      .from('api_keys')
      .select(COLUMNS)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .then(({ data, error: err }) => {
        if (cancelled) return
        if (err) { setError(err.message); setLoading(false); return }
        const all = (data ?? []) as ApiKey[]
        const active = all.filter(k => !k.revoked_at)
        const revoked = all.filter(k => k.revoked_at).slice(0, REVOKED_SHOWN)
        setKeys([...active, ...revoked])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [user, tick])

  /** Mint a key. Returns the plaintext — the only time it exists client-side. */
  async function create(name: string, allowWrite: boolean): Promise<string | null> {
    setBusy(true)
    setError(null)
    try {
      const scopes: ApiScope[] = allowWrite ? ['read', 'write'] : ['read']
      const { data, error: err } = await supabase.rpc('create_api_key', { p_name: name.trim(), p_scopes: scopes })
      if (err || !data) { setError(err?.message ?? 'Could not create the key'); return null }
      refetch()
      return data
    } finally {
      setBusy(false)
    }
  }

  async function revoke(id: string) {
    setBusy(true)
    setError(null)
    try {
      const { error: err } = await supabase.rpc('revoke_api_key', { p_id: id })
      if (err) setError(err.message)
      refetch()
    } finally {
      setBusy(false)
    }
  }

  return { keys, loading, busy, error, create, revoke }
}
