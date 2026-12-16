/* Nutrition summary card on the Today screen (NowPage). Reads today's meals and
 * plan from useNutrition and reuses the pace helpers from lib/nutrition.ts and
 * NutritionPage. Renders nothing until there is a plan or a logged meal. */
import { Link } from 'react-router-dom'
import { BucketVessel } from '@/components/ui/BucketVessel'
import { useNutrition } from '@/hooks/useNutrition'
import { dayTotals, macroPace, nextMeal } from '@/lib/nutrition'
import { hhmm, paceMinute } from '@/pages/NutritionPage'

/** Today: calories and protein so far, and the next planned meal. Hidden until there's food data. */
export function NutritionCard({ today }: { today: string }) {
  const n = useNutrition(today)
  if (n.loading || (!n.plan && n.meals.length === 0)) return null
  const t = dayTotals(n.meals)
  // Minutes into the day, used to place the pace line on each vessel.
  const minute = paceMinute(today, today)
  const next = nextMeal(n.meals, minute)
  const rows = [
    { label: 'Calories', v: t.kcal, target: n.plan?.kcal ?? null, unit: 'kcal', color: 'var(--work)', key: 'kcal' as const },
    { label: 'Protein', v: t.protein_g, target: n.plan?.protein_g ?? null, unit: 'g', color: 'var(--fitness)', key: 'protein_g' as const },
  ]
  return (
    <section className="td-card nu-card" aria-label="Nutrition">
      <div className="td-h2-row td-h2"><h2>Nutrition</h2><Link className="link-btn" to="/nutrition">Open</Link></div>
      <div className="nu-card-row">
        {rows.map((r, i) => (
          <div key={r.label} className="nu-card-item">
            <BucketVessel size="sm" color={r.color} index={i}
              pct={r.target ? (r.v / r.target) * 100 : 0}
              pace={macroPace(n.meals, r.key, minute, r.target)}
              label={`${r.label} ${Math.round(r.v)} of ${r.target ?? 'no target'} ${r.unit}`} />
            <div><div className="nu-dim">{r.label}</div><strong>{Math.round(r.v).toLocaleString()}</strong>{r.target ? <span className="nu-dim"> / {Math.round(r.target).toLocaleString()}</span> : ''}</div>
          </div>
        ))}
      </div>
      {next && <p className="nu-next">Next: <strong>{next.name}</strong> · {hhmm(next.time)}</p>}
    </section>
  )
}
