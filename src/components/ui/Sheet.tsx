import { useEffect, useRef, useState, type ReactNode, type PointerEvent as RPointerEvent } from 'react'

/* A bottom sheet. On phones it behaves like an iOS sheet: slides up, and the
   grabber drags down to close. Closes on the backdrop and on Escape too. */

interface SheetProps {
  open: boolean
  onClose: () => void
  title?: string
  children: ReactNode
}

const CLOSE_AT = 110 // px dragged down before release closes the sheet

export function Sheet({ open, onClose, title, children }: SheetProps) {
  const [dy, setDy] = useState(0)
  const [settled, setSettled] = useState(false)
  const drag = useRef<{ y: number } | null>(null)

  useEffect(() => {
    if (!open) return
    setDy(0)
    setSettled(false)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    // Keep the page behind from scrolling under the sheet
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open, onClose])

  if (!open) return null

  function down(e: RPointerEvent<HTMLDivElement>) {
    drag.current = { y: e.clientY }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function move(e: RPointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    setDy(Math.max(0, e.clientY - drag.current.y))
  }
  function up() {
    if (!drag.current) return
    drag.current = null
    if (dy > CLOSE_AT) onClose()
    else setDy(0)
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className={`sheet ${dy ? 'dragging' : ''} ${settled ? 'settled' : ''}`}
        onAnimationEnd={() => setSettled(true)}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={e => e.stopPropagation()}
        style={dy ? { transform: `translateY(${dy}px)` } : undefined}
      >
        <div
          className="sheet-grab-zone"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          aria-hidden="true"
        >
          <div className="sheet-grab" />
        </div>
        {children}
      </div>
    </div>
  )
}
