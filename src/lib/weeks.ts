/** Done blocks per bucket per week. Index 0 is the week starting `firstMonday`. */
export function countByWeek(
  rows: { date: string; bucketId: string | null }[],
  firstMonday: string,
  weeks: number,
): Record<string, number[]> {
  const start = new Date(firstMonday + 'T12:00:00').getTime()
  const out: Record<string, number[]> = {}
  for (const r of rows) {
    if (!r.bucketId) continue
    const days = Math.round((new Date(r.date + 'T12:00:00').getTime() - start) / 86_400_000)
    if (days < 0) continue
    const w = Math.floor(days / 7)
    if (w >= weeks) continue
    ;(out[r.bucketId] ??= Array(weeks).fill(0))[w]++
  }
  return out
}
