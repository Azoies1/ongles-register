import { money, rate } from '@shared/format'
import type { Lang, Report, Sale, Settings, ShiftReport, PaymentMethod } from '@shared/types'
import { EscPos } from './escpos'

export interface ReceiptOptions { reprint?: boolean; practice?: boolean; /** remaining balance by gift card code */ giftBalances?: Record<string, number> }

const methods: Record<PaymentMethod, [string, string]> = {
  cash: ['Cash', 'Comptant'], card: ['Card', 'Carte'], giftcard: ['Gift card', 'Carte-cadeau'], etransfer: ['e-Transfer', 'Virement'], other: ['Other', 'Autre']
}
const pad = (n: number): string => String(n).padStart(2, '0')
export const localDay = (iso: string): string => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
export const localDateTime = (iso: string): string => { const d = new Date(iso); return `${localDay(iso)} ${pad(d.getHours())}:${pad(d.getMinutes())}` }

/** `t` writes a label in the wanted language (or both), `m` writes money. */
function words(s: Settings, lang: Lang | 'both') {
  const one: Lang = lang === 'both' ? s.language : lang
  return {
    t: (en: string, fr: string): string => (lang === 'both' ? (en === fr ? en : `${en}/${fr}`) : lang === 'fr' ? fr : en),
    m: (cents: number): string => money(cents, one)
  }
}

function start(s: Settings, t: (en: string, fr: string) => string, practice?: boolean): EscPos {
  const p = new EscPos(s.printer)
  p.align('center')
  if (practice) p.bold(true).text(t('PRACTICE - NOT A RECEIPT', 'PRATIQUE - PAS UN REÇU')).bold(false)
  p.bold(true).double(true).text(s.store.name).double(false).bold(false)
  for (const v of [s.store.address, s.store.phone, s.store.website]) if (v) p.text(v)
  return p
}
const end = (p: EscPos): Buffer => p.feed(3).cut().build()

export function receiptBytes(sale: Sale, s: Settings, o: ReceiptOptions = {}): Buffer {
  const { t, m } = words(s, s.receipt.lang)
  const p = start(s, t, o.practice)
  if (s.receipt.header) p.text(s.receipt.header)
  if (sale.type === 'refund') p.bold(true).double(true).text(s.receipt.lang === 'fr' ? 'REMBOURSEMENT' : 'REFUND').double(false).text(s.receipt.lang === 'both' ? 'REMBOURSEMENT' : '').bold(false)
  if (o.reprint) p.bold(true).text(t('COPY (reprint)', 'COPIE (réimpression)')).bold(false)
  p.align('left').rule()
  p.row(`${t('No.', 'No')} ${sale.number}`, localDateTime(sale.createdAt))
  if (sale.refundOfNumber != null) p.text(`${t('Refund of sale', 'Remboursement de la vente')} ${sale.refundOfNumber}`)
  p.text(`${t('Served by', 'Servi par')}: ${sale.cashierName}`)
  if (sale.customerName) p.text(`${t('Customer', 'Client')}: ${sale.customerName}`)
  p.rule()
  for (const l of sale.lines) {
    p.row(Math.abs(l.qty) === 1 ? l.name : `${l.qty} x ${l.name}`, m(l.grossCents))
    if (Math.abs(l.qty) !== 1) p.text(`  @ ${m(l.unitCents)}`)
    if (l.discountCents) p.row(t('Discount', 'Rabais'), m(-l.discountCents), '  ')
    if (s.receipt.showStaff && l.staffName) p.text(`  ${t('with', 'avec')} ${l.staffName}`)
    if (l.kind === 'giftcard' && l.giftCode) p.text(`  ${t('Card', 'Carte')}: ${l.giftCode}`)
  }
  p.rule()
  p.row(t('Subtotal', 'Sous-total'), m(sale.subtotalCents))
  if (sale.discountCents) p.row(t('Discounts', 'Rabais'), m(-sale.discountCents))
  for (const x of sale.taxes) {
    p.row(`${t(x.name, x.nameFr || x.name)} ${rate(x.ratePpm)}`, m(x.cents))
    const number = s.taxes.find((r) => r.id === x.taxId)?.number
    if (number) p.text(`  # ${number}`)
  }
  p.bold(true).row('TOTAL', m(sale.totalCents)).bold(false)
  if (sale.tipCents) p.row(t('Tip', 'Pourboire'), m(sale.tipCents))
  if (sale.roundingCents) p.row(t('Cash rounding', 'Arrondissement'), m(sale.roundingCents))
  p.rule()
  for (const pay of sale.payments) {
    const [en, fr] = methods[pay.method]
    const card = pay.method === 'card' && pay.cardLast4 ? ` ${pay.cardBrand ?? ''} ••${pay.cardLast4}`.replace(/••/, '**** ') : ''
    p.row(t(en, fr) + card, m(pay.amountCents + pay.tipCents + pay.roundingCents))
    if (pay.method === 'cash' && pay.tenderedCents != null) p.row(t('Cash given', 'Reçu'), m(pay.tenderedCents), '  ')
    if (pay.method === 'cash' && pay.changeCents) p.row(t('Change', 'Monnaie'), m(pay.changeCents), '  ')
    if (pay.giftCode) p.text(`  ${t('Card', 'Carte')}: ${pay.giftCode}`)
  }
  const codes = new Set([...sale.lines.map((l) => l.giftCode), ...sale.payments.map((x) => x.giftCode)])
  for (const code of codes) {
    const left = code ? o.giftBalances?.[code] : undefined
    if (left !== undefined) p.row(`${t('Balance left', 'Solde restant')} ${code}`, m(left))
  }
  p.align('center').feed(1)
  if (s.receipt.lang !== 'fr' && s.receipt.footer) p.text(s.receipt.footer)
  if (s.receipt.lang !== 'en' && s.receipt.footerFr) p.text(s.receipt.footerFr)
  if (o.practice) p.bold(true).text(t('PRACTICE - NOT A RECEIPT', 'PRATIQUE - PAS UN REÇU')).bold(false)
  return end(p)
}

function summary(p: EscPos, r: Report, s: Settings): void {
  const { t, m } = words(s, s.language)
  p.row(t('Sales', 'Ventes'), String(r.salesCount))
  p.row(t('Refunds', 'Remboursements'), `${r.refundsCount}  ${m(r.refundsCents)}`)
  p.row(t('Before discounts', 'Avant rabais'), m(r.grossCents))
  p.row(t('Discounts', 'Rabais'), m(r.discountCents))
  p.row(t('Net sales', 'Ventes nettes'), m(r.netCents))
  p.row(t('Gift cards sold', 'Cartes-cadeaux vendues'), m(r.giftSoldCents))
  for (const x of r.byTax) p.row(t(x.name, x.nameFr || x.name), m(x.cents))
  p.row(t('Tips', 'Pourboires'), m(r.tipCents))
  if (r.roundingCents) p.row(t('Rounding', 'Arrondissement'), m(r.roundingCents))
  p.bold(true).row(t('Collected', 'Total encaissé'), m(r.collectedCents)).bold(false)
  if (r.byMethod.length) p.rule().text(t('Payments', 'Paiements'))
  for (const x of r.byMethod) p.row(`${t(...methods[x.method])} (${x.count})`, m(x.amountCents + x.tipCents))
  if (r.byStaff.length) p.rule().text(t('By staff (net / tips)', 'Par employé (net / pourboires)'))
  for (const x of r.byStaff) p.row(x.name, `${m(x.servicesNetCents + x.productsNetCents)} / ${m(x.tipCents)}`)
}

export function reportBytes(r: Report, s: Settings, practice?: boolean): Buffer {
  const { t } = words(s, s.language)
  const p = start(s, t, practice)
  p.bold(true).text(t('SALES REPORT', 'RAPPORT DES VENTES')).bold(false)
  // `to` is exclusive: show the last day that is included.
  const from = localDay(r.from), to = localDay(new Date(Date.parse(r.to) - 1).toISOString())
  p.text(from === to ? from : `${from} - ${to}`).align('left').rule()
  summary(p, r, s)
  return end(p)
}

export function shiftBytes(x: ShiftReport, s: Settings, practice?: boolean): Buffer {
  const { t, m } = words(s, s.language)
  const p = start(s, t, practice)
  p.bold(true).text(`${t('CASH DRAWER REPORT', 'RAPPORT DE CAISSE')} #${x.shift.number}`).bold(false).align('left').rule()
  p.text(`${t('Opened', 'Ouverte')}: ${localDateTime(x.shift.openedAt)} - ${x.shift.openedBy}`)
  if (x.shift.closedAt) p.text(`${t('Closed', 'Fermée')}: ${localDateTime(x.shift.closedAt)} - ${x.shift.closedBy ?? ''}`)
  else p.text(t('Still open', 'Encore ouverte'))
  p.rule()
  p.row(t('Starting cash', 'Fond de caisse'), m(x.shift.floatCents))
  p.row(t('Cash sales', 'Ventes comptant'), m(x.cashSalesCents))
  p.row(t('Cash tips', 'Pourboires comptant'), m(x.cashTipsCents))
  p.row(t('Cash refunds', 'Remboursements comptant'), m(x.cashRefundsCents))
  p.row(t('Cash added', 'Argent ajouté'), m(x.cashInCents))
  p.row(t('Cash removed', 'Argent retiré'), m(x.cashOutCents))
  for (const v of x.moves) p.row(`${v.type === 'in' ? '+' : '-'} ${v.reason}`, m(v.amountCents), '  ')
  p.bold(true).row(t('Expected', 'Attendu'), m(x.expectedCents)).bold(false)
  if (x.shift.countedCents != null) p.row(t('Counted', 'Compté'), m(x.shift.countedCents))
  if (x.differenceCents != null) p.bold(true).row(t('Difference', 'Écart'), m(x.differenceCents)).bold(false)
  if (x.shift.note) p.text(`${t('Note', 'Note')}: ${x.shift.note}`)
  p.rule()
  summary(p, x.report, s)
  return end(p)
}

export function testBytes(s: Settings): Buffer {
  const { t, m } = words(s, s.language)
  const p = start(s, t)
  p.text(t('Printer test', 'Test de l’imprimante')).align('left').rule()
  p.text('é è ê à â ç î ï ô û ù É À Ç « » ’')
  p.row(t('A very long service name that has to wrap onto the next line', 'Un nom de service très long qui doit passer à la ligne suivante'), m(123456))
  p.rule().align('center').text(t('If you can read this, the printer works.', 'Si vous pouvez lire ceci, l’imprimante fonctionne.'))
  return end(p)
}
