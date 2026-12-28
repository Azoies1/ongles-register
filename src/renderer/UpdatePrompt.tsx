import { useEffect, useState } from 'react'
import type { UpdateState } from '@shared/types'
import { can } from '@shared/permissions'
import { app } from './lib/app'
import { attempt, call } from './lib/api'
import { L } from './lib/i18n'
import { createStore } from './lib/store'
import { flush, isLocked, reg } from './modules/register/state'
import { toast } from './ui/overlays'
import { Button, Modal } from './ui/kit'

const REMIND_HOURS = 2, QUIET_MS = 5000
/** Outside the component, so locking the register does not forget it. */
const prompt = createStore({ until: 0, shown: false })
export const showUpdate = (): void => prompt.set({ until: 0, shown: true })

/** With automatic updates on, the owner already agreed, so anyone may choose the moment. */
export function useUpdateReady(update?: UpdateState): boolean {
  const { session, settings } = app.use((s) => s)
  return update?.status === 'ready' && (settings?.updates.auto || can(session?.role, 'manageSettings'))
}

/** "Update ready", in a corner of any screen, sign-in included. Never while money is being taken; an open bill comes back after the restart. */
export function UpdatePrompt({ update }: { update?: UpdateState }): JSX.Element | null {
  const { co, paying, done } = reg.use((s) => s), { until, shown } = prompt.use((s) => s)
  const [restarting, setRestarting] = useState(false)
  const free = useUpdateReady(update) && !paying && !done && !isLocked(co)
  useEffect(() => { if (!free) prompt.set({ shown: false }) }, [free])
  useEffect(() => {
    if (!free) return
    let t: ReturnType<typeof setTimeout>
    // a short pause first, so it never slides under a finger that is about to tap
    const wait = (): void => {
      clearTimeout(t)
      t = setTimeout(() => { if (document.querySelector('.modal')) wait(); else prompt.set({ shown: true }) }, Math.max(QUIET_MS, until - Date.now()))
    }
    wait()
    for (const e of ['pointerdown', 'keydown']) window.addEventListener(e, wait)
    return () => { clearTimeout(t); for (const e of ['pointerdown', 'keydown']) window.removeEventListener(e, wait) }
  }, [free, until])

  const install = async (): Promise<void> => {
    setRestarting(true) // covers the screen, so nothing can start while the backup is made
    try { if (await flush()) await call('updates.install'); else setRestarting(false) } catch (e) { setRestarting(false); await attempt(Promise.reject(e)) }
  }
  if (restarting) return <Modal title={L('Updating…', 'Mise à jour…')} size="s"><p>{L('The register will open again by itself.', 'La caisse se rouvrira d’elle-même.')}</p></Modal>
  if (!free || !shown) return null
  return (
    <section className="update-prompt" role="status">
      <div><h3>{L('Update ready', 'Mise à jour prête')}</h3><p className="muted small">{L('Open bills stay.', 'Les factures ouvertes restent.')}</p></div>
      <div className="row">
        <Button onClick={() => { prompt.set({ until: Date.now() + REMIND_HOURS * 3_600_000, shown: false }); toast(L(`Reminder in ${REMIND_HOURS} hours`, `Rappel dans ${REMIND_HOURS} heures`), 'info') }}>{L('Later', 'Plus tard')}</Button>
        <Button kind="primary" onClick={() => void install()}>{L('Update now', 'Mettre à jour')}</Button>
      </div>
    </section>
  )
}
