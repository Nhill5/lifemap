/* Activity screen (/activity): the audit log of every change a connected
 * assistant made through the agent API, grouped by day, with Undo. Data comes
 * from useAgentActions, which reads agent_actions and calls undo_agent_action(). */
import { useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { AppShell } from '@/components/layout/AppShell'
import { useAgentActions } from '@/hooks/useAgentActions'
import { useToday } from '@/hooks/useToday'
import { groupByDay } from '@/lib/activity'
import type { AgentAction } from '@/types'

const SWIPE_OPEN = 82      // px the row slides to reveal Undo
const SWIPE_TRIGGER = 60   // px past which a release keeps it open

/** One change. On touch screens, swipe left to reveal Undo (iOS-style). */
export function ChangeRow({ a, busy, note, onUndo }: { a: AgentAction; busy: boolean; note: { text: string; ok: boolean } | null; onUndo: () => void }) {
  const canUndo = a.undoable && !a.undone_at
  const [dx, setDx] = useState(0)
  const start = useRef<{ x: number; y: number; base: number } | null>(null)
  const time = new Date(a.created_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

  function down(e: RPointerEvent) {
    if (!canUndo || e.pointerType === 'mouse') return
    start.current = { x: e.clientX, y: e.clientY, base: dx }
  }
  function move(e: RPointerEvent) {
    const s = start.current
    if (!s) return
    const mx = e.clientX - s.x
    if (Math.abs(e.clientY - s.y) > Math.abs(mx)) { start.current = null; return }  // vertical scroll wins
    setDx(Math.max(-SWIPE_OPEN, Math.min(0, s.base + mx)))
  }
  function up() {
    if (!start.current) return
    start.current = null
    setDx(d => (d < -SWIPE_TRIGGER ? -SWIPE_OPEN : 0))
  }

  return (
    <li className={`act-row ${a.undone_at ? 'undone' : ''}`}>
      {canUndo && (
        <button className="act-swipe-undo" aria-hidden={dx === 0} tabIndex={-1} onClick={() => { setDx(0); onUndo() }}>Undo</button>
      )}
      <div
        className="act-row-body"
        style={{ transform: dx ? `translateX(${dx}px)` : undefined }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div className="act-main">
          <div className="act-meta">
            <span className="agent-tag">{a.api_keys?.name ?? 'Assistant'}</span>
            <span>{time}</span>
            {a.undone_at && <span>· undone</span>}
          </div>
          <p className="act-summary">{a.summary}</p>
          {note && <p className={note.ok ? 'td-change-ok' : 'td-change-note'}>{note.text}</p>}
        </div>
        {canUndo && (
          <button className="btn-ghost act-undo" onClick={onUndo} disabled={busy}>{busy ? 'Undoing…' : 'Undo'}</button>
        )}
      </div>
    </li>
  )
}

/** Lists recent assistant changes, filterable by assistant (key name) when more than one has written. */
export function ActivityPage() {
  const today = useToday()
  const { actions, loading, busy, message, undo } = useAgentActions()
  const [who, setWho] = useState<string>('all')

  const names = [...new Set(actions.map(a => a.api_keys?.name ?? 'Assistant'))]
  const shown = who === 'all' ? actions : actions.filter(a => (a.api_keys?.name ?? 'Assistant') === who)
  const groups = groupByDay(shown, today)

  return (
    <AppShell>
      <p className="act-intro">Every change an assistant made to your LifeHub, newest first. Undo puts back what was there.</p>

      {names.length > 1 && (
        <div className="seg act-filter" role="group" aria-label="Show changes by">
          <button className={who === 'all' ? 'on' : ''} aria-pressed={who === 'all'} onClick={() => setWho('all')}>Everyone</button>
          {names.map(n => (
            <button key={n} className={who === n ? 'on' : ''} aria-pressed={who === n} onClick={() => setWho(n)}>{n}</button>
          ))}
        </div>
      )}

      {loading && actions.length === 0 && <div className="td-card td-loading" aria-busy="true">Loading…</div>}
      {!loading && actions.length === 0 && (
        <div className="td-card td-empty"><p>No changes yet. When an assistant changes something, it shows up here with an Undo.</p></div>
      )}

      <div className="act-groups">
        {groups.map(g => (
          <section key={g.date} className="td-card act-group" aria-label={g.label}>
            <h2 className="act-day">{g.label}</h2>
            <ul>
              {g.items.map(a => (
                <ChangeRow
                  key={a.id}
                  a={a}
                  busy={busy === a.id}
                  note={message?.id === a.id ? message : null}
                  onUndo={() => undo(a.id)}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {actions.length >= 50 && <p className="act-more">Showing the latest 50 changes.</p>}
    </AppShell>
  )
}
