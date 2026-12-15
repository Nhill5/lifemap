/** Next quarter hour as HH:MM (an exact quarter stays put), capped at 23:45. */
export function nextQuarter(d = new Date()): string {
  const m = Math.min(23 * 60 + 45, Math.ceil((d.getHours() * 60 + d.getMinutes()) / 15) * 15)
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
