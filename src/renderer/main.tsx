import { Component, StrictMode, useEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { DownloadCloud, Lock } from 'lucide-react'
import './ui/base.css'
import { can } from '@shared/permissions'
import type { UpdateState } from '@shared/types'
import { app, applySettings, boot, go, refreshStaff } from './lib/app'
import { attempt, call, useEvent } from './lib/api'
import { L } from './lib/i18n'
import { modules } from './modules'
import { stopPractice } from './modules/settings/system'
import { useUpdates } from './modules/settings/updates'
import { Setup } from './modules/setup'
import { alertBox, Overlays } from './ui/overlays'
import { Button, Empty } from './ui/kit'
import { Login } from './Login'
import { showUpdate, UpdatePrompt, useUpdateReady } from './UpdatePrompt'

/** A bug in one screen must never take down the register. */
class Guard extends Component<{ children: ReactNode }, { bad: boolean }> {
  state = { bad: false }
  static getDerivedStateFromError(): { bad: boolean } { return { bad: true } }
  render(): ReactNode {
    return this.state.bad ? <Empty title={L('This screen had a problem', 'Cet écran a eu un problème')} action={<Button big kind="primary" onClick={() => location.reload()}>{L('Reload', 'Recharger')}</Button>}>{L('Your sales are safe. Reload to continue.', 'Vos ventes sont en sécurité. Rechargez pour continuer.')}</Empty> : this.props.children
  }
}
async function lock(): Promise<void> { await call('auth.logout'); app.set({ session: null, route: 'register', params: {} }) }
function useAutoLock(minutes: number): void {
  useEffect(() => {
    if (!minutes) return
    let last = Date.now()
    const touch = (): void => { last = Date.now() }
    const t = setInterval(() => { if (Date.now() - last > minutes * 60_000) void lock() }, 5000)
    for (const e of ['pointerdown', 'pointermove', 'keydown']) window.addEventListener(e, touch)
    return () => { clearInterval(t); for (const e of ['pointerdown', 'pointermove', 'keydown']) window.removeEventListener(e, touch) }
  }, [minutes])
}
function Shell({ update }: { update?: UpdateState }): JSX.Element {
  const { session, settings, route, practice } = app.use((s) => s)
  useAutoLock(settings.sale.autoLockMin)
  const updateReady = useUpdateReady(update)
  const mine = modules.filter((m) => settings.modules[m.id] && (!m.needs || can(session!.role, m.needs)))
  const current = mine.find((m) => m.id === route) ?? mine[0]
  return (
    <div className="shell">
      {practice && <div className="practice-bar">{L('PRACTICE MODE — nothing here is real', 'MODE PRATIQUE — rien ici n’est réel')}<Button onClick={() => void stopPractice()}>{L('Stop practising', 'Arrêter la pratique')}</Button></div>}
      <nav className="rail" aria-label={L('Main menu', 'Menu principal')}>
        <div className="rail-items">{mine.map((m) => <button key={m.id} aria-current={m.id === current.id ? 'page' : undefined} onClick={() => go(m.id)}><m.icon size={24} aria-hidden />{L(...m.label)}</button>)}</div>
        <span className="spacer" />
        {updateReady && <button className="rail-news" onClick={showUpdate}><DownloadCloud size={24} aria-hidden />{L('Update ready', 'Mise à jour')}</button>}
        <button onClick={() => attempt(lock())} title={session!.name}><Lock size={24} aria-hidden />{L('Lock', 'Verrouiller')}</button>
      </nav>
      <main className="content"><Guard key={current.id}><current.Screen /></Guard></main>
    </div>
  )
}
function App(): JSX.Element | null {
  const s = app.use((x) => x), update = useUpdates()
  useEvent('settings', applySettings)
  useEvent('terminalWarning', (text) => alertBox(L('Check this card payment', 'Vérifiez ce paiement par carte'), text))
  useEvent('team', () => void attempt(refreshStaff()))
  useEffect(() => { void attempt(boot()) }, [])
  if (!s.ready) return null
  return <><Guard>{!s.setupDone ? <Setup /> : !s.session ? <Login /> : <Shell update={update} />}</Guard>{s.setupDone && <UpdatePrompt update={update} />}<Overlays /></>
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
