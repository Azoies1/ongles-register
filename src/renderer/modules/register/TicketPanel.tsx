import { useEffect, useMemo, useRef, useState } from 'react'
import { Lock, Pause, Percent, Sun, Trash2, UserPlus, UserRound, X } from 'lucide-react'
import { priceTicket } from '@shared/pricing'
import { rate } from '@shared/format'
import type { Staff, Ticket, TicketLine } from '@shared/types'
import { Avatar, Button, Empty } from '@/ui/kit'
import { app, useSettings } from '@/lib/app'
import { $, L, nameOf, time } from '@/lib/i18n'
import { change, discountLabel, isLocked, reg, removeLine, setLineStaff, switchTo } from './state'

export interface PanelActions { customer: () => void; line: (l: TicketLine) => void; discount: () => void; hold: () => void; clear: () => void; take: () => void; openDay: () => void }

export function TicketPanel({ on }: { on: PanelActions }): JSX.Element {
  const settings = useSettings()
  const { ticket, others, co, askLine, lastLine } = reg.use((s) => s)
  const shift = app.use((s) => s.shift)
  const staff = app.use((s) => s.staff)
  const totals = useMemo(() => priceTicket(ticket, settings.taxes), [ticket, settings.taxes])
  /** the line whose person is being changed, from its own button */ const [editing, setEditing] = useState<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const locked = isLocked(co)
  const paid = co?.ticket.id === ticket.id ? co.paidCents : 0
  const due = paid ? co!.dueCents : totals.totalCents
  const empty = !ticket.lines.length

  useEffect(() => { list.current?.querySelector(`[data-line="${lastLine}"]`)?.scrollIntoView({ block: 'nearest' }) }, [lastLine, ticket.lines])

  const name = (t: Ticket): string => t.label || t.customerName || time(t.createdAt)
  return (
    <aside className="register-ticket" aria-label={L('Current ticket', 'Facture en cours')}>
      {others.length > 0 && (
        <div className="register-held">
          <b>{L('On hold', 'En attente')} <span className="badge accent">{others.length}</span></b>
          <div>
            {others.map((t) => (
              <button type="button" key={t.id} onClick={() => void switchTo(t.id)} aria-label={L(`Open ticket ${name(t)}`, `Ouvrir la facture ${name(t)}`)}>
                <span className="ellipsis">{name(t)}</span><small className="num">{$(priceTicket(t, settings.taxes).totalCents)}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="register-customer">
        <button type="button" className="register-customer-chip" onClick={on.customer} disabled={locked}>
          {ticket.customerName ? <><UserRound size={22} aria-hidden /><span className="ellipsis">{ticket.customerName}</span><small>{L('Change', 'Changer')}</small></>
            : <><UserPlus size={22} aria-hidden /><span>{L('Add customer', 'Ajouter un client')}</span></>}
        </button>
      </div>

      {locked && <div className="notice warn register-locked"><Lock size={18} aria-hidden /><span>{L('A payment was started, so the ticket is locked. To change it, press the button below and remove the payment.', 'Un paiement est commencé : la facture est verrouillée. Pour la modifier, appuyez sur le bouton ci-dessous et retirez le paiement.')}</span></div>}

      {empty ? <div className="register-lines"><Empty title={L('New sale', 'Nouvelle vente')}>{L('Tap a service or product to add it here.', 'Touchez un service ou un produit pour l’ajouter ici.')}</Empty></div> : (
        <ul className="register-lines" ref={list}>
          {ticket.lines.map((l) => {
            const t = totals.lines.find((x) => x.lineId === l.id)!
            const who = staff.find((s) => s.id === l.staffId)
            const askable = l.kind === 'service' || l.kind === 'custom'
            return (
              <li key={l.id} data-line={l.id} className={l.id === lastLine ? 'last' : ''}>
                <div className="register-line">
                  <button type="button" className="register-line-main" disabled={locked} onClick={() => on.line(l)} aria-label={L(`Edit ${l.name}`, `Modifier ${l.name}`)}>
                    <span className="register-qty num">{l.qty}×</span>
                    <span className="register-line-name">
                      <span>{l.name}</span>
                      {l.giftCode && <small>{l.giftCode}</small>}
                      {l.discount && <small className="good-text">{L('Discount', 'Rabais')} {discountLabel(l.discount) || $(t.discountCents)}</small>}
                      {l.note && <small>{l.note}</small>}
                    </span>
                    <span className="register-line-price num">
                      {l.unitCents === 0 ? <small className="register-noprice">{L('Set price', 'Prix à entrer')}</small> : <>
                        {l.discount && <s>{$(t.grossCents)}</s>}
                        <b>{$(l.discount ? t.grossCents - lineOwnDiscount(l, t.grossCents) : t.grossCents)}</b>
                      </>}
                    </span>
                  </button>
                  {!locked && <button type="button" className="register-remove" aria-label={L(`Remove ${l.name}`, `Retirer ${l.name}`)} title={L('Remove', 'Retirer')} onClick={() => removeLine(l.id)}><Trash2 size={20} aria-hidden /></button>}
                  {(who || (askable && settings.sale.askStaffPerLine)) && editing !== l.id && (
                    <button type="button" className={`register-who ${who ? '' : 'unset'} ${askLine === l.id && !who ? 'asking' : ''}`} disabled={locked} onClick={() => setEditing(l.id)} aria-label={who ? L(`Technician: ${who.name}. Change`, `Technicienne : ${who.name}. Changer`) : L('Choose who did this', 'Choisir qui a fait ce service')}>
                      {who ? <><Avatar name={who.name} color={who.color} size={24} />{who.name}</> : <><UserRound size={18} aria-hidden />{L('Who?', 'Qui ?')}</>}
                    </button>
                  )}
                </div>
                {editing === l.id && !locked && <StaffPick staff={staff} value={l.staffId} onPick={(id) => { setLineStaff(l.id, id); setEditing(null) }} />}
              </li>
            )
          })}
        </ul>
      )}

      <div className="register-foot">
        <dl className="register-totals num">
          <div><dt>{L('Subtotal', 'Sous-total')}</dt><dd>{$(totals.subtotalCents)}</dd></div>
          {(totals.discountCents > 0 || ticket.discount) && (
            <div className="good-text">
              <dt>{L('Discount', 'Rabais')} {ticket.discount && discountLabel(ticket.discount)}{ticket.discount && !locked && <button type="button" className="register-drop" aria-label={L('Remove discount', 'Retirer le rabais')} onClick={() => change({ discount: null })}><X size={16} /></button>}</dt>
              <dd>-{$(totals.discountCents)}</dd>
            </div>
          )}
          {totals.taxes.map((t) => <div key={t.taxId}><dt>{nameOf(t)} {rate(t.ratePpm)}</dt><dd>{$(t.cents)}</dd></div>)}
          <div className="register-total"><dt>Total</dt><dd>{$(totals.totalCents)}</dd></div>
          {paid > 0 && <><div><dt>{L('Already paid', 'Déjà payé')}</dt><dd>{$(paid)}</dd></div><div className="register-remaining"><dt>{L('Remaining', 'Reste à payer')}</dt><dd>{$(due)}</dd></div></>}
        </dl>
        <div className="register-secondary">
          <Button icon={Pause} disabled={empty} onClick={on.hold}>{L('Hold', 'En attente')}</Button>
          <Button icon={Percent} disabled={empty || locked} onClick={on.discount}>{L('Discount', 'Rabais')}</Button>
          <Button icon={Trash2} disabled={(empty && !ticket.customerName) || locked} onClick={on.clear}>{L('Clear', 'Effacer')}</Button>
        </div>
        {!shift ? (
          <div className="register-closed">
            <p><b>{L('Open the day first', 'Ouvrez d’abord la journée')}</b><span>{L('Count the cash in the drawer to start taking payments.', 'Comptez l’argent du tiroir pour commencer à encaisser.')}</span></p>
            <Button big block kind="primary" icon={Sun} onClick={on.openDay}>{L('Open the day', 'Ouvrir la journée')}</Button>
          </div>
        ) : (
          <Button big block kind="primary" className="register-take" disabled={empty} onClick={on.take}>
            {empty ? L('Take payment', 'Encaisser') : paid > 0 || locked ? L(`Continue payment — ${$(due)}`, `Continuer le paiement — ${$(due)}`) : due === 0 ? L('Finish — nothing to pay', 'Terminer — rien à payer') : L(`Take ${$(due)}`, `Encaisser ${$(due)}`)}
          </Button>
        )}
      </div>
    </aside>
  )
}
/** The line's own discount (the whole-ticket discount is shown with the totals). */
function lineOwnDiscount(l: TicketLine, gross: number): number {
  const d = l.discount
  return !d ? 0 : Math.max(0, Math.min(gross, d.type === 'percent' ? Math.round((gross * d.value) / 100) : d.value))
}
export function StaffPick({ staff, value, onPick, bare }: { /** the title is already shown above */ bare?: boolean; staff: Staff[]; value: string | null; onPick: (id: string | null) => void }): JSX.Element {
  return (
    <div className="register-pick" role="group" aria-label={L('Who did this?', 'Qui a fait ce service ?')}>
      {!bare && <b>{L('Who did this?', 'Qui a fait ce service ?')}</b>}
      <div>
        {staff.filter((s) => s.active).map((s) => (
          <button type="button" key={s.id} aria-pressed={s.id === value} onClick={() => onPick(s.id)}><Avatar name={s.name} color={s.color} size={32} />{s.name}</button>
        ))}
        <button type="button" className="quiet" onClick={() => onPick(null)}>{L('Nobody', 'Personne')}</button>
      </div>
    </div>
  )
}
