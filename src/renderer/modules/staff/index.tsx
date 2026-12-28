import { useState } from 'react'
import { IdCard, KeyRound, Plus, UserRoundX } from 'lucide-react'
import type { Role, Staff } from '@shared/types'
import { app, boot, refreshStaff } from '@/lib/app'
import { attempt, call, useCall, useEvent } from '@/lib/api'
import { L } from '@/lib/i18n'
import { confirm, toast } from '@/ui/overlays'
import { Avatar, Badge, Button, Field, Input, Modal, Page, PinPad, Segmented, } from '@/ui/kit'
import type { ScreenModule } from '../types'
import { palette, Swatches } from '../settings/parts'
import { Sync } from './Sync'
import './style.css'

const roleName = (r: Role): string => ({ owner: L('Owner', 'Propriétaire'), manager: L('Manager', 'Gérant'), staff: L('Staff', 'Employé') })[r]
const roleCan = (r: Role): string => ({
  owner: L('Everything, including settings and the team.', 'Tout, y compris les réglages et l’équipe.'),
  manager: L('Sells, refunds, gives discounts, sees reports and changes prices.', 'Vend, rembourse, accorde des rabais, voit les rapports et change les prix.'),
  staff: L('Takes payments and counts the cash drawer.', 'Encaisse et compte le tiroir-caisse.')
})[r]

function Screen(): JSX.Element {
  const [all, setAll] = useState(false), [editing, setEditing] = useState<Staff | 'new' | null>(null)
  const { data, reload } = useCall('staff.list', { includeInactive: true })
  useEvent('team', reload)
  const people = (data ?? []).filter((s) => all || s.active)
  const gone = (data ?? []).some((s) => !s.active)
  return (
    <Page title={L('Team', 'Équipe')} actions={<>
      {gone && <Button kind="quiet" aria-pressed={all} onClick={() => setAll(!all)}>{all ? L('Hide people who left', 'Masquer les anciens') : L('Show people who left', 'Voir les anciens')}</Button>}
      <Button kind="primary" icon={Plus} onClick={() => setEditing('new')}>{L('Add a person', 'Ajouter une personne')}</Button>
    </>}>
      <Sync />
      <div className="staff-grid">
        {people.map((s) => <button type="button" key={s.id} className="staff-card" onClick={() => setEditing(s)}>
          <span className="row"><Avatar name={s.name} color={s.color} size={52} /><span className="grow"><h2 className="ellipsis">{s.name}</h2><Badge tone="accent">{roleName(s.role)}</Badge></span></span>
          <span className="muted">{roleCan(s.role)}</span>
          <span className="row wrap">
            {!s.active ? <Badge>{L('No longer here', 'Parti')}</Badge> : s.hasPin ? <Badge tone="good">{L('PIN set', 'NIP créé')}</Badge> : <Badge tone="warn">{L('No PIN: cannot sign in', 'Sans NIP : connexion impossible')}</Badge>}
            {s.commissionPct > 0 && <Badge>{L(`Commission ${s.commissionPct}%`, `Commission ${s.commissionPct} %`)}</Badge>}
          </span>
          <span className="staff-edit">{L('Change', 'Modifier')}</span>
        </button>)}
      </div>
      {editing && <Person person={editing === 'new' ? null : editing} count={data?.length ?? 0} close={() => setEditing(null)} saved={() => { setEditing(null); reload() }} />}
    </Page>
  )
}

function Person({ person, count, close, saved }: { person: Staff | null; count: number; close: () => void; saved: () => void }): JSX.Element {
  const [f, setF] = useState({ name: person?.name ?? '', role: person?.role ?? ('staff' as Role), color: person?.color ?? palette[count % palette.length], commission: String(person?.commissionPct ?? 0), externalId: person?.externalId ?? '' })
  const [pin, setPin] = useState(''), [asking, setAsking] = useState(false), [busy, setBusy] = useState(false)
  const set = (p: Partial<typeof f>): void => setF({ ...f, ...p })
  const commission = Number(f.commission.replace(',', '.') || 0)
  const send = async (active: boolean): Promise<void> => {
    if (!(commission >= 0 && commission <= 100)) return void toast(L('Commission must be between 0 and 100.', 'La commission doit être entre 0 et 100.'), 'bad')
    setBusy(true)
    const out = await attempt(call('staff.save', { id: person?.id, name: f.name.trim(), role: f.role, color: f.color, commissionPct: commission, externalId: f.externalId.trim() || null, active, pin: pin || undefined }))
    setBusy(false)
    if (!out) return
    toast(out.active ? L(`${out.name} saved.`, `${out.name} : enregistré.`) : L(`${out.name} is off the team.`, `${out.name} ne fait plus partie de l’équipe.`))
    saved()
    await attempt(out.id === app.get().session?.id ? boot() : refreshStaff())
  }
  const leave = async (): Promise<void> => {
    if (await confirm({ title: L(`${f.name} no longer works here?`, `${f.name} ne travaille plus ici?`), body: L('They can no longer sign in. Their past sales are kept.', 'La personne ne pourra plus se connecter. Ses ventes passées sont conservées.'), yes: L('Remove from the team', 'Retirer de l’équipe'), danger: true })) await send(false)
  }
  return (
    <Modal title={person ? person.name : L('New person', 'Nouvelle personne')} onClose={close} footer={<>
      {person && (person.active
        ? <Button kind="danger" icon={UserRoundX} className="staff-left" onClick={() => void leave()}>{L('No longer works here', 'Ne travaille plus ici')}</Button>
        : <Button className="staff-left" onClick={() => void send(true)}>{L('Bring back', 'Réintégrer')}</Button>)}
      <Button onClick={close}>{L('Cancel', 'Annuler')}</Button>
      <Button kind="primary" busy={busy} disabled={!f.name.trim()} onClick={() => void send(person?.active ?? true)}>{L('Save', 'Enregistrer')}</Button>
    </>}>
      <Field label={L('Name', 'Nom')}><Input autoFocus={!person} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <div className="field"><span className="field-label">{L('Role', 'Rôle')}</span>
        <div><Segmented<Role> label={L('Role', 'Rôle')} value={f.role} options={(['staff', 'manager', 'owner'] as Role[]).map((r) => ({ value: r, label: roleName(r) }))} onChange={(role) => set({ role })} /></div>
        <span className="field-help">{roleCan(f.role)}</span></div>
      <div className="row between">
        <span><b>{L('PIN', 'NIP')}</b><br /><span className="muted small">{pin ? L('New PIN ready. Press Save.', 'Nouveau NIP prêt. Appuyez sur Enregistrer.') : person?.hasPin ? L('A PIN is set.', 'Un NIP est créé.') : L('No PIN yet.', 'Aucun NIP pour le moment.')}</span></span>
        <Button icon={KeyRound} onClick={() => setAsking(true)}>{person?.hasPin || pin ? L('Change PIN', 'Changer le NIP') : L('Set a PIN', 'Créer un NIP')}</Button>
      </div>
      <div className="field"><span className="field-label">{L('Colour', 'Couleur')}</span><Swatches label={L('Colour', 'Couleur')} value={f.color} onChange={(color) => set({ color })} /></div>
      <Field label={L('Commission on services (%)', 'Commission sur les services (%)')} help={L('0 if none. Used in reports.', '0 s’il n’y en a pas. Sert aux rapports.')}><Input inputMode="decimal" value={f.commission} onFocus={(e) => e.target.select()} onChange={(e) => set({ commission: e.target.value })} /></Field>
      <details className="staff-advanced"><summary>{L('Advanced', 'Avancé')}</summary>
        <Field label={L('Appointment app ID', 'Identifiant dans l’application de rendez-vous')} help={L('Only if bookings do not find this person by name (Square “team member ID”).', 'Seulement si les réservations ne trouvent pas la personne par son nom (« team member ID » de Square).')}><Input value={f.externalId} onChange={(e) => set({ externalId: e.target.value })} /></Field>
      </details>
      {asking && <NewPin close={() => setAsking(false)} done={(p) => { setPin(p); setAsking(false) }} />}
    </Modal>
  )
}

function NewPin({ close, done }: { close: () => void; done: (pin: string) => void }): JSX.Element {
  const [first, setFirst] = useState(''), [typed, setTyped] = useState(''), [error, setError] = useState('')
  const enter = (): void => {
    if (!first) { setFirst(typed); setTyped('') } else if (typed === first) { done(typed) } else {
      setFirst(''); setTyped(''); setError(L('The two PINs were different. Start again.', 'Les deux NIP sont différents. Recommencez.'))
    }
  }
  return <Modal size="s" title={first ? L('Type the same PIN again', 'Entrez le même NIP encore') : L('Choose a PIN', 'Choisissez un NIP')} onClose={close}>
    <p className="muted center">{L('4 to 6 digits', '4 à 6 chiffres')}</p>
    <PinPad value={typed} onChange={(v) => { setTyped(v); if (v) setError('') }} onEnter={enter} error={error} />
  </Modal>
}
export default { id: 'staff', label: ['Team', 'Équipe'], icon: IdCard, needs: 'manageStaff', Screen } satisfies ScreenModule
