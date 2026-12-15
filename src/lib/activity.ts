/** Local YYYY-MM-DD for an ISO timestamp. */
function localDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function dayLabel(date: string, today: string): string {
  const diff = Math.round((new Date(today + 'T12:00:00').getTime() - new Date(date + 'T12:00:00').getTime()) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return new Date(date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

/** Groups items by local calendar day, newest day first; keeps each day's input order. */
export function groupByDay<T extends { created_at: string }>(items: T[], today: string): { date: string; label: string; items: T[] }[] {
  const byDate = new Map<string, T[]>()
  for (const it of items) {
    const d = localDate(it.created_at)
    if (!byDate.has(d)) byDate.set(d, [])
    byDate.get(d)!.push(it)
  }
  return [...byDate.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, list]) => ({ date, label: dayLabel(date, today), items: list }))
}
