/*
 * Bucket lifecycle after onboarding: list, create, archive.
 * Used by BucketsPage and BucketDetailPage. Reads buckets and profiles.max_buckets
 * (5 by default, 6 opens the teal slot); writes buckets and clears future
 * recurring blocks of the archived bucket's sub_goals.
 */
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToday } from '@/hooks/useToday'
import { clearFutureOccurrences } from '@/lib/recurrence'
import { slotsFor } from '@/lib/accent'
import type { AccentSlot, Bucket } from '@/types'

/** Default ceiling (§18): a life fits in five buckets. An admin can raise one
 *  account to six (profiles.max_buckets), which opens the teal slot. A bucket's
 *  slot is its identity, so buckets and slots run out together. */
export const BUCKET_CEILING = 5

export interface BucketAdmin {
  buckets: Bucket[]
  loading: boolean
  /** Accent slots no active bucket is using — the colors a new one may claim. */
  freeSlots: AccentSlot[]
  canAdd: boolean
  createBucket: (name: string, slot?: AccentSlot) => Promise<Bucket | null>
  archiveBucket: (id: string) => Promise<void>
  refetch: () => void
}

/**
 * Create and retire buckets after onboarding. Until now `complete_onboarding`
 * was the only thing that ever wrote to `buckets`, so a bucket's existence was
 * fixed for the life of the account.
 */
export function useBucketAdmin(): BucketAdmin {
  const { user } = useAuth()
  const today = useToday()

  const [buckets, setBuckets] = useState<Bucket[]>([])
  const [maxBuckets, setMaxBuckets] = useState(BUCKET_CEILING)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const refetch = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    setLoading(true)

    ;(async () => {
      const [{ data }, { data: profile }] = await Promise.all([
        supabase
          .from('buckets')
          .select('*')
          .eq('user_id', user.id)
          .is('archived_at', null)
          .order('sort_order'),
        supabase.from('profiles').select('max_buckets').eq('id', user.id).maybeSingle(),
      ])
      if (cancelled) return
      setBuckets((data as Bucket[]) ?? [])
      setMaxBuckets(profile?.max_buckets ?? BUCKET_CEILING)
      setLoading(false)
    })()

    return () => { cancelled = true }
  }, [user, tick])

  const usedSlots = new Set(buckets.map(b => b.color))
  const freeSlots = slotsFor(maxBuckets).filter(s => !usedSlots.has(s))
  const canAdd = buckets.length < maxBuckets && freeSlots.length > 0

  async function createBucket(name: string, slot?: AccentSlot): Promise<Bucket | null> {
    if (!user || !canAdd) return null
    // A taken slot would collide with an existing bucket's identity, so fall
    // back to the first free one rather than refusing.
    const color = slot && freeSlots.includes(slot) ? slot : freeSlots[0]
    if (!color) return null

    const sortOrder = buckets.reduce((m, b) => Math.max(m, b.sort_order), -1) + 1

    const { data, error } = await supabase
      .from('buckets')
      .insert({
        user_id: user.id,
        name: name.trim() || 'New bucket',
        color,
        state: 'steady',
        sort_order: sortOrder,
      })
      .select()
      .single()
    if (error) throw error

    refetch()
    return data as Bucket
  }

  /**
   * Archive, don't destroy — the same soft-delete the goal tree already uses.
   * The bucket drops out of every active view (grid, consistency, weekly
   * mirror, day proposals), but its goals, sub-goals and logged history stay
   * intact, so restoring it is one UPDATE. Future un-done occurrences are
   * cleared so the calendar empties immediately; done/missed history survives.
   */
  async function archiveBucket(id: string) {
    if (!user) return

    const { data: subs } = await supabase
      .from('sub_goals')
      .select('id')
      .eq('bucket_id', id)
      .eq('user_id', user.id)

    await Promise.all(
      ((subs ?? []) as { id: string }[]).map(s => clearFutureOccurrences(s.id, today)),
    )

    await supabase
      .from('buckets')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', id)

    refetch()
  }

  return { buckets, loading, freeSlots, canAdd, createBucket, archiveBucket, refetch }
}
