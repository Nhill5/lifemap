/* Week zoom (/week): seven days side by side in WeekGrid, per-bucket consistency
 * rings for the week, and an All / Majors filter. Locked until earned (see
 * UnlocksContext). Unlike Day, this page queries blocks and day_plans directly
 * and rebuilds the same RichBlock shape that useBlocks produces. Tapping a day or
 * an empty slot hands off to /day with ?date= (and ?at= for a new block). */
import { useState, useEffect, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Icon } from '@/components/ui/Icon'
import { Eyebrow } from '@/components/ui/Eyebrow'
import { Button } from '@/components/ui/Button'
import { WeekGrid } from '@/components/week/WeekGrid'
import { useBuckets } from '@/hooks/useBuckets'
import { useToday, isoOffset } from '@/hooks/useToday'
import { useClock, timeToMinutes, minutesToTime } from '@/hooks/useClock'
import { accent } from '@/lib/accent'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useUnlocks } from '@/contexts/UnlocksContext'
import { ruleFor } from '@/lib/unlocks'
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

/** This week's done / (done + missed) ratio, overall and per bucket. Only
 *  committed days count, so an unplanned day can't drag the score down. */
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

/**
 * Week zoom is earned (§8). Until then the page shows how close you are,
 * calmly, and points you back to the Day, where the commits that unlock it happen.
 */
export function WeekPage() {
  const unlocks = useUnlocks()
  // Treat as open while loading so an unlocked user never sees a flash of the lock.
  if (!unlocks.loaded || unlocks.has('week_zoom')) return <WeekView />
  return <WeekLocked daysToGo={unlocks.daysToGo('week_zoom')} />
}

function WeekLocked({ daysToGo }: { daysToGo: number }) {
  const navigate = useNavigate()
  return (
    <AppShell>
      <div className="td-card" style={{ padding: '28px 24px', textAlign: 'center', maxWidth: 460, margin: '40px auto' }}>
        <div style={{ color: 'var(--text-faint)', marginBottom: 12 }}><Icon name="calendar" size={28} /></div>
        <p style={{ fontFamily: 'var(--font-voice)', fontSize: 20, lineHeight: 1.35, marginBottom: 8 }}>
          {daysToGo} committed day{daysToGo === 1 ? '' : 's'} to go.
        </p>
        <p style={{ fontSize: 14, color: 'var(--text-dim)', marginBottom: 18, lineHeight: 1.5 }}>
          {ruleFor('week_zoom')?.lockedLine}
        </p>
        <Button variant="primary" onClick={() => navigate('/day')}>Plan today →</Button>
      </div>
    </AppShell>
  )
}

/** The unlocked week: navigation, rings, filter and grid for the chosen week. */
function WeekView() {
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

  // Load the week's blocks (joined to their task or sub-goal for bucket info)
  // and its day_plans, then flatten into RichBlock like useBlocks does.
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
      <div className="week-nav reveal" style={{ '--d': '0s' } as CSSProperties}>
        <div className="label">
          <strong>{weekLabel}</strong>
          <span>{weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' – ' + weekEndDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
        </div>
        <div className="btns">
          {weekOffset !== 0 && <button className="btn-ghost" onClick={() => setWeekOffset(0)}>This week</button>}
          <button className="icon-btn" onClick={() => setWeekOffset(o => o - 1)} aria-label="Previous week"><Icon name="chevron-left" size={18} /></button>
          <button className="icon-btn" onClick={() => setWeekOffset(o => Math.min(0, o + 1))} disabled={weekOffset === 0} style={{ opacity: weekOffset === 0 ? 0.35 : 1 }} aria-label="Next week"><Icon name="chevron-right" size={18} /></button>
        </div>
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
          <div className="seg" role="group" aria-label="Show">
            <button className={!majorsOnly ? 'on' : ''} aria-pressed={!majorsOnly} onClick={() => setMajorsOnly(false)}>
              All · {blocks.length}
            </button>
            <button className={majorsOnly ? 'on' : ''} aria-pressed={majorsOnly} onClick={() => setMajorsOnly(true)}>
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
