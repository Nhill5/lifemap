/* Nutrition screen (/nutrition): one day's macros and water against the active
 * diet phase, the meal list (planned, eaten, skipped), and a 7-day table. Data
 * comes from useNutrition(date); pace math lives in lib/nutrition. ?date= picks
 * the day, ?add=1 opens the add-food sheet, and #water scrolls to the water vessel.
 * MACROS, hhmm and paceMinute are exported for the Today NutritionCard. */
import { useMemo, useState, useEffect } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { Icon } from '@/components/ui/Icon'
import { AppShell } from '@/components/layout/AppShell'
import { BucketVessel } from '@/components/ui/BucketVessel'
import { AddFoodSheet } from '@/components/nutrition/AddFoodSheet'
import { useNutrition } from '@/hooks/useNutrition'
import { useToday, isoOffset, formatDateLabel } from '@/hooks/useToday'
import { useAuth } from '@/contexts/AuthContext'
import { dayTotals, macroPace, planForDate, waterPace, weekVerdict, type MacroKey } from '@/lib/nutrition'
import type { Meal } from '@/types'

export const MACROS: { key: MacroKey; label: string; unit: string; color: string; target: 'kcal' | 'protein_g' | 'carbs_g' | 'fat_g' }[] = [
  { key: 'kcal',      label: 'Calories', unit: 'kcal', color: 'var(--work)',    target: 'kcal' },
  { key: 'protein_g', label: 'Protein',  unit: 'g',    color: 'var(--fitness)', target: 'protein_g' },
  { key: 'carbs_g',   label: 'Carbs',    unit: 'g',    color: 'var(--school)',  target: 'carbs_g' },
  { key: 'fat_g',     label: 'Fat',      unit: 'g',    color: 'var(--looks)',   target: 'fat_g' },
]

const WATER_STEP = 250
const fmt = (n: number) => Math.round(n).toLocaleString()
const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes() }
export const hhmm = (t: string | null) => {
  if (!t) return 'Anytime'
  const [h, m] = t.split(':').map(Number)
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** Minutes into `date` that the pace line should use: now for today, end of day for the past. */
export function paceMinute(date: string, today: string): number {
  if (date < today) return 24 * 60
  if (date > today) return 0
  return nowMinutes()
}

function macroLine(m: Meal) {
  const parts = [
    m.kcal != null && `${fmt(m.kcal)} kcal`,
    m.protein_g != null && `${fmt(m.protein_g)} P`,
    m.carbs_g != null && `${fmt(m.carbs_g)} C`,
    m.fat_g != null && `${fmt(m.fat_g)} F`,
  ].filter(Boolean)
  return parts.join(' · ')
}

export function NutritionPage() {
  const today = useToday()
  const [params, setParams] = useSearchParams()
  const date = params.get('date') ?? today
  const { profile } = useAuth()
  const n = useNutrition(date)
  const [adding, setAdding] = useState(params.get('add') === '1')
  const [minute, setMinute] = useState(() => paceMinute(date, today))

  // Re-tick the pace line once a minute, but only while viewing today.
  useEffect(() => {
    setMinute(paceMinute(date, today))
    if (date !== today) return
    const t = setInterval(() => setMinute(paceMinute(date, today)), 60_000)
    return () => clearInterval(t)
  }, [date, today])

  const { hash } = useLocation()
  useEffect(() => {
    if (hash === '#water' && !n.loading) document.getElementById('water')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [hash, n.loading])

  const goTo = (d: string) => setParams(d === today ? {} : { date: d })
  const totals = useMemo(() => dayTotals(n.meals), [n.meals])
  const plan = n.plan
  const wake = profile?.wake_time?.slice(0, 5) || '07:00'
  const sleep = profile?.sleep_time?.slice(0, 5) || '22:00'

  // 1-based day within the diet phase, and the phase length when it has an end date.
  const phaseDay = plan ? Math.floor((Date.parse(date) - Date.parse(plan.start_date)) / 86_400_000) + 1 : 0
  const phaseLen = plan?.end_date ? Math.floor((Date.parse(plan.end_date) - Date.parse(plan.start_date)) / 86_400_000) + 1 : null

  const sorted = [...n.meals].sort((a, b) => (a.time ?? '99').localeCompare(b.time ?? '99'))
  const week = Array.from({ length: 7 }, (_, i) => isoOffset(date, i - 6))

  return (
    <AppShell actions={<button className="icon-btn" aria-label="Add food" title="Add food" onClick={() => setAdding(true)}><Icon name="plus" size={18} /></button>}>
      <div className="nu-page">
      <div className="nu-daynav">
        <button className="icon-btn" aria-label="Previous day" onClick={() => goTo(isoOffset(date, -1))}>‹</button>
        <span>{date === today ? 'Today' : formatDateLabel(date)}</span>
        <button className="icon-btn" aria-label="Next day" onClick={() => goTo(isoOffset(date, 1))}>›</button>
        {date !== today && <button className="link-btn" onClick={() => goTo(today)}>Back to today</button>}
      </div>

      {n.note && <p className="steps-note" role="status">{n.note}</p>}
      {n.loadFailed && <p className="steps-note" role="status">Couldn’t load everything. <button className="link-btn" onClick={n.refetch}>Try again</button></p>}
      {n.removed && (
        <p className="steps-note nu-undo" role="status">
          Removed {n.removed.name}. <button className="link-btn" onClick={() => n.undoRemove()}>Undo</button>
          <button className="link-btn" aria-label="Dismiss" onClick={n.dismissRemoved}>Dismiss</button>
        </p>
      )}

      <section className="td-card nu-phase" aria-label="Diet phase">
        {plan ? (
          <>
            <div>
              <h2 className="td-h2">{plan.name}</h2>
              <p className="nu-dim">Day {phaseDay}{phaseLen ? ` of ${phaseLen}` : ''}</p>
            </div>
            <p className="nu-targets">
              {[plan.kcal != null && `${fmt(plan.kcal)} kcal`, plan.protein_g != null && `${fmt(plan.protein_g)} g protein`,
                plan.carbs_g != null && `${fmt(plan.carbs_g)} g carbs`, plan.fat_g != null && `${fmt(plan.fat_g)} g fat`,
                plan.water_ml != null && `${(plan.water_ml / 1000).toFixed(1)} L water`].filter(Boolean).join(' · ')}
            </p>
          </>
        ) : n.loadFailed ? (
          <p className="nu-dim">Couldn’t load your diet phase.</p>
        ) : (
          <p className="nu-dim">No targets set. Ask Muse to set your diet phase, or just log what you eat.</p>
        )}
      </section>

      <section className="td-card td-buckets" aria-label="So far">
        <div className="td-buckets-head">
          <h2>{date === today ? 'Today so far' : 'That day'}</h2>
          {plan && <div className="td-legend"><span><i className="dash" />where the plan has you</span></div>}
        </div>
        <div className="td-bucket-grid nu-grid">
          {MACROS.map((m, i) => {
            const target = plan?.[m.target] ?? null
            const pct = target ? (totals[m.key] / target) * 100 : 0
            const pace = macroPace(n.meals, m.key, minute, target)
            return (
              <div key={m.key} className="td-bucket">
                <div className="td-bucket-top"><span className="td-bucket-name">{m.label}</span></div>
                <BucketVessel color={m.color} pct={pct} pace={pace} index={i}
                  label={`${m.label} ${fmt(totals[m.key])} of ${target ? fmt(target) : 'no target'} ${m.unit}${pace != null ? `, plan ${pace}%` : ''}`} />
                <div className="td-bucket-caption"><strong>{fmt(totals[m.key])}</strong><span>{target ? ` / ${fmt(target)}` : ''} {m.unit}</span></div>
              </div>
            )
          })}
          <div className="td-bucket" id="water">
            <div className="td-bucket-top"><span className="td-bucket-name">Water</span></div>
            <BucketVessel color="var(--hobby)" index={4}
              pct={plan?.water_ml ? (n.water / plan.water_ml) * 100 : 0}
              pace={plan?.water_ml ? (date === today ? waterPace(minute, wake, sleep) : date < today ? 100 : 0) : null}
              label={`Water ${fmt(n.water)} of ${plan?.water_ml ? fmt(plan.water_ml) : 'no target'} ml`} />
            <div className="td-bucket-caption"><strong>{(n.water / 1000).toFixed(2)}</strong><span>{plan?.water_ml ? ` / ${(plan.water_ml / 1000).toFixed(1)}` : ''} L</span></div>
          </div>
        </div>
        <div className="nu-water-row">
          <span className="nu-dim">Water</span>
          <button className="btn-ghost" aria-label={`Take away ${WATER_STEP} ml`} onClick={() => n.addWater(-WATER_STEP)} disabled={n.water <= 0}>−</button>
          <button className="btn-ghost" aria-label={`Add ${WATER_STEP} ml`} onClick={() => n.addWater(WATER_STEP)}>+ {WATER_STEP} ml</button>
        </div>
      </section>

      <section className="td-card" aria-label="Meals">
        <div className="td-h2-row td-h2"><h2>Meals</h2><button className="link-btn" onClick={() => setAdding(true)}>Add food</button></div>
        {n.loading && sorted.length === 0 && <p className="nu-dim" aria-busy="true">Loading…</p>}
        {!n.loading && sorted.length === 0 && <p className="nu-dim">Nothing planned for this day. Muse can plan your meals, or add what you eat.</p>}
        <ul className="nu-meals">
          {sorted.map(m => (
            <li key={m.id} className={`nu-meal ${m.status}`}>
              <span className="nu-meal-time">{hhmm(m.time)}</span>
              <div className="nu-meal-body">
                <div className="nu-meal-name">
                  {m.name}
                  {m.added_by !== 'you' && <span className="agent-tag">{m.added_by}</span>}
                  {!m.on_plan && <span className="nu-offplan">added</span>}
                </div>
                {m.items && <div className="nu-dim">{m.items}</div>}
                {macroLine(m) && <div className="nu-macros">{macroLine(m)}</div>}
              </div>
              <div className="nu-meal-actions">
                {m.status === 'planned' && <>
                  <button className="nu-primary sm" onClick={() => n.markEaten(m)}>Ate it</button>
                  <button className="btn-ghost" onClick={() => n.markSkipped(m)}>Skip</button>
                </>}
                {m.status === 'eaten' && <><span className="chip chip-ahead">Eaten</span>{m.on_plan && <button className="link-btn" onClick={() => n.reopen(m)}>Undo</button>}</>}
                {m.status === 'skipped' && <><span className="chip">Skipped</span><button className="link-btn" onClick={() => n.reopen(m)}>Undo</button></>}
                <button className="nu-remove" aria-label={`Remove ${m.name}`} title="Remove" onClick={() => n.dropMeal(m)}>×</button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="td-card" aria-label="Last 7 days">
        <h2 className="td-h2">Last 7 days</h2>
        <div className="nu-table-wrap">
          <table className="nu-table">
            <thead><tr><th scope="col">Day</th><th scope="col">Calories</th><th scope="col">Protein</th><th scope="col">Water</th><th scope="col">vs plan</th></tr></thead>
            <tbody>
              {week.map(d => {
                const dayMeals = n.history.filter(m => m.date === d)
                const t = dayTotals(dayMeals)
                const p = planForDate(n.plans, d)
                const v = weekVerdict(t, p, dayMeals.filter(m => m.status === 'eaten').length, d === today)
                const label = new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })
                return (
                  <tr key={d} className={d === date ? 'on' : ''}>
                    <th scope="row"><button className="link-btn" onClick={() => goTo(d)}>{label}</button></th>
                    <td>{fmt(t.kcal)}{p?.kcal ? <span className="nu-dim nu-of"> / {fmt(p.kcal)}</span> : ''}</td>
                    <td>{fmt(t.protein_g)} g</td>
                    <td>{((n.waterByDate[d] ?? 0) / 1000).toFixed(1)} L</td>
                    <td>{v === 'hit' ? <span className="chip chip-ahead">On plan</span>
                      : v === 'over' ? <span className="chip chip-behind">Over</span>
                      : v === 'under' ? <span className="chip">Under</span>
                      : v === 'sofar' ? <span className="nu-dim">so far</span> : <span className="nu-dim">—</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      </div>
      <AddFoodSheet open={adding} onClose={() => { setAdding(false); if (params.get('add')) { params.delete('add'); setParams(params) } }} onAdd={n.addMeal} />
    </AppShell>
  )
}
