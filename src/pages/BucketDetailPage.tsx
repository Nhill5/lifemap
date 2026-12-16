/* Bucket detail (/buckets/:id), reached by tapping a bucket on the Buckets
 * screen. Top to bottom: the chief-goal hero (outcome needle, weekly inputs,
 * 14-day consistency, fill vessel), supporting goals, achieved history, steps,
 * links to workouts and notes, track-it meters, schedule-it and track-it
 * sub-goals, and "Retire this bucket". Most data comes from useBucketDetail;
 * proposals (useProposals) power the "Schedule today" buttons. */
import { useState, type CSSProperties } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { StepsSection } from '@/components/goals/StepsSection'
import { BucketVessel } from '@/components/ui/BucketVessel'
import { useBucketFills } from '@/hooks/useBucketFills'
import { BackBar } from '@/components/layout/BackBar'
import { Button } from '@/components/ui/Button'
import { Eyebrow } from '@/components/ui/Eyebrow'
import { MeterTile, type MeterData } from '@/components/ui/MeterTile'
import { useBucketDetail, GOAL_SOFT_CAP, type ChiefGoalParams, type SubGoalParams } from '@/hooks/useBucketDetail'
import { useProposals, type Proposal } from '@/hooks/useProposals'
import { useBucketAdmin } from '@/hooks/useBucketAdmin'
import { useChiefGoalProgress } from '@/hooks/useChiefGoalProgress'
import { useConsistency } from '@/hooks/useConsistency'
import { useToday } from '@/hooks/useToday'
import { computePace } from '@/lib/pace'
import { stateLabel } from '@/lib/accent'
import { formatTime, timeToMinutes, addMinutes } from '@/hooks/useClock'
import { WEEKDAYS_MON_FIRST, RECUR_DAILY, RECUR_WEEKDAYS } from '@/lib/week'
import { isPastDeadline, achievedLine, pastDeadlineLine } from '@/lib/goalLifecycle'
import { celebrationFor } from '@/lib/celebrate'
import { useCelebration } from '@/contexts/CelebrationContext'

/** Order-insensitive equality for weekday lists (same helper as DayPage). */
function sameSet(a: number[], b: number[]) {
  return a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i])
}

/** Human label for a schedule-it sub-goal's recurrence. */
function recurLabel(sub: SubGoal): string {
  const d = sub.recurrence_days
  if (!d || d.length === 0) return `${sub.cadence_per_week ?? 0}×/wk`
  const base = sameSet(d, RECUR_DAILY) ? 'Daily'
    : sameSet(d, RECUR_WEEKDAYS) ? 'Weekdays'
    : WEEKDAYS_MON_FIRST.filter(w => d.includes(w.code)).map(w => w.short).join(', ')
  return sub.recurrence_time ? `${base} · ${formatTime(sub.recurrence_time.slice(0, 5))}` : `${base} · untimed`
}
import type { ChiefGoal, SubGoal, SubGoalType } from '@/types'

/* ------------------------------------------------------------------ */
/*  Shared input style                                                  */
/* ------------------------------------------------------------------ */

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
/*  Two-tap confirm pill: first tap arms it, second tap acts.           */
/*  Used for "achieved", which fires a celebration and can't be undone. */
/* ------------------------------------------------------------------ */

function ConfirmPill({ label, confirmLabel, color, onConfirm }: {
  label: string
  confirmLabel: string
  color: string
  onConfirm: () => void
}) {
  const [armed, setArmed] = useState(false)
  return (
    <button
      onClick={() => { if (armed) { setArmed(false); onConfirm() } else setArmed(true) }}
      onBlur={() => setArmed(false)}
      style={{ ...pillBtn, color, borderColor: color, ...(armed ? { background: `color-mix(in srgb, ${color} 14%, transparent)` } : {}) }}
    >
      {armed ? confirmLabel : label}
    </button>
  )
}

/* ------------------------------------------------------------------ */
/*  Chief-goal editor                                                   */
/* ------------------------------------------------------------------ */

/* One form for every goal: edit the chief, add or edit a supporting goal, or
 * replace one (pass chiefGoal={null} to start blank). Target, baseline and
 * deadline are optional; they feed the pace math in lib/pace.ts. */
function ChiefGoalEditor({
  chiefGoal, color, onSave, onCancel, heading = 'Chief goal', cta = 'Save chief goal',
}: {
  chiefGoal: ChiefGoal | null
  color: string
  onSave: (p: ChiefGoalParams) => Promise<void>
  onCancel: () => void
  /** eyebrow text — differs for the chief hero vs. a supporting goal */
  heading?: string
  cta?: string
}) {
  const [title, setTitle]       = useState(chiefGoal?.title ?? '')
  const [target, setTarget]     = useState(chiefGoal?.target_value?.toString() ?? '')
  const [unit, setUnit]         = useState(chiefGoal?.target_unit ?? '')
  const [baseline, setBaseline] = useState(chiefGoal?.baseline_value?.toString() ?? '')
  const [deadline, setDeadline] = useState(chiefGoal?.deadline ?? '')
  const [saving, setSaving]     = useState(false)

  async function save() {
    if (!title.trim()) return
    setSaving(true)
    try {
      await onSave({
        title: title.trim(),
        targetValue: target.trim() === '' ? null : Number(target),
        targetUnit: unit.trim() || null,
        baselineValue: baseline.trim() === '' ? null : Number(baseline),
        deadline: deadline || null,
      })
    } finally { setSaving(false) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Eyebrow>{heading}</Eyebrow>
      <input
        value={title}
        onChange={e => setTitle(e.target.value)}
        placeholder="The outcome you're working toward"
        maxLength={120}
        autoFocus
        style={inputStyle}
      />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div>
          <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Target value</label>
          <input type="number" inputMode="decimal" value={target} onChange={e => setTarget(e.target.value)} placeholder="e.g. 180" style={inputStyle} />
        </div>
        <div>
          <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Unit</label>
          <input value={unit} onChange={e => setUnit(e.target.value)} placeholder="lbs, $, …" maxLength={16} style={inputStyle} />
        </div>
        <div>
          <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Baseline (start)</label>
          <input type="number" inputMode="decimal" value={baseline} onChange={e => setBaseline(e.target.value)} placeholder="e.g. 220" style={inputStyle} />
        </div>
        <div>
          <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Deadline</label>
          <input type="date" value={deadline} onChange={e => setDeadline(e.target.value)} style={inputStyle} />
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button variant="primary" disabled={!title.trim() || saving} onClick={save} style={{ flex: 1, '--c': color } as CSSProperties}>
          {saving ? 'Saving…' : cta}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Outcome needle — the chief-goal pace tracker (PR #9)                */
/* ------------------------------------------------------------------ */

function OutcomeBlock({ goal, color, today, compact = false }: {
  goal: ChiefGoal; color: string; today: string
  /** collapsed: just the needle + pace read, no logging input */
  compact?: boolean
}) {
  const { entries, logValue } = useChiefGoalProgress(goal.id)
  const pace = computePace(goal, entries, today)
  const [val, setVal] = useState('')
  const [saving, setSaving] = useState(false)

  async function log() {
    if (val.trim() === '') return
    setSaving(true)
    try {
      await logValue(today, Number(val))
      setVal('')
    } finally { setSaving(false) }
  }

  const accentColor = pace.hasData ? (pace.onPace ? color : 'var(--warm)') : 'var(--text-faint)'

  // Collapsed row inside "Also working on" — same hook instance, so expanding
  // costs no extra fetch.
  if (compact) {
    return (
      <div style={{ marginTop: 6 }}>
        <div className="bd-bar" style={{ position: 'relative', height: 4 }}>
          <i style={{ width: `${pace.pct}%`, background: accentColor }} />
          {pace.hasData && (
            <span style={{
              position: 'absolute', top: -2, bottom: -2, left: `${pace.expectedPct}%`,
              width: 2, background: 'var(--text-faint)', opacity: 0.6, borderRadius: 2,
            }} />
          )}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 5 }}>
          {pace.hasData
            ? <>{pace.pct}% there · <span style={{ color: accentColor, fontWeight: 600 }}>{pace.label}</span></>
            : 'No readings logged yet'}
        </div>
      </div>
    )
  }

  return (
    <div style={{ marginTop: 4, marginBottom: 18 }}>
      {pace.nudge ? (
        <p style={{ fontSize: 13, color: 'var(--text-faint)', margin: '0 0 12px', lineHeight: 1.45 }}>
          {pace.nudge}
        </p>
      ) : (
        <>
          <div style={{ fontSize: 13, fontWeight: 600, color: accentColor, marginBottom: 8 }}>
            {pace.label}
          </div>

          {/* Needle: progress fill + faint "should be here" marker */}
          <div className="bd-bar" style={{ position: 'relative' }}>
            <i style={{ width: `${pace.pct}%`, background: accentColor }} />
            <span
              title="Where a straight line to the deadline would put you"
              style={{
                position: 'absolute', top: -2, bottom: -2, left: `${pace.expectedPct}%`,
                width: 2, background: 'var(--text-faint)', opacity: 0.7, borderRadius: 2,
              }}
            />
          </div>

          <div className="bd-pace-note" style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            <span>
              {pace.current != null ? `Now ${pace.current}${pace.unit ? ` ${pace.unit}` : ''}` : '—'}
              {' · '}{pace.pct}% there
            </span>
            <span style={{ color: 'var(--text-faint)' }}>baseline {pace.baseline} → {pace.target}</span>
          </div>
          {pace.detail && (
            <p style={{ fontSize: 13, color: 'var(--text-dim)', margin: '8px 0 0', lineHeight: 1.45 }}>
              {pace.detail}
            </p>
          )}
        </>
      )}

      {/* Manual entry */}
      <div style={{ display: 'flex', gap: 8, marginTop: 12, maxWidth: 320 }}>
        <input
          type="number"
          inputMode="decimal"
          value={val}
          onChange={e => setVal(e.target.value)}
          placeholder={pace.current != null ? `Today's value (now ${pace.current})` : "Today's value"}
          style={inputStyle}
          onKeyDown={e => e.key === 'Enter' && log()}
        />
        <Button size="sm" variant="primary" disabled={val.trim() === '' || saving} onClick={log}>
          {saving ? '…' : 'Log'}
        </Button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Supporting goal row — collapsed needle, expands to the full outcome  */
/* ------------------------------------------------------------------ */

function SupportingGoalRow({
  goal, color, today, onMakeChief, onEdit, onRemove, onAchieve, onReplace,
}: {
  goal: ChiefGoal
  color: string
  today: string
  onMakeChief: () => void
  onEdit: () => void
  onRemove: () => void
  onAchieve: () => void
  onReplace: () => void
}) {
  const pastDeadline = isPastDeadline(goal, today)
  // A goal whose date has passed opens by default, so the choice is visible.
  const [open, setOpen] = useState(pastDeadline)

  return (
    <div
      style={{
        background: 'var(--surface)', border: '1px solid var(--line)',
        borderRadius: 'var(--r-md)', padding: '12px 14px',
      }}
    >
      <button
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        style={{
          background: 'none', border: 'none', padding: 0, width: '100%',
          display: 'flex', alignItems: 'baseline', justifyContent: 'space-between',
          gap: 10, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
        }}
      >
        <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>{goal.title}</span>
        <span style={{ fontSize: 11, color: 'var(--text-faint)', flexShrink: 0 }}>
          {goal.deadline ? goal.deadline : ''}{open ? '  \u2212' : '  +'}
        </span>
      </button>

      <OutcomeBlock goal={goal} color={color} today={today} compact={!open} />

      {open && pastDeadline && goal.deadline && (
        <p style={{ fontSize: 13, color: 'var(--warm)', margin: '0 0 10px', lineHeight: 1.45 }}>
          {pastDeadlineLine(goal.deadline)}
        </p>
      )}

      {open && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
          <ConfirmPill label="Achieved" confirmLabel="Tap again — you did it?" color={color} onConfirm={onAchieve} />
          <button onClick={onMakeChief} style={pillBtn}>Make chief</button>
          <button onClick={onEdit} style={pillBtn}>{pastDeadline ? 'Extend' : 'Edit'}</button>
          <button onClick={onReplace} style={pillBtn}>Replace</button>
          <button onClick={onRemove} style={{ ...pillBtn, color: 'var(--warm)' }}>{pastDeadline ? 'Let it go' : 'Remove'}</button>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Achieved — the bucket's achievements history (§23)                  */
/* ------------------------------------------------------------------ */

function AchievedList({ goals, color }: { goals: ChiefGoal[]; color: string }) {
  if (goals.length === 0) return null
  return (
    <div style={{ marginTop: 20 }}>
      <Eyebrow style={{ marginBottom: 10, display: 'block' }}>Achieved</Eyebrow>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {goals.map(g => (
          <div key={g.id} style={{ display: 'flex', alignItems: 'baseline', gap: 10, fontSize: 14 }}>
            <span style={{ color, fontSize: 12 }}>✦</span>
            <span style={{ fontWeight: 600 }}>{g.title}</span>
            {g.achieved_at && (
              <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-faint)' }}>
                {new Date(g.achieved_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Sub-goal form (add / edit)                                          */
/* ------------------------------------------------------------------ */

/* Schedule-it inputs either repeat on fixed weekdays (recurrence_days, cadence
 * = number of days) or float as "N times per week" for you to place at
 * planning time. Track-it inputs get a daily target and unit instead. */
function SubGoalForm({
  initial, onSave, onCancel, goals,
}: {
  initial: SubGoal | null
  onSave: (p: SubGoalParams) => Promise<void>
  onCancel: () => void
  /** active goals in this bucket — the input can be tied to the one it serves */
  goals: ChiefGoal[]
}) {
  const [type, setType]       = useState<SubGoalType>(initial?.type ?? 'schedule_it')
  const [title, setTitle]     = useState(initial?.title ?? '')
  const [cadence, setCadence] = useState(initial?.cadence_per_week?.toString() ?? '3')
  const [target, setTarget]   = useState(initial?.daily_target?.toString() ?? '')
  const [unit, setUnit]       = useState(initial?.target_unit ?? '')
  const [days, setDays]       = useState<number[]>(initial?.recurrence_days ?? [])
  const [repeatTime, setRepeatTime] = useState(initial?.recurrence_time?.slice(0, 5) ?? '')
  const [repeatEnd, setRepeatEnd]   = useState(
    initial?.recurrence_time ? addMinutes(initial.recurrence_time.slice(0, 5), initial.recurrence_duration_min ?? 60) : '',
  )
  const [saving, setSaving]   = useState(false)
  // Default a new input to the chief goal; keep an existing link on edit.
  const [goalId, setGoalId]   = useState<string | null>(
    initial ? initial.chief_goal_id : (goals.find(g => g.is_primary)?.id ?? null),
  )

  const fixedDay = days.length > 0
  const toggleDay = (code: number) => setDays(d => d.includes(code) ? d.filter(x => x !== code) : [...d, code])

  async function save() {
    if (!title.trim()) return
    setSaving(true)
    try {
      const recurrenceTime = type === 'schedule_it' && repeatTime ? repeatTime : null
      const recurrenceDurationMin = recurrenceTime
        ? (repeatEnd ? Math.max(15, timeToMinutes(repeatEnd) - timeToMinutes(repeatTime)) : 60)
        : null
      await onSave({
        title: title.trim(),
        type,
        // fixed-day recurrence implies a weekly cadence = number of days
        cadencePerWeek: type === 'schedule_it' ? (fixedDay ? days.length : (cadence.trim() === '' ? null : Number(cadence))) : null,
        dailyTarget: type === 'track_it' ? (target.trim() === '' ? null : Number(target)) : null,
        targetUnit: type === 'track_it' ? (unit.trim() || null) : null,
        recurrenceDays: type === 'schedule_it' && fixedDay ? [...days].sort() : null,
        recurrenceTime,
        recurrenceDurationMin,
        chiefGoalId: goalId,
      })
    } finally { setSaving(false) }
  }

  return (
    <div
      style={{
        background: 'var(--surface)', border: '1px solid var(--line-strong)',
        borderRadius: 'var(--r-md)', padding: '14px', display: 'flex',
        flexDirection: 'column', gap: 10, marginTop: 8,
      }}
    >
      <Eyebrow>{initial ? 'Edit sub-goal' : 'New sub-goal'}</Eyebrow>

      {/* Which outcome does this input serve? Only worth asking past one goal. */}
      {goals.length > 1 && (
        <div>
          <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>
            Serves which goal
          </label>
          <select
            value={goalId ?? ''}
            onChange={e => setGoalId(e.target.value || null)}
            style={{ ...inputStyle, appearance: 'none' }}
          >
            <option value="">Bucket-level (no specific goal)</option>
            {goals.map(g => (
              <option key={g.id} value={g.id}>
                {g.title}{g.is_primary ? ' · chief' : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Type toggle */}
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          onClick={() => setType('schedule_it')}
          style={{ ...pillBtn, flex: 1, padding: '9px 12px', minHeight: 40,
            ...(type === 'schedule_it' ? { borderColor: 'var(--work)', color: 'var(--text)', background: 'color-mix(in srgb, var(--work) 12%, var(--bg))' } : {}) }}
        >
          Schedule-it
        </button>
        <button
          onClick={() => setType('track_it')}
          style={{ ...pillBtn, flex: 1, padding: '9px 12px', minHeight: 40,
            ...(type === 'track_it' ? { borderColor: 'var(--fitness)', color: 'var(--text)', background: 'color-mix(in srgb, var(--fitness) 12%, var(--bg))' } : {}) }}
        >
          Track-it
        </button>
      </div>
      <p style={{ fontSize: 12, color: 'var(--text-faint)', margin: 0, lineHeight: 1.4 }}>
        {type === 'schedule_it'
          ? 'Becomes calendar blocks on a weekly cadence (e.g. gym 4×/week).'
          : 'Becomes a daily meter with a target (e.g. 190g protein/day).'}
      </p>

      <input
        value={title}
        onChange={e => setTitle(e.target.value)}
        placeholder={type === 'schedule_it' ? 'e.g. Strength training' : 'e.g. Protein'}
        maxLength={80}
        autoFocus
        style={inputStyle}
      />

      {type === 'schedule_it' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Time — always available, optional */}
          <label style={{ fontSize: 11, color: 'var(--text-faint)' }}>Time (optional — leave blank for an untimed to-do)</label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <input
              type="time" aria-label="Start time" value={repeatTime}
              onChange={e => { setRepeatTime(e.target.value); if (e.target.value && !repeatEnd) setRepeatEnd(addMinutes(e.target.value, 60)) }}
              style={inputStyle}
            />
            <input
              type="time" aria-label="End time" value={repeatEnd} disabled={!repeatTime}
              onChange={e => setRepeatEnd(e.target.value)}
              style={{ ...inputStyle, opacity: repeatTime ? 1 : 0.5 }}
            />
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Start · End</div>

          {/* Repeat presets */}
          <label style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 4 }}>Repeat on</label>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {([
              { label: 'None', active: !fixedDay, on: () => setDays([]) },
              { label: 'Daily', active: sameSet(days, RECUR_DAILY), on: () => setDays([...RECUR_DAILY]) },
              { label: 'Weekdays', active: sameSet(days, RECUR_WEEKDAYS), on: () => setDays([...RECUR_WEEKDAYS]) },
            ]).map(p => (
              <button key={p.label} onClick={p.on}
                style={{ ...pillBtn, minHeight: 36, ...(p.active ? { borderColor: 'var(--work)', color: 'var(--text)', background: 'color-mix(in srgb, var(--work) 12%, var(--bg))' } : {}) }}>
                {p.label}
              </button>
            ))}
          </div>

          {/* Day chips (Monday-first display; canonical 0=Sun..6=Sat codes) — tap = Custom */}
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {WEEKDAYS_MON_FIRST.map(d => {
              const on = days.includes(d.code)
              return (
                <button key={d.code} onClick={() => toggleDay(d.code)}
                  style={{ ...pillBtn, padding: '6px 9px', minHeight: 36,
                    ...(on ? { borderColor: 'var(--work)', color: 'var(--text)', background: 'color-mix(in srgb, var(--work) 14%, var(--bg))' } : {}) }}>
                  {d.short}
                </button>
              )
            })}
          </div>

          {!fixedDay && (
            <div>
              <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Times per week (flexible — choose days at planning)</label>
              <input type="number" inputMode="numeric" min={1} max={21} value={cadence} onChange={e => setCadence(e.target.value)} style={inputStyle} />
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div>
            <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Daily target</label>
            <input type="number" inputMode="decimal" value={target} onChange={e => setTarget(e.target.value)} placeholder="e.g. 190" style={inputStyle} />
          </div>
          <div>
            <label style={{ fontSize: 11, color: 'var(--text-faint)', display: 'block', marginBottom: 4 }}>Unit</label>
            <input value={unit} onChange={e => setUnit(e.target.value)} placeholder="g, oz, min…" maxLength={16} style={inputStyle} />
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <Button variant="primary" disabled={!title.trim() || saving} onClick={save} style={{ flex: 1 }}>
          {saving ? 'Saving…' : initial ? 'Save' : 'Add sub-goal'}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Schedule-it row                                                     */
/* ------------------------------------------------------------------ */

function ScheduleRow({
  sub, scheduled, done, proposal, onEdit, onDelete, onScheduleToday,
}: {
  sub: SubGoal
  scheduled: number
  done: number
  proposal: Proposal | undefined
  onEdit: () => void
  onDelete: () => void
  onScheduleToday: (p: Proposal) => void
}) {
  const [confirmDel, setConfirmDel] = useState(false)

  return (
    <div style={rowStyle}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, fontSize: 14 }}>{sub.title}</div>
        <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
          {recurLabel(sub)} · {done} done, {scheduled} scheduled this week
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {proposal && (
          <button onClick={() => onScheduleToday(proposal)} style={{ ...pillBtn, color: 'var(--text)', borderColor: 'var(--work)' }}>
            Schedule today →
          </button>
        )}
        <button onClick={onEdit} style={pillBtn}>Edit</button>
        {confirmDel ? (
          <>
            <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>Remove?</span>
            <button onClick={() => { setConfirmDel(false); onDelete() }} style={{ ...pillBtn, color: 'var(--warm)' }}>Yes</button>
            <button onClick={() => setConfirmDel(false)} style={pillBtn}>No</button>
          </>
        ) : (
          <button onClick={() => setConfirmDel(true)} style={{ ...pillBtn, color: 'var(--text-faint)' }}>Delete</button>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  Track-it row                                                        */
/* ------------------------------------------------------------------ */

function TrackRow({
  sub, onEdit, onDelete,
}: {
  sub: SubGoal
  onEdit: () => void
  onDelete: () => void
}) {
  const [confirmDel, setConfirmDel] = useState(false)
  return (
    <div style={rowStyle}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, fontSize: 14 }}>{sub.title}</div>
        <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
          {sub.daily_target != null
            ? `${sub.daily_target}${sub.target_unit ? ` ${sub.target_unit}` : ''} / day`
            : 'No daily target set'}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
        <button onClick={onEdit} style={pillBtn}>Edit</button>
        {confirmDel ? (
          <>
            <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>Remove?</span>
            <button onClick={() => { setConfirmDel(false); onDelete() }} style={{ ...pillBtn, color: 'var(--warm)' }}>Yes</button>
            <button onClick={() => setConfirmDel(false)} style={pillBtn}>No</button>
          </>
        ) : (
          <button onClick={() => setConfirmDel(true)} style={{ ...pillBtn, color: 'var(--text-faint)' }}>Delete</button>
        )}
      </div>
    </div>
  )
}

const rowStyle: CSSProperties = {
  display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12,
  background: 'var(--surface)', border: '1px solid var(--line)',
  borderRadius: 'var(--r-md)', padding: '12px 14px',
}

/* ------------------------------------------------------------------ */
/*  Page                                                                */
/* ------------------------------------------------------------------ */

export function BucketDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const today = useToday()
  const detail = useBucketDetail(id)
  const proposals = useProposals(today)
  const { result: consistency } = useConsistency()

  const [editingChief, setEditingChief] = useState(false)
  const [addingSub, setAddingSub]       = useState(false)
  const [editingSubId, setEditingSubId] = useState<string | null>(null)
  const [addingGoal, setAddingGoal]     = useState(false)
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null)
  const [confirmArchive, setConfirmArchive] = useState(false)
  /** id of the goal being replaced; the editor opens in its place */
  const [replacingId, setReplacingId] = useState<string | null>(null)
  /** title of a chief goal just achieved, for the "victory lap" empty state */
  const [justAchieved, setJustAchieved] = useState<string | null>(null)
  const admin = useBucketAdmin()
  const { celebrate } = useCelebration()

  const { bucket, chiefGoal, goals, supportingGoals, subGoals, loading } = detail
  const color = bucket ? `var(--${bucket.color})` : 'var(--text-faint)'
  const { fills } = useBucketFills()
  const fillRow = fills.find(r => r.bucket.id === id) ?? null

  if (loading) {
    return (
      <AppShell>
        <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-faint)' }}>
          Loading…
        </div>
      </AppShell>
    )
  }

  if (!bucket) {
    return (
      <AppShell>
        <BackBar to="/buckets" label="Buckets" />
        <div style={{ textAlign: 'center', marginTop: 48, color: 'var(--text-faint)' }}>Bucket not found.</div>
      </AppShell>
    )
  }

  const scheduleSubs = subGoals.filter(s => s.type === 'schedule_it')
  const trackSubs    = subGoals.filter(s => s.type === 'track_it')

  // Weekly input adherence for the hero bar
  const target = scheduleSubs.reduce((sum, s) => sum + (s.cadence_per_week ?? 0), 0)
  const doneTotal = scheduleSubs.reduce((sum, s) => sum + (detail.weekDone[s.id] ?? 0), 0)
  const adherence = target > 0 ? Math.min(100, Math.round((doneTotal / target) * 100)) : 0

  // Proposals keyed by sub-goal for the "Schedule today" buttons
  const proposalBySub: Record<string, Proposal> = {}
  for (const p of proposals.proposals) proposalBySub[p.subGoalId] = p

  // Track-it meters from today's logs. A numeric value fills against the daily
  // target; with no value, a hit/close/miss rating stands in (100/60/0%).
  const meters: MeterData[] = trackSubs.map(s => {
    const log = detail.trackToday[s.id]
    const tgt = s.daily_target ?? 0
    const value = log?.value ?? null
    let pct = 0
    if (value != null && tgt > 0) {
      pct = Math.min(100, Math.round((value / tgt) * 100))
    } else if (value == null && log?.rating) {
      pct = log.rating === 'hit' ? 100 : log.rating === 'close' ? 60 : 0
    }
    const valueStr = value != null
      ? `${value}${tgt ? ` / ${tgt}` : ''}${s.target_unit ? ` ${s.target_unit}` : ''}`
      : log?.rating
        ? log.rating
        : `0${tgt ? ` / ${tgt}` : ''}${s.target_unit ? ` ${s.target_unit}` : ''}`
    return { id: s.id, bucket: bucket.color, label: s.title, value: valueStr, pct }
  })

  /** Mark a goal achieved and fire the full LEVEL-UP bloom in the bucket's color. */
  async function handleAchieve(goal: ChiefGoal) {
    await detail.achieveGoal(goal.id)
    celebrate(celebrationFor('chief_goal', 'Goal achieved', achievedLine(goal.title, detail.priorUnachievedCount), color))
    if (goal.is_primary && supportingGoals.length === 0) setJustAchieved(goal.title)
  }

  async function handleScheduleToday(p: Proposal) {
    await proposals.accept(p, today)
    detail.refetch()
  }

  return (
    <AppShell>
      <BackBar to="/buckets" label="Buckets" />

      {/* Chief-goal hero. The info column shows one of: the editor, the replace
          editor, the live chief goal, a just-achieved victory lap, or the empty
          state. The fill vessel sits beside it. */}
      <div
        className="bd-hero reveal"
        style={{ '--c': color, '--d': '0.05s' } as CSSProperties}
      >
        <div className="bd-top">
          <div className="bd-name"><span className="d" />{bucket.name}</div>
          <div className="bd-state">{stateLabel(bucket.state)}</div>
        </div>

        <div className="bd-hero-body">
        <div className="bd-hero-info">
        {editingChief ? (
          <ChiefGoalEditor
            chiefGoal={chiefGoal}
            color={color}
            onSave={async (p) => { await detail.createOrUpdateChiefGoal(p); setEditingChief(false); setJustAchieved(null) }}
            onCancel={() => setEditingChief(false)}
          />
        ) : chiefGoal && replacingId === chiefGoal.id ? (
          <ChiefGoalEditor
            chiefGoal={null}
            color={color}
            heading={`Replace “${chiefGoal.title}”`}
            cta="Replace goal"
            onSave={async (p) => { await detail.replaceGoal(chiefGoal.id, p); setReplacingId(null) }}
            onCancel={() => setReplacingId(null)}
          />
        ) : chiefGoal ? (
          <>
            <div className="bd-chief-label">Chief goal</div>
            <div className="bd-chief">{chiefGoal.title}</div>

            {/* Outcome needle + pace read */}
            <OutcomeBlock goal={chiefGoal} color={color} today={today} />

            {/* Weekly inputs — the controllable half (inputs & outcome police each other) */}
            {target > 0 && (
              <div style={{ marginTop: 4 }}>
                <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-faint)', fontWeight: 600, marginBottom: 6 }}>
                  Inputs this week
                </div>
                <div className="bd-bar"><i style={{ width: `${adherence}%` }} /></div>
                <div className="bd-pace-note">
                  {doneTotal} of {target} weekly inputs done · {adherence}%
                </div>
              </div>
            )}

            {(() => {
              const score = consistency?.byBucket[bucket.id]
              if (!score || score.pct == null) return null
              return (
                <div style={{ marginTop: 14, fontSize: 13, color: 'var(--text-dim)' }}>
                  Consistency · 14-day:{' '}
                  <b style={{ color: 'var(--text)' }}>{Math.round(score.pct * 100)}%</b>
                  <span style={{ color: 'var(--text-faint)' }}> ({score.done}/{score.countable} committed)</span>
                </div>
              )
            })()}

            {/* Deadline passed: a warm reflection and a choice, never a "FAILED" stamp (§23) */}
            {isPastDeadline(chiefGoal, today) && chiefGoal.deadline && (
              <p style={{ marginTop: 14, fontSize: 14, color: 'var(--warm)', lineHeight: 1.5 }}>
                {pastDeadlineLine(chiefGoal.deadline)}
              </p>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
              <ConfirmPill label="Mark achieved" confirmLabel="Tap again — you did it?" color={color} onConfirm={() => handleAchieve(chiefGoal)} />
              <button onClick={() => setEditingChief(true)} style={pillBtn}>
                {isPastDeadline(chiefGoal, today) ? 'Extend' : 'Edit'}
              </button>
              <button onClick={() => setReplacingId(chiefGoal.id)} style={pillBtn}>Replace</button>
              {isPastDeadline(chiefGoal, today) && (
                <button onClick={() => detail.deleteGoal(chiefGoal.id)} style={{ ...pillBtn, color: 'var(--warm)' }}>
                  Let it go
                </button>
              )}
            </div>
          </>
        ) : justAchieved ? (
          /* Just achieved the only goal: allow a victory lap before the next one (§23) */
          <>
            <div className="bd-chief-label">Achieved</div>
            <div className="bd-chief">{justAchieved}</div>
            <p style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 14 }}>
              Take the victory lap. When you're ready, name what's next for {bucket.name}.
            </p>
            <Button variant="primary" onClick={() => setEditingChief(true)} style={{ '--c': color } as CSSProperties}>
              Name the next goal
            </Button>
          </>
        ) : (
          <>
            <div className="bd-chief" style={{ color: 'var(--text-dim)' }}>No chief goal yet</div>
            <p style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 14 }}>
              A bucket without a chief goal is just a folder. Name the outcome you're working toward.
            </p>
            <Button variant="primary" onClick={() => setEditingChief(true)} style={{ '--c': color } as CSSProperties}>
              Name a chief goal
            </Button>
          </>
        )}
        </div>
        {fillRow && (
          <div className="bd-hero-fill">
            <BucketVessel
              size="lg"
              color={color}
              pct={fillRow.fill.pct}
              pace={fillRow.fill.pace}
              label={`${bucket.name} ${Math.round(fillRow.fill.pct)}% full${fillRow.fill.pace != null ? `, plan ${Math.round(fillRow.fill.pace)}%` : ''}`}
            />
            <div className="bd-hero-pct">
              <span>{Math.round(fillRow.fill.pct)}%</span>
              <span className={`chip chip-${fillRow.fill.status}`}>{fillRow.fill.statusLabel}</span>
            </div>
          </div>
        )}
        </div>
      </div>

      {/* Also working on — supporting goals beneath the chief (soft cap 3) */}
      {(supportingGoals.length > 0 || chiefGoal) && (
        <div className="reveal" style={{ '--d': '0.08s', marginTop: 16 } as CSSProperties}>
          {supportingGoals.length > 0 && (
            <Eyebrow style={{ marginBottom: 10, display: 'block' }}>Also working on</Eyebrow>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {supportingGoals.map(g => (
              replacingId === g.id ? (
                <div
                  key={g.id}
                  style={{
                    background: 'var(--surface)', border: '1px solid var(--line-strong)',
                    borderRadius: 'var(--r-md)', padding: 14,
                  }}
                >
                  <ChiefGoalEditor
                    chiefGoal={null}
                    color={color}
                    heading={`Replace “${g.title}”`}
                    cta="Replace goal"
                    onSave={async (p) => { await detail.replaceGoal(g.id, p); setReplacingId(null) }}
                    onCancel={() => setReplacingId(null)}
                  />
                </div>
              ) : editingGoalId === g.id ? (
                <div
                  key={g.id}
                  style={{
                    background: 'var(--surface)', border: '1px solid var(--line-strong)',
                    borderRadius: 'var(--r-md)', padding: 14,
                  }}
                >
                  <ChiefGoalEditor
                    chiefGoal={g}
                    color={color}
                    heading="Edit goal"
                    cta="Save goal"
                    onSave={async (p) => { await detail.updateGoal(g.id, p); setEditingGoalId(null) }}
                    onCancel={() => setEditingGoalId(null)}
                  />
                </div>
              ) : (
                <SupportingGoalRow
                  key={g.id}
                  goal={g}
                  color={color}
                  today={today}
                  onMakeChief={() => detail.setPrimaryGoal(g.id)}
                  onEdit={() => setEditingGoalId(g.id)}
                  onRemove={() => detail.deleteGoal(g.id)}
                  onAchieve={() => handleAchieve(g)}
                  onReplace={() => setReplacingId(g.id)}
                />
              )
            ))}
          </div>

          {addingGoal ? (
            <div
              style={{
                background: 'var(--surface)', border: '1px solid var(--line-strong)',
                borderRadius: 'var(--r-md)', padding: 14, marginTop: 8,
              }}
            >
              {goals.length >= GOAL_SOFT_CAP && (
                <p style={{ fontSize: 13, color: 'var(--warm)', margin: '0 0 10px', lineHeight: 1.45 }}>
                  {goals.length} goals already live here. More outcomes means thinner
                  attention on each — worth being sure this one earns a place.
                </p>
              )}
              <ChiefGoalEditor
                chiefGoal={null}
                color={color}
                heading="New goal"
                cta="Add goal"
                onSave={async (p) => { await detail.addGoal(p); setAddingGoal(false) }}
                onCancel={() => setAddingGoal(false)}
              />
            </div>
          ) : (
            <button onClick={() => setAddingGoal(true)} style={{ ...pillBtn, marginTop: 10 }}>
              + Add goal
            </button>
          )}
        </div>
      )}

      <AchievedList goals={detail.achievedGoals} color={color} />

      {/* Steps: milestones and someday ideas that stay off the calendar */}
      <StepsSection
        bucketId={bucket.id}
        goals={[...(chiefGoal ? [chiefGoal] : []), ...supportingGoals]}
        color={color}
        today={today}
      />

      {/* Workout logger entry — the most-central bucket's daily ritual (§17) */}
      {bucket.color === 'fitness' && (
        <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
          <Button onClick={() => navigate('/workout')} style={{ flex: 1 }}>
            Log a workout →
          </Button>
          <Button onClick={() => navigate('/workouts')} style={{ flex: 1 }}>
            Workout book →
          </Button>
        </div>
      )}

      {/* Notes & sketches — a freeform canvas per bucket */}
      <div style={{ marginTop: 12 }}>
        <Button onClick={() => navigate(`/buckets/${bucket.id}/notes`)} style={{ width: '100%' }}>
          Notes &amp; sketches →
        </Button>
      </div>

      {/* Track-it meters */}
      {meters.length > 0 && (
        <div className="reveal" style={{ '--d': '0.1s', marginTop: 30 } as CSSProperties}>
          <Eyebrow style={{ marginBottom: 12, display: 'block' }}>Today · track-it meters</Eyebrow>
          <div className="rail">
            {meters.map(m => <MeterTile key={m.id} m={m} />)}
          </div>
        </div>
      )}

      {/* Schedule-it sub-goals */}
      <div className="reveal" style={{ '--d': '0.14s', marginTop: 14 } as CSSProperties}>
        <Eyebrow style={{ marginBottom: 12, display: 'block' }}>Schedule-it · weekly cadence</Eyebrow>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {scheduleSubs.length === 0 && !addingSub && (
            <p style={{ fontSize: 13, color: 'var(--text-faint)', margin: '0 0 4px' }}>
              No recurring inputs yet — add one to feed your daily plan.
            </p>
          )}
          {scheduleSubs.map(s => (
            editingSubId === s.id ? (
              <SubGoalForm
                goals={detail.goals}
                key={s.id}
                initial={s}
                onSave={async (p) => { await detail.editSubGoal(s.id, p); setEditingSubId(null) }}
                onCancel={() => setEditingSubId(null)}
              />
            ) : (
              <ScheduleRow
                key={s.id}
                sub={s}
                scheduled={detail.weekScheduled[s.id] ?? 0}
                done={detail.weekDone[s.id] ?? 0}
                proposal={proposalBySub[s.id]}
                onEdit={() => { setEditingSubId(s.id); setAddingSub(false) }}
                onDelete={() => detail.deleteSubGoal(s.id)}
                onScheduleToday={handleScheduleToday}
              />
            )
          ))}
        </div>
      </div>

      {/* Track-it sub-goals (definitions) */}
      {trackSubs.length > 0 && (
        <div className="reveal" style={{ '--d': '0.16s', marginTop: 24 } as CSSProperties}>
          <Eyebrow style={{ marginBottom: 12, display: 'block' }}>Track-it · daily targets</Eyebrow>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {trackSubs.map(s => (
              editingSubId === s.id ? (
                <SubGoalForm
                goals={detail.goals}
                  key={s.id}
                  initial={s}
                  onSave={async (p) => { await detail.editSubGoal(s.id, p); setEditingSubId(null) }}
                  onCancel={() => setEditingSubId(null)}
                />
              ) : (
                <TrackRow
                  key={s.id}
                  sub={s}
                  onEdit={() => { setEditingSubId(s.id); setAddingSub(false) }}
                  onDelete={() => detail.deleteSubGoal(s.id)}
                />
              )
            ))}
          </div>
        </div>
      )}

      {/* Add sub-goal */}
      <div style={{ marginTop: 16 }}>
        {addingSub ? (
          <SubGoalForm
                goals={detail.goals}
            initial={null}
            onSave={async (p) => { await detail.addSubGoal(p); setAddingSub(false); proposals.refetch() }}
            onCancel={() => setAddingSub(false)}
          />
        ) : (
          <button
            onClick={() => { setAddingSub(true); setEditingSubId(null) }}
            style={{
              width: '100%',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              background: 'none', border: '1px dashed var(--line)',
              borderRadius: 'var(--r-md)', padding: '12px',
              color: 'var(--text-dim)', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
            }}
          >
            <span style={{ fontSize: 18, lineHeight: 1 }}>+</span>
            Add sub-goal
          </button>
        )}
      </div>

      {/* Retire the bucket. Archived, not deleted -- goals, sub-goals and
          logged history stay on the row; only future un-done blocks clear. */}
      <div style={{ marginTop: 40, paddingTop: 20, borderTop: '1px solid var(--line)' }}>
        {confirmArchive ? (
          <div>
            <p style={{ fontFamily: 'var(--font-voice)', fontSize: 15, marginBottom: 6 }}>
              Retire {bucket.name}?
            </p>
            <p style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.6, marginBottom: 14 }}>
              It leaves your buckets, your day and your score. Nothing is deleted — its goals and
              everything you logged stay exactly as they are.
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                onClick={async () => { await admin.archiveBucket(bucket.id); navigate('/buckets') }}
                style={{ ...pillBtn, borderColor: 'var(--warm)', color: 'var(--warm)' }}
              >
                Retire it
              </button>
              <button onClick={() => setConfirmArchive(false)} style={pillBtn}>Keep it</button>
            </div>
          </div>
        ) : (
          <button onClick={() => setConfirmArchive(true)} style={pillBtn}>
            Retire this bucket
          </button>
        )}
      </div>
    </AppShell>
  )
}
