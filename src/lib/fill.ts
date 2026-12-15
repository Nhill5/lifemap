/**
 * How full each bucket is, and where the plan says it should be by today.
 *
 * A bucket fills toward its chief goal when that goal has a baseline, target
 * and deadline (outcome pace, from computePace). Otherwise it fills with this
 * week's planned sessions (done / cadence), and "where you should be" is how
 * much of the week has passed. Pure, so it can be unit tested.
 */

export type FillSource = 'goal' | 'week' | 'none'
export type FillStatus = 'ahead' | 'on' | 'behind' | 'idle'

export interface BucketFill {
  /** 0–100, how full the bucket is */
  pct: number
  /** 0–100, where the plan has you by today (the dashed line); null = no line */
  pace: number | null
  source: FillSource
  status: FillStatus
  /** short chip text: "Ahead 7%", "On pace", "Behind 8%", "Not set up" */
  statusLabel: string
}

/** Within this many points of the line counts as on pace. */
export const ON_PACE_BAND = 2

const clamp = (n: number) => Math.max(0, Math.min(100, n))

/** Share of the Monday-to-Sunday week that has started by `today` (1/7 … 7/7), as 0–100. */
export function weekElapsedPct(today: string): number {
  const day = new Date(today + 'T12:00:00').getDay() // 0 = Sun
  const idx = day === 0 ? 7 : day                     // Mon = 1 … Sun = 7
  return Math.round((idx / 7) * 100)
}

export function fillStatus(pct: number, pace: number | null): { status: FillStatus; statusLabel: string } {
  if (pace == null) return { status: 'idle', statusLabel: 'Not set up' }
  const diff = Math.round(pct - pace)
  if (Math.abs(diff) <= ON_PACE_BAND) return { status: 'on', statusLabel: 'On pace' }
  return diff > 0
    ? { status: 'ahead', statusLabel: `Ahead ${diff}%` }
    : { status: 'behind', statusLabel: `Behind ${-diff}%` }
}

export function bucketFill(input: {
  /** outcome pace for the chief goal, if it has enough data */
  goalPace: { hasData: boolean; pct: number; expectedPct: number } | null
  weekDone: number
  weekTarget: number
  today: string
}): BucketFill {
  const { goalPace, weekDone, weekTarget, today } = input
  if (goalPace?.hasData) {
    const pct = clamp(goalPace.pct)
    const pace = clamp(goalPace.expectedPct)
    return { pct, pace, source: 'goal', ...fillStatus(pct, pace) }
  }
  if (weekTarget > 0) {
    const pct = clamp(Math.round((weekDone / weekTarget) * 100))
    const pace = weekElapsedPct(today)
    return { pct, pace, source: 'week', ...fillStatus(pct, pace) }
  }
  return { pct: 0, pace: null, source: 'none', status: 'idle', statusLabel: 'Not set up' }
}

/** Headline for the Buckets card: "3 of 5 on pace", and which bucket is furthest behind. */
export function fillSummary(items: { name: string; fill: BucketFill }[]): { line: string; needsYou: string | null } {
  const tracked = items.filter(i => i.fill.status !== 'idle')
  if (tracked.length === 0) return { line: 'Set a goal or weekly plan to start filling', needsYou: null }
  const good = tracked.filter(i => i.fill.status !== 'behind').length
  const behind = tracked
    .filter(i => i.fill.status === 'behind' && i.fill.pace != null)
    .sort((a, b) => (a.fill.pct - a.fill.pace!) - (b.fill.pct - b.fill.pace!))
  return { line: `${good} of ${tracked.length} on pace`, needsYou: behind[0]?.name ?? null }
}
