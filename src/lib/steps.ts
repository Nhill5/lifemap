/**
 * Steps: sub-goals that stay off the calendar. Grouped for display as
 *   next  — has a "by" date, not done; soonest first
 *   later — no date, not done; in manual order
 *   done  — ticked off; most recent first
 * Pure, so it can be unit tested.
 */

export interface StepLike {
  id: string
  title: string
  target_date: string | null
  done_at: string | null
  status: string
  sort_order: number
  created_at: string
}

export interface GroupedSteps<T> {
  next: T[]
  later: T[]
  done: T[]
}

export function isDone(s: StepLike): boolean {
  return s.status === 'achieved' || s.done_at != null
}

export function groupSteps<T extends StepLike>(steps: T[]): GroupedSteps<T> {
  const live = steps.filter(s => s.status !== 'abandoned')
  const open = live.filter(s => !isDone(s))
  const byOrder = (a: T, b: T) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at)
  return {
    next: open.filter(s => s.target_date).sort((a, b) => a.target_date!.localeCompare(b.target_date!) || byOrder(a, b)),
    later: open.filter(s => !s.target_date).sort(byOrder),
    done: live.filter(isDone).sort((a, b) => (b.done_at ?? '').localeCompare(a.done_at ?? '')),
  }
}

/** "by Jan 4", "today", "tomorrow", or "was due Dec 7" (warm, never scolding). */
export function stepDateLabel(targetDate: string, today: string): { text: string; past: boolean } {
  const days = Math.round(
    (new Date(targetDate + 'T12:00:00').getTime() - new Date(today + 'T12:00:00').getTime()) / 86_400_000,
  )
  const fmt = new Date(targetDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  if (days === 0) return { text: 'today', past: false }
  if (days === 1) return { text: 'tomorrow', past: false }
  if (days < 0) return { text: `was due ${fmt}`, past: true }
  return { text: `by ${fmt}`, past: false }
}

/** Next sort_order for a new step appended to the end. */
export function nextSortOrder(steps: { sort_order: number }[]): number {
  return steps.reduce((m, s) => Math.max(m, s.sort_order), 0) + 1
}

/** True when the database hasn't got the steps update yet (unknown enum value or missing step columns). */
export function stepsNotReady(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  const msg = error.message ?? ''
  if (error.code === '22P02' && /sub_goal_type/.test(msg)) return true
  return /(target_date|done_at|sort_order)/.test(msg) && /(column|schema)/i.test(msg)
}
