import { useState } from 'react'
import { Cable, Inbox, Network, PrinterCheck, Search, Ban } from 'lucide-react'
import type { PrintResult, Settings } from '@shared/types'
import type { Out } from '@shared/api'
import { useSettings } from '@/lib/app'
import { attempt, call } from '@/lib/api'
import { L } from '@/lib/i18n'
import { toast } from '@/ui/overlays'
import { Badge, Button, Field, Segmented, Toggle } from '@/ui/kit'
import { markSaved, save, SavedInput } from './parts'

/** usb://RONGTA/RP332?serial=1 → RONGTA RP332; a queue name stays as it is */
const shown = (q: string): string => { try { return q.startsWith('usb://') ? decodeURIComponent(q.slice(6).split('?')[0]).replace(/\//g, ' ') : q } catch { return q } }

export function PrinterSection(): JSX.Element {
  const p = useSettings().printer
  const set = (patch: Partial<Settings['printer']>): Promise<boolean> => save({ printer: patch })
  const [result, setResult] = useState<PrintResult | null>(null), [busy, setBusy] = useState('')
  const [found, setFound] = useState<Out<'printer.discover'>>()
  const run = async (what: string, job: Promise<PrintResult>): Promise<PrintResult | undefined> => {
    setBusy(what); setResult(null)
    const r = await attempt(job)
    setBusy('')
    if (r) setResult(r)
    return r
  }
  const search = async (): Promise<void> => { setBusy('search'); setFound(await attempt(call('printer.discover'))); setBusy('') }
  const use = async (uri: string): Promise<void> => { if ((await run(uri, call('printer.setupUsb', { uri })))?.ok) markSaved() }
  const whole = (v: string, min: number, max: number, go: (n: number) => void): void => {
    const n = Number(v)
    if (v.trim() && Number.isInteger(n) && n >= min && n <= max) go(n)
    else toast(L(`Type a number from ${min} to ${max}.`, `Entrez un nombre de ${min} à ${max}.`), 'bad')
  }
  const choice = (id: Settings['printer']['driver'], Icon: typeof Cable, title: string, help: string): JSX.Element =>
    <button type="button" role="radio" aria-checked={p.driver === id} className="settings-choice" onClick={() => { setResult(null); void set({ driver: id }) }}><Icon size={24} aria-hidden /><b>{title}</b><small>{help}</small></button>
  return <>
    <div className="settings-choices" role="radiogroup" aria-label={L('How is the printer connected?', 'Comment l’imprimante est-elle branchée?')}>
      {choice('network', Network, L('Network cable', 'Câble réseau'), L('Recommended', 'Recommandé'))}
      {choice('usb', Cable, L('USB cable', 'Câble USB'), L('Straight into the computer', 'Directement à l’ordinateur'))}
      {choice('none', Ban, L('No printer', 'Aucune imprimante'), L('Receipts are not printed', 'Aucun reçu imprimé'))}
    </div>
    {p.driver === 'network' && <div className="panel stack">
      <div className="settings-ip">
        <Field label={L('Printer’s IP address', 'Adresse IP de l’imprimante')}><SavedInput live placeholder="192.168.1.87" value={p.host} onSave={(host) => set({ host: host.trim() })} /></Field>
        <Field label="Port" help={L('Usually 9100', 'Souvent 9100')}><SavedInput inputMode="numeric" value={String(p.port)} onSave={(v) => whole(v, 1, 65535, (port) => void set({ port }))} /></Field>
      </div>
      <div className="notice">
        <b>{L('How to find the address (Rongta printers)', 'Comment trouver l’adresse (imprimantes Rongta)')}</b>
        <ol><li>{L('Turn the printer off.', 'Éteignez l’imprimante.')}</li><li>{L('Hold the FEED button while switching it on.', 'Maintenez le bouton FEED enfoncé en l’allumant.')}</li><li>{L('A page prints. Copy the “IP address” written on it here.', 'Une page s’imprime. Recopiez ici l’« IP address » qui y est écrite.')}</li></ol>
      </div>
    </div>}
    {p.driver === 'usb' && <div className="panel stack">
      <p>{p.queue ? <>{L('Current printer:', 'Imprimante actuelle :')} <b>{shown(p.queue)}</b></> : L('No USB printer chosen yet. Plug it in, turn it on, then search.', 'Aucune imprimante USB choisie. Branchez-la, allumez-la, puis cherchez.')}</p>
      <div><Button kind={p.queue ? 'plain' : 'primary'} icon={Search} busy={busy === 'search'} onClick={() => void search()}>{L('Search for the printer', 'Chercher l’imprimante')}</Button></div>
      {found && !found.usb?.length && <p className="notice warn">{found.usb ? L('No USB printer was found. Check that it is on and plugged in, then search again.', 'Aucune imprimante USB trouvée. Vérifiez qu’elle est allumée et branchée, puis cherchez de nouveau.') : L('This computer could not search for USB printers. Try again, or use a network cable.', 'Cet ordinateur n’a pas pu chercher les imprimantes USB. Réessayez ou utilisez un câble réseau.')}</p>}
      {found?.usb?.map((u) => <div key={u.uri} className="settings-found"><b>{u.name}</b><Button disabled={u.uri === p.queue} busy={busy === u.uri} onClick={() => void use(u.uri)}>{u.uri === p.queue ? L('In use', 'Utilisée') : L('Use this one', 'Utiliser celle-ci')}</Button></div>)}
      {!!found?.queues.length && <><p className="muted small">{L('Or a printer already installed on this computer:', 'Ou une imprimante déjà installée sur cet ordinateur :')}</p>
        {found.queues.map((q) => <div key={q.name} className="settings-found"><span>{q.name} {q.gone && <Badge tone="warn">{L('Old entry, not connected', 'Ancienne entrée, non connectée')}</Badge>}</span><Button disabled={q.gone || q.name === p.queue} onClick={() => void set({ driver: 'usb', queue: q.name })}>{q.name === p.queue ? L('In use', 'Utilisée') : L('Use this one', 'Utiliser celle-ci')}</Button></div>)}</>}
    </div>}
    {p.driver !== 'none' && <>
      <div className="panel stack">
        <div className="stack tight"><b>{L('Paper width', 'Largeur du papier')}</b><div><Segmented value={p.widthChars} options={[{ value: 48, label: '80 mm' }, { value: 42, label: L('80 mm, large letters', '80 mm, grosses lettres') }, { value: 32, label: '58 mm' }]} onChange={(widthChars) => void set({ widthChars })} /></div></div>
        <div><Toggle label={L('Print French accents', 'Imprimer les accents')} help={L('Turn off if strange symbols appear.', 'Désactivez si des symboles étranges apparaissent.')} on={p.accents} onChange={(accents) => void set({ accents })} />
          <Toggle label={L('Open the drawer for cash sales', 'Ouvrir le tiroir aux ventes comptant')} on={p.openDrawerOnCash} onChange={(openDrawerOnCash) => void set({ openDrawerOnCash })} /></div>
        <details className="settings-advanced"><summary>{L('Advanced', 'Avancé')}</summary>
          <div className="cols-2">
            <Field label={L('Accent code page number', 'Numéro de page de codes')} help={L('Usually 16. Try another if accents are wrong.', 'Souvent 16. Essayez-en un autre si les accents sont mauvais.')}><SavedInput inputMode="numeric" value={String(p.codepage)} onSave={(v) => whole(v, 0, 255, (codepage) => void set({ codepage }))} /></Field>
            <div className="field"><span className="field-label">{L('Drawer pin', 'Broche du tiroir')}</span><div><Segmented value={p.drawerPin} options={[{ value: 0, label: 'Pin 2' }, { value: 1, label: 'Pin 5' }]} onChange={(drawerPin) => void set({ drawerPin })} /></div><span className="field-help">{L('Change it if the drawer does not open.', 'Changez si le tiroir ne s’ouvre pas.')}</span></div>
          </div>
        </details>
      </div>
      <div className="row wrap">
        <Button big kind="primary" icon={PrinterCheck} busy={busy === 'test'} onClick={() => void run('test', call('print.test'))}>{L('Print a test page', 'Imprimer une page d’essai')}</Button>
        <Button big icon={Inbox} busy={busy === 'drawer'} onClick={() => void run('drawer', call('drawer.open', { reason: 'Test from Settings' }))}>{L('Open the drawer', 'Ouvrir le tiroir')}</Button>
      </div>
      {result && <p role="status" className={`notice ${result.ok ? 'good' : 'bad'}`}>{result.message}</p>}
    </>}
    <div className="panel stack tight">
      <h3>{L('The cash drawer', 'Le tiroir-caisse')}</h3>
      <div className="settings-diagram"><span>{L('Computer', 'Ordinateur')}</span><i>→</i><span>{L('Printer', 'Imprimante')}</span><i>→</i><span>{L('Cash drawer', 'Tiroir-caisse')}</span></div>
      <p className="muted small">{L('The drawer’s cable plugs into the PRINTER (the socket marked “DK” or drawer), not into the computer.', 'Le câble du tiroir se branche dans l’IMPRIMANTE (prise marquée « DK » ou tiroir), pas dans l’ordinateur.')}</p>
    </div>
  </>
}
