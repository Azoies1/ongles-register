import { useEffect, useState } from 'react'
import type { UpdateState } from '@shared/types'
import { can } from '@shared/permissions'
import { app } from './lib/app'
import { attempt, call } from './lib/api'
import { L } from './lib/i18n'
import { createStore } from './lib/store'
import { reg } from './modules/register/state'
import { toast } from './ui/overlays'
import { Button, Modal } from './ui/kit'

const REMIND_HOURS = 2, QUIET_MS = 30_000
/** Outside the component, so locking the register does not forget it. */
const later = createStore({ until: 0 })

/** "Update ready", in a corner. Only between customers: register screen, empty bill, nobody touching the screen. */
export function UpdatePrompt({ update }: { update?: UpdateState }): JSX.Element | null {
  const { route, practice, session, settings } = app.use((s) => s), { ticket, paying, done } = reg.use((s) => s), { until } = later.use((s) => s)
  const [shown, setShown] = useState(false), [restarting, setRestarting] = useState(false)
  // with automatic updates on, the owner already agreed, so anyone may choose the moment
  const allowed = settings.updates.auto || can(session?.role, 'manageSettings')
  const free = update?.status === 'ready' && allowed && !practice && route === 'register' && !ticket.lines.length && !paying && !done
  useEffect(() => {
    if (!free) return
    let t: ReturnType<typeof setTimeout>
    const wait = (): void => {
      clearTimeout(t)
      t = setTimeout(() => { if (document.querySelector('.modal')) wait(); else setShown(true) }, Math.max(QUIET_MS, until - Date.now()))
    }
    wait()
    for (const e of ['pointerdown', 'keydown']) window.addEventListener(e, wait)
    return () => { clearTimeout(t); for (const e of ['pointerdown', 'keydown']) window.removeEventListener(e, wait); setShown(false) }
  }, [free, until])

  const restart = async (): Promise<void> => {
    setRestarting(true) // covers the screen, so no sale can start while the backup is made
    try { await call('updates.install') } catch (e) { setRestarting(false); await attempt(Promise.reject(e)) }
  }
  if (restarting) return <Modal title={L('Updating…', 'Mise à jour…')} size="s"><p>{L('The register will open again by itself.', 'La caisse se rouvrira d’elle-même.')}</p></Modal>
  if (!free || !shown) return null
  return (
    <section className="update-prompt" role="status">
      <div><h3>{L('Update ready', 'Mise à jour prête')}</h3><p className="muted small">{L('Takes about a minute.', 'Prend environ une minute.')}</p></div>
      <div className="row">
        <Button onClick={() => { later.set({ until: Date.now() + REMIND_HOURS * 3_600_000 }); toast(L(`Reminder in ${REMIND_HOURS} hours`, `Rappel dans ${REMIND_HOURS} heures`), 'info') }}>{L('Later', 'Plus tard')}</Button>
        <Button kind="primary" onClick={() => void restart()}>{L('Restart', 'Redémarrer')}</Button>
      </div>
    </section>
  )
}
