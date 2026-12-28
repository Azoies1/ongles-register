// Backups, practice mode, activity log, about.
import { useState } from 'react'
import { Archive, Dumbbell, FolderOpen, Power, RotateCcw } from 'lucide-react'
import type { AuditEntry, BackupInfo } from '@shared/types'
import { app, useSettings } from '@/lib/app'
import { attempt, call, useCall } from '@/lib/api'
import { dateTime, L } from '@/lib/i18n'
import { confirm, toast } from '@/ui/overlays'
import { Badge, Button, Empty, Modal, Toggle } from '@/ui/kit'
import { markSaved, save } from './parts'

function age(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (min < 2) return L('just now', 'à l’instant')
  if (min < 60) return L(`${min} minutes ago`, `il y a ${min} minutes`)
  const h = Math.round(min / 60)
  if (h < 48) return L(`${h} ${h === 1 ? 'hour' : 'hours'} ago`, `il y a ${h} ${h === 1 ? 'heure' : 'heures'}`)
  return L(`${Math.round(h / 24)} days ago`, `il y a ${Math.round(h / 24)} jours`)
}

export function Backups(): JSX.Element {
  const { backup } = useSettings(), list = useCall('backup.list', undefined, [backup.folder])
  const [busy, setBusy] = useState(false), [restoring, setRestoring] = useState<BackupInfo | null>(null)
  const last = list.data?.[0]
  const old = !last || Date.now() - new Date(last.at).getTime() > 2 * 86_400_000
  const run = async (): Promise<void> => {
    setBusy(true)
    if (await attempt(call('backup.run'))) toast(L('Backup made.', 'Sauvegarde faite.'))
    setBusy(false); list.reload()
  }
  const choose = async (): Promise<void> => { if (await attempt(call('backup.chooseFolder'))) { markSaved(); await run() } }
  return <>
    {list.data && <p className={`notice ${old ? 'warn' : 'good'}`}>{last ? L(`Last backup: ${age(last.at)}.`, `Dernière sauvegarde : ${age(last.at)}.`) : L('No backup yet.', 'Aucune sauvegarde pour le moment.')} {L('The register also makes one by itself during the day.', 'La caisse en fait aussi d’elle-même pendant la journée.')}</p>}
    <div><Button big kind="primary" icon={Archive} busy={busy} onClick={() => void run()}>{L('Back up now', 'Sauvegarder maintenant')}</Button></div>
    <div className="panel stack tight">
      <h3>{L('A second copy, outside this computer', 'Une deuxième copie, hors de cet ordinateur')}</h3>
      <p className="muted small">{L('Choose a USB key or your iCloud Drive folder, so your sales survive if the computer breaks.', 'Choisissez une clé USB ou votre dossier iCloud Drive, pour garder vos ventes si l’ordinateur brise.')}</p>
      {backup.folder ? <p className="settings-path">{backup.folder}</p> : <p><Badge tone="warn">{L('No second copy yet', 'Aucune deuxième copie')}</Badge></p>}
      <div className="row"><Button icon={FolderOpen} onClick={() => void choose()}>{L('Choose a folder', 'Choisir un dossier')}</Button>{backup.folder && <Button kind="quiet" onClick={() => void save({ backup: { folder: null } })}>{L('Stop copying there', 'Arrêter cette copie')}</Button>}</div>
    </div>
    {!!list.data?.length && <table className="table">
      <thead><tr><th>{L('Backup', 'Sauvegarde')}</th><th className="num">{L('Size', 'Taille')}</th><th /></tr></thead>
      <tbody>{list.data.slice(0, 20).map((b) => <tr key={b.path}><td>{dateTime(b.at)}<div className="muted small">{age(b.at)}</div></td><td className="num">{Math.max(1, Math.round(b.bytes / 1024))} {L('KB', 'Ko')}</td><td className="right"><Button icon={RotateCcw} onClick={() => setRestoring(b)}>{L('Restore', 'Restaurer')}</Button></td></tr>)}</tbody>
    </table>}
    {restoring && <Restore backup={restoring} close={() => setRestoring(null)} />}
  </>
}
function Restore({ backup, close }: { backup: BackupInfo; close: () => void }): JSX.Element {
  const [sure, setSure] = useState(false), [busy, setBusy] = useState(false)
  const go = async (): Promise<void> => { setBusy(true); await attempt(call('backup.restore', { path: backup.path })); setBusy(false) }
  return <Modal title={L('Go back to this backup?', 'Revenir à cette sauvegarde?')} onClose={close} footer={<><Button big onClick={close}>{L('Keep things as they are', 'Ne rien changer')}</Button><Button big kind="danger" disabled={!sure} busy={busy} onClick={() => void go()}>{L('Restore and restart', 'Restaurer et redémarrer')}</Button></>}>
    <p className="notice bad">{L(`Everything done after ${dateTime(backup.at)} will disappear from the register: sales, customers, price changes.`, `Tout ce qui a été fait après le ${dateTime(backup.at)} disparaîtra de la caisse : ventes, clients, changements de prix.`)}</p>
    <p>{L('A safety copy of today’s data is made first. The register then restarts.', 'Une copie de sûreté des données actuelles est faite d’abord. La caisse redémarre ensuite.')}</p>
    <Toggle label={L('I understand and I want to restore', 'Je comprends et je veux restaurer')} on={sure} onChange={setSure} />
  </Modal>
}

export async function stopPractice(): Promise<void> {
  if (await confirm({ title: L('Go back to real sales?', 'Revenir aux vraies ventes ?'), body: L('Cards will be charged for real.', 'Les cartes seront vraiment débitées.'), yes: L('Real sales', 'Vraies ventes') })) await attempt(call('practice.set', { on: false }))
}
export function Practice(): JSX.Element {
  const on = app.use((s) => s.practice)
  const start = async (): Promise<void> => {
    if (on) return void stopPractice()
    if (await confirm({ title: L('Start practice mode?', 'Commencer le mode pratique?'), body: L('The register restarts on a copy. Stop with the yellow bar at the top.', 'La caisse redémarre sur une copie. Arrêtez avec la barre jaune en haut.'), yes: L('Start practising', 'Commencer la pratique') })) await attempt(call('practice.set', { on: true }))
  }
  return <>
    <div className="panel stack">
      <p>{L('Practice mode is a copy of your register to train on: your services, prices and team are there, but nothing is real.', 'Le mode pratique est une copie de votre caisse pour vous exercer : vos services, prix et équipe y sont, mais rien n’est réel.')}</p>
      <ul className="settings-list"><li>{L('Practice sales never mix with real sales.', 'Les ventes d’essai ne se mélangent jamais aux vraies.')}</li><li>{L('No card is charged and the drawer stays closed.', 'Aucune carte n’est débitée et le tiroir reste fermé.')}</li></ul>
    </div>
    <div><Button big kind="primary" icon={Dumbbell} onClick={() => void start()}>{on ? L('Stop practising', 'Arrêter la pratique') : L('Start practising', 'Commencer la pratique')}</Button></div>
  </>
}

/** Action codes in plain words; an unknown one is shown as is. */
function words(action: string): string {
  const known: Record<string, [string, string]> = {
    'setup.complete': ['Register set up', 'Caisse configurée'], 'settings.update': ['Settings changed', 'Réglages modifiés'], 'settings.secret': ['Connection key changed', 'Clé de connexion modifiée'],
    'staff.add': ['Person added', 'Personne ajoutée'], 'staff.update': ['Person changed', 'Personne modifiée'], 'team.match': ['Person matched', 'Personne associée'], 'team.left': ['Person left the team', 'Personne partie'], 'team.back': ['Person back on the team', 'Personne de retour'], 'pin.lockout': ['Too many wrong PINs', 'Trop de NIP erronés'],
    'catalog.item.add': ['Item added', 'Article ajouté'], 'catalog.item.update': ['Item changed', 'Article modifié'], 'catalog.category.add': ['Category added', 'Catégorie ajoutée'], 'catalog.category.update': ['Category changed', 'Catégorie modifiée'], 'catalog.stock': ['Stock changed', 'Stock modifié'], 'catalog.import': ['List imported', 'Liste importée'],
    'practice.on': ['Practice started', 'Pratique commencée'], 'practice.off': ['Practice stopped', 'Pratique arrêtée'], 'printer.setup': ['Printer set up', 'Imprimante configurée'], 'drawer.open': ['Drawer opened', 'Tiroir ouvert'],
    'shift.open': ['Cash drawer opened for the day', 'Caisse ouverte'], 'shift.close': ['Cash drawer closed', 'Caisse fermée'], 'sale.refund': ['Refund', 'Remboursement'], 'refund.attention': ['Card refund to check', 'Remboursement par carte à vérifier'], 'refund.resolve': ['Card refund confirmed by hand', 'Remboursement par carte confirmé à la main'], 'sale.shares': ['Service shared', 'Service partagé'], 'sale.tips': ['Tips reassigned', 'Pourboires réattribués'],
    'discount.approved': ['Discount approved', 'Rabais approuvé'], 'payment.remove': ['Payment removed', 'Paiement retiré'], 'ticket.remove': ['Unpaid bill removed', 'Facture non payée supprimée'], 'giftcard.adjust': ['Gift card changed', 'Carte-cadeau modifiée'],
    'customers.archive': ['Customer removed', 'Client retiré'], 'reports.export': ['Report saved to a file', 'Rapport enregistré'], 'terminal.attention': ['Card payment to check', 'Paiement par carte à vérifier'], 'terminal.conflict': ['Card payment conflict', 'Conflit de paiement par carte'],
    'terminal.late_approval': ['Card approved late', 'Carte approuvée en retard'], 'terminal.resolve': ['Card payment confirmed by hand', 'Paiement par carte confirmé à la main'],
    'update.ready': ['Update downloaded', 'Mise à jour téléchargée'], 'update.install': ['Update started', 'Mise à jour lancée'], 'update.done': ['Update installed', 'Mise à jour installée'], 'update.failed': ['Update not installed', 'Mise à jour non installée'], 'profile.export': ['Store file saved', 'Fichier de commerce enregistré'], 'catalog.taxes': ['Taxes applied to all items', 'Taxes appliquées à tous les articles'],
    'backup.run': ['Backup made', 'Sauvegarde faite'], 'backup.folder': ['Backup folder chosen', 'Dossier de sauvegarde choisi'], 'backup.restore': ['Backup restored', 'Sauvegarde restaurée'], 'backup.failed': ['Backup failed', 'Échec de la sauvegarde'], 'backup.folder_unavailable': ['Backup folder not reachable', 'Dossier de sauvegarde inaccessible']
  }
  return known[action] ? L(...known[action]) : action
}
export function Activity(): JSX.Element {
  const { data } = useCall('audit.list', { limit: 300 })
  if (data && !data.length) return <Empty title={L('Nothing yet', 'Rien pour le moment')}>{L('Changes to the register will be listed here.', 'Les changements à la caisse seront listés ici.')}</Empty>
  return <table className="table settings-log">
    <thead><tr><th>{L('When', 'Quand')}</th><th>{L('Who', 'Qui')}</th><th>{L('What', 'Quoi')}</th></tr></thead>
    <tbody>{data?.map((e: AuditEntry) => <tr key={e.id}><td>{dateTime(e.at)}</td><td>{e.staffName}</td><td>{words(e.action)}{e.detail && <div className="muted small">{e.detail}</div>}</td></tr>)}</tbody>
  </table>
}

export function About(): JSX.Element {
  const { data } = useCall('system.info', undefined)
  const quit = async (): Promise<void> => { if (await confirm({ title: L('Close the register?', 'Fermer la caisse?'), body: L('Your sales are saved. Open it again from the computer.', 'Vos ventes sont enregistrées. Rouvrez-la à partir de l’ordinateur.'), yes: L('Close the register', 'Fermer la caisse') })) await attempt(call('system.quit')) }
  return <>
    <table className="table"><tbody>
      <tr><th>{L('Version', 'Version')}</th><td>{data?.version}</td></tr>
      <tr><th>{L('Data is kept in', 'Les données sont dans')}</th><td className="settings-path">{data?.dataPath}</td></tr>
      <tr><th>{L('Internet', 'Internet')}</th><td>{data && (data.online ? <Badge tone="good">{L('Connected', 'Connecté')}</Badge> : <Badge tone="warn">{L('Not connected. Cash sales still work.', 'Non connecté. Les ventes comptant fonctionnent.')}</Badge>)}</td></tr>
    </tbody></table>
    <div><Button icon={Power} onClick={() => void quit()}>{L('Close the register', 'Fermer la caisse')}</Button></div>
  </>
}
