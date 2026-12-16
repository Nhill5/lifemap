/* Week strip at the top of the Day screen (DayPage, /day): seven day buttons
 * for the selected date's week, prev/next week arrows and a Today shortcut.
 * Dots come from useWeekDots, one per bucket color with something planned. */
import { accent } from '@/lib/accent'
import { mondayOf } from '@/lib/week'
import { isoOffset } from '@/hooks/useToday'
import { useWeekDots } from '@/hooks/useWeekDots'
import { Icon } from '@/components/ui/Icon'

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

interface DayStripProps {
  date: string
  today: string
  onSelect: (date: string) => void
  refreshKey?: number
}

/** The selected day's week as a strip of days, with a dot per bucket that has something planned. */
export function DayStrip({ date, today, onSelect, refreshKey }: DayStripProps) {
  const monday = mondayOf(date)
  const days = Array.from({ length: 7 }, (_, i) => isoOffset(monday, i))
  const dots = useWeekDots(days[0], days[6], refreshKey)
  const label = new Date(monday + 'T12:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })

  return (
    <div className="daystrip">
      <div className="daystrip-top">
        <span className="daystrip-month">{label}</span>
        <div className="daystrip-nav">
          {date !== today && <button className="btn-ghost" onClick={() => onSelect(today)}>Today</button>}
          <button className="icon-btn" aria-label="Previous week" onClick={() => onSelect(isoOffset(date, -7))}><Icon name="chevron-left" size={18} /></button>
          <button className="icon-btn" aria-label="Next week" onClick={() => onSelect(isoOffset(date, 7))}><Icon name="chevron-right" size={18} /></button>
        </div>
      </div>
      <div className="daystrip-days" role="group" aria-label="Days of this week">
        {days.map((d, i) => {
          const n = Number(d.slice(8, 10))
          const full = new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
          return (
            <button
              key={d}
              className={`daystrip-day ${d === date ? 'on' : ''} ${d === today ? 'today' : ''}`}
              aria-pressed={d === date}
              aria-label={full}
              onClick={() => onSelect(d)}
            >
              <span className="dow">{DOW[i]}</span>
              <span className="num">{n}</span>
              <span className="dots" aria-hidden="true">
                {(dots[d] ?? []).slice(0, 4).map(c => <i key={c} style={{ background: accent(c) }} />)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
