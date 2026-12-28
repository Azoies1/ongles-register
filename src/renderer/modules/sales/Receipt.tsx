import type { Sale } from '@shared/types'
import { rate } from '@shared/format'
import { $, L, dateTime, getLang, nameOf } from '@/lib/i18n'
import { useSettings } from '@/lib/app'
import { methodName } from './labels'

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }): JSX.Element {
  return <div className={strong ? 'sales-row strong' : 'sales-row'}><span>{label}</span><span className="num">{value}</span></div>
}

/** The whole sale for the team. The printed receipt leaves out who did what. */
export function Receipt({ sale, onOpen }: { sale: Sale; onOpen: (id: string) => void }): JSX.Element {
  const store = useSettings().store
  return (
    <article className="sales-paper">
      <header>
        <b>{store.name}</b>
        {store.address && <div>{store.address}</div>}
        {store.phone && <div>{store.phone}</div>}
      </header>
      <hr />
      {sale.type === 'refund' && <div className="sales-refund-title">{L('REFUND', 'REMBOURSEMENT')}</div>}
      <Row label={`${L('Receipt', 'Reçu')} #${sale.number}`} value={dateTime(sale.createdAt)} />
      <div>{L('Served by', 'Servi par')} {sale.cashierName}{sale.customerName && <> · {L('Customer', 'Client')}: {sale.customerName}</>}</div>
      {sale.refundOf && <div><button type="button" className="sales-link" onClick={() => onOpen(sale.refundOf!)}>{L(`Refund of receipt #${sale.refundOfNumber}`, `Remboursement du reçu nº ${sale.refundOfNumber}`)}</button></div>}
      {sale.reason && <div>{L('Reason', 'Raison')}: {sale.reason}</div>}
      <hr />
      {sale.lines.map((l) => (
        <div key={l.id} className="sales-line">
          <Row label={`${Math.abs(l.qty) !== 1 ? `${Math.abs(l.qty)} × ` : ''}${l.name}`} value={$(l.grossCents)} />
          {l.discountCents !== 0 && <div className="sales-sub"><Row label={L('Discount', 'Rabais')} value={$(-l.discountCents)} /></div>}
          {(l.staffName || l.shares.length > 0 || l.giftCode || l.refundedQty > 0) && <div className="sales-sub">{[l.shares.length ? l.shares.map((s) => `${s.staffName} ${$(s.cents)}`).join(', ') : l.staffName, l.giftCode && `${L('Card', 'Carte')} ${l.giftCode}`, l.refundedQty > 0 && L(`${l.refundedQty} refunded`, `${l.refundedQty} remboursé(s)`)].filter(Boolean).join(' · ')}</div>}
        </div>
      ))}
      <hr />
      <Row label={L('Subtotal', 'Sous-total')} value={$(sale.subtotalCents)} />
      {sale.discountCents !== 0 && <Row label={L('Discounts', 'Rabais')} value={$(-sale.discountCents)} />}
      {sale.taxes.map((t) => <Row key={t.taxId} label={`${nameOf(t)} ${rate(t.ratePpm, getLang())}`} value={$(t.cents)} />)}
      <Row strong label="Total" value={$(sale.totalCents)} />
      {sale.tipCents !== 0 && <Row label={L('Tip', 'Pourboire')} value={$(sale.tipCents)} />}
      {sale.roundingCents !== 0 && <Row label={L('Cash rounding', 'Arrondi (comptant)')} value={$(sale.roundingCents)} />}
      <hr />
      {sale.payments.map((p) => (
        <div key={p.id}>
          <Row label={`${methodName(p.method)}${p.cardLast4 ? ` ${p.cardBrand ?? ''} •••• ${p.cardLast4}` : ''}${p.giftCode ? ` ${p.giftCode}` : ''}`} value={$(p.amountCents + p.tipCents + p.roundingCents)} />
          {p.tenderedCents !== null && p.changeCents > 0 && <div className="sales-sub">{L(`Given ${$(p.tenderedCents)}, change ${$(p.changeCents)}`, `Reçu ${$(p.tenderedCents)}, monnaie ${$(p.changeCents)}`)}</div>}
        </div>
      ))}
      {sale.tips.length > 0 && <><hr /><b>{L('Tips for', 'Pourboires pour')}</b>{sale.tips.map((t) => <Row key={t.staffId} label={t.staffName} value={$(t.cents)} />)}</>}
    </article>
  )
}
