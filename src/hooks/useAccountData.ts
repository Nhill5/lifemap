/**
 * Your data is yours (§22b): export everything, or delete everything.
 *
 * exportAll()  reads every table the user owns (RLS limits each query to
 *              their own rows) and downloads it as one JSON file.
 * deleteAccount() calls the delete_my_account() RPC, which deletes the
 *              auth user; every user-owned row cascades away with it.
 *              Then it signs out locally.
 */
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { Database } from '@/lib/database.types'

type TableName = keyof Database['public']['Tables']

/**
 * Tables included in the export, each filtered by user_id.
 * Left out on purpose:
 *  - fitbit_tokens: OAuth secrets, server-side only (and unreadable by the client)
 *  - api_keys: only hashes are stored; the export lists key names via agent_actions
 *  - workout_exercises / workout_sets / workout_template_exercises: no user_id
 *    column, so they're pulled in nested under their parent rows below
 */
const OWNED_TABLES: TableName[] = [
  'buckets', 'chief_goals', 'chief_goal_progress', 'sub_goals', 'tasks', 'blocks',
  'day_plans', 'track_logs', 'journal_entries', 'bucket_notes',
  'events', 'unlocks', 'notifications_log',
  'nutrition_plans', 'meals', 'water_logs',
  'exercises', 'fitbit_connections', 'fitbit_data', 'agent_actions',
]

export function useAccountData() {
  const { user, signOut } = useAuth()
  const [exporting, setExporting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function exportAll() {
    if (!user) return
    setExporting(true); setError(null)
    try {
      const out: Record<string, unknown> = {
        exported_at: new Date().toISOString(),
        account: { id: user.id, email: user.email },
      }

      const [profile, ...rows] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', user.id).maybeSingle(),
        // Every table in OWNED_TABLES has a user_id column; TypeScript can't
        // prove that across a union of table names, so we narrow to one.
        ...OWNED_TABLES.map(t => supabase.from(t as 'buckets').select('*').eq('user_id', user.id)),
      ])
      out.profile = profile.data
      OWNED_TABLES.forEach((t, i) => { out[t] = rows[i].data ?? [] })

      // Workouts and templates carry their exercises/sets nested underneath.
      const [workouts, templates] = await Promise.all([
        supabase.from('workouts').select('*, workout_exercises(*, workout_sets(*))').eq('user_id', user.id),
        supabase.from('workout_templates').select('*, workout_template_exercises(*)').eq('user_id', user.id),
      ])
      out.workouts = workouts.data ?? []
      out.workout_templates = templates.data ?? []

      const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `lifehub-export-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      setError('The export didn’t finish. Try again in a moment.')
    } finally {
      setExporting(false)
    }
  }

  /** Irreversible. The caller is responsible for a typed confirmation first. */
  async function deleteAccount(): Promise<boolean> {
    setDeleting(true); setError(null)
    const { error: rpcError } = await supabase.rpc('delete_my_account')
    if (rpcError) {
      setDeleting(false)
      setError('Your account wasn’t deleted. Nothing changed. Try again in a moment.')
      return false
    }
    await signOut()
    return true
  }

  return { exportAll, deleteAccount, exporting, deleting, error }
}
