import type { AccentSlot } from '@/types'

/* The 5 canonical accent slots (§21 palette). A slot is a bucket's identity as
 * well as its color, which is what caps a life at five buckets. */
export const ACCENT_SLOTS: AccentSlot[] = ['school', 'work', 'fitness', 'looks', 'hobby']

/* Default name offered when a bucket claims a slot. */
export const DEFAULT_BUCKET_NAMES: Record<AccentSlot, string> = {
  school:  'School',
  work:    'Work',
  fitness: 'Physical Fitness',
  looks:   'Looks',
  hobby:   'Hobby',
}

/* Returns the CSS variable reference for a bucket's accent color */
export function accent(slot: AccentSlot | string): string {
  return `var(--${slot})`
}

/* Validate that a string is a valid accent slot */
export function isAccentSlot(s: string): s is AccentSlot {
  return (ACCENT_SLOTS as string[]).includes(s)
}

/* Format minutes from midnight to "9:41 AM" */
export function fmtTime(min: number): string {
  const h = Math.floor(min / 60)
  const m = min % 60
  const ap = h >= 12 ? 'PM' : 'AM'
  const hh = h % 12 || 12
  return `${hh}:${String(m).padStart(2, '0')} ${ap}`
}

/* Format a BucketState label */
export function stateLabel(state: string): string {
  return state === 'parked' ? 'Resting' : state.charAt(0).toUpperCase() + state.slice(1)
}
