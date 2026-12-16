/**
 * Depth unlocks (§8): how far you can zoom out grows with you.
 *
 * Early on there's only Today and the Day view. Prove a consistent week and
 * Week zoom opens. Keep going and the Life GPA (the all-buckets rollup)
 * appears. "Proving it" is measured as committed days: days where you tapped
 * Commit on a plan. That's the same commitment the consistency score measures
 * against, so the unlock rewards exactly the behaviour the app is built on.
 *
 * Unlocks are permanent: once earned they're stored in the `unlocks` table and
 * never taken away, even if consistency later dips (the palette never punishes).
 *
 * Month zoom and deeper bucket depth are Phase 2 (§18), so they have no rule yet.
 */
import type { FeatureUnlock } from '@/types'

export interface UnlockRule {
  feature: FeatureUnlock
  /** committed days needed to earn it */
  committedDays: number
  /** shown in the LEVEL-UP bloom */
  title: string
  sub: string
  /** shown while it's still locked */
  lockedLine: string
}

export const UNLOCK_RULES: UnlockRule[] = [
  {
    feature: 'week_zoom',
    committedDays: 5,
    title: 'Week unlocked',
    sub: 'Five committed days. You can zoom out to the whole week now.',
    lockedLine: 'Week opens once you’ve committed five days. It’s earned, not given.',
  },
  {
    feature: 'life_gpa',
    committedDays: 10,
    title: 'Life GPA unlocked',
    sub: 'Ten committed days. Now you see every bucket rolled into one number.',
    lockedLine: 'Your Life GPA appears after ten committed days.',
  },
]

export function ruleFor(feature: FeatureUnlock): UnlockRule | undefined {
  return UNLOCK_RULES.find(r => r.feature === feature)
}

/** Features earned by a given number of committed days. */
export function earnedFeatures(committedDays: number): FeatureUnlock[] {
  return UNLOCK_RULES.filter(r => committedDays >= r.committedDays).map(r => r.feature)
}

/** How many more committed days until a feature opens (0 when earned). */
export function daysToGo(feature: FeatureUnlock, committedDays: number): number {
  const rule = ruleFor(feature)
  return rule ? Math.max(0, rule.committedDays - committedDays) : 0
}

/**
 * Should earning this feature be celebrated right now? Only if the day that
 * crossed the threshold is today. A user who crossed it long ago (say, before
 * unlocks existed) gets it granted quietly, with no surprise bloom.
 *
 * @param committedDates every committed date (ISO), any order
 */
export function crossedToday(feature: FeatureUnlock, committedDates: string[], today: string): boolean {
  const rule = ruleFor(feature)
  if (!rule) return false
  const sorted = [...committedDates].sort()
  return sorted[rule.committedDays - 1] === today
}
