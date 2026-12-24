import { useEffect, useState } from 'react'
import { Pencil, UserPlus, Users } from 'lucide-react'
import type { Customer } from '@shared/types'
import { Avatar, Badge, Button, Empty, Field, Input, Modal, Page, SearchBox } from '@/ui/kit'
import { confirm, toast } from '@/ui/overlays'
import { attempt, call, useCall } from '@/lib/api'
import { $, L, date, errText } from '@/lib/i18n'
import { app, go } from '@/lib/app'
import { useDebounced } from '@/lib/store'
import type { ScreenModule } from '../types'
import './style.css'

const months = (): string[] => Array.from({ length: 12 }, (_, i) => date(new Date(2000, i, 1), { month: 'long' }))
function birthdayText(b: string): string {
  const p = b.split('-').map(Number), [m, d] = p.slice(-2)
  return date(new Date(p.length === 3 ? p[0] : 2000, m - 1, d), { month: 'long', day: 'numeric', year: p.length === 3 ? 'numeric' : undefined })
}

function Editor({ customer, onClose, onSaved }: { customer: Customer | null; onClose: () => void; onSaved: (c: Customer) => void }): JSX.Element {
  const parts = customer?.birthday?.split('-') ?? []
  const [f, setF] = useState({ name: customer?.name ?? '', phone: customer?.phone ?? '', email: customer?.email ?? '', notes: customer?.notes ?? '', month: parts.at(-2) ?? '', day: parts.at(-1) ?? '' })
  const year = parts.length === 3 ? parts[0] : ''
  const set = (k: keyof typeof f) => (e: { target: { value: string } }): void => setF({ ...f, [k]: e.target.value })
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    setBusy(true)
    const birthday = f.month && f.day ? `${year ? `${year}-` : ''}${f.month}-${f.day}` : null
    const c = await attempt(call('customers.save', { id: customer?.id, name: f.name.trim(), phone: f.phone, email: f.email, notes: f.notes, birthday }))
    setBusy(false)
    if (c) { toast(L('Customer saved', 'Client enregistré')); onSaved(c) }
  }
  return (
    <Modal title={customer ? L('Edit customer', 'Modifier la fiche') : L('New customer', 'Nouveau client')} onClose={onClose}
      footer={<><Button big onClick={onClose}>{L('Cancel', 'Annuler')}</Button><Button big kind="primary" busy={busy} disabled={!f.name.trim()} onClick={save}>{L('Save customer', 'Enregistrer')}</Button></>}>
      <Field label={L('Name', 'Nom')}><Input autoFocus value={f.name} onChange={set('name')} /></Field>
      <div className="cols-2">
        <Field label={L('Phone', 'Téléphone')}><Input value={f.phone} onChange={set('phone')} inputMode="tel" /></Field>
        <Field label={L('Email', 'Courriel')}><Input value={f.email} onChange={set('email')} inputMode="email" /></Field>
        <Field label={L('Birthday month', 'Mois d’anniversaire')}><select className="input" value={f.month} onChange={set('month')}><option value="">—</option>{months().map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}</select></Field>
        <Field label={L('Birthday day', 'Jour d’anniversaire')}><select className="input" value={f.day} onChange={set('day')}><option value="">—</option>{Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, '0')).map((d) => <option key={d} value={d}>{+d}</option>)}</select></Field>
      </div>
      <Field label={L('Notes', 'Notes')} help={L('Allergies, favourite colours, anything to remember.', 'Allergies, couleurs préférées, tout ce qu’il faut retenir.')}><textarea className="input" rows={4} value={f.notes} onChange={set('notes')} /></Field>
    </Modal>
  )
}

/** Opens the register on a bill that already has this customer; an unused one is reused, not piled up. */
async function newSale(c: Customer): Promise<void> {
  const open = await attempt(call('tickets.list'))
  if (!open) return
  const now = new Date().toISOString()
  const ticket = open.find((t) => t.customerId === c.id && !t.lines.length)
    ?? await attempt(call('tickets.save', { id: crypto.randomUUID(), label: '', customerId: c.id, customerName: c.name, lines: [], discount: null, note: '', appointmentId: null, createdAt: now, updatedAt: now }))
  if (ticket) go('register', { ticketId: ticket.id })
}

function Detail({ id, version, onEdit, onArchived }: { id: string; version: number; onEdit: (c: Customer) => void; onArchived: () => void }): JSX.Element {
  const { data, error } = useCall('customers.get', { id }, [id, version])
  if (error) return <div className="notice bad">{errText(error)}</div>
  if (!data || data.customer.id !== id) return <div />
  const { customer: c, sales } = data
  const archive = async (): Promise<void> => {
    if (!await confirm({ title: L(`Archive ${c.name}?`, `Archiver ${c.name} ?`), body: L('This customer will no longer appear in the list. Past receipts are kept.', 'Ce client n’apparaîtra plus dans la liste. Les reçus passés sont conservés.'), yes: L('Archive', 'Archiver'), danger: true })) return
    if (await attempt(call('customers.archive', { id }).then(() => true))) { toast(L('Customer archived', 'Client archivé')); onArchived() }
  }
  return (
    <div className="stack">
      <div className="panel stack">
        <div className="row wrap">
          <Avatar name={c.name} color="#5d6472" size={56} />
          <div className="grow"><h2>{c.name}</h2><div className="muted">{[c.phone, c.email].filter(Boolean).join(' · ') || L('No phone or email', 'Aucun téléphone ni courriel')}</div>{c.birthday && <div className="muted">{L('Birthday', 'Anniversaire')}: {birthdayText(c.birthday)}</div>}</div>
          <Button big kind="primary" onClick={() => newSale(c)}>{L('New sale for this customer', 'Nouvelle vente pour ce client')}</Button>
        </div>
        <div className={c.notes ? 'customers-notes' : 'customers-notes muted'}><b>{L('Notes', 'Notes')}</b><div>{c.notes || L('Nothing noted yet.', 'Rien de noté pour le moment.')}</div></div>
        <dl className="customers-stats">
          <div><dt>{L('Visits', 'Visites')}</dt><dd>{c.visits}</dd></div>
          <div><dt>{L('Spent', 'Dépensé')}</dt><dd>{$(c.spentCents)}</dd></div>
          <div><dt>{L('Last visit', 'Dernière visite')}</dt><dd>{c.lastVisitAt ? date(c.lastVisitAt, { year: 'numeric', month: 'short', day: 'numeric' }) : '—'}</dd></div>
        </dl>
        <div className="row"><Button icon={Pencil} onClick={() => onEdit(c)}>{L('Edit', 'Modifier')}</Button><span className="grow" /><Button kind="quiet" onClick={archive}>{L('Archive customer', 'Archiver la fiche')}</Button></div>
      </div>
      <h3>{L('Sales', 'Ventes')}</h3>
      {sales.length === 0 ? <p className="muted">{L('No sales yet.', 'Aucune vente pour le moment.')}</p> : (
        <table className="table"><thead><tr><th>Date</th><th>{L('Receipt', 'Reçu')}</th><th>{L('What', 'Détail')}</th><th className="num">Total</th></tr></thead>
          <tbody>{sales.map((s) => (
            <tr key={s.id} className="click" tabIndex={0} onClick={() => go('sales', { id: s.id })} onKeyDown={(e) => { if (e.key === 'Enter') go('sales', { id: s.id }) }}>
              <td>{date(s.createdAt, { month: 'short', day: 'numeric', year: 'numeric' })}</td><td>#{s.number} {s.type === 'refund' && <Badge tone="warn">{L('Refund', 'Remboursement')}</Badge>}</td><td>{s.itemsText}</td><td className="num">{$(s.totalCents)}</td>
            </tr>))}</tbody></table>
      )}
    </div>
  )
}

function Screen(): JSX.Element {
  const param = app.use((s) => s.params.id)
  const [query, setQuery] = useState(''), [id, setId] = useState<string | null>(param ?? null)
  const [editing, setEditing] = useState<{ c: Customer | null } | null>(null), [version, setVersion] = useState(0)
  const q = useDebounced(query)
  const { data, error } = useCall('customers.search', { query: q, limit: 100 }, [q, version])
  useEffect(() => { if (param) setId(param) }, [param])
  return (
    <Page title={L('Customers', 'Clients')} actions={<Button big kind={id ? 'plain' : 'primary'} icon={UserPlus} onClick={() => setEditing({ c: null })}>{L('Add customer', 'Ajouter un client')}</Button>}>
      <div className="customers-split">
        <div className="customers-left">
          <SearchBox autoFocus value={query} onChange={setQuery} placeholder={L('Name, phone or email', 'Nom, téléphone ou courriel')} />
          {error && <div className="notice bad">{errText(error)}</div>}
          <ul className="customers-list">
            {data?.map((c) => <li key={c.id}><button type="button" aria-current={c.id === id} onClick={() => setId(c.id)}><b className="ellipsis">{c.name}</b><span className="muted small ellipsis">{c.phone || c.email || '—'}</span></button></li>)}
          </ul>
          {data && !data.length && <p className="muted center">{q ? L('No customer matches. Check the spelling, or add them.', 'Aucun client trouvé. Vérifiez l’orthographe ou ajoutez-le.') : L('No customers yet.', 'Aucun client pour le moment.')}</p>}
        </div>
        <div className="customers-right">
          {id ? <Detail id={id} version={version} onEdit={(c) => setEditing({ c })} onArchived={() => { setId(null); setVersion((v) => v + 1) }} />
            : <Empty icon={Users} title={L('Pick a customer', 'Choisissez un client')}>{L('Their notes, visits and receipts will show here.', 'Ses notes, ses visites et ses reçus s’afficheront ici.')}</Empty>}
        </div>
      </div>
      {editing && <Editor customer={editing.c} onClose={() => setEditing(null)} onSaved={(c) => { setEditing(null); setId(c.id); setVersion((v) => v + 1) }} />}
    </Page>
  )
}
export default { id: 'customers', label: ['Customers', 'Clients'], icon: Users, Screen } satisfies ScreenModule
