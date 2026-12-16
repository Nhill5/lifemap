/* Wraps each page inside AppShell and replays the entrance animation when the
 * route changes: it drops the "seen" class, then adds it back two frames later
 * so the .reveal elements (index.css) fade and slide in again. The 80ms timeout is a fallback for
 * when requestAnimationFrame is throttled (e.g. a background tab). */
import { useEffect, useRef, useState, type ReactNode } from 'react'

interface ScreenWrapProps {
  routeKey: string
  children: ReactNode
}

export function ScreenWrap({ routeKey, children }: ScreenWrapProps) {
  const [seen, setSeen] = useState(false)
  const rafRef = useRef<number | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setSeen(false)
    rafRef.current = requestAnimationFrame(() =>
      requestAnimationFrame(() => setSeen(true))
    )
    timerRef.current = setTimeout(() => setSeen(true), 80)

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [routeKey])

  return (
    <div className={`screen-wrap ${seen ? 'seen' : ''}`}>
      {children}
    </div>
  )
}
