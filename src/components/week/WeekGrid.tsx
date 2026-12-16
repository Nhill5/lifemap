/* The Week screen's calendar (WeekPage, /week). WeekPage passes the week's
 * blocks from useBlocks; tapping a block or a day header opens that day, and
 * tapping a gap creates a block there. */
import { type CSSProperties } from 'react'
import { accent } from '@/lib/accent'
import { formatTime, timeToMinutes } from '@/hooks/useClock'
import {
  PX_PER_HOUR, PX_PER_MIN, MIN_VISUAL_MIN, SNAP_MIN,
  packOverlaps, visibleHourRange, snap, pxToMin, formatHourLabel, type Span,
} from '@/lib/timeline'
import type { RichBlock } from '@/hooks/useBlocks'

/* ------------------------------------------------------------------ */
/*  Week grid — seven Day canvases sharing one hour gutter.             */
/*                                                                      */
/*  Same geometry as the Day view, so a week reads the way a day does:  */
/*  blocks sized by duration, overlaps side by side, untimed to-dos in   */
/*  an all-day row on top.                                              */
/* ------------------------------------------------------------------ */

const GUTTER = 48
const DAY_MIN_WIDTH = 92
const MIN_BLOCK_PX = MIN_VISUAL_MIN * PX_PER_MIN

const DAY_ABBR = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

interface WeekGridProps {
  /** ISO dates, Monday first. */
  days: string[]
  blocks: RichBlock[]
  today: string
  committedDates: Set<string>
  /** Minutes since midnight — only drawn on the column matching `today`. */
  nowMin: number | null
  onOpenDay: (date: string) => void
  /** Tapping a gap: plan something on that day at that time. */
  onCreateAt: (date: string, startMin: number) => void
}

export function WeekGrid({
  days, blocks, today, committedDates, nowMin, onOpenDay, onCreateAt,
}: WeekGridProps) {
  const spanOf = (b: RichBlock): Span => {
    const startMin = timeToMinutes(b.start_time!)
    const endMin = b.end_time ? timeToMinutes(b.end_time) : startMin + 60
    return { startMin, endMin: Math.max(endMin, startMin + SNAP_MIN) }
  }

  const timed = blocks.filter(b => b.start_time)
  const untimed = blocks.filter(b => !b.start_time)

  // One shared window across the week so every column lines up.
  const { from, to } = visibleHourRange(timed.map(spanOf), { nowMin: days.includes(today) ? nowMin : null })
  const fromMin = from * 60
  const height = (to - from) * PX_PER_HOUR
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const topOf = (min: number) => (min - fromMin) * PX_PER_MIN

  const byDate = (date: string) => timed.filter(b => b.date === date)
  const untimedOn = (date: string) => untimed.filter(b => b.date === date)
  const hasUntimed = untimed.length > 0

  // Only taps on the bare column create a block; taps on a block bubble up here
  // and are ignored by the target check.
  function createAt(e: React.MouseEvent<HTMLDivElement>, date: string) {
    if (e.target !== e.currentTarget) return
    const rect = e.currentTarget.getBoundingClientRect()
    onCreateAt(date, snap(fromMin + pxToMin(e.clientY - rect.top)))
  }

  return (
    <div className="weekgrid-wrap">
      <div className="weekgrid" style={{ gridTemplateColumns: `${GUTTER}px repeat(7, minmax(${DAY_MIN_WIDTH}px, 1fr))` }}>
        {/* ---- Day headers ---- */}
        <div className="wg-corner" />
        {days.map((date, i) => {
          const d = new Date(date + 'T12:00:00')
          const isToday = date === today
          return (
            <button
              key={date}
              className={`wg-head ${isToday ? 'today' : ''}`}
              onClick={() => onOpenDay(date)}
              aria-label={`Open ${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`}
            >
              <span className="dn">{DAY_ABBR[i]}</span>
              <span className="dd">{d.getDate()}</span>
              {committedDates.has(date) && <span className="dc" title="Day committed">✓</span>}
            </button>
          )
        })}

        {/* ---- All-day row: untimed to-dos ---- */}
        {hasUntimed && (
          <>
            <div className="wg-allday-label">Anytime</div>
            {days.map(date => (
              <div key={`ad-${date}`} className={`wg-allday ${date === today ? 'today' : ''}`}>
                {untimedOn(date).map(b => {
                  const c = b.bucket_color ? accent(b.bucket_color) : 'var(--text-faint)'
                  return (
                    <button
                      key={b.id}
                      className={`wg-chip ${b.status}`}
                      style={{ '--c': c } as CSSProperties}
                      onClick={() => onOpenDay(date)}
                      title={b.title}
                    >
                      {b.is_major && <span className="wg-major" aria-label="Major task">★</span>}
                      {b.title}
                    </button>
                  )
                })}
              </div>
            ))}
          </>
        )}

        {/* ---- Hour gutter ---- */}
        <div className="wg-gutter" style={{ height }}>
          {hours.map(h => (
            <span key={h} className="wg-hlabel" style={{ top: topOf(h * 60) }}>{formatHourLabel(h)}</span>
          ))}
        </div>

        {/* ---- Seven day columns ---- */}
        {days.map(date => {
          const placed = packOverlaps(byDate(date), spanOf)
          const isToday = date === today
          return (
            <div
              key={`col-${date}`}
              className={`wg-col ${isToday ? 'today' : ''}`}
              style={{ height }}
              onClick={e => createAt(e, date)}
              role="presentation"
            >
              {hours.map(h => (
                <div key={h} className="wg-line" style={{ top: topOf(h * 60) }} />
              ))}

              {placed.map(({ item: block, startMin, endMin, col, cols }) => {
                const c = block.bucket_color ? accent(block.bucket_color) : 'var(--text-faint)'
                const px = Math.max(MIN_BLOCK_PX, (endMin - startMin) * PX_PER_MIN)
                return (
                  <button
                    key={block.id}
                    className={`wg-block ${block.status} ${px < 34 ? 'tiny' : ''}`}
                    style={{
                      '--c': c,
                      top: topOf(startMin),
                      height: px - 2,
                      left: `calc(${(col / cols) * 100}% + 1px)`,
                      width: `calc(${100 / cols}% - 2px)`,
                    } as CSSProperties}
                    onClick={e => { e.stopPropagation(); onOpenDay(date) }}
                    title={`${block.title} · ${formatTime(block.start_time!)}`}
                  >
                    <span className="bt">
                      {block.is_major && <span className="wg-major" aria-label="Major task">★</span>}
                      {block.title}
                    </span>
                    {px >= 44 && <span className="bs">{formatTime(block.start_time!)}</span>}
                  </button>
                )
              })}

              {isToday && nowMin !== null && nowMin >= fromMin && nowMin <= to * 60 && (
                <div className="wg-now" style={{ top: topOf(nowMin) }} />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
