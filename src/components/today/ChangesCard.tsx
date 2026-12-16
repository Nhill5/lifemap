/* "What changed" card on the Today screen (NowPage): the latest writes made by
 * connected assistants through the agent API, read from agent_actions via
 * useAgentActions, with Undo where the server can restore the change. */
import { Link } from 'react-router-dom'
import { useAgentActions } from '@/hooks/useAgentActions'

function when(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return time
  return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
}

/** The latest things an assistant changed, each with Undo where possible. */
export function ChangesCard({ limit = 4 }: { limit?: number }) {
  const { actions, loading, busy, message, undo } = useAgentActions()
  if (loading || actions.length === 0) return null
  const shown = actions.slice(0, limit)

  return (
    <section className="td-card td-changes" aria-labelledby="td-changes-h">
      <div className="td-card-head">
        <h2 id="td-changes-h">What changed</h2>
        <Link to="/activity">Full history</Link>
      </div>
      <ul>
        {shown.map(a => {
          const who = a.api_keys?.name ?? 'Assistant'
          const canUndo = a.undoable && !a.undone_at
          return (
            <li key={a.id} className={a.undone_at ? 'undone' : ''}>
              <div className="td-change-body">
                <div className="td-change-meta">
                  <span className="agent-tag">{who}</span>
                  <span>{when(a.created_at)}</span>
                  {a.undone_at && <span>· undone</span>}
                </div>
                <p>{a.summary}</p>
                {message?.id === a.id && <p className={message.ok ? 'td-change-ok' : 'td-change-note'}>{message.text}</p>}
              </div>
              {canUndo && (
                <button className="btn-ghost" onClick={() => undo(a.id)} disabled={busy === a.id}>
                  {busy === a.id ? 'Undoing…' : 'Undo'}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
