import type { Handlers } from '@shared/api'
import type { Payment, PaymentMethod, Sale, SaleLine, SaleSummary, TaxAmount, TipShare } from '@shared/types'
import { allocate, roundCash, splitTips } from '@shared/pricing'
import { money } from '@shared/format'
import { AppError, type Ctx } from '../context'
import { addGiftEntry, cents, giftBalance, giftCodeOf, invalid, newGiftCode } from './giftcards'
import { requireShift } from './shifts'
import { saleSummaries } from './reports'

interface PaymentRow { id: string; method: PaymentMethod; amount_cents: number; tip_cents: number; tendered_cents: number | null; change_cents: number; rounding_cents: number; reference: string | null; card_last4: string | null; card_brand: string | null; gift_code: string | null; attempt_id: string | null; created_at: string }
/** Unvoided payments of a ticket or a sale. */
export function loadPayments(ctx: Ctx, column: 'ticket_id' | 'sale_id', id: string): Payment[] {
  return (ctx.db.prepare(`SELECT * FROM payments WHERE ${column} = ? AND voided_at IS NULL ORDER BY created_at, rowid`).all(id) as PaymentRow[]).map((p) => ({
    id: p.id, method: p.method, amountCents: p.amount_cents, tipCents: p.tip_cents, tenderedCents: p.tendered_cents, changeCents: p.change_cents, roundingCents: p.rounding_cents,
    reference: p.reference, cardLast4: p.card_last4, cardBrand: p.card_brand, giftCode: p.gift_code, attemptId: p.attempt_id, createdAt: p.created_at
  }))
}

interface SaleRow { id: string; number: number; type: 'sale' | 'refund'; refund_of: string | null; refund_of_number: number | null; reason: string; shift_id: string; cashier_id: string; cashier_name: string; customer_id: string | null; customer_name: string | null; note: string; subtotal_cents: number; discount_cents: number; net_cents: number; tax_cents: number; taxes: string; total_cents: number; tip_cents: number; rounding_cents: number; created_at: string }
interface LineRow { id: string; kind: SaleLine['kind']; item_id: string | null; category_name: string | null; name: string; name_en: string | null; name_fr: string | null; catalog_en: string | null; catalog_fr: string | null; qty: number; unit_cents: number; gross_cents: number; discount_cents: number; net_cents: number; tax_cents: number; taxes: string; staff_id: string | null; staff_name: string | null; commission_pct: number; gift_code: string | null; refund_of: string | null; refunded_qty: number; refunded_net: number; refunded_tax: number }

const lineRows = (ctx: Ctx, saleId: string): LineRow[] => ctx.db.prepare(`SELECT l.*, i.name AS catalog_en, i.name_fr AS catalog_fr, COALESCE(-SUM(r.qty), 0) AS refunded_qty, COALESCE(-SUM(r.net_cents), 0) AS refunded_net, COALESCE(-SUM(r.tax_cents), 0) AS refunded_tax
  FROM sale_lines l LEFT JOIN sale_lines r ON r.refund_of = l.id LEFT JOIN items i ON i.id = l.item_id WHERE l.sale_id = ? GROUP BY l.id ORDER BY l.pos`).all(saleId) as LineRow[]
const lineShares = (ctx: Ctx, lineId: string): TipShare[] =>
  ctx.db.prepare('SELECT staff_id AS staffId, staff_name AS staffName, cents FROM line_shares WHERE line_id = ? ORDER BY rowid').all(lineId) as TipShare[]
const tipShares = (ctx: Ctx, saleId: string): TipShare[] =>
  ctx.db.prepare('SELECT staff_id AS staffId, staff_name AS staffName, cents FROM tip_shares WHERE sale_id = ? ORDER BY rowid').all(saleId) as TipShare[]

const refundedTip = (ctx: Ctx, saleId: string): number => -(ctx.db.prepare('SELECT COALESCE(SUM(tip_cents), 0) AS n FROM sales WHERE refund_of = ?').get(saleId) as { n: number }).n || 0

export function loadSale(ctx: Ctx, id: string): Sale {
  const s = ctx.db.prepare('SELECT s.*, o.number AS refund_of_number FROM sales s LEFT JOIN sales o ON o.id = s.refund_of WHERE s.id = ?').get(id) as SaleRow | undefined
  if (!s) throw new AppError('NOT_FOUND', 'That sale was not found. Search for it again.', 'Cette vente est introuvable. Cherchez-la de nouveau.')
  return {
    id: s.id, number: s.number, type: s.type, refundOf: s.refund_of, refundOfNumber: s.refund_of_number, reason: s.reason, shiftId: s.shift_id, cashierId: s.cashier_id,
    cashierName: s.cashier_name, customerId: s.customer_id, customerName: s.customer_name, note: s.note, subtotalCents: s.subtotal_cents, discountCents: s.discount_cents,
    netCents: s.net_cents, taxCents: s.tax_cents, taxes: JSON.parse(s.taxes), totalCents: s.total_cents, tipCents: s.tip_cents, roundingCents: s.rounding_cents, refundedTipCents: refundedTip(ctx, id), createdAt: s.created_at,
    lines: lineRows(ctx, id).map((l) => ({
      id: l.id, kind: l.kind, itemId: l.item_id, categoryName: l.category_name, name: l.name, nameEn: l.name_en ?? l.catalog_en, nameFr: l.name_fr ?? l.catalog_fr, qty: l.qty, unitCents: l.unit_cents, grossCents: l.gross_cents, discountCents: l.discount_cents,
      netCents: l.net_cents, taxCents: l.tax_cents, taxes: JSON.parse(l.taxes), staffId: l.staff_id, staffName: l.staff_name, shares: lineShares(ctx, l.id), giftCode: l.gift_code, refundOf: l.refund_of,
      refundedQty: l.refunded_qty, refundedNetCents: l.refunded_net, refundedTaxCents: l.refunded_tax
    })),
    payments: loadPayments(ctx, 'sale_id', id),
    tips: tipShares(ctx, id)
  }
}

function search(ctx: Ctx, q: { query?: string; from?: string; to?: string; limit?: number }): SaleSummary[] {
  const where: string[] = [], args: unknown[] = []
  const text = q.query?.trim()
  if (text) {
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`
    where.push(`(s.number = ? OR s.customer_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM sale_lines l WHERE l.sale_id = s.id AND l.name LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM payments p WHERE p.sale_id = s.id AND p.card_last4 = ?))`)
    args.push(/^#?\d+$/.test(text) ? Number(text.replace('#', '')) : -1, like, like, text)
  }
  if (q.from) { where.push('s.created_at >= ?'); args.push(q.from) }
  if (q.to) { where.push('s.created_at < ?'); args.push(q.to) }
  return saleSummaries(ctx, where.join(' AND ') || '1', args, Math.min(Math.max(1, Math.floor(q.limit ?? 100)), 1000))
}

/** `q` of the remaining units' share of an amount; the last units take exactly what is left. */
function share(total: number, done: number, qty: number, q: number, last: boolean): number {
  const left = total - done
  return last ? left : Math.max(0, Math.min(left, Math.round((total * q) / qty)))
}

/** The card company already gave this money back; `by` asked for it, maybe before signing out. */
export interface CardRefunded { by: { id: string; name: string }; auditName: string; transactionId: string | null; cardLast4: string | null; cardBrand: string | null }

export function refund(ctx: Ctx, input: Parameters<Handlers['sales.refund']>[0], sent?: CardRefunded): Sale {
  const actor = sent?.by ?? ctx.actor()
  const tip = cents(input.tipCents)
  const reason = String(input.reason ?? '').trim().slice(0, 500)
  const { method } = input
  if (!reason) throw invalid('Write why you are refunding.', 'Écrivez la raison du remboursement.')
  if (!['cash', 'card', 'giftcard', 'etransfer', 'other'].includes(method)) throw invalid('Choose how to give the money back.', 'Choisissez comment remettre l’argent.')
  const wanted = input.lines.filter((l) => l.qty !== 0)
  if (!wanted.every((l) => Number.isInteger(l.qty) && l.qty > 0) || new Set(wanted.map((l) => l.saleLineId)).size !== wanted.length) throw invalid('Check the quantities to refund.', 'Vérifiez les quantités à rembourser.')
  if (!wanted.length && !tip) throw invalid('Choose what to refund.', 'Choisissez ce qu’il faut rembourser.')

  return ctx.db.transaction(() => {
    const sale = loadSale(ctx, input.saleId)
    if (sale.type !== 'sale') throw invalid('A refund cannot be refunded. Open the original sale.', 'On ne peut pas rembourser un remboursement. Ouvrez la vente d’origine.')
    if (!sent && ctx.db.prepare("SELECT 1 FROM card_refunds WHERE sale_id = ? AND status IN ('sending','waiting','unknown')").get(sale.id)) throw new AppError('CONFLICT', 'A card refund of this receipt is not finished. Finish it first.', 'Un remboursement par carte de ce reçu n’est pas terminé. Terminez-le d’abord.')
    const shift = requireShift(ctx)
    const rows = lineRows(ctx, sale.id)
    const priorTaxes = ctx.db.prepare('SELECT taxes FROM sale_lines WHERE refund_of = ?')

    const lines = wanted.map(({ saleLineId, qty }) => {
      const o = rows.find((r) => r.id === saleLineId)
      if (!o) throw invalid('That item is not on this sale. Open the sale again.', 'Cet article n’est pas sur cette vente. Ouvrez la vente de nouveau.')
      const left = o.qty - o.refunded_qty
      if (qty > left) throw new AppError('CONFLICT', `Only ${left} of “${o.name}” can still be refunded.`, `On peut encore rembourser seulement ${left} « ${o.name} ».`)
      const last = qty === left
      const done = new Map<string, number>()
      for (const r of priorTaxes.all(o.id) as { taxes: string }[]) for (const t of JSON.parse(r.taxes) as TaxAmount[]) done.set(t.taxId, (done.get(t.taxId) ?? 0) - t.cents)
      const taxes = (JSON.parse(o.taxes) as TaxAmount[]).map((t) => ({ ...t, cents: share(t.cents, done.get(t.taxId) ?? 0, o.qty, qty, last) }))
      const net = share(o.net_cents, o.refunded_net, o.qty, qty, last)
      return { o, qty, net, gross: o.unit_cents * qty, taxes, tax: taxes.reduce((a, t) => a + t.cents, 0) }
    })

    const tipLeft = sale.tipCents - sale.refundedTipCents
    if (tip > tipLeft) throw new AppError('CONFLICT', `Only ${money(tipLeft)} of tip can still be refunded.`, `On peut encore rembourser seulement ${money(tipLeft, 'fr')} de pourboire.`)

    const sum = (f: (l: (typeof lines)[number]) => number): number => lines.reduce((a, l) => a + f(l), 0)
    const gross = sum((l) => l.gross), net = sum((l) => l.net), tax = sum((l) => l.tax), total = net + tax
    const taxes = new Map<string, TaxAmount>()
    for (const l of lines) for (const t of l.taxes) taxes.set(t.taxId, { ...t, cents: (taxes.get(t.taxId)?.cents ?? 0) - t.cents })
    const out = total + tip
    const rounding = method === 'cash' ? -(roundCash(out, ctx.settings().sale.cashRounding) - out) : 0

    // A sold gift card can only be taken back if its money is still on it.
    const gifts = new Map<string, number>()
    for (const l of lines) if (l.o.kind === 'giftcard' && l.o.gift_code) gifts.set(l.o.gift_code, (gifts.get(l.o.gift_code) ?? 0) + l.net)
    if (gifts.size && method === 'giftcard') throw invalid('A gift card cannot be refunded onto a gift card. Choose cash or card.', 'On ne peut pas rembourser une carte-cadeau sur une carte-cadeau. Choisissez argent ou carte.')
    for (const [code, amount] of gifts) {
      const has = giftBalance(ctx, code)
      if (has < amount && !sent) throw new AppError('CONFLICT', `This gift card was already used (only ${money(has)} left), so it cannot be refunded.`, `Cette carte-cadeau a déjà été utilisée (il reste ${money(has, 'fr')}), elle ne peut donc pas être remboursée.`)
    }

    const id = ctx.id(), number = ctx.nextNumber('sale'), now = ctx.now()
    ctx.db.prepare(`INSERT INTO sales (id, number, type, refund_of, reason, shift_id, cashier_id, cashier_name, customer_id, customer_name,
        subtotal_cents, discount_cents, net_cents, tax_cents, taxes, total_cents, tip_cents, rounding_cents, created_at) VALUES (?,?,'refund',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, number, sale.id, reason, shift.id, actor.id, actor.name, sale.customerId, sale.customerName, -gross, -(gross - net), -net, -tax,
        JSON.stringify([...taxes.values()]), -total, -tip, rounding, now)

    const insert = ctx.db.prepare(`INSERT INTO sale_lines (id, sale_id, pos, kind, item_id, category_name, name, qty, unit_cents, gross_cents, discount_cents, net_cents, tax_cents, taxes,
        staff_id, staff_name, commission_pct, gift_code, refund_of, name_en, name_fr) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    lines.forEach((l, pos) => {
      const o = l.o
      insert.run(ctx.id(), id, pos, o.kind, o.item_id, o.category_name, o.name, -l.qty, o.unit_cents, -l.gross, -(l.gross - l.net), -l.net, -l.tax,
        JSON.stringify(l.taxes.map((t) => ({ ...t, cents: -t.cents }))), o.staff_id, o.staff_name, o.commission_pct, o.gift_code, o.id, o.name_en ?? o.catalog_en, o.name_fr ?? o.catalog_fr)
      if (input.restock && o.kind === 'product' && o.item_id && ctx.db.prepare('UPDATE items SET stock_qty = stock_qty + ? WHERE id = ? AND track_stock = 1').run(l.qty, o.item_id).changes) {
        ctx.db.prepare('INSERT INTO stock_moves (id, item_id, delta, reason, sale_id, at) VALUES (?,?,?,?,?,?)').run(ctx.id(), o.item_id, l.qty, 'refund', id, now)
      }
    })
    for (const [code, amount] of gifts) addGiftEntry(ctx, { code, deltaCents: -Math.min(amount, giftBalance(ctx, code)), kind: 'refund', saleNumber: number, note: 'gift card sale refunded' })

    if (out > 0) {
      const paymentId = ctx.id()
      let giftCode: string | null = null
      if (method === 'giftcard') {
        giftCode = input.giftCode?.trim() ? giftCodeOf(input.giftCode) : newGiftCode(ctx)
        addGiftEntry(ctx, { code: giftCode, deltaCents: out, kind: 'refund', saleNumber: number, paymentId })
      }
      ctx.db.prepare('INSERT INTO payments (id, sale_id, method, amount_cents, tip_cents, rounding_cents, gift_code, reference, card_last4, card_brand, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(paymentId, id, method, -total, -tip, rounding, giftCode, sent?.transactionId ?? null, sent?.cardLast4 ?? null, sent?.cardBrand ?? null, now)
    }

    if (tip > 0) {
      // Take it back from the people who got it, in proportion to what each still holds.
      const back = ctx.db.prepare('SELECT COALESCE(SUM(t.cents), 0) AS n FROM tip_shares t JOIN sales r ON r.id = t.sale_id WHERE r.refund_of = ? AND t.staff_id = ?')
      const holders = sale.tips.map((t) => ({ ...t, left: Math.max(0, t.cents + (back.get(sale.id, t.staffId) as { n: number }).n) }))
      const parts = allocate(tip, holders.map((h) => h.left))
      holders.forEach((h, i) => { if (parts[i]) ctx.db.prepare('INSERT INTO tip_shares (sale_id, staff_id, staff_name, cents) VALUES (?,?,?,?)').run(id, h.staffId, h.staffName, -parts[i]) })
    }

    ctx.audit('sale.refund', `#${number} of #${sale.number}: ${money(out)} by ${method}${sent ? ' (sent to the card)' : method === 'card' ? ' (done on the card terminal)' : ''}. ${reason}`, sent?.auditName)
    return loadSale(ctx, id)
  })()
}

const show = (list: TipShare[]): string => list.map((x) => `${x.staffName} ${money(x.cents)}`).join(', ')
/** The tip as the register shares it by itself: by what each person sold. */
const usualTips = (sale: Sale): TipShare[] => splitTips(sale.tipCents, sale.lines.filter((l) => l.kind !== 'giftcard').flatMap((l) => (l.shares.length ? l.shares : [{ staffId: l.staffId, staffName: l.staffName, cents: l.netCents }]).map((s) => ({ ...s, netCents: s.cents }))), { id: sale.cashierId, name: sale.cashierName })

function setShares(ctx: Ctx, { saleId, lineId, shares }: Parameters<Handlers['sales.setShares']>[0]): Sale {
  return ctx.db.transaction(() => {
    const sale = loadSale(ctx, saleId), line = sale.lines.find((l) => l.id === lineId)
    if (sale.type !== 'sale' || !line || (line.kind !== 'service' && line.kind !== 'custom')) throw invalid('Only a service on the original sale can be shared. Open it again.', 'Seul un service de la vente d’origine peut être partagé. Ouvrez-le de nouveau.')
    const staff = ctx.db.prepare('SELECT name, commission_pct AS pct FROM staff WHERE id = ?')
    const rows = shares.map((s) => ({ staffId: s.staffId, cents: cents(s.cents), who: staff.get(s.staffId) as { name: string; pct: number } | undefined })).filter((r) => r.cents)
    if (rows.some((r) => !r.who) || new Set(rows.map((r) => r.staffId)).size !== rows.length) throw invalid('Choose each team member only once.', 'Choisissez chaque membre de l’équipe une seule fois.')
    if (!rows.length || rows.reduce((a, r) => a + r.cents, 0) !== line.netCents) throw invalid(`The shares must add up to exactly ${money(line.netCents)}.`, `Les parts doivent totaliser exactement ${money(line.netCents, 'fr')}.`)
    // whoever was already on it keeps the commission rate of that day
    const rates = new Map((ctx.db.prepare('SELECT staff_id AS id, commission_pct AS pct FROM line_shares WHERE line_id = ? UNION ALL SELECT staff_id, commission_pct FROM sale_lines WHERE id = ?').all(lineId, lineId) as { id: string | null; pct: number }[]).map((r) => [r.id, r.pct]))
    ctx.db.prepare('DELETE FROM line_shares WHERE line_id = ?').run(lineId)
    if (rows.length > 1 || rows[0].staffId !== line.staffId) for (const r of rows) ctx.db.prepare('INSERT INTO line_shares (line_id, staff_id, staff_name, commission_pct, cents) VALUES (?,?,?,?,?)').run(lineId, r.staffId, r.who!.name, rates.get(r.staffId) ?? r.who!.pct, r.cents)
    const before = line.shares.length ? line.shares : line.staffId ? [{ staffId: line.staffId, staffName: line.staffName ?? '', cents: line.netCents }] : []
    ctx.audit('sale.shares', `#${sale.number} ${line.name}: ${show(before) || '—'} → ${show(rows.map((r) => ({ staffId: r.staffId, staffName: r.who!.name, cents: r.cents })))}`)

    // The tip follows, unless someone already shared it by hand or gave part of it back.
    const now = loadSale(ctx, saleId), key = (t: TipShare[]): string => t.map((x) => `${x.staffId} ${x.cents}`).sort().join()
    const usual = usualTips(now)
    if (sale.tipCents && !sale.refundedTipCents && key(sale.tips) === key(usualTips(sale)) && key(usual) !== key(sale.tips)) {
      ctx.db.prepare('DELETE FROM tip_shares WHERE sale_id = ?').run(saleId)
      for (const t of usual) ctx.db.prepare('INSERT INTO tip_shares (sale_id, staff_id, staff_name, cents) VALUES (?,?,?,?)').run(saleId, t.staffId, t.staffName, t.cents)
      ctx.audit('sale.tips', `#${sale.number}: ${show(sale.tips)} → ${show(usual)}`)
    }
    return loadSale(ctx, saleId)
  })()
}

export function salesService(ctx: Ctx) {
  return {
    'sales.search': (q) => search(ctx, q),
    'sales.get': ({ id }) => loadSale(ctx, id),
    'sales.refund': (input) => refund(ctx, input),
    'sales.setShares': (input) => setShares(ctx, input),
    'sales.setTips': ({ saleId, shares }) => {
      const staff = ctx.db.prepare('SELECT name FROM staff WHERE id = ?')
      return ctx.db.transaction(() => {
        const sale = loadSale(ctx, saleId)
        if (sale.type !== 'sale') throw invalid('Tips can only be changed on the original sale.', 'Les pourboires se changent seulement sur la vente d’origine.')
        if (ctx.db.prepare('SELECT 1 FROM sales WHERE refund_of = ? AND tip_cents <> 0').get(saleId)) throw new AppError('CONFLICT', 'Part of this tip was refunded, so it can no longer be shared again.', 'Une partie de ce pourboire a été remboursée; il ne peut plus être partagé à nouveau.')
        const rows = shares.map((s) => ({ id: s.staffId, cents: cents(s.cents), name: (staff.get(s.staffId) as { name: string } | undefined)?.name }))
        if (rows.some((r) => r.name === undefined) || new Set(rows.map((r) => r.id)).size !== rows.length) throw invalid('Choose each team member only once.', 'Choisissez chaque membre de l’équipe une seule fois.')
        if (rows.reduce((a, r) => a + r.cents, 0) !== sale.tipCents) throw invalid(`The shares must add up to exactly ${money(sale.tipCents)}.`, `Les parts doivent totaliser exactement ${money(sale.tipCents, 'fr')}.`)
        ctx.db.prepare('DELETE FROM tip_shares WHERE sale_id = ?').run(saleId)
        for (const r of rows) if (r.cents) ctx.db.prepare('INSERT INTO tip_shares (sale_id, staff_id, staff_name, cents) VALUES (?,?,?,?)').run(saleId, r.id, r.name, r.cents)
        ctx.audit('sale.tips', `#${sale.number}: ${show(sale.tips)} → ${show(rows.filter((r) => r.cents).map((r) => ({ staffId: r.id, staffName: r.name!, cents: r.cents })))}`)
        return loadSale(ctx, saleId)
      })()
    }
  } satisfies Pick<Handlers, 'sales.search' | 'sales.get' | 'sales.refund' | 'sales.setTips' | 'sales.setShares'>
}
