import { useState, useEffect, type CSSProperties } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Button } from '@/components/ui/Button'
import { useToday, isoOffset } from '@/hooks/useToday'
import { useClock, timeToMinutes, formatTime, formatTimeRange } from '@/hooks/useClock'
import { useBlocks, type RichBlock } from '@/hooks/useBlocks'
import { useDayPlan } from '@/hooks/useDayPlan'
import { useProposals, type Proposal } from '@/hooks/useProposals'
import { useConsistency } from '@/hooks/useConsistency'
import { useCelebration } from '@/contexts/CelebrationContext'
import { celebrationFor } from '@/lib/celebrate'
import { accent } from '@/lib/accent'
import { Icon } from '@/components/ui/Icon'
import { BucketsPanel } from '@/components/today/BucketsPanel'
import { ChangesCard } from '@/components/today/ChangesCard'

const ZOMBIE_THRESHOLD = 3

/* ------------------------------------------------------------------ */
/*  TriageCard — owns its own reschedule state                          */
/* ------------------------------------------------------------------ */

interface TriageCardProps {
  block: RichBlock
  today: string
  onCarry: (toDate: string) => Promise<void>
  onDrop: () => Promise<void>
}

function TriageCard({ block, today, onCarry, onDrop }: TriageCardProps) {
  const [rescheduling, setRescheduling] = useState(false)
  const [rescheduleDate, setRescheduleDate] = useState('')
  const [working, setWorking] = useState(false)

  const c = block.bucket_color ? accent(block.bucket_color) : 'var(--text-faint)'
  const isZombie = block.rollover_count >= ZOMBIE_THRESHOLD

  async function doCarry(date: string) {
    setWorking(true)
    try { await onCarry(date) } finally { setWorking(false) }
  }
  async function doDrop() {
    setWorking(true)
    try { await onDrop() } finally { setWorking(false) }
  }

  return (
    <div
      style={{
        background: 'var(--surface)',
        border: `1px solid ${isZombie ? 'color-mix(in srgb, var(--warm) 40%, transparent)' : 'var(--line)'}`,
        borderRadius: 'var(--r-md)',
        padding: '14px 16px',
        opacity: working ? 0.45 : 1,
        transition: 'opacity 0.2s',
        pointerEvents: working ? 'none' : undefined,
      }}
    >
      {isZombie && (
        <div style={{ fontSize: 12, color: 'var(--warm)', fontWeight: 600, marginBottom: 8 }}>
          Moved {block.rollover_count} times — drop it?
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {block.title}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
            {formatTimeRange(block.start_time, block.end_time)}
            {block.bucket_name && (
              <span style={{ marginLeft: 7, color: c, fontWeight: 600 }}>· {block.bucket_name}</span>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 5, flexShrink: 0, flexWrap: 'nowrap' }}>
          <button
            onClick={() => doCarry(today)}
            style={triageBtnStyle}
          >
            Today
          </button>
          <button
            onClick={() => setRescheduling(r => !r)}
            style={triageBtnStyle}
          >
            Later
          </button>
          <button
            onClick={doDrop}
            style={{ ...triageBtnStyle, color: isZombie ? 'var(--warm)' : 'var(--text-faint)' }}
          >
            Drop
          </button>
        </div>
      </div>

      {rescheduling && (
        <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            type="date"
            value={rescheduleDate}
            min={today}
            onChange={e => setRescheduleDate(e.target.value)}
            style={{
              flex: 1, background: 'var(--bg)', border: '1px solid var(--line)',
              borderRadius: 'var(--r-sm)', padding: '6px 10px', color: 'var(--text)',
              fontSize: 13, fontFamily: 'inherit', outline: 'none',
            }}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={!rescheduleDate}
            onClick={() => { if (rescheduleDate) doCarry(rescheduleDate) }}
          >
            Move
          </Button>
        </div>
      )}
    </div>
  )
}

const triageBtnStyle: CSSProperties = {
  background: 'none',
  border: '1px solid var(--line)',
  borderRadius: 100,
  padding: '5px 11px',
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--text-dim)',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  fontFamily: 'inherit',
}

/* ------------------------------------------------------------------ */
/*  ProposalCard — a proposed block from a sub-goal cadence             */
/* ------------------------------------------------------------------ */

function ProposalCard({ proposal, onAccept }: { proposal: Proposal; onAccept?: () => Promise<void> }) {
  const [working, setWorking] = useState(false)
  const c = proposal.bucketColor ? accent(proposal.bucketColor) : 'var(--text-faint)'
  const preIncluded = proposal.fixedDay

  async function accept() {
    if (!onAccept) return
    setWorking(true)
    try { await onAccept() } finally { setWorking(false) }
  }

  return (
    <div
      style={{
        background: 'var(--surface)',
        border: '1px solid var(--line)',
        borderRadius: 'var(--r-md)',
        padding: '12px 14px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
        opacity: working ? 0.45 : 1,
        transition: 'opacity 0.2s',
        pointerEvents: working ? 'none' : undefined,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {proposal.title}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
          {formatTimeRange(proposal.startTime, proposal.endTime)}
          {proposal.bucketName && <span style={{ marginLeft: 7, color: c, fontWeight: 600 }}>· {proposal.bucketName}</span>}
          {!preIncluded && proposal.cadence > 0 && (
            <span style={{ marginLeft: 7, color: 'var(--text-faint)' }}>{proposal.scheduledThisWeek}/{proposal.cadence} this week</span>
          )}
        </div>
      </div>
      {preIncluded
        ? <span style={{ fontSize: 12, color: c, fontWeight: 600, whiteSpace: 'nowrap' }}>✓ on commit</span>
        : <Button size="sm" variant="primary" onClick={accept}>Add</Button>}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/*  NowPage                                                             */
/* ------------------------------------------------------------------ */

export function NowPage() {
  const navigate = useNavigate()
  const today = useToday()
  const yesterday = isoOffset(today, -1)
  const clock = useClock()
  const [heroDeleteConfirm, setHeroDeleteConfirm] = useState(false)

  const todayHook = useBlocks(today)
  const yesterdayHook = useBlocks(yesterday)
  const dayPlan = useDayPlan(today)
  const proposals = useProposals(today)
  const { result: consistency } = useConsistency()
  const { celebrate } = useCelebration()

  // Comeback bonus (§6 masterstroke): slipped, then showed up. Fire once/day.
  useEffect(() => {
    if (!consistency?.comeback) return
    const key = `lm-comeback-${today}`
    try {
      if (localStorage.getItem(key)) return
      localStorage.setItem(key, '1')
    } catch { /* ignore storage errors */ }
    celebrate(celebrationFor('comeback', 'Comeback', 'You slipped and showed up. That’s the whole game.', 'var(--fitness)'))
  }, [consistency?.comeback, today, celebrate])

  const nowMinutes = timeToMinutes(clock)

  // Only timed blocks drive Now/Next; untimed (to-dos) live on the Day.
  const timedToday = todayHook.blocks.filter(b => b.start_time && b.end_time)
  const untimedToday = todayHook.blocks.filter(b => !b.start_time)

  // Current block: overlaps with now, still actionable
  const currentBlock = timedToday.find(b => {
    if (b.status === 'missed' || b.status === 'moved') return false
    return timeToMinutes(b.start_time!) <= nowMinutes && nowMinutes < timeToMinutes(b.end_time!)
  }) ?? null

  // Future blocks: start after now, not missed/moved
  const futureBlocks = timedToday.filter(b => {
    if (b.status === 'missed' || b.status === 'moved') return false
    return timeToMinutes(b.start_time!) > nowMinutes
  })

  // Triage: yesterday planned = never marked done or missed
  const triageBlocks = yesterdayHook.blocks.filter(b => b.status === 'planned')

  // Missed: planned but ended in the past
  const missedBlocks = timedToday.filter(
    b => b.status === 'planned' && timeToMinutes(b.end_time!) < nowMinutes
  )

  const heroBlock = currentBlock ?? futureBlocks[0] ?? null
  const heroColor = heroBlock?.bucket_color ? accent(heroBlock.bucket_color) : 'var(--school)'

  let progressPct = 0
  if (currentBlock) {
    const start = timeToMinutes(currentBlock.start_time!)
    const end = timeToMinutes(currentBlock.end_time!)
    progressPct = Math.min(100, Math.max(0, ((nowMinutes - start) / (end - start)) * 100))
  }

  // One commit brings in any pre-included fixed-day recurrences too (§25.5)
  async function handleCommit() {
    await proposals.materializeFixedDay(today)
    todayHook.refetch()
    await dayPlan.commit()
  }

  const isLoading = todayHook.loading || yesterdayHook.loading || dayPlan.loading
  const laterBlocks = futureBlocks.slice(heroBlock && !currentBlock ? 1 : 0)
  const minutesLeft = currentBlock ? Math.round(timeToMinutes(currentBlock.end_time!) - nowMinutes) : 0

  return (
    <AppShell>
      <div className="td">
        {/* Comeback acknowledgment: warm, the most celebrated act (§6) */}
        {consistency?.comeback && (
          <div className="td-banner reveal" style={{ '--d': '0.02s' } as CSSProperties}>
            <strong>Comeback.</strong> You slipped and showed up. That’s the whole game.
          </div>
        )}

        <div className="reveal" style={{ '--d': '0.04s' } as CSSProperties}>
          <BucketsPanel />
        </div>

        <div className="td-cols">
          <div className="td-main">
            {isLoading && <div className="td-card td-loading" aria-busy="true">Loading today…</div>}

            {!isLoading && (
              <>
                {/* Triage */}
                {triageBlocks.length > 0 && (
                  <section className="td-section reveal" style={{ '--d': '0.06s' } as CSSProperties} aria-labelledby="td-triage-h">
                    <h2 id="td-triage-h" className="td-h2">From yesterday <span>{triageBlocks.length} to sort</span></h2>
                    <div className="td-stack">
                      {triageBlocks.map(block => (
                        <TriageCard
                          key={block.id}
                          block={block}
                          today={today}
                          onCarry={async (toDate) => {
                            await yesterdayHook.carryBlock(block, toDate)
                            todayHook.refetch()
                          }}
                          onDrop={async () => yesterdayHook.dropBlock(block)}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {/* Proposed from your goals: the proposal engine (§9, §25.5) */}
                {!dayPlan.isCommitted && (proposals.fixedDay.length > 0 || proposals.flexible.length > 0) && (
                  <section className="td-section reveal" style={{ '--d': '0.08s' } as CSSProperties} aria-label="Suggested from your goals">
                    {proposals.fixedDay.length > 0 && (
                      <>
                        <h2 className="td-h2">Recurring today <span>added when you commit</span></h2>
                        <div className="td-stack" style={{ marginBottom: proposals.flexible.length > 0 ? 20 : 0 }}>
                          {proposals.fixedDay.map(p => <ProposalCard key={p.subGoalId} proposal={p} />)}
                        </div>
                      </>
                    )}
                    {proposals.flexible.length > 0 && (
                      <>
                        <div className="td-h2-row">
                          <h2 className="td-h2">Suggested <span>pick what fits</span></h2>
                          <button
                            className="link-btn"
                            onClick={async () => { await proposals.acceptMany(proposals.flexible, today); todayHook.refetch() }}
                          >
                            Add all
                          </button>
                        </div>
                        <div className="td-stack">
                          {proposals.flexible.map(p => (
                            <ProposalCard
                              key={p.subGoalId}
                              proposal={p}
                              onAccept={async () => { await proposals.accept(p, today); todayHook.refetch() }}
                            />
                          ))}
                        </div>
                      </>
                    )}
                  </section>
                )}

                {/* Commit nudge: one commit also brings in pre-included recurrences */}
                {!dayPlan.isCommitted && (todayHook.blocks.length > 0 || proposals.fixedDay.length > 0) && (
                  <div className="td-commit reveal" style={{ '--d': '0.05s' } as CSSProperties}>
                    <span>
                      {proposals.fixedDay.length > 0
                        ? `Commit to lock in today, plus ${proposals.fixedDay.length} recurring`
                        : 'Commit today’s plan to lock it in'}
                    </span>
                    <Button size="sm" variant="primary" onClick={handleCommit} disabled={dayPlan.committing}>
                      {dayPlan.committing ? 'Committing…' : 'Commit'}
                    </Button>
                  </div>
                )}

                {/* Morning planning prompt */}
                {!dayPlan.isCommitted && !heroBlock && triageBlocks.length === 0 && proposals.proposals.length === 0 && untimedToday.length === 0 && (
                  <div className="td-card td-empty reveal" style={{ '--d': '0.1s' } as CSSProperties}>
                    <p>Nothing on the schedule yet. Plan today and commit.</p>
                    <Button variant="primary" onClick={() => navigate('/day')}>Plan today</Button>
                  </div>
                )}

                {/* Now / Up next */}
                {heroBlock && (
                  <section
                    className="td-card td-now reveal"
                    style={{ '--c': heroColor, '--d': '0.1s' } as CSSProperties}
                    aria-labelledby="td-now-h"
                  >
                    <div className="td-now-top">
                      <span className={`td-now-tag ${currentBlock ? 'live' : ''}`}>{currentBlock ? 'Now' : 'Up next'}</span>
                      <span className="td-now-time">{formatTimeRange(heroBlock.start_time, heroBlock.end_time)}</span>
                    </div>
                    <div className="td-now-title">
                      <span className="td-now-bar" aria-hidden="true" />
                      <div>
                        <h2 id="td-now-h">{heroBlock.title}</h2>
                        <p>
                          {heroBlock.bucket_name ?? 'No bucket'}
                          {currentBlock && ` · ${minutesLeft} min left`}
                        </p>
                      </div>
                    </div>
                    {currentBlock && (
                      <div className="td-progress" role="progressbar" aria-valuenow={Math.round(progressPct)} aria-valuemin={0} aria-valuemax={100} aria-label="Time through this block">
                        <i style={{ width: `${progressPct}%` }} />
                      </div>
                    )}
                    <div className="td-now-actions">
                      {heroBlock.status === 'planned' && (
                        <Button variant="primary" onClick={() => todayHook.setStatus(heroBlock.id, 'done')}>Mark done</Button>
                      )}
                      {heroBlock.status === 'done' && <span className="td-done">Done</span>}
                      {heroBlock.bucket_color === 'fitness' && (
                        <Button size="sm" onClick={() => navigate(`/workout/${heroBlock.id}`)}>Log workout</Button>
                      )}
                      <Button size="sm" onClick={() => navigate('/day')}>Edit</Button>
                      {heroDeleteConfirm ? (
                        <span className="td-confirm">
                          <span>Drop this block?</span>
                          <Button size="sm" onClick={async () => { setHeroDeleteConfirm(false); await todayHook.dropBlock(heroBlock) }}>Drop</Button>
                          <Button size="sm" onClick={() => setHeroDeleteConfirm(false)}>Cancel</Button>
                        </span>
                      ) : (
                        <Button size="sm" onClick={() => setHeroDeleteConfirm(true)}>Drop</Button>
                      )}
                    </div>
                  </section>
                )}

                {/* Later today */}
                {laterBlocks.length > 0 && (
                  <section className="td-card td-later reveal" style={{ '--d': '0.14s' } as CSSProperties} aria-labelledby="td-later-h">
                    <div className="td-card-head">
                      <h2 id="td-later-h">Later today</h2>
                      <Link to="/day">Calendar</Link>
                    </div>
                    <ul>
                      {laterBlocks.map(b => (
                        <li key={b.id}>
                          <Link to="/day" className="td-row" style={{ '--c': b.bucket_color ? accent(b.bucket_color) : 'var(--text-faint)' } as CSSProperties}>
                            <span className="td-row-time">{formatTime(b.start_time!)}</span>
                            <span className="td-row-dot" aria-hidden="true" />
                            <span className="td-row-body">
                              <span className="td-row-title">{b.title}</span>
                              {b.bucket_name && <span className="td-row-meta">{b.bucket_name}</span>}
                            </span>
                            <Icon name="chevron-right" size={16} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {/* All clear */}
                {dayPlan.isCommitted && !heroBlock && triageBlocks.length === 0 && (
                  <div className="td-card td-empty reveal" style={{ '--d': '0.1s' } as CSSProperties}>
                    <p><strong>All clear.</strong> Nothing else scheduled today.</p>
                    <Link to="/day">View the day</Link>
                  </div>
                )}

                {/* Missed blocks nudge (warm, never red) */}
                {dayPlan.isCommitted && missedBlocks.length > 0 && (
                  <div className="td-nudge reveal" style={{ '--d': '0.2s' } as CSSProperties}>
                    <span>{missedBlocks.length} block{missedBlocks.length > 1 ? 's' : ''} passed. Mark done or missed.</span>
                    <Link to="/day">Review</Link>
                  </div>
                )}

                {/* Untimed to-dos live on the Day */}
                {untimedToday.length > 0 && (
                  <Link to="/day" className="td-todos">
                    {untimedToday.length} to-do{untimedToday.length === 1 ? '' : 's'} anytime today
                    <Icon name="chevron-right" size={16} />
                  </Link>
                )}
              </>
            )}
          </div>

          <aside className="td-side">
            <ChangesCard />
            <nav className="td-card td-reflect-group" aria-label="Mirrors">
              <Link to="/mirror/evening" className="td-reflect">
                <span>Reflect on today</span>
                <Icon name="chevron-right" size={16} />
              </Link>
              <Link to="/mirror/weekly" className="td-reflect">
                <span>Weekly mirror</span>
                <Icon name="chevron-right" size={16} />
              </Link>
            </nav>
          </aside>
        </div>
      </div>
    </AppShell>
  )
}
