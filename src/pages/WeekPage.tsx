import { useState, useEffect, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Eyebrow } from '@/components/ui/Eyebrow'
import { WeekGrid } from '@/components/week/WeekGrid'
import { useBuckets } from '@/hooks/useBuckets'
import { useToday, isoOffset } from '@/hooks/useToday'
import { useClock, timeToMinutes, minutesToTime } from '@/hooks/useClock'
import { accent } from '@/lib/accent'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { Block, DayPlan, Bucket } from '@/types'
import type { RichBlock } from '@/hooks/useBlocks'
import type { AccentSlot } from '@/types'

/* ------------------------------------------------------------------ */
/*  Week helpers                                                        */
/* ------------------------------------------------------------------ */

function getMondayOfWeek(isoDate: string): string {
  const d = new Date(isoDate + 'T12:00:00')
  const day = d.getDay() // 0=Sun
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  return d.toISOString().slice(0, 10)
}

function weekDates(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => isoOffset(monday, i))
}

/* ------------------------------------------------------------------ */
/*  Consistency computation                                             */
/* ------------------------------------------------------------------ */

interface BucketScore {
  done: number
  countable: number  // done + missed (on committed days only)
  pct: number | null // null = no data
}

function computeScores(
  blocks: RichBlock[],
  plans: DayPlan[],
  buckets: Bucket[],
): { byBucket: Record<string, BucketScore>; overall: BucketScore } {
  const committedDates = new Set(plans.filter(p => p.committed_at).map(p => p.date))

  // Only blocks on committed days with terminal status
  const countable = blocks.filter(
    b => committedDates.has(b.date) && (b.status === 'done' || b.status === 'missed')
  )

  const overall: BucketScore = {
    done: countable.filter(b => b.status === 'done').length,
    countable: countable.length,
    pct: countable.length === 0 ? null : countable.filter(b => b.status === 'done').length / countable.length,
  }

  const byBucket: Record<string, BucketScore> = {}
  for (const bucket of buckets) {
    const bs = countable.filter(b => b.bucket_id === bucket.id)
    const done = bs.filter(b => b.status === 'done').length
    byBucket[bucket.id] = {
      done,
      countable: bs.length,
      pct: bs.length === 0 ? null : done / bs.length,
    }
  }

  return { byBucket, overall }
}

/* ------------------------------------------------------------------ */
/*  Consistency ring                                                    */
/* ------------------------------------------------------------------ */

function ConsistencyRing({ score, color, label }: { score: BucketScore; color: string; label: string }) {
  const pct = score.pct === null ? 0 : Math.round(score.pct * 100)
  return (
    <div className="meter">
      <div
        className="ring"
        style={{ '--p': pct, '--c': color } as CSSProperties}
      >
        <div style={{ position: 'relative', zIndex: 1, fontSize: 10, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
          {score.pct === null ? '—' : `${pct}%`}
        </div>
      </div>
      <div className="info">
        <div className="v">
          {score.pct === null ? 'No data' : `${score.done} / ${score.countable}`}
        </div>
        <div className="k">{label}</div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  WeekPage                                                            */
/* ------------------------------------------------------------------ */

type BucketRef = { id: string; name: string; color: string } | null
type TaskRow = { id: string; bucket_id: string | null; rollover_count: number; is_major: boolean; buckets: BucketRef }
type SubGoalRef = { bucket_id: string | null; buckets: BucketRef } | null

export function WeekPage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const today = useToday()
  const buckets = useBuckets()

  const [weekOffset, setWeekOffset] = useState(0)  // 0 = current week, -1 = last, etc.
  const [majorsOnly, setMajorsOnly] = useState(false)
  const nowMinutes = timeToMinutes(useClock())

  const weekMonday = getMondayOfWeek(isoOffset(today, weekOffset * 7))
  const days = weekDates(weekMonday)
  const weekEnd = days[6]

  const [blocks, setBlocks] = useState<RichBlock[]>([])
  const [plans, setPlans] = useState<DayPlan[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!user) { setLoading(false); return }
    setLoading(true)

    Promise.all([
      supabase
        .from('blocks')
        .select('*, tasks(id, bucket_id, rollover_count, is_major, buckets(id, name, color)), sub_goals(bucket_id, buckets(id, name, color))')
        .eq('user_id', user.id)
        .gte('date', weekMonday)
        .lte('date', weekEnd)
        .in('status', ['planned', 'done', 'missed', 'moved'])
        .order('start_time'),
      supabase
        .from('day_plans')
        .select('*')
        .eq('user_id', user.id)
        .gte('date', weekMonday)
        .lte('date', weekEnd),
    ]).then(([blocksRes, plansRes]) => {
      const raw = (blocksRes.data ?? []) as unknown as (Block & { tasks: TaskRow | null; sub_goals: SubGoalRef })[]
      const richBlocks: RichBlock[] = raw.map(b => {
        const { tasks, sub_goals, ...blockFields } = b
        const bucket = tasks?.buckets ?? sub_goals?.buckets ?? null
        return {
          ...blockFields,
          bucket_id: tasks?.bucket_id ?? sub_goals?.bucket_id ?? null,
          bucket_color: (bucket?.color ?? null) as AccentSlot | null,
          bucket_name: bucket?.name ?? null,
          rollover_count: tasks?.rollover_count ?? 0,
          is_major: tasks?.is_major ?? false,
        }
      })
      setBlocks(richBlocks)
      setPlans((plansRes.data ?? []) as DayPlan[])
      setLoading(false)
    })
  }, [user, weekMonday, weekEnd])

  // The week defaults to everything you actually planned; the Majors filter is
  // the high-altitude view (§25) kept one tap away rather than being the only one.
  const shownBlocks = majorsOnly ? blocks.filter(b => b.is_major) : blocks

  const { byBucket, overall } = computeScores(blocks, plans, buckets)
  const committedDates = new Set(plans.filter(p => p.committed_at).map(p => p.date))
  const majorCount = blocks.filter(b => b.is_major).length

  // Week label
  const weekStart = new Date(weekMonday + 'T12:00:00')
  const weekEndDate = new Date(weekEnd + 'T12:00:00')
  const weekLabel = weekOffset === 0
    ? 'This week'
    : weekOffset === -1
    ? 'Last week'
    : `${weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${weekEndDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`

  return (
    <AppShell>
      {/* Week navigation */}
      <div
        className="reveal"
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          marginBottom: 24, '--d': '0s',
        } as CSSProperties}
      >
        <button onClick={() => setWeekOffset(o => o - 1)} style={navBtnStyle} aria-label="Previous week">‹</button>

        <div style={{ textAlign: 'center' }}>
          <div style={{ fontFamily: 'var(--font-voice)', fontSize: 18, fontWeight: 500 }}>
            {weekLabel}
          </div>
          {weekOffset === 0 ? (
            <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 2 }}>
              {weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
              {' – '}
              {weekEndDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
            </div>
          ) : (
            <button onClick={() => setWeekOffset(0)} style={{ ...navBtnStyle, fontSize: 11, padding: '2px 0', textDecoration: 'underline' }}>
              Back to this week
            </button>
          )}
        </div>

        <button
          onClick={() => setWeekOffset(o => Math.min(0, o + 1))}
          style={{ ...navBtnStyle, opacity: weekOffset === 0 ? 0.3 : 1 }}
          disabled={weekOffset === 0}
          aria-label="Next week"
        >›</button>
      </div>

      {/* Consistency rings */}
      {!loading && (
        <div className="reveal" style={{ '--d': '0.06s' } as CSSProperties}>
          <Eyebrow style={{ marginBottom: 12, display: 'block' }}>
            Consistency · {weekLabel.toLowerCase()}
            {overall.pct === null && ' · no committed days yet'}
          </Eyebrow>

          <div className="rail" style={{ marginBottom: 28 }}>
            <ConsistencyRing score={overall} color="var(--text)" label="Overall" />
            {buckets.map(bucket => (
              <ConsistencyRing
                key={bucket.id}
                score={byBucket[bucket.id] ?? { done: 0, countable: 0, pct: null }}
                color={accent(bucket.color)}
                label={bucket.name}
              />
            ))}
          </div>
        </div>
      )}

      {/* Filter */}
      {!loading && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
          <Eyebrow>{majorsOnly ? 'Major tasks · week intent' : 'Your week'}</Eyebrow>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => setMajorsOnly(false)} style={filterBtn(!majorsOnly)}>
              All · {blocks.length}
            </button>
            <button onClick={() => setMajorsOnly(true)} style={filterBtn(majorsOnly)}>
              Majors · {majorCount}
            </button>
          </div>
        </div>
      )}

      {/* Week grid */}
      <div className="reveal" style={{ '--d': '0.1s' } as CSSProperties}>
        {loading ? (
          <div style={{ height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-faint)' }}>Loading…</div>
        ) : (
          <WeekGrid
            days={days}
            blocks={shownBlocks}
            today={today}
            committedDates={committedDates}
            nowMin={nowMinutes}
            onOpenDay={date => navigate(`/day?date=${date}`)}
            onCreateAt={(date, startMin) => navigate(`/day?date=${date}&at=${minutesToTime(startMin)}`)}
          />
        )}
      </div>

      {/* Empty state for whole week */}
      {!loading && shownBlocks.length === 0 && (
        <div
          className="reveal"
          style={{
            '--d': '0.15s', textAlign: 'center', marginTop: 28,
            fontSize: 14, color: 'var(--text-faint)',
          } as CSSProperties}
        >
          {majorsOnly && blocks.length > 0
            ? 'No major tasks this week.'
            : 'Nothing planned this week.'}
          <br />
          <span style={{ fontSize: 13 }}>
            {majorsOnly && blocks.length > 0
              ? 'Mark a task “Major” on the Day view to plan it here.'
              : 'Tap any time above to plan it.'}
          </span>
        </div>
      )}
    </AppShell>
  )
}

const navBtnStyle: CSSProperties = {
  background: 'none',
  border: 'none',
  color: 'var(--text-dim)',
  fontSize: 22,
  cursor: 'pointer',
  padding: '4px 8px',
  fontFamily: 'inherit',
}

/** Segmented All / Majors filter. */
function filterBtn(active: boolean): CSSProperties {
  return {
    background: active ? 'color-mix(in srgb, var(--work) 14%, var(--bg))' : 'none',
    border: `1px solid ${active ? 'color-mix(in srgb, var(--work) 45%, transparent)' : 'var(--line)'}`,
    borderRadius: 100,
    padding: '5px 12px',
    fontSize: 11.5,
    fontWeight: 600,
    color: active ? 'var(--text)' : 'var(--text-dim)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    minHeight: 32,
  }
}
