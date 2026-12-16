/* Buckets card on the Today screen (NowPage, /now): one water vessel per
 * bucket, filled from useBucketFills, with the dashed pace line and a one-line
 * summary from lib/fill.ts. Each bucket links to its detail page. */
import { Link } from 'react-router-dom'
import { BucketVessel } from '@/components/ui/BucketVessel'
import { useBucketFills, type BucketFillRow } from '@/hooks/useBucketFills'
import { fillSummary } from '@/lib/fill'
import { accent } from '@/lib/accent'
import { Icon } from '@/components/ui/Icon'

/** The line under each vessel: weekly count when the fill comes from the week's plan, pace when it comes from a goal target. */
function caption(r: BucketFillRow): string {
  if (r.fill.source === 'week') return `${r.weekDone} of ${r.weekTarget} this week`
  if (r.fill.source === 'goal') return r.paceLabel
  return 'Add a target or weekly plan'
}

/** Every bucket filling with water, with the plan line and a one-line read. */
export function BucketsPanel() {
  const { fills, loading } = useBucketFills()
  if (loading && fills.length === 0) return <section className="td-buckets td-card" aria-busy="true" style={{ minHeight: 220 }} />
  if (fills.length === 0) return null

  const summary = fillSummary(fills.map(r => ({ name: r.bucket.name, fill: r.fill })))

  return (
    <section className="td-buckets td-card" aria-labelledby="td-buckets-h">
      <div className="td-buckets-head">
        <div className="titles">
          <h2 id="td-buckets-h">Buckets</h2>
          <p className="td-summary">{summary.line}{summary.needsYou ? ` · ${summary.needsYou} needs you` : ''}</p>
        </div>
        <div className="td-legend" aria-hidden="true">
          <span><i className="dash" />Where the plan has you today</span>
        </div>
      </div>

      <div className="td-bucket-grid">
        {fills.map((r, i) => {
          const c = accent(r.bucket.color)
          return (
            <Link key={r.bucket.id} to={`/buckets/${r.bucket.id}`} className="td-bucket">
              <div className="td-bucket-top">
                <div className="td-bucket-name" style={{ color: c }}>{r.bucket.name}</div>
                <span className={`chip chip-${r.fill.status}`}>{r.fill.statusLabel}</span>
              </div>
              <div className="td-bucket-pct">{Math.round(r.fill.pct)}%</div>
              <div className="td-bucket-goal">{r.chiefGoal?.title ?? 'No goal yet'}</div>
              <BucketVessel
                color={c}
                pct={r.fill.pct}
                pace={r.fill.pace}
                index={i}
                label={`${r.bucket.name} ${Math.round(r.fill.pct)}% full${r.fill.pace != null ? `, plan ${Math.round(r.fill.pace)}%` : ''}`}
              />
              <div className="td-bucket-caption">{caption(r)}</div>
            </Link>
          )
        })}
      </div>

      <Link to="/buckets" className="td-buckets-foot">
        <span>{summary.line}{summary.needsYou ? ` · ${summary.needsYou} needs you` : ''}</span>
        <Icon name="chevron-right" size={16} />
      </Link>
    </section>
  )
}
