/* "Steps" card on a bucket's detail page and the Goals screen (BucketDetailPage,
 * BucketsPage). Steps are sub-goals that never become calendar blocks; data and
 * writes come from useSteps, grouping and date labels from lib/steps.ts. */
import { useState, type CSSProperties, type FormEvent } from 'react'
import { useSteps } from '@/hooks/useSteps'
import { groupSteps, stepDateLabel } from '@/lib/steps'
import { Icon } from '@/components/ui/Icon'
import type { ChiefGoal, SubGoal } from '@/types'

interface StepsSectionProps {
  bucketId: string
  /** the bucket's active goals, chief first */
  goals: ChiefGoal[]
  /** CSS colour of the bucket */
  color: string
  today: string
}

/**
 * Steps toward the bucket's goals that don't belong on the calendar:
 * milestones with a "by" date, and "later" ideas with none.
 */
export function StepsSection({ bucketId, goals, color, today }: StepsSectionProps) {
  const { steps, loading, notReady, note, addStep, setDone, updateStep, dropStep } = useSteps(bucketId)
  const [title, setTitle] = useState('')
  const [date, setDate] = useState('')
  const [goalId, setGoalId] = useState<string>(goals[0]?.id ?? '')
  const [showDone, setShowDone] = useState(false)
  const [editingDate, setEditingDate] = useState<string | null>(null)

  const g = groupSteps(steps)
  const goalName = (id: string | null) => goals.find(x => x.id === id)?.title ?? null
  const showGoal = goals.length > 1

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!title.trim()) return
    const ok = await addStep({ title, targetDate: date || null, goalId: goalId || goals[0]?.id || null })
    if (ok) { setTitle(''); setDate('') }   // keep what they typed if it didn't save
  }

  // One step row: tick, title (plus its goal when the bucket has several), an
  // inline date editor, and remove.
  const row = (s: SubGoal) => {
    const done = s.status === 'achieved'
    const label = s.target_date ? stepDateLabel(s.target_date, today) : null
    return (
      <li key={s.id} className={`step ${done ? 'done' : ''}`}>
        <button
          className="step-tick"
          aria-pressed={done}
          aria-label={done ? `Mark ${s.title} not done` : `Mark ${s.title} done`}
          onClick={() => setDone(s, !done)}
        >
          {done && (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12l5 5 9-10" />
            </svg>
          )}
        </button>
        <div className="step-body">
          <span className="step-title">{s.title}</span>
          {showGoal && goalName(s.chief_goal_id) && <span className="step-goal">{goalName(s.chief_goal_id)}</span>}
        </div>
        {!done && (editingDate === s.id ? (
          <input
            type="date"
            className="step-date-input"
            aria-label={`Date for ${s.title}`}
            defaultValue={s.target_date ?? ''}
            autoFocus
            onBlur={e => {
              setEditingDate(null)
              const v = e.target.value || null
              if (v !== s.target_date) void updateStep(s, { targetDate: v })
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
              if (e.key === 'Escape') setEditingDate(null)
            }}
          />
        ) : (
          <button className={`step-date ${label?.past ? 'past' : ''}`} onClick={() => setEditingDate(s.id)}>
            {label ? label.text : 'Add date'}
          </button>
        ))}
        <button className="step-drop" aria-label={`Remove ${s.title}`} title="Remove" onClick={() => dropStep(s)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </li>
    )
  }

  return (
    <section className="steps td-card" style={{ '--c': color } as CSSProperties} aria-labelledby={`steps-h-${bucketId}`}>
      <div className="td-card-head">
        <h2 id={`steps-h-${bucketId}`}>Steps</h2>
        <span className="steps-sub">Milestones and someday ideas. None of these go on your calendar.</span>
      </div>

      {notReady && (
        <p className="steps-empty">Steps switch on after a quick database update. Nothing is lost in the meantime.</p>
      )}
      {note && !notReady && <p className="steps-note" role="status">{note}</p>}

      {!loading && !notReady && g.next.length === 0 && g.later.length === 0 && (
        <p className="steps-empty">Nothing here yet. Add the next milestone, or an idea for later.</p>
      )}

      {g.next.length > 0 && (
        <>
          <h3 className="steps-group">Next</h3>
          <ul>{g.next.map(row)}</ul>
        </>
      )}
      {g.later.length > 0 && (
        <>
          <h3 className="steps-group">Later</h3>
          <ul>{g.later.map(row)}</ul>
        </>
      )}

      {!notReady && <form className="steps-add" onSubmit={submit}>
        <label className="sr-only" htmlFor={`step-title-${bucketId}`}>New step</label>
        <input
          id={`step-title-${bucketId}`}
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="Add a step…"
        />
        <label className="sr-only" htmlFor={`step-date-${bucketId}`}>By (optional, leave empty for later)</label>
        <input
          id={`step-date-${bucketId}`}
          type="date"
          value={date}
          onChange={e => setDate(e.target.value)}
          title="By (optional). Leave empty for later."
        />
        {showGoal && (
          <>
            <label className="sr-only" htmlFor={`step-goal-${bucketId}`}>Goal</label>
            <select id={`step-goal-${bucketId}`} value={goalId} onChange={e => setGoalId(e.target.value)}>
              {goals.map(x => <option key={x.id} value={x.id}>{x.title}</option>)}
            </select>
          </>
        )}
        <button type="submit" className="btn-ghost" disabled={!title.trim()}>
          <Icon name="plus" size={16} /> Add
        </button>
      </form>}

      {g.done.length > 0 && (
        <div className="steps-done">
          <button className="link-btn" aria-expanded={showDone} onClick={() => setShowDone(v => !v)}>
            {showDone ? 'Hide' : 'Show'} done ({g.done.length})
          </button>
          {showDone && <ul>{g.done.map(row)}</ul>}
        </div>
      )}
    </section>
  )
}
