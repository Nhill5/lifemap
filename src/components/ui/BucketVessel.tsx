/* The animated water bucket used across the app to show how full a bucket (or a
 * nutrition target) is: Today (BucketsPanel, NutritionCard), Goals, bucket
 * detail and Nutrition. Animation lives in index.css, driven by the CSS
 * variables set here. */
import type { CSSProperties } from 'react'

interface BucketVesselProps {
  /** CSS colour for the water, e.g. var(--fitness) */
  color: string
  /** 0–100, how full */
  pct: number
  /** 0–100, where the plan has you today; null hides the dashed line */
  pace: number | null
  /** spoken description, e.g. "Fitness 62% full, plan 55%" */
  label: string
  size?: 'sm' | 'md' | 'lg'
  /** stagger index so neighbouring buckets don't move in step */
  index?: number
}

const WAVE_BACK = 'M0,10 Q15,16 30,10 T60,10 T90,10 T120,10 T150,10 T180,10 T210,10 T240,10 V20 H0 Z'
const WAVE_FRONT = 'M0,10 Q15,3 30,10 T60,10 T90,10 T120,10 T150,10 T180,10 T210,10 T240,10 V20 H0 Z'

/**
 * A bucket that fills with water. The surface keeps moving (two wave layers,
 * a slow bob, rising bubbles); the dashed line marks where the plan has you.
 * All motion stops under prefers-reduced-motion and the Motion: off setting.
 */
export function BucketVessel({ color, pct, pace, label, size = 'md', index = 0 }: BucketVesselProps) {
  const fill = Math.max(0, Math.min(100, pct))
  const style = {
    '--c': color,
    '--fill': `${fill}%`,
    '--delay': `${index * 0.12}s`,
    '--phase': `-${index * 0.7}s`,
    '--bubble-dur': `${3.2 + (fill / 100) * 3}s`,
  } as CSSProperties

  return (
    <div className={`vessel vessel-${size}`} role="img" aria-label={label} style={style}>
      {fill > 0 && <div className="vessel-water">
        <div className="vessel-bob">
          <div className="vessel-body" />
          <svg className="vessel-wave back" viewBox="0 0 240 20" preserveAspectRatio="none" aria-hidden="true"><path d={WAVE_BACK} /></svg>
          <svg className="vessel-wave front" viewBox="0 0 240 20" preserveAspectRatio="none" aria-hidden="true"><path d={WAVE_FRONT} /></svg>
          {fill > 8 && (
            <>
              <span className="vessel-bubble" style={{ left: '24%', animationDelay: `${index * 0.4}s` }} />
              <span className="vessel-bubble" style={{ left: '60%', animationDelay: `${1.6 + index * 0.4}s` }} />
              <span className="vessel-bubble" style={{ left: '82%', animationDelay: `${3.1 + index * 0.4}s` }} />
            </>
          )}
        </div>
      </div>}
      {pace != null && <div className="vessel-pace" style={{ bottom: `${Math.max(0, Math.min(100, pace))}%` }} />}
    </div>
  )
}
