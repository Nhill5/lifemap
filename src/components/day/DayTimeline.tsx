/* The Day screen's time canvas (DayPage, /day). DayPage feeds it timed blocks
 * from useBlocks and handles the create/move/resize callbacks; layout math
 * lives in lib/timeline.ts so it can be unit tested. */
import { useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { accent } from '@/lib/accent'
import { formatTime, timeToMinutes, formatTimeRange } from '@/hooks/useClock'
import {
  PX_PER_HOUR, PX_PER_MIN, MIN_VISUAL_MIN, SNAP_MIN,
  packOverlaps, visibleHourRange, snap, pxToMin, formatHourLabel,
} from '@/lib/timeline'
import type { RichBlock } from '@/hooks/useBlocks'
import type { Bucket } from '@/types'

/* ------------------------------------------------------------------ */
/*  Day timeline — a continuous time canvas.                            */
/*                                                                      */
/*  Tap empty space to plan something there; drag a block's handle to    */
/*  move it, its bottom edge to change how long it is. Blocks are sized  */
/*  by duration and sit side by side when they overlap.                  */
/* ------------------------------------------------------------------ */

const GUTTER = 52        // px reserved for hour labels
const MIN_BLOCK_PX = MIN_VISUAL_MIN * PX_PER_MIN
/* Three density tiers, so a block never clips its own text:
   under COMPACT_PX one line; under SNUG_PX title + time; above, the bucket too. */
const COMPACT_PX = 44
const SNUG_PX = 64

interface DayTimelineProps {
  /** Timed blocks only — untimed to-dos live in the Anytime rail. */
  blocks: RichBlock[]
  bucketById: Record<string, Bucket>
  /** Minutes since midnight, or null when this isn't today. */
  nowMin: number | null
  selectedId: string | null
  onSelect: (block: RichBlock) => void
  onMove: (block: RichBlock, startMin: number) => void
  onResize: (block: RichBlock, endMin: number) => void
  onCreateAt: (startMin: number, endMin: number) => void
  /** block id → assistant name, for blocks an assistant created */
  agentCreated?: Map<string, string>
  /** where assistants moved blocks from: drawn as dashed outlines */
  ghosts?: { id: string; who: string; fromStart: string; fromEnd: string | null }[]
}

type DragMode = 'move' | 'resize'
interface DragState {
  id: string
  block: RichBlock
  mode: DragMode
  pointerId: number
  originY: number
  originStart: number
  originEnd: number
  startMin: number
  endMin: number
  moved: boolean
}

export function DayTimeline({
  blocks, bucketById, nowMin, selectedId,
  onSelect, onMove, onResize, onCreateAt, agentCreated, ghosts = [],
}: DayTimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<DragState | null>(null)

  // A block's span in minutes. Blocks without an end time draw as an hour, and
  // nothing is shorter than one snap step.
  const spanOf = (b: RichBlock) => {
    const startMin = timeToMinutes(b.start_time!)
    const endMin = b.end_time ? timeToMinutes(b.end_time) : startMin + 60
    return { startMin, endMin: Math.max(endMin, startMin + SNAP_MIN) }
  }

  const ghostSpans = ghosts.map(g => {
    const startMin = timeToMinutes(g.fromStart)
    const endMin = g.fromEnd ? timeToMinutes(g.fromEnd) : startMin + 60
    return { g, startMin, endMin: Math.max(endMin, startMin + SNAP_MIN) }
  })
  // Ghosts count toward the visible range so an assistant's "moved from" outline
  // is never scrolled out of the canvas.
  const { from, to } = visibleHourRange([...blocks.map(spanOf), ...ghostSpans], { nowMin })
  const fromMin = from * 60
  const height = (to - from) * PX_PER_HOUR

  // While dragging, lay out from the previewed position so neighbours reflow live.
  const placed = packOverlaps(blocks, b =>
    drag && drag.id === b.id && drag.moved
      ? { startMin: drag.startMin, endMin: drag.endMin }
      : spanOf(b)
  )

  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const topOf = (min: number) => (min - fromMin) * PX_PER_MIN

  /* ---- create by tapping empty canvas ---------------------------- */

  function handleTrackClick(e: ReactMouseEvent<HTMLDivElement>) {
    // Only bare canvas — clicks that landed on a block bubble up here too.
    if (e.target !== e.currentTarget) return
    const rect = e.currentTarget.getBoundingClientRect()
    const startMin = snap(fromMin + pxToMin(e.clientY - rect.top))

    // Default to an hour, but stop short of whatever is scheduled next so a tap
    // in a 30-minute gap makes a 30-minute block.
    const nextStart = blocks
      .map(b => timeToMinutes(b.start_time!))
      .filter(s => s > startMin)
      .sort((a, b) => a - b)[0]
    const endMin = Math.min(nextStart ?? startMin + 60, startMin + 60, 24 * 60)

    onCreateAt(startMin, Math.max(startMin + SNAP_MIN, endMin))
  }

  /* ---- drag to move / resize ------------------------------------- */

  function down(e: ReactPointerEvent, block: RichBlock, mode: DragMode) {
    if (e.button && e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const { startMin, endMin } = spanOf(block)
    setDrag({
      id: block.id, block, mode, pointerId: e.pointerId,
      originY: e.clientY, originStart: startMin, originEnd: endMin,
      startMin, endMin, moved: false,
    })
  }

  function move(e: ReactPointerEvent) {
    const y = e.clientY
    setDrag(d => {
      if (!d || d.pointerId !== e.pointerId) return d
      const dy = y - d.originY
      // A 4px dead zone keeps a plain tap on the grip from counting as a drag.
      if (!d.moved && Math.abs(dy) < 4) return d
      const deltaMin = pxToMin(dy)

      if (d.mode === 'move') {
        const dur = d.originEnd - d.originStart
        const startMin = Math.max(0, Math.min(snap(d.originStart + deltaMin), 24 * 60 - dur))
        return { ...d, moved: true, startMin, endMin: startMin + dur }
      }
      const endMin = Math.max(d.originStart + SNAP_MIN, snap(d.originEnd + deltaMin))
      return { ...d, moved: true, endMin }
    })
  }

  function up(e: ReactPointerEvent) {
    const d = drag
    setDrag(null)
    if (!d || d.pointerId !== e.pointerId || !d.moved) return
    if (d.mode === 'move') {
      if (d.startMin !== d.originStart) onMove(d.block, d.startMin)
    } else if (d.endMin !== d.originEnd) {
      onResize(d.block, d.endMin)
    }
  }

  const dragHandlers = { onPointerMove: move, onPointerUp: up, onPointerCancel: up }

  return (
    <div className="daycal" style={{ height, paddingLeft: GUTTER }}>
      {/* Hour lines + labels */}
      {hours.map(h => (
        <div key={h} className="daycal-hour" style={{ top: topOf(h * 60), left: GUTTER }}>
          <span className="daycal-hlabel" style={{ width: GUTTER }}>{formatHourLabel(h)}</span>
        </div>
      ))}
      {/* Half-hour ticks — makes 30-minute granularity readable */}
      {hours.slice(0, -1).map(h => (
        <div key={`half-${h}`} className="daycal-half" style={{ top: topOf(h * 60 + 30), left: GUTTER }} />
      ))}

      <div
        ref={trackRef}
        className="daycal-track"
        style={{ left: GUTTER }}
        onClick={handleTrackClick}
        role="presentation"
      >
        {ghostSpans.map(({ g, startMin, endMin }) => (
          <div
            key={`ghost-${g.id}`}
            className="daycal-ghost"
            style={{ top: topOf(startMin), height: Math.max(MIN_BLOCK_PX, (endMin - startMin) * PX_PER_MIN) - 2 }}
            aria-hidden="true"
          >
            <span>Moved by {g.who}</span>
          </div>
        ))}

        {placed.map(({ item: block, startMin, endMin, col, cols }) => {
          const isDragging = drag?.id === block.id && drag.moved
          const c = block.bucket_color ? accent(block.bucket_color) : 'var(--text-faint)'
          const bucket = block.bucket_id ? bucketById[block.bucket_id] : null
          const isNow = nowMin !== null && startMin <= nowMin && nowMin < endMin
          const px = Math.max(MIN_BLOCK_PX, (endMin - startMin) * PX_PER_MIN)
          const compact = px < COMPACT_PX
          const snug = px < SNUG_PX

          return (
            <div
              key={block.id}
              className={[
                'daycal-block', block.status,
                isNow ? 'now' : '',
                isDragging ? 'dragging' : '',
                selectedId === block.id ? 'selected' : '',
                compact ? 'compact' : '',
              ].filter(Boolean).join(' ')}
              style={{
                '--c': c,
                top: topOf(startMin),
                height: px - 2,
                left: `calc(${(col / cols) * 100}% + 2px)`,
                width: `calc(${100 / cols}% - 4px)`,
              } as CSSProperties}
              onClick={() => onSelect(block)}
              role="button"
              tabIndex={0}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(block) } }}
              aria-label={`${block.title}, ${formatTimeRange(block.start_time, block.end_time)}`}
            >
              <button
                className="daycal-grip"
                aria-label={`Move ${block.title}`}
                title="Drag to move"
                onPointerDown={e => down(e, block, 'move')}
                {...dragHandlers}
                onClick={e => e.stopPropagation()}
              >⠿</button>

              {compact ? (
                <div className="daycal-line">
                  <span className="bt">{block.title}</span>
                  <span className="bs">{formatTime(block.start_time!)}</span>
                </div>
              ) : (
                <>
                  {bucket && !snug && <div className="bk">{bucket.name}</div>}
                  {agentCreated?.has(block.id) && !snug && <span className="agent-tag daycal-agent">{agentCreated.get(block.id)}</span>}
                  <div className="bt">{block.title}</div>
                  <div className="bs">
                    {formatTime(block.start_time!)}
                    {block.end_time && ` – ${formatTime(block.end_time)}`}
                  </div>
                </>
              )}

              <button
                className="daycal-resize"
                aria-label={`Change how long ${block.title} lasts`}
                title="Drag to change duration"
                onPointerDown={e => down(e, block, 'resize')}
                {...dragHandlers}
                onClick={e => e.stopPropagation()}
              />
            </div>
          )
        })}

        {/* Live readout while dragging */}
        {drag?.moved && (
          <div className="daycal-drag-label" style={{ top: topOf(drag.mode === 'move' ? drag.startMin : drag.endMin) }}>
            {drag.mode === 'move'
              ? `${formatTime(minLabel(drag.startMin))} – ${formatTime(minLabel(drag.endMin))}`
              : durationLabel(drag.endMin - drag.startMin)}
          </div>
        )}

        {nowMin !== null && nowMin >= fromMin && nowMin <= to * 60 && (
          <div className="daycal-now" style={{ top: topOf(nowMin) }}>
            <span className="daycal-now-lbl">NOW</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** Minutes-since-midnight → "HH:MM" for display (day-clamped). */
function minLabel(min: number): string {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(min)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** Duration readout shown while resizing, e.g. "45 min" or "1h 30m". */
function durationLabel(min: number): string {
  const h = Math.floor(min / 60)
  const m = min % 60
  if (!h) return `${m} min`
  return m ? `${h}h ${m}m` : `${h}h`
}
