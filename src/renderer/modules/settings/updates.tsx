import { useState } from 'react'
import { DownloadCloud, FileUp, RefreshCw, RotateCw } from 'lucide-react'
import type { UpdateState } from '@shared/types'
import { useSettings } from '@/lib/app'
import { attempt, call, useCall, useEvent } from '@/lib/api'
import { dateTime, errText, L } from '@/lib/i18n'
import { confirm } from '@/ui/overlays'
import { Badge, Button, Toggle } from '@/ui/kit'
import { save } from './parts'

export const autoLabel = (): { label: string; help: string } => ({
  label: L('Get updates automatically', 'Recevoir les mises à jour automatiquement'),
  help: L('New versions download in the background. Between customers, the register offers to restart; otherwise they are put in place the next time it opens.', 'Les nouvelles versions se téléchargent en arrière-plan. Entre deux clients, la caisse propose de redémarrer; sinon, elles s’installent à la prochaine ouverture.')
})
export function useUpdates(): UpdateState | undefined {
  const first = useCall('updates.state', undefined), [live, setLive] = useState<UpdateState>()
  useEvent('updates', setLive)
  return live ?? first.data
}

export function Updates(): JSX.Element {
  const { auto } = useSettings().updates, s = useUpdates()
  const [picking, setPicking] = useState(false)
  if (!s) return <></>
  const working = s.status === 'checking' || s.status === 'downloading'
  const install = async (): Promise<void> => {
    if (await confirm({ title: L(`Install version ${s.next}?`, `Installer la version ${s.next}?`), body: L('A backup is made, then the register closes and opens again. It takes about a minute. Bills on hold stay.', 'Une sauvegarde est faite, puis la caisse se ferme et se rouvre. Cela prend environ une minute. Les factures en attente restent.'), yes: L('Install now', 'Installer maintenant') })) await attempt(call('updates.install'))
  }
  const file = async (): Promise<void> => { setPicking(true); await attempt(call('updates.fromFile')); setPicking(false) }
  return <>
    <div className="panel stack">
      <div className="row between wrap">
        <div><span className="muted">{L('Installed version', 'Version installée')}</span><h3 className="num">{s.version}</h3></div>
        <div role="status">{s.status === 'checking' ? L('Looking…', 'Recherche…') : s.status === 'downloading' ? L(`Downloading ${s.next}: ${s.percent}%`, `Téléchargement de ${s.next} : ${s.percent} %`)
          : s.status === 'ready' ? <Badge tone="good">{L(`Version ${s.next} is ready`, `La version ${s.next} est prête`)}</Badge>
          : s.status === 'found' ? <Badge tone="accent">{L(`Version ${s.next} exists`, `La version ${s.next} existe`)}</Badge>
          : s.checkedAt && !s.error && <Badge tone="good">{L('Up to date', 'À jour')}</Badge>}</div>
      </div>
      {s.status === 'downloading' && <progress className="settings-progress" max={100} value={s.percent} aria-label={L('Download', 'Téléchargement')} />}
      {s.error && <p className="notice warn" role="alert">{errText(s.error as never)}</p>}
      {s.next && s.notes && <div className="settings-notes">{s.notes}</div>}
      <div className="row wrap">
        {s.status === 'ready' ? <Button big kind="primary" icon={RotateCw} onClick={() => void install()}>{L('Install and restart', 'Installer et redémarrer')}</Button>
          : <Button big kind="primary" icon={s.status === 'downloading' ? DownloadCloud : RefreshCw} busy={working} onClick={() => void attempt(call('updates.check'))}>{L('Look for an update', 'Chercher une mise à jour')}</Button>}
        <Button big icon={FileUp} busy={picking} disabled={working} onClick={() => void file()}>{L('Update from a file', 'Mettre à jour avec un fichier')}</Button>
      </div>
      {s.checkedAt && <span className="muted small">{L(`Last looked: ${dateTime(s.checkedAt)}`, `Dernière recherche : ${dateTime(s.checkedAt)}`)}</span>}
    </div>
    <div className="panel"><Toggle {...autoLabel()} on={auto} onChange={(v) => { void save({ updates: { auto: v } }).then((ok) => { if (ok && v) void attempt(call('updates.check')) }) }} /></div>
    <p className="muted">{L('An update replaces only the app. Your prices, sales, people, settings and your own store files stay where they are, and a backup is made first.', 'Une mise à jour remplace seulement l’application. Vos prix, ventes, équipe, réglages et fichiers de commerce restent en place, et une sauvegarde est faite avant.')}</p>
  </>
}
