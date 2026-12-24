import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Delete, Search, X, type LucideIcon } from 'lucide-react'
import { parseMoney } from '@shared/format'
import { $, L, getLang } from '../lib/i18n'
const cx = (...c: (string | false | undefined)[]): string => c.filter(Boolean).join(' ')

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'plain' | 'quiet' | 'danger'; big?: boolean; block?: boolean; icon?: LucideIcon; busy?: boolean }
export function Button({ kind = 'plain', big, block, icon: Icon, busy, children, className, disabled, ...p }: BtnProps): JSX.Element {
  return <button type="button" {...p} disabled={disabled || busy} aria-busy={busy} className={cx('btn', kind, big && 'big', block && 'block', !children && 'icon-only', className)}>{Icon && <Icon size={big ? 22 : 18} aria-hidden />}{children && <span>{children}</span>}</button>
}
export function Field({ label, help, error, children }: { label: string; help?: ReactNode; error?: string; children: ReactNode }): JSX.Element {
  return <label className="field"><span className="field-label">{label}</span>{children}{error ? <span className="field-error" role="alert">{error}</span> : help && <span className="field-help">{help}</span>}</label>
}
export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement>): JSX.Element { return <input {...p} className={cx('input', className)} /> }
/** Edits cents; null when empty. */
export function MoneyInput({ value, onChange, className, ...p }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: number | null; onChange: (c: number | null) => void }): JSX.Element {
  const show = (v: number | null): string => (v === null ? '' : (v / 100).toFixed(2).replace('.', getLang() === 'fr' ? ',' : '.'))
  const [text, setText] = useState(show(value)), focus = useRef(false)
  useEffect(() => { if (!focus.current) setText(show(value)) }, [value])
  return <span className={cx('money-input', className)}><i>$</i><input {...p} className="input" inputMode="decimal" value={text} onFocus={(e) => { focus.current = true; e.target.select() }} onBlur={() => { focus.current = false; setText(show(value)) }} onChange={(e) => { setText(e.target.value); onChange(e.target.value.trim() ? parseMoney(e.target.value) : null) }} /></span>
}
export function Toggle({ on, onChange, label, help }: { on: boolean; onChange: (v: boolean) => void; label: string; help?: string }): JSX.Element {
  return <button type="button" role="switch" aria-checked={on} className="toggle" onClick={() => onChange(!on)}><span><b>{label}</b>{help && <small>{help}</small>}</span><i /></button>
}
export function Segmented<V extends string | number>({ value, options, onChange, label }: { value: V; options: { value: V; label: ReactNode }[]; onChange: (v: V) => void; label?: string }): JSX.Element {
  return <div className="segmented" role="radiogroup" aria-label={label}>{options.map((o) => <button type="button" key={o.value} role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>
}
export function SearchBox({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }): JSX.Element {
  return <div className="search"><Search size={20} aria-hidden /><input autoFocus={autoFocus} value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} />{value && <button type="button" aria-label={L('Clear', 'Effacer')} onClick={() => onChange('')}><X size={18} /></button>}</div>
}
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'good' | 'bad' | 'warn' | 'accent'; children: ReactNode }): JSX.Element { return <span className={`badge ${tone}`}>{children}</span> }
export function Avatar({ name, color, size = 40 }: { name: string; color: string; size?: number }): JSX.Element {
  return <span className="avatar" aria-hidden style={{ background: color, width: size, height: size, fontSize: `max(.75rem, ${size * 0.4}px)` }}>{name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</span>
}
export function Empty({ icon: Icon, title, children, action }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }): JSX.Element {
  return <div className="empty">{Icon && <Icon size={36} strokeWidth={1.5} aria-hidden />}<h3>{title}</h3>{children && <p>{children}</p>}{action}</div>
}
/** Standard page: title left, actions right, scrolling body. */
export function Page({ title, actions, children, narrow }: { title: string; actions?: ReactNode; children: ReactNode; narrow?: boolean }): JSX.Element {
  return <section className="page"><header><h1>{title}</h1><div className="row">{actions}</div></header><div className={cx('page-body', narrow && 'narrow')}>{children}</div></section>
}
export function Modal({ title, children, footer, onClose, onOutside, size = 'm' }: { /** a click beside the window */ onOutside?: () => void; title: string; children: ReactNode; footer?: ReactNode; onClose?: () => void; size?: 's' | 'm' | 'l' }): JSX.Element {
  const box = useRef<HTMLDivElement>(null), id = useId(), close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, el = box.current!
    if (!el.contains(document.activeElement)) el.focus()
    const key = (e: KeyboardEvent): void => {
      const open = document.querySelectorAll('.modal'); if (open[open.length - 1] !== el) return
      if (e.key === 'Escape') { e.stopPropagation(); close.current?.() }
      if (e.key === 'Tab') {
        const f = [...el.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select,textarea,[tabindex="0"]')]
        if (!f.length) return
        const first = f[0], last = f[f.length - 1]
        if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) { e.preventDefault(); last.focus() } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('keydown', key); before?.focus?.() }
  }, [])
  return createPortal(<div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onOutside?.() }}><div ref={box} className={`modal ${size}`} role="dialog" aria-modal aria-labelledby={id} tabIndex={-1}><header><h2 id={id}>{title}</h2>{onClose && <Button kind="quiet" icon={X} aria-label={L('Close', 'Fermer')} onClick={onClose} />}</header><div className="modal-body">{children}</div>{footer && <footer>{footer}</footer>}</div></div>, document.body)
}
function useDigits(on: (k: string) => void): void {
  const ref = useRef(on); ref.current = on
  useEffect(() => {
    const f = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 'Enter' && e.target instanceof HTMLButtonElement) return // Enter presses the button that has the focus
      if (/^\d$/.test(e.key) || e.key === 'Backspace' || e.key === 'Enter') { e.preventDefault(); ref.current(e.key) }
    }
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f)
  }, [])
}
function Keys({ press, extra }: { press: (k: string) => void; extra?: string }): JSX.Element {
  return <div className="keys">{['1', '2', '3', '4', '5', '6', '7', '8', '9', extra ?? '', '0', 'Backspace'].map((k, i) => k === '' ? <span key={i} /> : <button type="button" key={i} aria-label={k === 'Backspace' ? L('Erase', 'Effacer') : k} onClick={(e) => { press(k); e.currentTarget.blur() }}>{k === 'Backspace' ? <Delete size={24} /> : k}</button>)}</div>
}
/** Amount pad: digits fill from the right like a bank machine (5-0-0 = $5.00). Real keyboard works too. */
export function Keypad({ value, onChange, onEnter }: { value: number; onChange: (cents: number) => void; onEnter?: () => void }): JSX.Element {
  const press = (k: string): void => { if (k === 'Enter') onEnter?.(); else if (k === 'Backspace') onChange(Math.floor(value / 10)); else { const v = parseInt(`${value || ''}${k}`, 10); if (v <= 99_999_99) onChange(v) } }
  useDigits(press)
  return <div className="keypad"><output className="keypad-out">{$(value)}</output><Keys press={press} extra="00" /></div>
}
export function PinPad({ value, onChange, onEnter, error }: { value: string; onChange: (v: string) => void; onEnter: () => void; error?: string }): JSX.Element {
  const press = (k: string): void => { if (k === 'Enter') { if (value.length >= 4) onEnter() } else if (k === 'Backspace') onChange(value.slice(0, -1)); else if (value.length < 6) onChange(value + k) }
  useDigits(press)
  return <div className="keypad pin"><div className="pin-dots" role="status" aria-label={L(`${value.length} digits entered`, `${value.length} chiffres entrés`)}>{Array.from({ length: Math.max(4, value.length) }, (_, i) => <i key={i} className={i < value.length ? 'on' : ''} />)}</div><p className="field-error center" role="alert">{error}</p><Keys press={press} /><Button big block kind="primary" disabled={value.length < 4} onClick={onEnter}>{L('Enter', 'Entrer')}</Button></div>
}
