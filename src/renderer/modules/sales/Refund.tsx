import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { PaymentMethod, Sale, SaleLine } from '@shared/types'
import { roundCash } from '@shared/pricing'
import { Button, Field, Input, Modal, Toggle } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call } from '@/lib/api'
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

  const chosen = sale.lines.filter((l) => qty[l.id])
  const goods = chosen.reduce((a, l) => a + value(l, qty[l.id]), 0), total = goods + (tip ? (sale.tipCents - sale.refundedTipCents) : 0)
  const give = method === 'cash' ? roundCash(total, settings.sale.cashRounding) : total
  const giftSelected = chosen.some((l) => l.kind === 'giftcard')
  const methods = (['cash', 'card', 'giftcard', 'etransfer', 'other'] as PaymentMethod[]).filter((m) => (settings.sale.methods[m] || sale.payments.some((p) => p.method === m)) && !(m === 'giftcard' && giftSelected))
  const why = reason === null ? '' : reason === reasons().length - 1 ? other.trim() : reasons()[reason]
  const ready = step === 1 ? total > 0 : step === 2 ? methods.includes(method) : !!why

  const refund = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('sales.refund', {
      saleId: sale.id, lines: chosen.map((l) => ({ saleLineId: l.id, qty: qty[l.id] })), tipCents: tip ? (sale.tipCents - sale.refundedTipCents) : 0,
      method, giftCode: method === 'giftcard' ? gift.trim() || undefined : undefined, reason: why, restock: restock && chosen.some((l) => l.kind === 'product')
    }))
    setBusy(false)
    if (r) { setDone(r); void refreshShift(); onDone() }
  }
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
          <div className="muted">{method === 'cash' ? L('Hand back in cash', 'Remettez en argent') : L(`Given back by ${methodName(method).toLowerCase()}`, `Remboursé par ${methodName(method).toLowerCase()}`)}</div>
          <output className="sales-big">{$(back)}</output>
          {code && <div>{L('Gift card', 'Carte-cadeau')}: <b>{code}</b></div>}
          <div className="muted">{L(`Refund receipt #${done.number}`, `Reçu de remboursement nº ${done.number}`)}</div>
          <Button block onClick={print}>{L('Print refund receipt', 'Imprimer le reçu')}</Button>
        </div>
      </Modal>
    )
  }
  const steps = [L('What', 'Quoi'), L('How', 'Comment'), L('Why', 'Pourquoi')]
  return (
    <Modal title={L(`Refund receipt #${sale.number}`, `Rembourser le reçu nº ${sale.number}`)} onClose={onClose} size="l"
      footer={<>
        <div className="sales-total">{L('To give back', 'À remettre')}: <b>{$(give)}</b></div>
        <Button big onClick={() => (step === 1 ? onClose() : setStep(step - 1))}>{step === 1 ? L('Cancel', 'Annuler') : L('Back', 'Retour')}</Button>
        {step < 3 ? <Button big kind="primary" disabled={!ready} onClick={() => setStep(step + 1)}>{L('Next', 'Suivant')}</Button>
          : <Button big kind="primary" busy={busy} disabled={!ready} onClick={refund}>{L(`Refund ${$(give)}`, `Rembourser ${$(give)}`)}</Button>}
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
        {method === 'card' && <div className="notice warn"><b>{L('Do the refund on the card terminal first, then confirm here.', 'Faites d’abord le remboursement sur le terminal, puis confirmez ici.')}</b></div>}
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
