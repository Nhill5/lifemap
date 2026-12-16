/**
 * UnlocksProvider: one place that knows which zoom levels the user has earned (§8).
 *
 * On load (and whenever `refresh()` is called, e.g. after committing a day) it:
 *   1. counts the user's committed days (day_plans with committed_at set),
 *   2. works out which features those days have earned (src/lib/unlocks.ts),
 *   3. stores any newly earned ones in the `unlocks` table (permanent), and
 *   4. fires a LEVEL-UP bloom if the threshold was crossed today.
 *
 * Pages read it with `useUnlocks()`: `has('week_zoom')`, `daysToGo(...)`.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useCelebration } from '@/contexts/CelebrationContext'
import { useToday } from '@/hooks/useToday'
import { earnedFeatures, crossedToday, daysToGo as toGo, ruleFor } from '@/lib/unlocks'
import { celebrationFor } from '@/lib/celebrate'
import type { FeatureUnlock } from '@/types'

interface UnlocksValue {
  /** false until the first load finishes; callers should treat features as open meanwhile */
  loaded: boolean
  has(feature: FeatureUnlock): boolean
  daysToGo(feature: FeatureUnlock): number
  refresh(): void
}

const UnlocksContext = createContext<UnlocksValue | null>(null)

export function useUnlocks(): UnlocksValue {
  const ctx = useContext(UnlocksContext)
  if (!ctx) throw new Error('useUnlocks must be inside UnlocksProvider')
  return ctx
}

export function UnlocksProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const today = useToday()
  const { celebrate } = useCelebration()

  const [owned, setOwned] = useState<Set<FeatureUnlock>>(new Set())
  const [committedDays, setCommittedDays] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user) { setLoaded(false); setOwned(new Set()); return }
    let cancelled = false

    ;(async () => {
      const [unlockRes, plansRes] = await Promise.all([
        supabase.from('unlocks').select('feature').eq('user_id', user.id),
        supabase.from('day_plans').select('date').eq('user_id', user.id).not('committed_at', 'is', null),
      ])
      if (cancelled) return

      const have = new Set(((unlockRes.data ?? []) as { feature: FeatureUnlock }[]).map(r => r.feature))
      const dates = ((plansRes.data ?? []) as { date: string }[]).map(r => r.date)
      const fresh = earnedFeatures(dates.length).filter(f => !have.has(f))

      if (fresh.length > 0) {
        // upsert + ignoreDuplicates: safe if two tabs race to grant the same unlock
        await supabase.from('unlocks').upsert(
          fresh.map(feature => ({ user_id: user.id, feature })),
          { onConflict: 'user_id,feature', ignoreDuplicates: true },
        )
        if (cancelled) return
        for (const f of fresh) {
          have.add(f)
          const rule = ruleFor(f)
          if (rule && crossedToday(f, dates, today)) {
            celebrate(celebrationFor('unlock', rule.title, rule.sub, 'var(--work)'))
          }
        }
      }

      setOwned(have)
      setCommittedDays(dates.length)
      setLoaded(true)
    })()

    return () => { cancelled = true }
  }, [user, today, tick, celebrate])

  const value: UnlocksValue = {
    loaded,
    has: (f) => owned.has(f),
    daysToGo: (f) => toGo(f, committedDays),
    refresh,
  }
  return <UnlocksContext.Provider value={value}>{children}</UnlocksContext.Provider>
}
