/**
 * Goal lifecycle (§23): how a chief goal ends, and what the app says about it.
 *
 * A goal leaves 'active' one of three ways:
 *   achieved  → the biggest LEVEL-UP; the goal moves to the bucket's history
 *   replaced  → archived with its history; a new goal takes its place
 *   abandoned → let go without shame (no penalty, like parking a bucket)
 *
 * A deadline passing is NOT an ending. There is never a red "FAILED" stamp:
 * the app offers a warm reflection and lets the user extend, replace or let go.
 *
 * Everything here is pure so it can be unit tested (src/test/goalLifecycle.test.ts).
 */
import type { ChiefGoal } from '@/types'

/** True when an active goal's deadline is strictly before today (ISO dates). */
export function isPastDeadline(goal: Pick<ChiefGoal, 'deadline' | 'status'>, today: string): boolean {
  return goal.status === 'active' && !!goal.deadline && goal.deadline < today
}

/**
 * Celebration weight for an achieved goal (§7: weight is derived, never
 * self-assigned). Base weight is 3 (a full bloom). Each earlier goal in the
 * same bucket that ended without being achieved adds one, capped at 6:
 * landing it after several attempts deserves a louder moment.
 */
export function achievementWeight(priorUnachievedInBucket: number): number {
  return Math.min(6, 3 + Math.max(0, priorUnachievedInBucket))
}

/** The line under the LEVEL-UP bloom. Specific, never generic (§21 voice). */
export function achievedLine(goalTitle: string, priorUnachievedInBucket: number): string {
  if (priorUnachievedInBucket >= 2) {
    return `${goalTitle}. You came back to this ${priorUnachievedInBucket + 1} times and landed it.`
  }
  return `${goalTitle}. Done. Take the victory lap.`
}

/** Warm reflection when a deadline has passed. No verdict, just the choice. */
export function pastDeadlineLine(deadline: string): string {
  const when = new Date(deadline + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `The date you set passed on ${when}. No verdict. Where do you want to take it?`
}
