/* Buckets screen (/buckets): the shelf of bucket "vessels" filled toward each
 * chief goal, plus a detail panel for the selected one (12 weeks of bars and its
 * steps). Data: useBucketFills (fill and pace), useBucketWeeks, useConsistency for
 * the Life GPA pill, and useBucketAdmin for adding a bucket into a free accent slot.
 * The selected bucket lives in the ?b= query param so it survives reloads. */
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Eyebrow } from '@/components/ui/Eyebrow'
import { useBucketFills, type BucketFillRow } from '@/hooks/useBucketFills'
import { useBucketWeeks } from '@/hooks/useBucketWeeks'
import { useToday } from '@/hooks/useToday'
import { BucketVessel } from '@/components/ui/BucketVessel'
import { StepsSection } from '@/components/goals/StepsSection'
import { Icon } from '@/components/ui/Icon'
import { fillSummary } from '@/lib/fill'
import { useConsistency } from '@/hooks/useConsistency'
import { useBucketAdmin } from '@/hooks/useBucketAdmin'
import { accent, DEFAULT_BUCKET_NAMES } from '@/lib/accent'
import type { AccentSlot } from '@/types'
import { useUnlocks } from '@/contexts/UnlocksContext'
import { ruleFor } from '@/lib/unlocks'

/** Inline composer for a new bucket: a name and which accent slot it claims. */
function BucketComposer({
  freeSlots, onCreate, onCancel,
}: {
  freeSlots: AccentSlot[]
  onCreate: (name: string, slot: AccentSlot) => Promise<void>
  onCancel: () => void
}) {
  const [slot, setSlot] = useState<AccentSlot>(freeSlots[0])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const placeholder = DEFAULT_BUCKET_NAMES[slot]

  async function save() {
    if (busy) return
    setBusy(true)
    try { await onCreate(name.trim() || placeholder, slot) } finally { setBusy(false) }
  }

  return (
    <div className="bucket-add open" style={{ '--c': accent(slot) } as React.CSSProperties}>
      <Eyebrow style={{ marginBottom: 12, display: 'block' }}>New bucket</Eyebrow>

      <input
        value={name}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') onCancel() }}
        placeholder={placeholder}
        autoFocus
        aria-label="Bucket name"
        style={{
          width: '100%', boxSizing: 'border-box', padding: '10px 12px', marginBottom: 14,
          borderRadius: 'var(--r-md)', border: '1px solid var(--line)', background: 'var(--bg)',
          color: 'var(--text)', fontSize: 15, fontFamily: 'inherit', outline: 'none',
        }}
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
        <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>Color</span>
        {freeSlots.map(s => (
          <button
            key={s}
            type="button"
            onClick={() => setSlot(s)}
            aria-label={s}
            aria-pressed={s === slot}
            title={s}
            style={{
              width: 22, height: 22, borderRadius: '50%', background: accent(s), cursor: 'pointer',
              border: s === slot ? '2px solid var(--text)' : '2px solid transparent',
              outline: 'none', padding: 0,
            }}
          />
        ))}
      </div>

      <div style={{ display: 'flex', gap: 10 }}>
        <button
          type="button" onClick={save} disabled={busy}
          style={{
            padding: '9px 18px', borderRadius: 'var(--r-md)', border: 'none', background: accent(slot),
            color: 'var(--on-accent)', fontSize: 14, fontWeight: 600, fontFamily: 'inherit',
            cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1,
          }}
        >
          {busy ? 'Adding…' : 'Add bucket'}
        </button>
        <button
          type="button" onClick={onCancel}
          style={{
            padding: '9px 14px', borderRadius: 'var(--r-md)', border: '1px solid var(--line)',
            background: 'none', color: 'var(--text-dim)', fontSize: 14, fontFamily: 'inherit', cursor: 'pointer',
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

/** Week-by-week bars: blocks done each week vs the bucket's weekly plan. */
export function WeekBars({ counts, target, color, firstMonday }: { counts: number[]; target: number; color: string; firstMonday: string }) {
  const max = Math.max(target, ...counts, 1) * 1.1
  const last = counts.length - 1
  const fmt = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const doneTotal = counts.reduce((a, b) => a + b, 0)
  return (
    <div className="gl-weeks" style={{ '--c': color } as React.CSSProperties}>
      <div
        className="gl-bars"
        role="img"
        aria-label={`${doneTotal} sessions done over ${counts.length} weeks${target ? `, plan is ${target} a week` : ''}`}
      >
        {target > 0 && <div className="gl-target" style={{ bottom: `${(target / max) * 100}%` }} />}
        {counts.map((n, i) => (
          <div
            key={i}
            className={`gl-bar ${i === last ? 'now' : ''}`}
            style={{ height: `${Math.max(3, (n / max) * 100)}%`, animationDelay: `${i * 0.04}s` }}
          />
        ))}
      </div>
      <div className="gl-axis"><span>{fmt(firstMonday)}</span><span>This week</span></div>
      <div className="gl-legend">
        <span><i className="bar" />Done that week</span>
        {target > 0 && <span><i className="dash" />Your plan: {target} a week</span>}
      </div>
    </div>
  )
}

/** Sub-line under the selected goal: time left to its deadline, or the pace label when it has none. */
function deadlineLine(r: BucketFillRow, today: string): string {
  const d = r.chiefGoal?.deadline
  if (!d) return r.paceLabel
  const days = Math.round((new Date(d + 'T12:00:00').getTime() - new Date(today + 'T12:00:00').getTime()) / 86_400_000)
  const when = new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  if (days < 0) return `Deadline was ${when}`
  const left = days < 14 ? `${days} day${days === 1 ? '' : 's'}` : days < 60 ? `${Math.round(days / 7)} weeks` : `${Math.round(days / 30)} months`
  return `By ${when} · ${left} left`
}

/** Shelf + detail for all buckets; the cap (5, or 6 with the teal slot) hides "Add". */
export function BucketsPage() {
  const today = useToday()
  const { fills, loading, refetch } = useBucketFills()
  const { byBucket, firstMonday } = useBucketWeeks(12)
  const { result } = useConsistency()
  const unlocks = useUnlocks()
  const admin = useBucketAdmin()
  const [composing, setComposing] = useState(false)
  const [params, setParams] = useSearchParams()

  async function create(name: string, slot: AccentSlot) {
    await admin.createBucket(name, slot)
    setComposing(false)
    refetch()
    admin.refetch()
  }

  const selectedId = params.get('b') ?? fills[0]?.bucket.id ?? null
  const sel = fills.find(r => r.bucket.id === selectedId) ?? fills[0] ?? null
  const summary = fillSummary(fills.map(r => ({ name: r.bucket.name, fill: r.fill })))

  return (
    <AppShell
      actions={result && (
        // Life GPA is earned (§8): until then the pill counts down instead.
        unlocks.loaded && !unlocks.has('life_gpa') ? (
          <div className="gpa-pill" title={ruleFor('life_gpa')?.lockedLine}>
            <span className="n">{unlocks.daysToGo('life_gpa')}</span>
            <span className="l">days to Life GPA</span>
          </div>
        ) : (
          <div className="gpa-pill" title="Rolling 14-day consistency: what you committed to, parked buckets aside">
            <span className="n">{result.lifeGpa != null ? result.lifeGpa.toFixed(1) : '—'}</span>
            <span className="l">Life GPA</span>
          </div>
        )
      )}
    >
      {loading && fills.length === 0 ? (
        <div className="td-card td-loading" aria-busy="true">Loading…</div>
      ) : (
        <div className="gl">
          {fills.length > 0 && <p className="gl-summary">{summary.line}{summary.needsYou ? ` · ${summary.needsYou} needs you` : ''}</p>}

          <section className="gl-shelf" aria-label="Your buckets">
            {fills.map((r, i) => {
              const c = accent(r.bucket.color)
              const on = sel?.bucket.id === r.bucket.id
              return (
                <button
                  key={r.bucket.id}
                  className={`gl-card ${on ? 'on' : ''}`}
                  aria-pressed={on}
                  onClick={() => setParams({ b: r.bucket.id }, { replace: true })}
                >
                  <BucketVessel
                    color={c}
                    pct={r.fill.pct}
                    pace={r.fill.pace}
                    index={i}
                    label={`${r.bucket.name} ${Math.round(r.fill.pct)}% full${r.fill.pace != null ? `, plan ${Math.round(r.fill.pace)}%` : ''}`}
                  />
                  <span className="gl-card-name" style={{ color: c }}>{r.bucket.name}</span>
                  <span className="gl-card-goal">{r.chiefGoal?.title ?? 'No goal yet'}</span>
                  <span className="gl-card-foot">
                    <span className="pct">{Math.round(r.fill.pct)}%</span>
                    <span className={`chip chip-${r.fill.status}`}>{r.fill.statusLabel}</span>
                  </span>
                </button>
              )
            })}

            {!composing && admin.canAdd && (
              <button className="gl-card gl-add" onClick={() => setComposing(true)}>
                <Icon name="plus" size={22} />
                <span>Add a bucket</span>
              </button>
            )}
          </section>

          {composing && admin.freeSlots.length > 0 && (
            <BucketComposer freeSlots={admin.freeSlots} onCreate={create} onCancel={() => setComposing(false)} />
          )}
          {!admin.canAdd && fills.length >= 5 && (
            <p className="gl-cap">
              {fills.length >= 6 ? 'Six buckets is your ceiling.' : 'Five buckets is the ceiling.'} Retire one to make room.
            </p>
          )}

          {sel && (
            <section className="gl-detail td-card" aria-labelledby="gl-detail-h" style={{ '--c': accent(sel.bucket.color) } as React.CSSProperties}>
              <div className="gl-detail-head">
                <div className="titles">
                  <span className="gl-bucket" style={{ color: accent(sel.bucket.color) }}>{sel.bucket.name}</span>
                  <h2 id="gl-detail-h">{sel.chiefGoal?.title ?? 'No goal yet'}</h2>
                  <span className="gl-when">{deadlineLine(sel, today)}</span>
                </div>
                <div className="gl-detail-right">
                  <span className="gl-big">{Math.round(sel.fill.pct)}%</span>
                  <span className={`chip chip-${sel.fill.status}`}>{sel.fill.statusLabel}</span>
                </div>
              </div>

              <div className="gl-detail-body">
                <div className="gl-left">
                  <h3 className="gl-h3">Week by week</h3>
                  <WeekBars
                    counts={byBucket[sel.bucket.id] ?? Array(12).fill(0)}
                    target={sel.weekTarget}
                    color={accent(sel.bucket.color)}
                    firstMonday={firstMonday}
                  />
                  <Link to={`/buckets/${sel.bucket.id}`} className="gl-open">
                    Open {sel.bucket.name} <Icon name="chevron-right" size={16} />
                  </Link>
                </div>
                <div className="gl-right">
                  <StepsSection
                    key={sel.bucket.id}
                    bucketId={sel.bucket.id}
                    goals={sel.goals}
                    color={accent(sel.bucket.color)}
                    today={today}
                  />
                </div>
              </div>
            </section>
          )}

          {fills.length === 0 && !composing && (
            <div className="td-card td-empty">
              <p>No buckets yet. Add one to start filling it.</p>
            </div>
          )}
        </div>
      )}
    </AppShell>
  )
}
