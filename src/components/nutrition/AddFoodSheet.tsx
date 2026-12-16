/* Bottom sheet on the Nutrition screen (NutritionPage, /nutrition) for logging
 * food you've already eaten. NutritionPage passes useNutrition's add function as
 * onAdd; blank macro fields are saved as null, not zero. */
import { useState, type FormEvent } from 'react'
import { Sheet } from '@/components/ui/Sheet'
import type { NewMeal } from '@/hooks/useNutrition'

const num = (v: string) => (v.trim() === '' ? null : Math.max(0, Math.round(Number(v)) || 0))

/** Add food that's already been eaten (off-plan), with its numbers. */
export function AddFoodSheet({ open, onClose, onAdd }: {
  open: boolean
  onClose: () => void
  onAdd: (m: NewMeal) => Promise<boolean>
}) {
  const [f, setF] = useState({ name: '', items: '', time: '', kcal: '', protein_g: '', carbs_g: '', fat_g: '' })
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(x => ({ ...x, [k]: e.target.value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!f.name.trim() || busy) return
    setBusy(true)
    const ok = await onAdd({
      name: f.name, items: f.items, time: f.time || null,
      kcal: num(f.kcal), protein_g: num(f.protein_g), carbs_g: num(f.carbs_g), fat_g: num(f.fat_g),
    })
    setBusy(false)
    if (ok) { setF({ name: '', items: '', time: '', kcal: '', protein_g: '', carbs_g: '', fat_g: '' }); onClose() }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Add food">
      <form className="nu-form" onSubmit={submit}>
        <label>What you ate<input value={f.name} onChange={set('name')} placeholder="Protein bar" autoFocus required /></label>
        <label>What’s in it <span>(optional)</span><input value={f.items} onChange={set('items')} placeholder="1 bar, 20 g whey" /></label>
        <label>When <span>(optional)</span><input type="time" value={f.time} onChange={set('time')} /></label>
        <div className="nu-form-macros">
          <label>Calories<input inputMode="numeric" value={f.kcal} onChange={set('kcal')} placeholder="kcal" /></label>
          <label>Protein<input inputMode="numeric" value={f.protein_g} onChange={set('protein_g')} placeholder="g" /></label>
          <label>Carbs<input inputMode="numeric" value={f.carbs_g} onChange={set('carbs_g')} placeholder="g" /></label>
          <label>Fat<input inputMode="numeric" value={f.fat_g} onChange={set('fat_g')} placeholder="g" /></label>
        </div>
        <button className="nu-primary" type="submit" disabled={!f.name.trim() || busy}>{busy ? 'Adding…' : 'Add as eaten'}</button>
      </form>
    </Sheet>
  )
}
