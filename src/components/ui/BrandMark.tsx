/** The 3×3 bucket mark (five bucket colours on a grid), as in the nav rail. */
export function BrandMark({ size = 44 }: { size?: number }) {
  const cells = ['fitness', '', 'school', '', 'work', '', 'looks', '', 'hobby']
  return (
    <div
      aria-hidden="true"
      style={{ width: size, height: size, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: Math.max(2, size / 14), margin: '0 auto 20px' }}
    >
      {cells.map((c, i) => <span key={i} style={{ background: c ? `var(--${c})` : 'var(--line-strong)' }} />)}
    </div>
  )
}
