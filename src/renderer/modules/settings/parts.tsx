// Small pieces shared by the setup, settings, catalog and team screens.
import { useEffect, useRef, useState, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { Check, Pipette } from 'lucide-react'
import type { DeepPartial, Settings } from '@shared/types'
import { app, applySettings, readableOn } from '@/lib/app'
import { attempt, call } from '@/lib/api'
import { L } from '@/lib/i18n'
import { createStore } from '@/lib/store'
import './parts.css'

export const palette = ['#b8456b', '#a8326e', '#7b4fa3', '#4a5bb8', '#2f6fb3', '#2f7d8c', '#0f6b5c', '#3d7a3d', '#8a7a1f', '#b0671b', '#b5493a', '#555d6b']

/** Colour circles plus a free choice. The colour is a swatch of data, so it is set inline. */
export function Swatches({ value, onChange, label }: { value: string; onChange: (hex: string) => void; label: string }): JSX.Element {
  const custom = !palette.includes(value.toLowerCase())
  return (
    <div className="settings-swatches" role="radiogroup" aria-label={label}>
      {palette.map((c, i) => <button type="button" key={c} role="radio" aria-checked={c === value.toLowerCase()} aria-label={L(`Colour ${i + 1}`, `Couleur ${i + 1}`)} style={{ background: c }} onClick={() => onChange(c)}>{c === value.toLowerCase() && <Check size={20} color="#fff" />}</button>)}
      <label className="settings-custom" style={custom ? { background: value, color: readableOn(value) } : undefined}>
        {custom ? <Check size={18} /> : <Pipette size={18} />}<span>{L('Other', 'Autre')}</span>
        <ColorInput value={value} onChange={onChange} />
      </label>
    </div>
  )
}
/** The colour window fires on every movement: wait for the pointer to rest before saving. */
function ColorInput({ value, onChange }: { value: string; onChange: (v: string) => void }): JSX.Element {
  const [v, set] = useState(value), timer = useRef<number>()
  useEffect(() => set(value), [value])
  return <input type="color" value={v} onChange={(e) => { const c = e.target.value; set(c); clearTimeout(timer.current); timer.current = window.setTimeout(() => onChange(c), 250) }} />
}

const saved = createStore({ at: 0 })
/** Save a small change at once and say so. Returns false when it was refused (the reason is shown). */
export async function save(patch: DeepPartial<Settings>): Promise<boolean> {
  const next = await attempt(call('settings.update', patch))
  if (!next) return false
  applySettings(next)
  saved.set({ at: Date.now() })
  return true
}
export const markSaved = (): void => saved.set({ at: Date.now() })
export function SavedMark(): JSX.Element {
  const at = saved.use((s) => s.at), [show, set] = useState(false)
  useEffect(() => { if (!at || Date.now() - at > 2000) return; set(true); const t = setTimeout(() => set(false), 2000); return () => clearTimeout(t) }, [at])
  return <span role="status" className="settings-saved">{show && <><Check size={18} aria-hidden />{L('Saved', 'Enregistré')}</>}</span>
}
export const settingsNow = (): Settings => app.get().settings

type Common = { value: string; onSave: (v: string) => void | Promise<unknown>; /** also save while typing, after a pause */ live?: boolean }
/** Holds what is being typed; saves on leaving the box, on Enter, and (live) after a short pause. */
function useDraft({ value, onSave, live }: Common) {
  const [text, setText] = useState(value)
  const s = useRef({ text: value, sent: value, focus: false, timer: 0, onSave })
  const stored = useRef(value)
  s.current.onSave = onSave
  stored.current = value
  const flush = (): void => {
    clearTimeout(s.current.timer)
    if (s.current.text !== s.current.sent) { s.current.sent = s.current.text; void s.current.onSave(s.current.text) }
  }
  useEffect(() => { s.current.sent = value; if (!s.current.focus) { s.current.text = value; setText(value) } }, [value])
  useEffect(() => flush, [])
  return {
    value: text,
    onChange: (e: { target: { value: string } }) => { const v = e.target.value; s.current.text = v; setText(v); clearTimeout(s.current.timer); if (live) s.current.timer = window.setTimeout(flush, 900) },
    onFocus: () => { s.current.focus = true },
    // Leaving the box also shows what was really kept (a refused value goes back).
    onBlur: () => { s.current.focus = false; flush(); setTimeout(() => { if (!s.current.focus) { s.current.text = s.current.sent = stored.current; setText(stored.current) } }, 600) }
  }
}
export function SavedInput({ value, onSave, live, ...p }: Common & Omit<InputHTMLAttributes<HTMLInputElement>, 'value'>): JSX.Element {
  const d = useDraft({ value, onSave, live })
  return <input {...p} {...d} className="input" onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}
export function SavedArea({ value, onSave, live, ...p }: Common & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value'>): JSX.Element {
  const d = useDraft({ value, onSave, live })
  return <textarea {...p} {...d} className="input settings-area" />
}
