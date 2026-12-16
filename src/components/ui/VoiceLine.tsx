/* A line of "voice" copy (the .voice-line class, Fraunces font). Used on
 * onboarding and the evening and weekly mirrors. */
import type { CSSProperties, ReactNode } from 'react'

interface VoiceLineProps {
  children: ReactNode
  style?: CSSProperties
  className?: string
}

export function VoiceLine({ children, style, className = '' }: VoiceLineProps) {
  return (
    <p className={`voice-line ${className}`} style={style}>
      {children}
    </p>
  )
}
