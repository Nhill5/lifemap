/* Day screen (/day, optional ?date=YYYY-MM-DD). A continuous time canvas
 * (DayTimeline) for timed blocks, an "Anytime" rail for untimed to-dos, a
 * per-bucket time split, and the commit card. Every block action lives in one
 * bottom Sheet (view, edit, add). Data: useBlocks, useDayPlan, useProposals.
 * Picking "Repeat" in the add form creates a schedule_it sub-goal instead of a
 * single block and materializes it across the calendar right away. */
import { useState, useRef, useEffect, type CSSProperties } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Button } from '@/components/ui/Button'
import { Eyebrow } from '@/components/ui/Eyebrow'
import { Sheet } from '@/components/ui/Sheet'
import { DayTimeline } from '@/components/day/DayTimeline'
import { useBuckets } from '@/hooks/useBuckets'
import { useBlocks, type RichBlock, type EditBlockParams } from '@/hooks/useBlocks'
import { useDayPlan } from '@/hooks/useDayPlan'
import { useProposals } from '@/hooks/useProposals'
import { useUnlocks } from '@/contexts/UnlocksContext'
import { useToday, isoOffset } from '@/hooks/useToday'
import { DayStrip } from '@/components/calendar/DayStrip'
import { useAgentMarks } from '@/hooks/useAgentMarks'
import { Icon } from '@/components/ui/Icon'
import { useClock, timeToMinutes, minutesToTime, formatTime, formatTimeRange, addMinutes } from '@/hooks/useClock'
import { accent } from '@/lib/accent'
import { WEEKDAYS_MON_FIRST, RECUR_DAILY, RECUR_WEEKDAYS } from '@/lib/week'
import { materializeRecurrence } from '@/lib/recurrence'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { Bucket, BlockStatus } from '@/types'

/** Order-insensitive equality for weekday lists, so the Daily/Weekdays
 *  presets light up when the user picks the same days by hand. */
function sameSet(a: number[], b: number[]) {
  return a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i])
}

const inputStyle: CSSProperties = {
  width: '100%', background: 'var(--bg)', border: '1px solid var(--line)',
  borderRadius: 'var(--r-sm)', padding: '9px 12px', color: 'var(--text)',
  fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box',
}

const pillBtn: CSSProperties = {
  background: 'none', border: '1px solid var(--line)', borderRadius: 100,
  padding: '4px 12px', fontSize: 12, fontWeight: 600, color: 'var(--text-dim)',
  cursor: 'pointer', fontFamily: 'inherit',
}

/* ------------------------------------------------------------------ */
/*  Generic toggle row — 44px tap target                                */
/* ------------------------------------------------------------------ */

function ToggleRow({ value, onChange, label, sub }: { value: boolean; onChange: (v: boolean) => void; label: string; sub?: string }) {
  return (
    <label
      style={{
        display: 'flex', alignItems: 'center', gap: 12, padding: '11px 12px', minHeight: 44, boxSizing: 'border-box',
        background: value ? 'color-mix(in srgb, var(--work) 12%, var(--bg))' : 'var(--bg)',
        border: `1px solid ${value ? 'color-mix(in srgb, var(--work) 45%, transparent)' : 'var(--line)'}`,
        borderRadius: 'var(--r-sm)', cursor: 'pointer', transition: 'background 0.15s, border-color 0.15s',
      }}
    >
      <input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)}
        style={{ width: 20, height: 20, accentColor: 'var(--work)', cursor: 'pointer', flexShrink: 0 }} />
      <span style={{ fontSize: 14, color: 'var(--text)', lineHeight: 1.3 }}>
        {label}{sub && <span style={{ color: 'var(--text-dim)' }}> — {sub}</span>}
      </span>
    </label>
  )
}

function TimeFields({ start, end, setStart, setEnd }: { start: string; end: string; setStart: (v: string) => void; setEnd: (v: string) => void }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
      <div>
        <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Start</label>
        <input type="time" value={start} onChange={e => setStart(e.target.value)} style={inputStyle} />
      </div>
      <div>
        <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>End</label>
        <input type="time" value={end} onChange={e => setEnd(e.target.value)} style={inputStyle} />
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Add-block form — time is OPTIONAL (§25.4), untimed by default        */
/* ------------------------------------------------------------------ */

export interface AddSubmit {
  title: string
  bucketId: string | null
  timed: boolean
  start: string
  end: string
  isMajor: boolean
  days: number[]   // empty = one-off; non-empty = recurring (requires a bucket)
  description: string
}

interface AddBlockFormProps {
  buckets: Bucket[]
  onSubmit: (p: AddSubmit) => Promise<void>
  onCancel: () => void
  /** Prefilled when the user tapped a slot on the timeline; blank = untimed. */
  initialStart?: string
  initialEnd?: string
  heading?: string
}

function AddBlockForm({ buckets, onSubmit, onCancel, initialStart = '', initialEnd = '', heading = 'Add to today' }: AddBlockFormProps) {
  const [title, setTitle]       = useState('')
  const [bucketId, setBucketId] = useState<string>('')
  const [description, setDescription] = useState('')
  const [startTime, setStartTime] = useState(initialStart)
  const [endTime, setEndTime]     = useState(initialEnd)
  const [isMajor, setIsMajor]     = useState(false)
  const [days, setDays]           = useState<number[]>([])  // repeat
  const [saving, setSaving]       = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)

  useEffect(() => { titleRef.current?.focus() }, [])

  const repeating = days.length > 0
  const needsBucket = repeating && !bucketId
  const toggleDay = (code: number) => setDays(d => d.includes(code) ? d.filter(x => x !== code) : [...d, code])
  // Auto-fill end to +1h when a start is entered (still editable)
  const onStart = (v: string) => { setStartTime(v); if (v && !endTime) setEndTime(addMinutes(v, 60)) }

  async function handleAdd() {
    if (!title.trim()) return
    if (needsBucket) return
    const s = startTime.trim()
    const e = s ? (endTime.trim() || addMinutes(s, 60)) : ''
    setSaving(true)
    try {
      await onSubmit({ title: title.trim(), bucketId: bucketId || null, timed: !!s, start: s, end: e, isMajor, days: [...days].sort(), description: description.trim() })
    } finally { setSaving(false) }
  }

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--line-strong)', borderRadius: 'var(--r-md)', padding: '18px 18px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Eyebrow style={{ marginBottom: 4 }}>{heading}</Eyebrow>

      <input ref={titleRef} value={title} onChange={e => setTitle(e.target.value)} placeholder="What is it?" maxLength={80} style={inputStyle} onKeyDown={e => e.key === 'Enter' && handleAdd()} />

      <select value={bucketId} onChange={e => setBucketId(e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
        <option value="">{repeating ? 'Pick a bucket (required to repeat)' : 'No bucket (external)'}</option>
        {buckets.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>

      <textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="Description / notes (optional)" maxLength={2000} rows={2}
        style={{ ...inputStyle, resize: 'vertical', minHeight: 56, lineHeight: 1.45 }} />

      {/* Time — always available, optional (blank = untimed to-do) */}
      <div>
        <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>
          Time (optional — leave blank for an untimed to-do)
        </label>
        <TimeFields start={startTime} end={endTime} setStart={onStart} setEnd={setEndTime} />
      </div>

      {/* Repeat — turns this into a recurring schedule-it sub-goal */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label style={{ fontSize: 11, color: 'var(--text-faint)' }}>Repeat</label>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {([
            { label: 'None', active: !repeating, on: () => setDays([]) },
            { label: 'Daily', active: sameSet(days, RECUR_DAILY), on: () => setDays([...RECUR_DAILY]) },
            { label: 'Weekdays', active: sameSet(days, RECUR_WEEKDAYS), on: () => setDays([...RECUR_WEEKDAYS]) },
          ]).map(p => (
            <button key={p.label} type="button" onClick={p.on}
              style={{ ...pillBtn, minHeight: 36, ...(p.active ? { borderColor: 'var(--work)', color: 'var(--text)', background: 'color-mix(in srgb, var(--work) 12%, var(--bg))' } : {}) }}>
              {p.label}
            </button>
          ))}
        </div>
        {repeating && (
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {WEEKDAYS_MON_FIRST.map(d => {
              const on = days.includes(d.code)
              return (
                <button key={d.code} type="button" onClick={() => toggleDay(d.code)}
                  style={{ ...pillBtn, padding: '6px 9px', minHeight: 36, ...(on ? { borderColor: 'var(--work)', color: 'var(--text)', background: 'color-mix(in srgb, var(--work) 14%, var(--bg))' } : {}) }}>
                  {d.short}
                </button>
              )
            })}
          </div>
        )}
        {needsBucket && <p style={{ fontSize: 12, color: 'var(--warm)', margin: 0 }}>Pick a bucket — repeating items live in a bucket.</p>}
      </div>

      {!repeating && <MajorToggleRow value={isMajor} onChange={setIsMajor} />}

      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
        <Button variant="primary" disabled={!title.trim() || saving || needsBucket} onClick={handleAdd} style={{ flex: 1 }}>
          {saving ? 'Adding…' : repeating ? 'Add repeating' : 'Add'}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

function MajorToggleRow({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return <ToggleRow value={value} onChange={onChange} label="Major task" sub="plan at week level" />
}

/* ------------------------------------------------------------------ */
/*  Inline edit form                                                    */
/* ------------------------------------------------------------------ */

interface InlineEditFormProps {
  block: RichBlock
  buckets: Bucket[]
  onSave: (params: EditBlockParams) => Promise<void>
  onCancel: () => void
  style?: CSSProperties
}

function InlineEditForm({ block, buckets, onSave, onCancel, style }: InlineEditFormProps) {
  const [title, setTitle]         = useState(block.title)
  const [bucketId, setBucketId]   = useState<string>(block.bucket_id ?? '')
  const [description, setDescription] = useState(block.description ?? '')
  const [timed, setTimed]         = useState(!!block.start_time)
  const [startTime, setStartTime] = useState(block.start_time ?? '09:00')
  const [endTime, setEndTime]     = useState(block.end_time ?? '10:00')
  const [isMajor, setIsMajor]     = useState(block.is_major)
  const [saving, setSaving]       = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)

  useEffect(() => { titleRef.current?.focus() }, [])

  async function handleSave() {
    if (!title.trim()) return
    if (timed && (!startTime || !endTime)) return
    setSaving(true)
    try {
      await onSave({ title: title.trim(), bucketId: bucketId || null, startTime: timed ? startTime : null, endTime: timed ? endTime : null, isMajor, description: description.trim() || null })
    } finally { setSaving(false) }
  }

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--line-strong)', borderRadius: 'var(--r-md)', padding: '14px 14px 12px', display: 'flex', flexDirection: 'column', gap: 8, ...style }}>
      <Eyebrow style={{ marginBottom: 2 }}>Edit</Eyebrow>

      <input ref={titleRef} value={title} onChange={e => setTitle(e.target.value)} placeholder="Title" maxLength={80} style={inputStyle} onKeyDown={e => e.key === 'Enter' && handleSave()} />

      <select value={bucketId} onChange={e => setBucketId(e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
        <option value="">No bucket</option>
        {buckets.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>

      <textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="Description / notes (optional)" maxLength={2000} rows={2}
        style={{ ...inputStyle, resize: 'vertical', minHeight: 52, lineHeight: 1.45 }} />

      <ToggleRow value={timed} onChange={setTimed} label="Set a time" sub={timed ? 'a timed block' : 'untimed to-do'} />
      {timed && <TimeFields start={startTime} end={endTime} setStart={setStartTime} setEnd={setEndTime} />}

      <MajorToggleRow value={isMajor} onChange={setIsMajor} />

      <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
        <Button variant="primary" disabled={!title.trim() || saving} onClick={handleSave} style={{ flex: 1 }}>{saving ? 'Saving…' : 'Save'}</Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  DayPage                                                             */
/* ------------------------------------------------------------------ */

export function DayPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const today = useToday()
  const clock = useClock()
  const nowMinutes = timeToMinutes(clock)

  const dateParam = params.get('date') ?? today
  const isToday = dateParam === today

  const { user } = useAuth()
  const blocksHook = useBlocks(dateParam)
  const dayPlan = useDayPlan(dateParam)
  const proposals = useProposals(dateParam)
  const buckets = useBuckets()

  const [committing, setCommitting] = useState(false)
  const unlocks = useUnlocks()

  /* The sheet is the one place actions live — a timeline block is too small to
     hold them, and hiding them behind hover/expand is what made this opaque. */
  type SheetState =
    | { mode: 'view'; block: RichBlock }
    | { mode: 'edit'; block: RichBlock }
    | { mode: 'add'; start: string; end: string }
    | null
  const [sheet, setSheet] = useState<SheetState>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const closeSheet = () => { setSheet(null); setConfirmDelete(false) }

  /* ?add=1 — from the quick log: open the untimed to-do form once, then drop
     the param so a refresh doesn't reopen it. */
  const addParam = params.get('add')
  useEffect(() => {
    if (addParam !== '1') return
    setSheet({ mode: 'add', start: '', end: '' })
    setParams(dateParam === today ? {} : { date: dateParam }, { replace: true })
  }, [addParam, dateParam, today, setParams])

  /* ?at=HH:MM — arriving from a tapped slot on the Week grid. Open the add form
     on that time once, then drop the param so a refresh doesn't reopen it. */
  const atParam = params.get('at')
  useEffect(() => {
    if (!atParam || !/^\d{2}:\d{2}$/.test(atParam)) return
    setSheet({ mode: 'add', start: atParam, end: addMinutes(atParam, 60) })
    setParams(dateParam === today ? {} : { date: dateParam }, { replace: true })
  }, [atParam, dateParam, today, setParams])

  // Keep the open sheet pointed at fresh data after a refetch (status changes,
  // edits) so it never shows a stale copy of the block.
  const sheetBlock = sheet && sheet.mode !== 'add'
    ? blocksHook.blocks.find(b => b.id === sheet.block.id) ?? null
    : null
  useEffect(() => {
    if (sheet && sheet.mode !== 'add' && !blocksHook.loading && !sheetBlock) closeSheet()
  }, [sheet, sheetBlock, blocksHook.loading])

  // Repeat selected → create a recurring schedule-it sub-goal under the bucket,
  // and drop today's occurrence in immediately if today matches.
  async function createRecurringSubGoal(p: AddSubmit) {
    if (!user || !p.bucketId) return
    const { data: cg } = await supabase
      .from('chief_goals').select('id')
      .eq('bucket_id', p.bucketId).eq('status', 'active').eq('is_primary', true)
      .maybeSingle()
    const durationMin = p.timed ? Math.max(15, timeToMinutes(p.end) - timeToMinutes(p.start)) : null
    const { data: sg } = await supabase.from('sub_goals').insert({
      user_id: user.id,
      bucket_id: p.bucketId,
      chief_goal_id: cg?.id ?? null,
      title: p.title,
      type: 'schedule_it',
      cadence_per_week: p.days.length,
      recurrence_days: p.days,
      recurrence_time: p.timed ? p.start : null,
      recurrence_duration_min: durationMin,
      data_source: 'manual',
      status: 'active',
    }).select('id').single()
    if (!sg) return

    // Place the task on EVERY chosen weekday across the horizon, right now —
    // set it once, it's on the calendar for all those days (no per-day commit).
    await materializeRecurrence({
      userId: user.id, subGoalId: sg.id, title: p.title, description: p.description || null,
      days: p.days, time: p.timed ? p.start : null, durationMin, fromDate: dateParam,
    })
  }

  async function handleAdd(p: AddSubmit) {
    if (p.days.length > 0 && p.bucketId) {
      await createRecurringSubGoal(p)
      blocksHook.refetch()
      proposals.refetch()
    } else {
      await blocksHook.addBlock({
        title: p.title, bucketId: p.bucketId,
        startTime: p.timed ? p.start : null, endTime: p.timed ? p.end : null,
        isMajor: p.isMajor, description: p.description || null,
      })
    }
    closeSheet()
  }

  // A single commit brings in any pre-included fixed-day recurrences too (§25.5)
  async function handleCommit() {
    setCommitting(true)
    try {
      await proposals.materializeFixedDay(dateParam)
      blocksHook.refetch()
      await dayPlan.commit()
      unlocks.refresh()   // a commit may be the one that earns Week zoom (§8)
    } finally { setCommitting(false) }
  }

  // Blocks an assistant created or moved (via the agent API) get marked on the
  // timeline. The second arg is a change key so marks refetch when blocks shift.
  const marks = useAgentMarks(dateParam, blocksHook.blocks.map(b => `${b.id}:${b.start_time}:${b.status}`).join('|'))
  const bucketById = Object.fromEntries(buckets.map(b => [b.id, b]))
  const isLoading = blocksHook.loading || dayPlan.loading

  const timedBlocks = blocksHook.blocks.filter(b => b.start_time)
  const untimedBlocks = blocksHook.blocks.filter(b => !b.start_time)
  const fixedDayCount = proposals.fixedDay.length

  /* Tapping an empty slot opens the add form already pointed at that time —
     the gesture every other calendar has, and the one this view was missing. */
  function openAddAt(startMin: number, endMin: number) {
    setSheet({ mode: 'add', start: minutesToTime(startMin), end: minutesToTime(endMin) })
  }

  const toggleDone = (block: RichBlock) =>
    blocksHook.setStatus(block.id, block.status === 'done' ? 'planned' : 'done')

  /* Untimed to-dos — a flat rail above the canvas, one tap to tick off. */
  function AnytimeCard({ block }: { block: RichBlock }) {
    const c = block.bucket_color ? accent(block.bucket_color) : 'var(--text-faint)'
    const bucket = block.bucket_id ? bucketById[block.bucket_id] : null
    return (
      <div
        className={`anytime-card ${block.status}`}
        style={{ '--c': c } as CSSProperties}
        onClick={() => setSheet({ mode: 'view', block })}
        role="button"
        tabIndex={0}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheet({ mode: 'view', block }) } }}
      >
        <button
          className={`tick ${block.status === 'done' ? 'on' : ''}`}
          onClick={e => { e.stopPropagation(); toggleDone(block) }}
          aria-pressed={block.status === 'done'}
          aria-label={block.status === 'done' ? `Mark ${block.title} not done` : `Mark ${block.title} done`}
        >✓</button>
        <div style={{ minWidth: 0 }}>
          {bucket && <div className="bk">{bucket.name}</div>}
          <div className="bt">{block.title}</div>
        </div>
      </div>
    )
  }

  /* Minutes planned and done per bucket, from timed blocks on this day */
  const splitMap: Record<string, { id: string; name: string; color: string; planned: number; done: number }> = {}
  for (const b of timedBlocks) {
    if (!b.bucket_id || !b.bucket_color || !b.end_time || b.status === 'moved') continue
    const min = Math.max(0, timeToMinutes(b.end_time) - timeToMinutes(b.start_time!))
    const row = (splitMap[b.bucket_id] ??= { id: b.bucket_id, name: b.bucket_name ?? 'Bucket', color: b.bucket_color, planned: 0, done: 0 })
    row.planned += min
    if (b.status === 'done') row.done += min
  }
  const byBucket = Object.values(splitMap).sort((x, y) => y.planned - x.planned)
  const maxPlanned = Math.max(1, ...byBucket.map(r => r.planned))

  return (
    <AppShell>
      <DayStrip
        date={dateParam}
        today={today}
        refreshKey={blocksHook.blocks.length}
        onSelect={d => setParams(d === today ? {} : { date: d })}
      />

      <div className="cal-dayhead">
        <h2>{new Date(dateParam + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
        {!isLoading && (
          <span>
            {blocksHook.blocks.length === 0 ? 'Nothing planned' : `${blocksHook.blocks.length} planned`}
            {dayPlan.isCommitted && ' · committed'}
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="td-card td-loading" aria-busy="true">Loading…</div>
      ) : (
        <div className="cal-cols">
          {/* The time canvas */}
          <section className="cal-canvas td-card" aria-label="Schedule">
            <p className="cal-hint">Tap a gap to plan it · drag <span aria-hidden="true">⠿</span> to move · drag the bottom edge to change length</p>
            <DayTimeline
              blocks={timedBlocks}
              bucketById={bucketById}
              nowMin={isToday ? nowMinutes : null}
              selectedId={sheet && sheet.mode !== 'add' ? sheet.block.id : null}
              onSelect={block => setSheet({ mode: 'view', block })}
              onMove={(block, startMin) => blocksHook.moveBlock(block, startMin)}
              onResize={(block, endMin) => blocksHook.resizeBlock(block, endMin)}
              onCreateAt={openAddAt}
              agentCreated={marks.created}
              ghosts={marks.moved}
            />
            {blocksHook.blocks.length === 0 && fixedDayCount === 0 && (
              <p className="cal-empty">Nothing planned {isToday ? 'today' : 'for this day'}. Tap any time above to put something there.</p>
            )}
          </section>

          <aside className="cal-side">
            {/* Commit: also brings in pre-included recurrences */}
            {!dayPlan.isCommitted && (blocksHook.blocks.length > 0 || fixedDayCount > 0) && (
              <div className="td-card cal-commit">
                <div>
                  <strong>{blocksHook.blocks.length} item{blocksHook.blocks.length === 1 ? '' : 's'} planned</strong>
                  <span>{fixedDayCount > 0 ? `${fixedDayCount} recurring will be added when you commit.` : 'Commit to lock it in.'}</span>
                </div>
                <Button variant="primary" onClick={handleCommit} disabled={committing}>
                  {committing ? 'Committing…' : 'Commit day'}
                </Button>
              </div>
            )}

            {/* Anytime today: untimed to-dos */}
            <section className="td-card cal-anytime" aria-labelledby="cal-anytime-h">
              <div className="td-card-head"><h2 id="cal-anytime-h">Anytime {isToday ? 'today' : 'this day'}</h2></div>
              {untimedBlocks.length > 0 && (
                <div className="cal-anytime-list">
                  {untimedBlocks.map(b => <AnytimeCard key={b.id} block={b} />)}
                </div>
              )}
              <button className="cal-add" onClick={() => setSheet({ mode: 'add', start: '', end: '' })}>
                <Icon name="plus" size={16} /> Add a to-do
              </button>
            </section>

            {/* Time per bucket */}
            {byBucket.length > 0 && (
              <section className="td-card cal-split" aria-labelledby="cal-split-h">
                <div className="td-card-head"><h2 id="cal-split-h">By bucket</h2></div>
                <ul>
                  {byBucket.map(r => (
                    <li key={r.id} style={{ '--c': accent(r.color) } as CSSProperties}>
                      <div className="cal-split-row">
                        <span className="name">{r.name}</span>
                        <span className="val">{fmtMinutes(r.done)} of {fmtMinutes(r.planned)}</span>
                      </div>
                      <div className="cal-split-bar" aria-hidden="true">
                        <i className="plan" style={{ width: `${(r.planned / maxPlanned) * 100}%` }} />
                        <i className="done" style={{ width: `${(r.done / maxPlanned) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        </div>
      )}

      {/* ---- Sheet: the block's actions, and the add/edit forms ---- */}
      <Sheet open={!!sheet} onClose={closeSheet} title="Block">
        {sheet?.mode === 'add' && (
          <AddBlockForm
            buckets={buckets}
            onSubmit={handleAdd}
            onCancel={closeSheet}
            initialStart={sheet.start}
            initialEnd={sheet.end}
            heading={sheet.start ? `Plan ${formatTime(sheet.start)}` : 'Add an untimed to-do'}
          />
        )}

        {sheet?.mode === 'edit' && sheetBlock && (
          <InlineEditForm
            block={sheetBlock}
            buckets={buckets}
            onSave={async p => { await blocksHook.editBlock(sheetBlock, p); closeSheet() }}
            onCancel={() => setSheet({ mode: 'view', block: sheetBlock })}
          />
        )}

        {sheet?.mode === 'view' && sheetBlock && (
          <BlockDetail
            block={sheetBlock}
            bucket={sheetBlock.bucket_id ? bucketById[sheetBlock.bucket_id] ?? null : null}
            confirmDelete={confirmDelete}
            onSetStatus={status => { blocksHook.setStatus(sheetBlock.id, status); closeSheet() }}
            onEdit={() => setSheet({ mode: 'edit', block: sheetBlock })}
            onCarry={async () => { await blocksHook.carryBlock(sheetBlock, isoOffset(dateParam, 1)); closeSheet() }}
            onAskDelete={() => setConfirmDelete(true)}
            onCancelDelete={() => setConfirmDelete(false)}
            onDelete={async () => { await blocksHook.dropBlock(sheetBlock); closeSheet() }}
          />
        )}
      </Sheet>

      {!isToday && (
        <div style={{ marginTop: 32, textAlign: 'center' }}>
          <button onClick={() => navigate('/now')} style={{ background: 'none', border: 'none', color: 'var(--text-dim)', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>← Back to Now</button>
        </div>
      )}
    </AppShell>
  )
}

/* ------------------------------------------------------------------ */
/*  Block detail — what a timeline block is too small to show           */
/* ------------------------------------------------------------------ */

interface BlockDetailProps {
  block: RichBlock
  bucket: Bucket | null
  confirmDelete: boolean
  onSetStatus: (status: BlockStatus) => void
  onEdit: () => void
  onCarry: () => void
  onAskDelete: () => void
  onCancelDelete: () => void
  onDelete: () => void
}

function BlockDetail({
  block, bucket, confirmDelete,
  onSetStatus, onEdit, onCarry, onAskDelete, onCancelDelete, onDelete,
}: BlockDetailProps) {
  const c = block.bucket_color ? accent(block.bucket_color) : 'var(--text-faint)'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        {bucket && (
          <div style={{ fontSize: 10, color: c, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 4 }}>
            {bucket.name}
          </div>
        )}
        <div style={{ fontFamily: 'var(--font-voice)', fontSize: 22, fontWeight: 500, lineHeight: 1.2 }}>
          {block.title}
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
          {formatTimeRange(block.start_time, block.end_time)}
          {block.is_major && ' · Major'}
          {block.status === 'done' && ' · Done'}
          {block.status === 'missed' && ' · Missed'}
        </div>
        {block.rollover_count > 0 && (
          <div style={{ fontSize: 12, color: 'var(--warm)', marginTop: 6 }}>
            Carried {block.rollover_count} time{block.rollover_count === 1 ? '' : 's'}.
          </div>
        )}
      </div>

      {block.description && (
        <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {block.description}
        </div>
      )}

      {/* Primary: how it went. Any logged status can be undone back to planned. */}
      {block.status === 'planned' ? (
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="primary" onClick={() => onSetStatus('done')} style={{ flex: 1 }}>Done ✓</Button>
          <Button onClick={() => onSetStatus('missed')} style={{ flex: 1 }}>Missed</Button>
        </div>
      ) : (
        <Button onClick={() => onSetStatus('planned')}>Undo — back to planned</Button>
      )}

      {/* Secondary */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 12 }}>
        <button onClick={onEdit} className="blk-act">Edit</button>
        <button onClick={onCarry} className="blk-act">Push to tomorrow →</button>
        {confirmDelete ? (
          <>
            <span style={{ fontSize: 11.5, color: 'var(--text-faint)', alignSelf: 'center' }}>Drop it?</span>
            <button onClick={onDelete} className="blk-act" style={{ color: 'var(--warm)', borderColor: 'var(--warm)' }}>Yes, drop</button>
            <button onClick={onCancelDelete} className="blk-act">Keep</button>
          </>
        ) : (
          <button onClick={onAskDelete} className="blk-act" style={{ color: 'var(--text-faint)' }}>Delete</button>
        )}
      </div>
    </div>
  )
}

/** 90 → "1 h 30", 45 → "45 min" */
function fmtMinutes(min: number): string {
  const h = Math.floor(min / 60), m = min % 60
  if (!h) return `${m} min`
  return m ? `${h} h ${m}` : `${h} h`
}
