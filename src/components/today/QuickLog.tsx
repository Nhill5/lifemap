/* The "Log something" sheet, opened by the + button in the Today header.
 * Mounted once in AppShell. Each row just navigates to the screen that does the
 * logging (some with ?at= / ?add=1 / #water hints that the target page reads). */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Sheet } from '@/components/ui/Sheet'
import { Icon } from '@/components/ui/Icon'
import { useBuckets } from '@/hooks/useBuckets'
import { accent } from '@/lib/accent'
import { nextQuarter } from '@/lib/time'

/** The + sheet on Today: one tap to the things you log by hand. */
export function QuickLog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const buckets = useBuckets()
  const [pickNotes, setPickNotes] = useState(false)
  const go = (to: string) => { onClose(); setPickNotes(false); navigate(to) }

  const rows: { label: string; hint?: string; color: string; icon: string; to?: string; onClick?: () => void }[] = [
    { label: 'Log a workout', color: 'var(--fitness)', icon: 'dumbbell', to: '/workout' },
    { label: 'Add a block now', hint: nextQuarter(), color: 'var(--work)', icon: 'calendar', to: `/day?at=${nextQuarter()}` },
    { label: 'Add a to-do', hint: 'anytime today', color: 'var(--school)', icon: 'plus', to: '/day?add=1' },
    { label: 'Log food', color: 'var(--work)', icon: 'food', to: '/nutrition?add=1' },
    { label: 'Log water', color: 'var(--hobby)', icon: 'drop', to: '/nutrition#water' },
    { label: 'Write a note', color: 'var(--hobby)', icon: 'grid', onClick: () => setPickNotes(true) },
    { label: 'Evening mirror', color: 'var(--looks)', icon: 'moon', to: '/mirror/evening' },
  ]

  return (
    <Sheet open={open} onClose={() => { onClose(); setPickNotes(false) }} title="Log something">
      <div className="ql-head">
        <h2>{pickNotes ? 'Which bucket?' : 'Log something'}</h2>
        {pickNotes && <button className="link-btn" onClick={() => setPickNotes(false)}>Back</button>}
      </div>
      <ul className="ql-list">
        {!pickNotes && rows.map(r => (
          <li key={r.label}>
            <button className="ql-row" onClick={() => (r.to ? go(r.to) : r.onClick?.())}>
              <span className="ql-icon" style={{ background: r.color }} aria-hidden="true"><Icon name={r.icon} size={17} stroke={2.1} /></span>
              <span className="ql-label">{r.label}</span>
              {r.hint && <span className="ql-hint">{r.hint}</span>}
              <Icon name="chevron-right" size={16} />
            </button>
          </li>
        ))}
        {pickNotes && buckets.map(b => (
          <li key={b.id}>
            <button className="ql-row" onClick={() => go(`/buckets/${b.id}/notes`)}>
              <span className="ql-icon" style={{ background: accent(b.color) }} aria-hidden="true" />
              <span className="ql-label">{b.name}</span>
              <Icon name="chevron-right" size={16} />
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
