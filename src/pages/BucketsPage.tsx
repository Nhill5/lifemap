import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Eyebrow } from '@/components/ui/Eyebrow'
import { BucketTile } from '@/components/ui/BucketTile'
import { useBucketPanorama } from '@/hooks/useBucketPanorama'
import { useConsistency } from '@/hooks/useConsistency'
import { useBucketAdmin } from '@/hooks/useBucketAdmin'
import { accent, DEFAULT_BUCKET_NAMES } from '@/lib/accent'
import type { AccentSlot } from '@/types'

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

export function BucketsPage() {
  const navigate = useNavigate()
  const { rows, loading, refetch } = useBucketPanorama()
  const { result } = useConsistency()
  const admin = useBucketAdmin()
  const [composing, setComposing] = useState(false)

  async function create(name: string, slot: AccentSlot) {
    await admin.createBucket(name, slot)
    setComposing(false)
    refetch()
  }

  return (
    <AppShell>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16, marginBottom: 24 }}>
        <div>
          <Eyebrow style={{ marginBottom: 6, display: 'block' }}>Your buckets</Eyebrow>
          <p style={{ fontFamily: 'var(--font-voice)', fontSize: 22, fontWeight: 500 }}>
            The whole life, at a glance.
          </p>
        </div>
        {result && (
          <div className="gpa-pill" title="Rolling 14-day consistency — what you committed to, parked buckets aside">
            <span className="n">{result.lifeGpa != null ? result.lifeGpa.toFixed(1) : '—'}</span>
            <span className="l">Life GPA</span>
          </div>
        )}
      </div>

      {loading ? (
        <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-faint)' }}>
          Loading…
        </div>
      ) : (
        <>
          {rows.length === 0 && !composing && (
            <div style={{ textAlign: 'center', marginTop: 48, marginBottom: 24, color: 'var(--text-faint)', fontSize: 14 }}>
              No buckets yet.
            </div>
          )}

          {rows.length > 0 && (
            <div className="buckets-grid">
              {rows.map(({ bucket, chiefGoal, subGoals, chiefPct, paceLabel }, i) => (
                <BucketTile
                  key={bucket.id}
                  bucket={bucket}
                  chiefGoal={chiefGoal}
                  subGoals={subGoals}
                  chiefPct={chiefPct}
                  paceLabel={paceLabel}
                  span={rows.length % 2 === 1 && i === rows.length - 1}
                  onClick={() => navigate(`/buckets/${bucket.id}`)}
                />
              ))}
            </div>
          )}

          <div style={{ marginTop: 20 }}>
            {composing && admin.freeSlots.length > 0 ? (
              <BucketComposer
                freeSlots={admin.freeSlots}
                onCreate={create}
                onCancel={() => setComposing(false)}
              />
            ) : admin.canAdd ? (
              <button type="button" className="bucket-add" onClick={() => setComposing(true)}>
                <span className="plus" aria-hidden>+</span>
                Add a bucket
              </button>
            ) : (
              <p style={{ fontSize: 13, color: 'var(--text-faint)', textAlign: 'center' }}>
                Five buckets is the ceiling. Retire one to make room.
              </p>
            )}
          </div>
        </>
      )}
    </AppShell>
  )
}
