import { useEffect, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { CardRefund, PaymentMethod, Sale, SaleLine } from '@shared/types'
import { roundCash } from '@shared/pricing'
import { Button, Field, Input, Modal, Toggle } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call, useCall, useEvent } from '@/lib/api'
import { $, L } from '@/lib/i18n'
import { refreshShift, useSettings } from '@/lib/app'
import { methodName } from './labels'

export const left = (l: SaleLine): number => l.qty - l.refundedQty
/** What this many units are worth back, tax included. The backend's answer is the real one. */
function value(l: SaleLine, q: number): number {
  if (!q) return 0
  if (q === left(l)) return l.netCents - l.refundedNetCents + l.taxCents - l.refundedTaxCents
  return Math.round((l.netCents * q) / l.qty) + l.taxes.reduce((a, t) => a + Math.round((t.cents * q) / l.qty), 0)
}
const reasons = (): string[] => [
  L('Not satisfied', 'Pas satisfait du service'), L('Wrong item or price', 'Erreur d’article ou de prix'), L('Changed their mind', 'A changé d’idée'), L('Product problem', 'Produit défectueux'), L('Charged twice', 'Facturé deux fois'), L('Other', 'Autre')
]

export function RefundModal({ sale, onClose, onDone, onShow }: { sale: Sale; onClose: () => void; onDone: () => void; onShow: (id: string) => void }): JSX.Element {
  const settings = useSettings()
  const main = [...sale.payments].sort((a, b) => b.amountCents - a.amountCents)[0]
  const [step, setStep] = useState(1), [qty, setQty] = useState<Record<string, number>>({}), [tip, setTip] = useState(false)
  const [method, setMethod] = useState<PaymentMethod>(main?.method ?? 'cash'), [gift, setGift] = useState(sale.payments.find((p) => p.giftCode)?.giftCode ?? '')
  const [reason, setReason] = useState<number | null>(null), [other, setOther] = useState(''), [restock, setRestock] = useState(true)
  const [busy, setBusy] = useState(false), [done, setDone] = useState<Sale | null>(null)

  const { data: cards } = useCall('refund.state', { saleId: sale.id }, [sale.id])
  /** a refund on its way to the card, or the one that just failed */
  const [sent, setSent] = useState<CardRefund | null>(null)
  useEffect(() => { if (cards?.pending) setSent((s) => s ?? cards.pending) }, [cards])
  useEvent('cardRefund', (r) => setSent((s) => (s?.id === r.id ? r : s)))

  const chosen = sale.lines.filter((l) => qty[l.id])
  const goods = chosen.reduce((a, l) => a + value(l, qty[l.id]), 0), total = goods + (tip ? (sale.tipCents - sale.refundedTipCents) : 0)
  const give = method === 'cash' ? roundCash(total, settings.sale.cashRounding) : total
  const giftSelected = chosen.some((l) => l.kind === 'giftcard')
  const methods = (['cash', 'card', 'giftcard', 'etransfer', 'other'] as PaymentMethod[]).filter((m) => (settings.sale.methods[m] || sale.payments.some((p) => p.method === m)) && !(m === 'giftcard' && giftSelected))
  const why = reason === null ? '' : reason === reasons().length - 1 ? other.trim() : reasons()[reason]
  const ready = step === 1 ? total > 0 : step === 2 ? methods.includes(method) : !!why

  const what = { saleId: sale.id, lines: chosen.map((l) => ({ saleLineId: l.id, qty: qty[l.id] })), tipCents: tip ? (sale.tipCents - sale.refundedTipCents) : 0, reason: why, restock: restock && chosen.some((l) => l.kind === 'product') }
  /** the card this can go back to by itself; without one, a person does it on the terminal first */
  const card = method === 'card' ? cards?.cards.find((c) => c.leftCents >= total) : undefined

  const finish = (r: Sale): void => { setDone(r); void refreshShift(); onDone() }
  const record = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('sales.refund', { ...what, method, giftCode: method === 'giftcard' ? gift.trim() || undefined : undefined }))
    setBusy(false)
    if (r) finish(r)
  }
  const send = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('refund.card', what))
    setBusy(false)
    if (r) setSent(r)
  }
  const refundSale = sent?.status === 'approved' ? sent.refundSaleId : null
  useEffect(() => { if (refundSale) void attempt(call('sales.get', { id: refundSale })).then((r) => { if (r) finish(r) }) }, [refundSale])
  // A failed try may have found an earlier refund that did go through: show the receipt as it is now.
  useEffect(() => { if (sent?.status === 'failed') onDone() }, [sent?.status])
  const print = async (): Promise<void> => {
    const r = await attempt(call('print.receipt', { saleId: done!.id }))
    if (r) toast(r.message, r.ok ? 'good' : 'bad')
  }

  if (done) {
    const back = -(done.totalCents + done.tipCents + done.roundingCents)
    const code = done.payments.find((p) => p.giftCode)?.giftCode
    return (
      <Modal title={L('Refund done', 'Remboursement terminé')} onClose={onClose} size="s" footer={<><Button big onClick={() => { onShow(done.id); onClose() }}>{L('See it', 'Voir')}</Button><Button big kind="primary" onClick={onClose}>{L('Done', 'Terminé')}</Button></>}>
        <div className="center stack tight">
          <div className="muted">{method === 'cash' && !sent ? L('Hand back in cash', 'Remettez en argent') : sent ? L('Sent back to the card. The bank can take 5 to 10 business days to show it.', 'Remis sur la carte. La banque peut prendre de 5 à 10 jours ouvrables pour l’afficher.') : L(`Given back by ${methodName(method).toLowerCase()}`, `Remboursé par ${methodName(method).toLowerCase()}`)}</div>
          <output className="sales-big">{$(back)}</output>
          {code && <div>{L('Gift card', 'Carte-cadeau')}: <b>{code}</b></div>}
          <div className="muted">{L(`Refund receipt #${done.number}`, `Reçu de remboursement nº ${done.number}`)}</div>
          <Button block onClick={print}>{L('Print refund receipt', 'Imprimer le reçu')}</Button>
        </div>
      </Modal>
    )
  }
  if (sent) return <CardProgress refund={sent} onUpdate={setSent} onClose={onClose} onRetry={total > 0 ? () => setSent(null) : undefined} onRecord={total > 0 ? () => { setSent(null); void record() } : undefined} />
  const steps = [L('What', 'Quoi'), L('How', 'Comment'), L('Why', 'Pourquoi')]
  return (
    <Modal title={L(`Refund receipt #${sale.number}`, `Rembourser le reçu nº ${sale.number}`)} onClose={onClose} size="l"
      footer={<>
        <div className="sales-total">{L('To give back', 'À remettre')}: <b>{$(give)}</b></div>
        <Button big onClick={() => (step === 1 ? onClose() : setStep(step - 1))}>{step === 1 ? L('Cancel', 'Annuler') : L('Back', 'Retour')}</Button>
        {step < 3 ? <Button big kind="primary" disabled={!ready} onClick={() => setStep(step + 1)}>{L('Next', 'Suivant')}</Button>
          : <Button big kind="primary" busy={busy} disabled={!ready} onClick={card ? send : record}>{L(`Refund ${$(give)}`, `Rembourser ${$(give)}`)}</Button>}
      </>}>
      <ol className="sales-steps">{steps.map((s, i) => <li key={s} aria-current={step === i + 1 ? 'step' : undefined}><i>{i + 1}</i>{s}</li>)}</ol>
      {step === 1 && <>
        <div className="row between wrap"><h3>{L('What is being refunded?', 'Qu’est-ce qu’on rembourse ?')}</h3>
          <Button onClick={() => { setQty(Object.fromEntries(sale.lines.map((l) => [l.id, left(l)]))); setTip((sale.tipCents - sale.refundedTipCents) > 0) }}>{L('Everything', 'Tout')}</Button></div>
        <ul className="sales-pick">{sale.lines.map((l) => {
          const n = qty[l.id] ?? 0, max = left(l)
          return (
            <li key={l.id}>
              <div className="grow"><b>{l.name}</b><div className="muted small">{max ? L(`${max} can be refunded`, `${max} remboursable(s)`) : L('Already refunded', 'Déjà remboursé')}{l.staffName && ` · ${l.staffName}`}</div></div>
              <div className="row">
                <Button icon={Minus} aria-label={L(`One less ${l.name}`, `Un de moins : ${l.name}`)} disabled={!n} onClick={() => setQty({ ...qty, [l.id]: n - 1 })} />
                <output className="sales-qty">{n}</output>
                <Button icon={Plus} aria-label={L(`One more ${l.name}`, `Un de plus : ${l.name}`)} disabled={n >= max} onClick={() => setQty({ ...qty, [l.id]: n + 1 })} />
              </div>
              <span className="sales-amount num">{$(value(l, n))}</span>
            </li>)
        })}</ul>
        {(sale.tipCents - sale.refundedTipCents) > 0 && <Toggle on={tip} onChange={setTip} label={L(`Also give back the tip (${$((sale.tipCents - sale.refundedTipCents))})`, `Remettre aussi le pourboire (${$((sale.tipCents - sale.refundedTipCents))})`)} />}
      </>}
      {step === 2 && <>
        <h3>{L('How does the money go back?', 'Comment remet-on l’argent ?')}</h3>
        <div className="sales-choices" role="radiogroup">{methods.map((m) => (
          <button type="button" key={m} role="radio" aria-checked={m === method} onClick={() => setMethod(m)}><b>{methodName(m)}</b>{sale.payments.some((p) => p.method === m) && <small>{L('how they paid', 'mode de paiement utilisé')}</small>}</button>
        ))}</div>
        {card && <div className="notice">{L(`${$(give)} goes back to ${cardName(card)}.`, `${$(give)} seront remis sur ${cardName(card)}.`)}</div>}
        {method === 'card' && !card && <div className="notice warn"><b>{L('Do the refund on the card terminal first, then confirm here.', 'Faites d’abord le remboursement sur le terminal, puis confirmez ici.')}</b></div>}
        {method === 'cash' && <div className="notice">{L(`Hand back ${$(give)} from the drawer.`, `Remettez ${$(give)} du tiroir-caisse.`)}</div>}
        {method === 'giftcard' && <Field label={L('Gift card code', 'Code de la carte-cadeau')} help={L('Leave empty to create a new card.', 'Laissez vide pour créer une nouvelle carte.')}><Input value={gift} onChange={(e) => setGift(e.target.value)} /></Field>}
      </>}
      {step === 3 && <>
        <h3>{L('Why is it refunded?', 'Pourquoi ce remboursement ?')}</h3>
        <div className="sales-choices" role="radiogroup">{reasons().map((r, i) => <button type="button" key={r} role="radio" aria-checked={i === reason} onClick={() => setReason(i)}><b>{r}</b></button>)}</div>
        {reason === reasons().length - 1 && <Field label={L('Write the reason', 'Écrivez la raison')}><Input autoFocus value={other} onChange={(e) => setOther(e.target.value)} /></Field>}
        {chosen.some((l) => l.kind === 'product') && <Toggle on={restock} onChange={setRestock} label={L('Put the products back in stock', 'Remettre les produits en inventaire')} />}
        <p className="muted">{L('A refund cannot be undone.', 'Un remboursement ne peut pas être annulé.')}</p>
      </>}
    </Modal>
  )
}

const cardName = (c: { last4: string | null; brand: string | null }): string => [c.brand ?? L('the card', 'la carte'), c.last4 && `•••• ${c.last4}`].filter(Boolean).join(' ')

/** Money on its way back to a card: waiting, not sure, or not done. */
function CardProgress({ refund: r, onUpdate, onClose, onRetry, onRecord }: { refund: CardRefund; onUpdate: (r: CardRefund) => void; onClose: () => void; onRetry?: () => void; onRecord?: () => void }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const run = async (p: Promise<CardRefund>): Promise<void> => { setBusy(true); const next = await attempt(p); setBusy(false); if (next) onUpdate(next) }
  const resolve = (outcome: 'approved' | 'declined'): void => void run(call('refund.resolve', { id: r.id, outcome }))
  const amount = <output className="sales-big">{$(r.amountCents)}</output>

  if (r.status === 'failed' || r.status === 'declined') return (
    <Modal title={L('The card was not refunded', 'La carte n’a pas été remboursée')} onClose={onClose} size="s" footer={<>
      <Button big onClick={onClose}>{L('Close', 'Fermer')}</Button>
      {onRetry && <Button big kind="primary" onClick={onRetry}>{L('Try again', 'Réessayer')}</Button>}</>}>
      <div className="center stack tight">{amount}<p>{r.message}</p>
        {onRecord && <Button block onClick={onRecord}>{L('Already refunded another way? Record it', 'Déjà remboursé autrement ? Le noter')}</Button>}</div>
    </Modal>
  )
  if (r.status === 'unknown') return (
    <Modal title={L('Was the card refunded?', 'La carte a-t-elle été remboursée ?')} onClose={onClose} size="s" footer={<Button big block kind="primary" busy={busy} onClick={() => void run(call('refund.check', { id: r.id }))}>{L('Check again', 'Vérifier de nouveau')}</Button>}>
      <div className="center stack tight">{amount}
        <p>{r.message || L('We did not get an answer. Check again, or look for this refund in your card company’s account.', 'Nous n’avons pas eu de réponse. Vérifiez de nouveau ou cherchez ce remboursement dans le compte de votre fournisseur.')}</p>
        <div className="cols-2">
          <Button big disabled={busy} onClick={() => resolve('declined')}>{L('Not refunded', 'Non remboursée')}</Button>
          <Button big disabled={busy} onClick={() => resolve('approved')}>{L('It was refunded', 'Oui, remboursée')}</Button>
        </div></div>
    </Modal>
  )
  return (
    <Modal title={L('Refunding the card', 'Remboursement de la carte')} size="s" onClose={onClose}>
      <div className="center stack tight" role="status">{amount}
        {r.status === 'waiting' && r.onTerminal ? <>
          <p>{L('Customer: tap or insert the same card on the terminal.', 'Client : approchez ou insérez la même carte sur le terminal.')}</p>
          <Button block disabled={busy} onClick={() => resolve('declined')}>{L('It was cancelled on the terminal', 'Annulé sur le terminal')}</Button>
        </> : <p className="muted">{L('One moment…', 'Un instant…')}</p>}</div>
    </Modal>
  )
}
