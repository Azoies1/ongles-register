import { useEffect, useState } from 'react'
import { UserPlus, UserX } from 'lucide-react'
import type { Customer, Discount, Item } from '@shared/types'
import { Button, Field, Input, Keypad, Modal, SearchBox, Toggle } from '@/ui/kit'
import { app, refreshShift, useSettings } from '@/lib/app'
import { attempt, call, useCall } from '@/lib/api'
import { $, L, nameOf } from '@/lib/i18n'
import { useDebounced } from '@/lib/store'
import { toast } from '@/ui/overlays'
import { DiscountPicker } from './DiscountPicker'
import { addLine, change, hold, reg, unnamed } from './state'
import { StaffPick } from './TicketPanel'

type Close = { onClose: () => void }

export function PriceDialog({ item, onDone, onClose }: Close & { item: Item; onDone: (cents: number) => void }): JSX.Element {
  const from = item.priceCents ?? 0
  const [cents, setCents] = useState(from), [typed, setTyped] = useState(false)
  const ok = (): void => { if (cents > 0) { onDone(cents); onClose() } }
  // The first key replaces the starting price instead of adding a digit to it.
  const type = (v: number): void => { setCents(typed || !from ? v : v < cents || v === cents * 100 ? 0 : v - cents * 10); setTyped(true) }
  return (
    <Modal title={nameOf(item)} onClose={onClose} size="s" footer={<Button big block kind="primary" disabled={!cents} onClick={ok}>{cents ? L(`Add at ${$(cents)}`, `Ajouter à ${$(cents)}`) : L('Type the price', 'Entrez le prix')}</Button>}>
      {from > 0 && <>
        <p className="muted center">{L(`Starts at ${$(from)}. Is there anything extra?`, `À partir de ${$(from)}. Y a-t-il un supplément?`)}</p>
        <div className="register-extra-price">{[0, 500, 1000, 1500, 2000].map((x) => (
          <Button key={x} aria-pressed={cents === from + x} onClick={() => { setCents(from + x); setTyped(false) }}>{x ? `+${x / 100}` : L('No extra', 'Sans')}</Button>
        ))}</div>
      </>}
      <Keypad value={cents} onChange={type} onEnter={ok} />
    </Modal>
  )
}

export function CustomDialog({ onClose }: Close): JSX.Element {
  const taxes = useSettings().taxes
  const [name, setName] = useState(''), [cents, setCents] = useState(0), [taxed, setTaxed] = useState(true)
  const ok = (): void => {
    if (cents <= 0) return
    const staffId = reg.get().lastStaff
    addLine({ kind: 'custom', itemId: null, name: name.trim() || L('Other', 'Autre'), qty: 1, unitCents: cents, taxIds: taxed ? taxes.map((t) => t.id) : [], discount: null, staffId, note: '', giftCode: null })
    onClose()
  }
  return (
    <Modal title={L('Other amount', 'Autre montant')} onClose={onClose} footer={<Button big kind="primary" disabled={!cents} onClick={ok}>{cents ? L(`Add ${$(cents)}`, `Ajouter ${$(cents)}`) : L('Type the amount', 'Entrez le montant')}</Button>}>
      <form className="register-split-form" onSubmit={(e) => { e.preventDefault(); ok() }}>
        <div className="stack">
          <Field label={L('What is it? (optional)', 'Qu’est-ce que c’est ? (facultatif)')}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={L('Nail art, repair…', 'Nail art, réparation…')} /></Field>
          {taxes.length > 0 && <Toggle on={taxed} onChange={setTaxed} label={L('Charge taxes', 'Ajouter les taxes')} />}
        </div>
        <Keypad value={cents} onChange={setCents} onEnter={ok} />
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

export function GiftSellDialog({ onClose }: Close): JSX.Element {
  const [code, setCode] = useState(''), [cents, setCents] = useState(0)
  useEffect(() => { void attempt(call('giftcards.newCode')).then((c) => { if (c) setCode((old) => old || c) }) }, [])
  const ok = (): void => {
    if (cents <= 0 || !code.trim()) return
    addLine({ kind: 'giftcard', itemId: null, name: L('Gift card', 'Carte-cadeau'), qty: 1, unitCents: cents, taxIds: [], discount: null, staffId: null, note: '', giftCode: code.trim().toUpperCase() })
    onClose()
  }
  return (
    <Modal title={L('Sell a gift card', 'Vendre une carte-cadeau')} onClose={onClose} footer={<Button big kind="primary" disabled={!cents || !code.trim()} onClick={ok}>{cents ? L(`Add gift card ${$(cents)}`, `Ajouter la carte de ${$(cents)}`) : L('Choose an amount', 'Choisissez un montant')}</Button>}>
      <form className="register-split-form" onSubmit={(e) => { e.preventDefault(); ok() }}>
        <div className="stack">
          <Field label={L('Card number', 'Numéro de la carte')} help={L('Scan your card, or keep this number and write it on the card.', 'Balayez la carte, ou gardez ce numéro et écrivez-le sur la carte.')}>
            <Input value={code} onChange={(e) => setCode(e.target.value)} onFocus={(e) => e.target.select()} />
          </Field>
          <div className="register-chips">{[2500, 5000, 7500, 10000, 15000, 20000].map((a) => <button type="button" key={a} aria-pressed={cents === a} onClick={() => setCents(a)}>{$(a)}</button>)}</div>
        </div>
        <Keypad value={cents} onChange={setCents} onEnter={ok} />
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

export function CustomerDialog({ onClose }: Close): JSX.Element {
  const [query, setQuery] = useState(''), [creating, setCreating] = useState(false)
  const [name, setName] = useState(''), [phone, setPhone] = useState(''), [email, setEmail] = useState(''), [busy, setBusy] = useState(false)
  const q = useDebounced(query.trim())
  const { data } = useCall('customers.search', { query: q, limit: 8 }, [q])
  const current = reg.use((s) => s.ticket.customerName)
  const pick = (c: Customer | null): void => { change({ customerId: c?.id ?? null, customerName: c?.name ?? null }); onClose() }
  const start = (): void => {
    const digits = /^[\d\s()+-]+$/.test(query)
    setName(digits ? '' : query.trim()); setPhone(digits ? query.trim() : ''); setCreating(true)
  }
  const create = async (): Promise<void> => {
    if (!name.trim() || busy) return
    setBusy(true)
    const c = await attempt(call('customers.save', { name: name.trim(), phone: phone.trim(), email: email.trim() }))
    setBusy(false)
    if (c) pick(c)
  }
  if (creating) return (
    <Modal title={L('New customer', 'Nouveau client')} onClose={onClose} footer={<>
      <Button big onClick={() => setCreating(false)}>{L('Back', 'Retour')}</Button>
      <Button big kind="primary" busy={busy} disabled={!name.trim()} onClick={() => void create()}>{L('Save customer', 'Enregistrer le client')}</Button>
    </>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void create() }}>
        <Field label={L('Name', 'Nom')}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={L('Phone (optional)', 'Téléphone (facultatif)')}><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <Field label={L('Email (optional)', 'Courriel (facultatif)')}><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
  return (
    <Modal title={L('Customer', 'Client')} onClose={onClose} footer={<>
      {current && <Button big icon={UserX} onClick={() => pick(null)}>{L('Remove customer', 'Retirer le client')}</Button>}
      <span className="grow" />
      <Button big kind="primary" icon={UserPlus} onClick={start}>{L('New customer', 'Nouveau client')}</Button>
    </>}>
      <SearchBox autoFocus value={query} onChange={setQuery} placeholder={L('Name or phone number', 'Nom ou numéro de téléphone')} />
      <ul className="register-people">
        {data?.map((c) => <li key={c.id}><button type="button" onClick={() => pick(c)}><b>{c.name}</b><span className="muted">{c.phone}</span></button></li>)}
      </ul>
      {data && !data.length && <p className="muted center">{q ? L('No one found. Add them as a new customer.', 'Personne trouvée. Ajoutez ce client.') : L('Your customers will appear here.', 'Vos clients apparaîtront ici.')}</p>}
    </Modal>
  )
}

export function DiscountDialog({ onClose }: Close): JSX.Element {
  const [value, setValue] = useState<Discount | null>(reg.get().ticket.discount)
  const ok = (): void => {
    change({ discount: value && { ...value, reason: value.reason.trim() || L('Discount', 'Rabais') } })
    onClose()
  }
  return (
    <Modal title={L('Discount on the whole ticket', 'Rabais sur toute la facture')} onClose={onClose} footer={<Button big kind="primary" onClick={ok}>{value ? L('Apply discount', 'Appliquer le rabais') : L('No discount', 'Aucun rabais')}</Button>}>
      <DiscountPicker value={value} onChange={setValue} />
    </Modal>
  )
}

export function HoldDialog({ onClose }: Close): JSX.Element {
  const t = reg.get().ticket
  const [label, setLabel] = useState(t.label)
  const ok = (): void => { hold(label.trim()); onClose(); toast(L('Ticket put on hold', 'Facture mise en attente')) }
  return (
    <Modal title={L('Put this ticket on hold', 'Mettre la facture en attente')} onClose={onClose} size="s" footer={<Button big kind="primary" onClick={ok}>{L('Put on hold', 'Mettre en attente')}</Button>}>
      <form onSubmit={(e) => { e.preventDefault(); ok() }}>
        <Field label={L('Name it (optional)', 'Donnez-lui un nom (facultatif)')} help={L('For example “Chair 3” or “Red coat”.', 'Par exemple « Chaise 3 » ou « Manteau rouge ».')}>
          <Input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t.customerName ?? ''} />
        </Field>
      </form>
    </Modal>
  )
}

export function OpenDayDialog({ onClose }: Close): JSX.Element {
  const [cents, setCents] = useState(0), [busy, setBusy] = useState(false)
  const ok = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const shift = await attempt(call('shift.open', { floatCents: cents }))
    // someone else may already have opened it: look either way
    await attempt(refreshShift())
    setBusy(false)
    if (shift || app.get().shift) onClose()
  }
  return (
    <Modal title={L('Open the day', 'Ouvrir la journée')} onClose={onClose} size="s" footer={<Button big block kind="primary" busy={busy} onClick={() => void ok()}>{L(`Open with ${$(cents)} in the drawer`, `Ouvrir avec ${$(cents)} dans le tiroir`)}</Button>}>
      <p className="center muted">{L('How much cash is in the drawer right now?', 'Combien d’argent y a-t-il dans le tiroir ?')}</p>
      <Keypad value={cents} onChange={setCents} onEnter={() => void ok()} />
    </Modal>
  )
}

/** Last chance before the money: tips and commission need a name. */
export function WhoDialog({ onDone, onClose }: Close & { onDone: (staffId: string | null) => void }): JSX.Element {
  const lines = unnamed(reg.get().ticket)
  return (
    <Modal title={lines.length > 1 ? L('Who did these?', 'Qui a fait ces services ?') : L('Who did this?', 'Qui a fait ce service ?')} onClose={onClose}>
      <p className="muted">{lines.map((l) => l.name).join(' · ')}</p>
      <StaffPick bare staff={app.get().staff} value={null} onPick={onDone} />
    </Modal>
  )
}
