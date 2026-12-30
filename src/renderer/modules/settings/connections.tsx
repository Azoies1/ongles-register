// Card terminal, appointment system and team list. The forms come from settings.adapters, so a new provider needs no screen.
import { useState } from 'react'
import { IdCard, PlugZap, RefreshCw, Send } from 'lucide-react'
import type { AdapterInfo } from '@shared/types'
import { go, useSettings } from '@/lib/app'
import { attempt, call, useCall } from '@/lib/api'
import { L, dateTime } from '@/lib/i18n'
import { confirm } from '@/ui/overlays'
import { Button, Field, Input, Segmented } from '@/ui/kit'
import { markSaved, save, SavedInput } from './parts'

type Kind = 'terminal' | 'appointments' | 'team'

export function Terminal(): JSX.Element {
  const { terminal } = useSettings()
  const list = useCall('settings.adapters', undefined).data?.terminals ?? []
  const all = list.some((a) => a.id === 'manual') ? list : [{ id: 'manual', name: '', fields: [] }, ...list]
  return <>
    <Picker title={L('Which card terminal do you use?', 'Quel terminal de paiement utilisez-vous?')} list={all} value={terminal.provider}
      label={(a) => (a.id === 'manual' ? L('Not connected (manual)', 'Non connecté (manuel)') : a.name)}
      help={(a) => (a.id === 'manual' ? L('You type the amount on the terminal yourself', 'Vous tapez le montant sur le terminal') : L('The register sends the amount', 'La caisse envoie le montant'))}
      onPick={(provider) => void save({ terminal: { provider } })} />
    <p className="notice">{terminal.provider !== 'manual' ? L('If the internet is down, choose “Not connected (manual)” above and keep taking cards on the terminal.', 'Si Internet est en panne, choisissez « Non connecté (manuel) » ci-dessus et continuez à encaisser sur le terminal.') : L('Manual mode works with any terminal, even when the internet is down: type the amount on the terminal, then tell the register whether it was approved.', 'Le mode manuel fonctionne avec tout terminal, même sans Internet : tapez le montant sur le terminal, puis indiquez à la caisse s’il a été approuvé.')}</p>
    {terminal.provider !== 'manual' && <Form kind="terminal" adapter={all.find((a) => a.id === terminal.provider)} config={terminal.config} />}
  </>
}

export function Appointments(): JSX.Element {
  const { appointments: a } = useSettings()
  const list = useCall('settings.adapters', undefined).data?.appointments ?? []
  const all = list.some((x) => x.id === 'none') ? list : [{ id: 'none', name: '', fields: [] }, ...list]
  const [sync, setSync] = useState<{ ok: boolean; message: string } | null>(null), [busy, setBusy] = useState(false)
  const syncNow = async (): Promise<void> => { setBusy(true); setSync(null); setSync((await attempt(call('appointments.sync'))) ?? null); setBusy(false) }
  return <>
    <Picker title={L('Where do you book appointments?', 'Où prenez-vous les rendez-vous?')} list={all} value={a.provider}
      label={(x) => (x.id === 'none' ? L('Not connected', 'Non connecté') : x.name)}
      help={(x) => (x.id === 'none' ? L('No appointments in the register', 'Aucun rendez-vous dans la caisse') : L('Bookings show up in the register', 'Les réservations apparaissent à la caisse'))}
      onPick={(provider) => void save({ appointments: { provider } })} />
    {a.provider !== 'none' && <Form kind="appointments" adapter={all.find((x) => x.id === a.provider)} config={a.config}>
      <div className="stack tight"><b>{L('Check for new bookings every', 'Vérifier les nouvelles réservations aux')}</b><div><Segmented value={a.syncMinutes} options={[1, 5, 15, 30].map((v) => ({ value: v, label: `${v} min` }))} onChange={(syncMinutes) => void save({ appointments: { syncMinutes } })} /></div></div>
    </Form>}
    {a.provider !== 'none' && <>
      <div><Button icon={RefreshCw} busy={busy} onClick={() => void syncNow()}>{L('Sync now', 'Synchroniser maintenant')}</Button></div>
      {sync && <p role="status" className={`notice ${sync.ok ? 'good' : 'bad'}`}>{sync.message}</p>}
    </>}
  </>
}

/** An add-on, turned on in Features. */
export function Team(): JSX.Element | null {
  const { team } = useSettings()
  const adapter = useCall('settings.adapters', undefined).data?.teams.find((a) => a.id === team.provider)
  if (!adapter) return null
  return <>
    <p className="muted">{L(`New people, names and departures are copied from ${adapter.name}. Roles and PINs stay in the register, and owners are never removed. Bookings are not copied.`, `Les arrivées, les noms et les départs sont copiés de ${adapter.name}. Les rôles et les NIP restent dans la caisse, et les propriétaires ne sont jamais retirés. Les rendez-vous ne sont pas copiés.`)}</p>
    <Form kind="team" adapter={adapter} config={team.config} />
    <div><Button icon={IdCard} onClick={() => go('staff')}>{L('See the team', 'Voir l’équipe')}</Button></div>
  </>
}

/** An add-on, turned on in Features. The website itself is set up apart: see docs/WEBSITE.md. */
export function Website(): JSX.Element {
  const { website } = useSettings(), secrets = useCall('settings.secrets', undefined), state = useCall('website.state', undefined)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null), [busy, setBusy] = useState(false)
  const send = async (): Promise<void> => { setBusy(true); setResult(null); setResult((await attempt(call('website.send'))) ?? null); setBusy(false); state.reload() }
  const key = (id: string, label: string): JSX.Element => <Secret name={`website.access.${id}`} label={label} help="" saved={!!secrets.data?.[`website.access.${id}`]} done={secrets.reload} />
  return <>
    <p className="muted">{L('Sends each day’s totals, with names, tips and commissions of the team. Clients, card details and PINs stay here.', 'Envoie les totaux de chaque jour, avec les noms, pourboires et commissions de l’équipe. Les clients, les cartes et les NIP restent ici.')}</p>
    <div className="panel stack">
      <Field label={L('Website address', 'Adresse du site')}><SavedInput live placeholder="https://" value={website.url} onSave={(v) => save({ website: { url: v.trim() } })} /></Field>
      {key('clientId', L('Key, part 1 (Client ID)', 'Clé, partie 1 (Client ID)'))}
      {key('clientSecret', L('Key, part 2 (Client Secret)', 'Clé, partie 2 (Client Secret)'))}
    </div>
    <div><Button kind="primary" icon={Send} busy={busy} onClick={() => void send()}>{L('Send now', 'Envoyer maintenant')}</Button></div>
    {result ? <p role="status" className={`notice ${result.ok ? 'good' : 'bad'}`}>{result.message}</p>
      : state.data?.error ? <p className="notice bad">{state.data.error}</p>
        : state.data?.sentAt && <p className="muted small">{L(`Last sent ${dateTime(state.data.sentAt)}.`, `Dernier envoi : ${dateTime(state.data.sentAt)}.`)}</p>}
  </>
}

function Picker({ title, list, value, label, help, onPick }: { title: string; list: AdapterInfo[]; value: string; label: (a: AdapterInfo) => string; help: (a: AdapterInfo) => string; onPick: (id: string) => void }): JSX.Element {
  return <div className="settings-choices" role="radiogroup" aria-label={title}>
    {list.map((a) => <button type="button" key={a.id} role="radio" aria-checked={a.id === value} className="settings-choice" onClick={() => onPick(a.id)}><b>{label(a)}</b><small>{help(a)}</small></button>)}
  </div>
}

function Form({ kind, adapter, config, children }: { kind: Kind; adapter: AdapterInfo | undefined; config: Record<string, string>; children?: React.ReactNode }): JSX.Element | null {
  const secrets = useCall('settings.secrets', undefined)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null), [busy, setBusy] = useState(false)
  if (!adapter) return null
  const test = async (): Promise<void> => { setBusy(true); setResult(null); setResult((await attempt(kind === 'team' ? call('team.sync') : call('integrations.test', { kind }))) ?? null); setBusy(false) }
  return <>
    <div className="panel stack">
      {adapter.fields.map((f) => f.secret
        ? <Secret key={adapter.id + f.key} name={`${kind}.${adapter.id}.${f.key}`} label={L(f.label, f.labelFr)} help={L(f.help ?? '', f.helpFr ?? '')} saved={!!secrets.data?.[`${kind}.${adapter.id}.${f.key}`]} done={secrets.reload} />
        : <Field key={adapter.id + f.key} label={L(f.label, f.labelFr)} help={L(f.help ?? '', f.helpFr ?? '')}><SavedInput live placeholder={f.placeholder} value={config[f.key] ?? ''} onSave={(v) => save({ [kind]: { config: { [f.key]: v.trim() } } })} /></Field>)}
      {children}
    </div>
    <div>{kind === 'team' ? <Button kind="primary" icon={RefreshCw} busy={busy} onClick={() => void test()}>{L('Update the team now', 'Mettre l’équipe à jour')}</Button> : <Button kind="primary" icon={PlugZap} busy={busy} onClick={() => void test()}>{L('Test connection', 'Tester la connexion')}</Button>}</div>
    {result && <p role="status" className={`notice ${result.ok ? 'good' : 'bad'}`}>{result.message}</p>}
  </>
}

/** A saved key is never shown again: it can only be replaced or removed. */
function Secret({ name, label, help, saved, done }: { name: string; label: string; help: string; saved: boolean; done: () => void }): JSX.Element {
  const [value, setValue] = useState(''), [replacing, setReplacing] = useState(false)
  const store = async (v: string): Promise<void> => {
    if ((await attempt(call('settings.setSecret', { key: name, value: v }).then(() => true))) === undefined) return
    markSaved(); setValue(''); setReplacing(false); done()
  }
  const remove = async (): Promise<void> => {
    if (await confirm({ title: L(`Remove ${label}?`, `Retirer : ${label}?`), body: L('The connection stops working until you enter it again.', 'La connexion cessera de fonctionner jusqu’à ce que vous l’entriez de nouveau.'), yes: L('Remove', 'Retirer'), danger: true })) await store('')
  }
  return <div className="field"><span className="field-label">{label}</span>
    {saved && !replacing
      ? <div className="row"><span className="grow"><b>{L('Saved', 'Enregistré')} ••••••••</b></span><Button onClick={() => setReplacing(true)}>{L('Replace', 'Remplacer')}</Button><Button kind="danger" onClick={() => void remove()}>{L('Remove', 'Retirer')}</Button></div>
      : <div className="row"><Input type="password" aria-label={label} autoComplete="off" value={value} placeholder={L('Paste it here', 'Collez-le ici')} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && value.trim()) void store(value) }} /><Button kind={value.trim() ? 'primary' : 'plain'} disabled={!value.trim()} onClick={() => void store(value)}>{L('Save', 'Enregistrer')}</Button></div>}
    {help && <span className="field-help">{help}</span>}
  </div>
}
