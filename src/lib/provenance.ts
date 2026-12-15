/**
 * What assistants did to one day's calendar, from the agent_actions log:
 * which blocks they created, and where they moved blocks from (for the
 * dashed "moved from here" outline). Undone actions don't count.
 */

type Row = Record<string, unknown> | null

export interface MarkAction {
  summary: string
  undone_at: string | null
  api_keys: { name: string } | null
  changes: { table: string; id: string; before: Row; after: Row }[]
}

export interface Moved { id: string; who: string; fromStart: string; fromEnd: string | null }

export interface BlockNow { date: string; start_time: string | null; status: string }

/**
 * `actions` newest first, as the log is read. When `current` is given (the
 * moved blocks as they are now), a ghost is drawn only for a block that still
 * exists, isn't dropped, and hasn't gone back to its old spot.
 */
export function agentMarks(
  actions: MarkAction[],
  date: string,
  current?: Map<string, BlockNow>,
): { created: Map<string, string>; moved: Moved[] } {
  const created = new Map<string, string>()
  const movedById = new Map<string, Moved>()
  for (const a of actions) {
    if (a.undone_at) continue
    const who = a.api_keys?.name ?? 'Assistant'
    for (const c of a.changes ?? []) {
      if (c.table !== 'blocks') continue
      if (!c.before && c.after && c.after.date === date) {
        created.set(c.id, who)
        continue
      }
      const b = c.before, af = c.after
      if (!b || !af || b.date !== date || !b.start_time) continue
      if (b.start_time === af.start_time && b.date === af.date) continue
      // Newest first, so a later (older) entry overwrites: keep the original spot.
      movedById.set(c.id, { id: c.id, who, fromStart: b.start_time as string, fromEnd: (b.end_time as string | null) ?? null })
    }
  }
  let moved = [...movedById.values()]
  if (current) {
    moved = moved.filter(m => {
      const now = current.get(m.id)
      if (!now || now.status === 'dropped') return false
      return !(now.date === date && now.start_time === m.fromStart)
    })
  }
  return { created, moved }
}
