/**
 * The LifeHub mark: a hub and its spokes.
 *
 * The bright centre is you; around it sit five nodes in the bucket accent
 * colours (school, work, fitness, looks, hobby), each joined to the centre by
 * a spoke. It says what the app is: every part of a life connected to one hub.
 *
 * Drawn as inline SVG with the theme's CSS variables, so it follows light and
 * dark mode. The static app icons in public/icons/ use the same geometry with
 * fixed dark-mode colours (see public/icons/favicon.svg).
 */
import type { CSSProperties } from 'react'

/** Slots around the ring, clockwise from the top. */
const NODES = ['school', 'work', 'fitness', 'looks', 'hobby'] as const

/** Geometry in a 64×64 box; shared by the static icons. */
const C = 32          // centre
const RING = 20       // distance from centre to each node
const NODE_R = 6      // node radius
const HUB_R = 8.5     // centre radius

/** Node positions: evenly spaced, first one straight up. */
const points = NODES.map((slot, i) => {
  const a = (-90 + i * (360 / NODES.length)) * (Math.PI / 180)
  return { slot, x: C + RING * Math.cos(a), y: C + RING * Math.sin(a) }
})

interface BrandMarkProps {
  /** Rendered width and height in px. */
  size?: number
  /** Show the "LifeHub" wordmark beside the mark. */
  withWordmark?: boolean
  style?: CSSProperties
  className?: string
}

export function BrandMark({ size = 44, withWordmark = false, style, className }: BrandMarkProps) {
  const mark = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
      style={{ display: 'block', flexShrink: 0 }}
    >
      {/* Spokes: drawn first so the nodes sit on top of them. Hidden below
          ~24px, where they'd only blur into the nodes. */}
      {size >= 24 && points.map(p => (
        <line
          key={`s-${p.slot}`}
          x1={C} y1={C} x2={p.x} y2={p.y}
          stroke={`var(--${p.slot})`} strokeOpacity={0.45} strokeWidth={2.5} strokeLinecap="round"
        />
      ))}
      {/* The bucket nodes */}
      {points.map(p => (
        <circle key={p.slot} cx={p.x} cy={p.y} r={NODE_R} fill={`var(--${p.slot})`} />
      ))}
      {/* The hub: you */}
      <circle cx={C} cy={C} r={HUB_R} fill="var(--text)" />
    </svg>
  )

  if (!withWordmark) {
    return <span className={className} style={{ display: 'inline-flex', ...style }}>{mark}</span>
  }

  return (
    <span className={className} style={{ display: 'inline-flex', alignItems: 'center', gap: size * 0.28, ...style }}>
      {mark}
      <span style={{ fontFamily: 'var(--font-voice)', fontSize: size * 0.62, fontWeight: 500, letterSpacing: '-0.02em', lineHeight: 1 }}>
        Life<span style={{ fontWeight: 650 }}>Hub</span>
      </span>
    </span>
  )
}
