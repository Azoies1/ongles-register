import { useState, type ReactNode } from 'react'
import { createStore } from '../lib/store'
import { L } from '../lib/i18n'
import { Button, Modal, PinPad } from './kit'
type Tone = 'good' | 'bad' | 'info'
interface Ask { title: string; body: ReactNode; yes: string; danger: boolean; /** nothing to choose, only to read */ only?: boolean; done: (ok: boolean) => void }
const s = createStore<{ toasts: { id: number; text: string; tone: Tone }[]; manager: { why: string; done: (pin: string | null) => void } | null; ask: Ask | null }>({ toasts: [], manager: null, ask: null })
let n = 0
/** A short message that disappears by itself. */
export function toast(text: string, tone: Tone = 'good'): void {
  const id = ++n
  s.set({ toasts: [...s.get().toasts.slice(-2), { id, text, tone }] })
  setTimeout(() => s.set({ toasts: s.get().toasts.filter((t) => t.id !== id) }), tone === 'bad' ? 8000 : 3500)
}
/** if (await confirm({ title, body, yes })) ... */
export const confirm = (o: { title: string; body?: ReactNode; yes: string; danger?: boolean }): Promise<boolean> =>
  new Promise((done) => s.set({ ask: { title: o.title, body: o.body, yes: o.yes, danger: !!o.danger, done: (ok) => { s.set({ ask: null }); done(ok) } } }))
/** Stays until someone presses OK. */
export const alertBox = (title: string, body: ReactNode): void => s.set({ ask: { title, body, yes: 'OK', danger: false, only: true, done: () => s.set({ ask: null }) } })
export const askManager = (why: string): Promise<string | null> => new Promise((done) => s.set({ manager: { why, done: (p) => { s.set({ manager: null }); done(p) } } }))
export function Overlays(): JSX.Element {
  const { toasts, manager, ask } = s.use((x) => x)
  const [pin, setPin] = useState('')
  const end = (p: string | null): void => { setPin(''); manager?.done(p) }
  return (
    <>
      {ask && (
        <Modal title={ask.title} onClose={() => ask.done(false)} size="s" footer={<>{!ask.only && <Button big autoFocus={ask.danger} onClick={() => ask.done(false)}>{L('Go back', 'Retour')}</Button>}<Button big autoFocus={!ask.danger} kind={ask.danger ? 'danger' : 'primary'} onClick={() => ask.done(true)}>{ask.yes}</Button></>}>{ask.body}</Modal>
      )}
      {manager && (
        <Modal title={L('Manager approval', 'Approbation du gérant')} onClose={() => end(null)} size="s">
          <p className="muted center">{manager.why}</p>
          <PinPad value={pin} onChange={setPin} onEnter={() => end(pin)} />
        </Modal>
      )}
      <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} role={t.tone === 'bad' ? 'alert' : undefined} className={`toast ${t.tone}`}>{t.text}</div>)}</div>
    </>
  )
}
