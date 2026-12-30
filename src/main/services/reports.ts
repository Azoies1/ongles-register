import type { Handlers, In } from '@shared/api'
import type { LineKind, PaymentMethod, Report, SaleSummary, ServiceLine, TaxAmount } from '@shared/types'
import { allocate } from '@shared/pricing'
import { money } from '@shared/format'
import { AppError, type Ctx } from '../context'

interface SaleRow {
  id: string; number: number; type: 'sale' | 'refund'; refund_of: string | null; cashier_name: string; customer_name: string | null
  subtotal_cents: number; discount_cents: number; net_cents: number; tax_cents: number; taxes: string; total_cents: number; tip_cents: number; rounding_cents: number; created_at: string
}
interface LineRow {
  id: string; refund_of: string | null; sale_id: string; kind: LineKind; category_name: string | null; name: string; qty: number; unit_cents: number; gross_cents: number; discount_cents: number; net_cents: number; tax_cents: number
  staff_id: string | null; staff_name: string | null; commission_pct: number
}
interface PayRow { sale_id: string; method: PaymentMethod; amount_cents: number; tip_cents: number; rounding_cents: number }

/** SQL condition on `sales s`. */
type Where = { sql: string; params: unknown[] }
const salesWhere = (ctx: Ctx, w: Where): SaleRow[] => ctx.db.prepare(`SELECT s.* FROM sales s WHERE ${w.sql} ORDER BY s.created_at, s.number`).all(...w.params) as SaleRow[]
const childRows = <T>(ctx: Ctx, w: Where, select: string): T[] => ctx.db.prepare(`${select} WHERE x.sale_id IN (SELECT s.id FROM sales s WHERE ${w.sql})`).all(...w.params) as T[]
const linesWhere = (ctx: Ctx, w: Where): LineRow[] => childRows(ctx, w, 'SELECT x.* FROM sale_lines x')

type Doer = Pick<LineRow, 'staff_id' | 'staff_name' | 'commission_pct'> & { cents: number }
/** Who earned each line's net amount. A refund takes back from the same people, in the same proportions. */
function doersWhere(ctx: Ctx, w: Where): (l: LineRow) => Doer[] {
  const shared = new Map<string, Doer[]>()
  const rows = ctx.db.prepare(`SELECT h.* FROM line_shares h WHERE h.line_id IN (SELECT COALESCE(x.refund_of, x.id) FROM sale_lines x JOIN sales s ON s.id = x.sale_id WHERE ${w.sql}) ORDER BY h.rowid`).all(...w.params) as (Doer & { line_id: string })[]
  for (const r of rows) shared.set(r.line_id, [...(shared.get(r.line_id) ?? []), r])
  return (l) => {
    const list = shared.get(l.refund_of ?? l.id)
    if (!list) return [{ staff_id: l.staff_id, staff_name: l.staff_name, commission_pct: l.commission_pct, cents: l.net_cents }]
    const parts = allocate(l.net_cents, list.map((d) => d.cents))
    return list.map((d, i) => ({ ...d, cents: parts[i] }))
  }
}
function services(ctx: Ctx, { from, to, staffId }: In<'reports.services'>): ServiceLine[] {
  const w = resolve(ctx, { from, to }), doers = doersWhere(ctx, w), sales = new Map(salesWhere(ctx, w).map((s) => [s.id, s]))
  return linesWhere(ctx, w).flatMap((l) => {
    const s = sales.get(l.sale_id) as SaleRow, who = doers(l)
    if (s.type !== 'sale' || l.net_cents <= 0 || (l.kind !== 'service' && l.kind !== 'custom') || !who.some((d) => d.staff_id === staffId)) return []
    return [{ id: l.id, saleId: s.id, saleNumber: s.number, at: s.created_at, name: l.name, qty: l.qty, netCents: l.net_cents, shares: who.flatMap((d) => (d.staff_id ? [{ staffId: d.staff_id, staffName: d.staff_name ?? '', cents: d.cents }] : [])) }]
  }).sort((a, b) => b.saleNumber - a.saleNumber)
}

/** Newest first. `whereSql` is a condition on `sales s`, for example 's.customer_id = ?'. */
export function saleSummaries(ctx: Ctx, whereSql: string, params: unknown[], limit: number): SaleSummary[] {
  const rows = ctx.db.prepare(`SELECT s.*, (SELECT COALESCE(-SUM(r.total_cents), 0) FROM sales r WHERE r.refund_of = s.id) refunded FROM sales s WHERE ${whereSql} ORDER BY s.created_at DESC, s.number DESC LIMIT ?`)
    .all(...params, limit) as (SaleRow & { refunded: number })[]
  const lines = ctx.db.prepare('SELECT name, qty FROM sale_lines WHERE sale_id = ? ORDER BY pos')
  const methods = ctx.db.prepare('SELECT DISTINCT method FROM payments WHERE sale_id = ? AND voided_at IS NULL ORDER BY method')
  return rows.map((s) => ({
    id: s.id, number: s.number, type: s.type, customerName: s.customer_name, cashierName: s.cashier_name, totalCents: s.total_cents, tipCents: s.tip_cents,
    methods: (methods.all(s.id) as { method: PaymentMethod }[]).map((m) => m.method),
    itemsText: (lines.all(s.id) as { name: string; qty: number }[]).map((l) => (Math.abs(l.qty) > 1 ? `${Math.abs(l.qty)}× ${l.name}` : l.name)).join(', '),
    refundedCents: s.refunded, createdAt: s.created_at
  }))
}

type Scope = { from: string; to: string } | { shiftId: string }
const iso = (s: string): string => {
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) throw new AppError('INVALID', 'Please choose the dates again.', 'Veuillez choisir les dates à nouveau.')
  return d.toISOString()
}
function resolve(ctx: Ctx, scope: Scope): Where & { from: string; to: string } {
  if ('shiftId' in scope) {
    const s = ctx.db.prepare('SELECT opened_at, closed_at FROM shifts WHERE id = ?').get(scope.shiftId) as { opened_at: string; closed_at: string | null } | undefined
    if (!s) throw new AppError('NOT_FOUND', 'That shift was not found.', 'Ce quart de travail est introuvable.')
    return { sql: 's.shift_id = ?', params: [scope.shiftId], from: s.opened_at, to: s.closed_at ?? ctx.now() }
  }
  const from = iso(scope.from), to = iso(scope.to)
  return { sql: 's.created_at >= ? AND s.created_at < ?', params: [from, to], from, to }
}

const pad = (n: number): string => String(n).padStart(2, '0')
const localDay = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
/** Every local day of the range, or nothing when it is longer than 92 days. */
function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  const last = localDay(new Date(Math.max(Date.parse(from), Date.parse(to) - 1)))
  for (const d = new Date(from); out.length <= 92; d.setDate(d.getDate() + 1)) {
    const day = localDay(d)
    if (day > last) return out
    out.push(day)
  }
  return []
}
const bump = <K, V>(map: Map<K, V>, key: K, make: () => V): V => map.get(key) ?? (map.set(key, make()), map.get(key) as V)
const total = <T>(list: T[], f: (x: T) => number): number => list.reduce((a, x) => a + f(x), 0)

export function runReport(ctx: Ctx, scope: Scope): Report {
  const w = resolve(ctx, scope)
  const fr = ctx.settings().language === 'fr'
  const sales = salesWhere(ctx, w)
  const lines = linesWhere(ctx, w)
  const byId = new Map(sales.map((s) => [s.id, s]))
  const isSale = (l: LineRow): boolean => byId.get(l.sale_id)?.type === 'sale'
  const goods = lines.filter((l) => l.kind !== 'giftcard')
  const sold = goods.filter(isSale), returned = goods.filter((l) => !isSale(l))
  const salesCount = sales.filter((s) => s.type === 'sale').length

  const grossCents = total(sold, (l) => l.gross_cents), discountCents = total(sold, (l) => l.discount_cents)
  const refundsCents = -total(returned, (l) => l.net_cents) || 0
  const netCents = grossCents - discountCents - refundsCents
  const giftSoldCents = total(lines.filter((l) => l.kind === 'giftcard'), (l) => l.net_cents)
  const taxCents = total(sales, (s) => s.tax_cents), tipCents = total(sales, (s) => s.tip_cents), roundingCents = total(sales, (s) => s.rounding_cents)

  const methods = new Map<PaymentMethod, Report['byMethod'][number]>()
  for (const p of childRows<PayRow>(ctx, w, 'SELECT x.* FROM (SELECT * FROM payments WHERE voided_at IS NULL) x')) {
    const m = bump(methods, p.method, () => ({ method: p.method, count: 0, amountCents: 0, tipCents: 0 }))
    m.count++; m.amountCents += p.amount_cents + p.rounding_cents; m.tipCents += p.tip_cents
  }

  const taxes = new Map<string, Report['byTax'][number]>()
  for (const t of ctx.settings().taxes) taxes.set(t.id, { taxId: t.id, name: t.name, nameFr: t.nameFr, cents: 0 })
  const used = new Set<string>()
  for (const s of sales) for (const t of JSON.parse(s.taxes) as TaxAmount[]) {
    used.add(t.taxId)
    bump(taxes, t.taxId, () => ({ taxId: t.taxId, name: t.name, nameFr: t.nameFr, cents: 0 })).cents += t.cents
  }

  const categories = new Map<string, Report['byCategory'][number]>()
  const items = new Map<string, Report['byItem'][number]>()
  for (const l of goods) {
    const catName = l.category_name ?? (fr ? 'Autre' : 'Other')
    const c = bump(categories, catName, () => ({ name: catName, qty: 0, netCents: 0 }))
    c.qty += l.qty; c.netCents += l.net_cents
    const i = bump(items, `${l.kind}\n${l.name}`, () => ({ name: l.name, kind: l.kind, qty: 0, netCents: 0 }))
    i.qty += l.qty; i.netCents += l.net_cents
  }

  // Custom amounts typed at the register count as services (and so earn commission).
  const doers = doersWhere(ctx, w)
  type StaffAcc = Report['byStaff'][number] & { raw: number; sales: Set<string> }
  const staff = new Map<string | null, StaffAcc>()
  const current = new Map((ctx.db.prepare('SELECT id, name, commission_pct FROM staff').all() as { id: string; name: string; commission_pct: number }[]).map((s) => [s.id, s]))
  const person = (id: string | null, name: string | null): StaffAcc => bump(staff, id, () => ({
    staffId: id, name: (id && current.get(id)?.name) || name || (fr ? 'Non attribué' : 'Unassigned'), count: 0, servicesNetCents: 0, productsNetCents: 0, tipCents: 0,
    commissionPct: (id && current.get(id)?.commission_pct) || 0, commissionCents: 0, commissionRaw: 0, raw: 0, sales: new Set<string>()
  }))
  for (const l of goods) {
    for (const d of doers(l)) {
      const p = person(d.staff_id, d.staff_name)
      if (isSale(l)) p.sales.add(l.sale_id)
      if (l.kind === 'product') p.productsNetCents += d.cents
      else { p.servicesNetCents += d.cents; if (d.staff_id) p.raw += (d.cents * d.commission_pct) / 100 }
    }
  }
  for (const t of childRows<{ staff_id: string; staff_name: string; cents: number }>(ctx, w, 'SELECT x.* FROM tip_shares x')) person(t.staff_id, t.staff_name).tipCents += t.cents
  const byStaff = [...staff.values()].map(({ raw, sales: ids, ...p }) => ({ ...p, count: ids.size, commissionCents: Math.round(raw) || 0, commissionRaw: raw }))

  const days = new Map<string, Report['byDay'][number]>()
  const newDay = (day: string) => () => ({ day, count: 0, netCents: 0, tipCents: 0 })
  for (const d of daysBetween(w.from, w.to)) days.set(d, newDay(d)())
  const hours = new Map<number, Report['byHour'][number]>()
  const goodsNet = new Map<string, number>()
  for (const l of goods) goodsNet.set(l.sale_id, (goodsNet.get(l.sale_id) ?? 0) + l.net_cents)
  for (const s of sales) {
    const at = new Date(s.created_at), day = localDay(at), hour = at.getHours()
    const net = goodsNet.get(s.id) ?? 0, one = s.type === 'sale' ? 1 : 0
    const d = bump(days, day, newDay(day))
    d.count += one; d.netCents += net; d.tipCents += s.tip_cents
    const h = bump(hours, hour, () => ({ hour, count: 0, netCents: 0 }))
    h.count += one; h.netCents += net
  }

  const biggest = (a: { netCents: number }, b: { netCents: number }): number => b.netCents - a.netCents
  return {
    from: w.from, to: w.to, salesCount, refundsCount: sales.length - salesCount, grossCents, discountCents, refundsCents, netCents, taxCents, tipCents, roundingCents, giftSoldCents,
    collectedCents: netCents + giftSoldCents + taxCents + tipCents + roundingCents,
    averageSaleCents: salesCount ? Math.round((grossCents - discountCents) / salesCount) : 0,
    byMethod: [...methods.values()].sort((a, b) => b.amountCents - a.amountCents),
    byTax: [...taxes.values()].filter((t) => used.has(t.taxId)),
    byCategory: [...categories.values()].sort(biggest), byItem: [...items.values()].sort(biggest),
    byStaff: byStaff.sort((a, b) => b.servicesNetCents + b.productsNetCents - a.servicesNetCents - a.productsNetCents),
    byDay: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)), byHour: [...hours.values()].sort((a, b) => a.hour - b.hour)
  }
}

// ---------- CSV export ----------
/** Money cells are numbers in cents, wrapped so they are written as decimals. */
type Cell = string | number | { cents: number }
const $ = (cents: number): Cell => ({ cents })

/** French spreadsheets expect ; between cells and , for decimals. */
function toCsv(rows: Cell[][], fr: boolean): string {
  const sep = fr ? ';' : ','
  const cell = (v: Cell): string => {
    let s = typeof v === 'object' ? (v.cents / 100).toFixed(2) : String(v)
    if (fr && typeof v !== 'string') s = s.replace('.', ',')
    // a text starting with = + - @ would be run as a formula by a spreadsheet
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = `'${s}`
    return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return '\uFEFF' + rows.map((r) => r.map(cell).join(sep)).join('\r\n') + '\r\n'
}

function exportRows(ctx: Ctx, kind: In<'reports.exportCsv'>['kind'], from: string, to: string): Cell[][] {
  const fr = ctx.settings().language === 'fr'
  const t = (en: string, f: string): string => (fr ? f : en)
  const w = resolve(ctx, { from, to })
  const sales = salesWhere(ctx, w)
  const when = (s: SaleRow): string[] => { const d = new Date(s.created_at); return [localDay(d), `${pad(d.getHours())}:${pad(d.getMinutes())}`] }
  const type = (s: SaleRow): string => (s.type === 'sale' ? t('Sale', 'Vente') : t('Refund', 'Remboursement'))
  if (kind === 'sales') {
    const taxes = runReport(ctx, { from, to }).byTax
    const numberOf = ctx.db.prepare('SELECT number FROM sales WHERE id = ?')
    const summary = new Map(saleSummaries(ctx, w.sql, w.params, -1).map((s) => [s.id, s]))
    return [
      [t('Number', 'Numéro'), 'Date', t('Time', 'Heure'), 'Type', t('Refund of', 'Remboursement de'), t('Cashier', 'Caissier'), t('Client', 'Client'), t('Items', 'Articles'), t('Subtotal', 'Sous-total'), t('Discount', 'Rabais'), t('Net', 'Net'),
        ...taxes.map((x) => (fr ? x.nameFr : x.name)), t('Total', 'Total'), t('Tip', 'Pourboire'), t('Cash rounding', 'Arrondi'), t('Paid by', 'Payé par')],
      ...sales.map((s): Cell[] => {
        const own = JSON.parse(s.taxes) as TaxAmount[]
        return [s.number, ...when(s), type(s), s.refund_of ? (numberOf.get(s.refund_of) as { number: number }).number : '', s.cashier_name, s.customer_name ?? '', summary.get(s.id)?.itemsText ?? '',
          $(s.subtotal_cents), $(s.discount_cents), $(s.net_cents), ...taxes.map((x) => $(own.find((o) => o.taxId === x.taxId)?.cents ?? 0)), $(s.total_cents), $(s.tip_cents), $(s.rounding_cents), summary.get(s.id)?.methods.join(' + ') ?? '']
      })
    ]
  }
  if (kind === 'lines') {
    const byId = new Map(sales.map((s) => [s.id, s])), doers = doersWhere(ctx, w)
    const staff = (l: LineRow): string => { const d = doers(l); return d.length > 1 ? d.map((x) => `${x.staff_name} ${money(x.cents, fr ? 'fr' : 'en')}`).join(' + ') : d[0].staff_name ?? '' }
    const lines = linesWhere(ctx, w).map((l) => ({ l, s: byId.get(l.sale_id) as SaleRow })).sort((a, b) => a.s.number - b.s.number)
    return [
      [t('Sale number', 'Numéro de vente'), 'Date', t('Time', 'Heure'), 'Type', t('Kind', 'Genre'), t('Category', 'Catégorie'), t('Item', 'Article'), t('Quantity', 'Quantité'), t('Unit price', 'Prix unitaire'), t('Gross', 'Brut'), t('Discount', 'Rabais'), t('Net', 'Net'), t('Tax', 'Taxes'), t('Staff', 'Employé')],
      ...lines.map(({ l, s }): Cell[] => [s.number, ...when(s), type(s), l.kind, l.category_name ?? '', l.name, l.qty, $(l.unit_cents), $(l.gross_cents), $(l.discount_cents), $(l.net_cents), $(l.tax_cents), staff(l)])
    ]
  }
  const r = runReport(ctx, { from, to })
  if (kind === 'staff') return [
    [t('Staff', 'Employé'), t('Sales', 'Ventes'), t('Services (net)', 'Services (net)'), t('Products (net)', 'Produits (net)'), t('Tips', 'Pourboires'), t('Commission %', 'Commission %'), t('Commission', 'Commission')],
    ...r.byStaff.map((s): Cell[] => [s.name, s.count, $(s.servicesNetCents), $(s.productsNetCents), $(s.tipCents), s.commissionPct, $(s.commissionCents)])
  ]
  return [
    [t('Summary', 'Sommaire'), t('Amount', 'Montant')],
    [t('From', 'Du'), localDay(new Date(r.from))], [t('To', 'Au'), localDay(new Date(Date.parse(r.to) - 1))],
    [t('Number of sales', 'Nombre de ventes'), r.salesCount], [t('Number of refunds', 'Nombre de remboursements'), r.refundsCount],
    [t('Gross sales', 'Ventes brutes'), $(r.grossCents)], [t('Discounts', 'Rabais'), $(r.discountCents)], [t('Refunds', 'Remboursements'), $(r.refundsCents)], [t('Net sales', 'Ventes nettes'), $(r.netCents)],
    [t('Gift cards sold', 'Cartes-cadeaux vendues'), $(r.giftSoldCents)],
    ...r.byTax.map((x): Cell[] => [fr ? x.nameFr : x.name, $(x.cents)]),
    [t('Tips', 'Pourboires'), $(r.tipCents)], [t('Cash rounding', 'Arrondi'), $(r.roundingCents)], [t('Total collected', 'Total encaissé'), $(r.collectedCents)],
    ...r.byMethod.map((m): Cell[] => [`${t('Paid by', 'Payé par')} ${m.method} (${t('with tips', 'avec pourboires')})`, $(m.amountCents + m.tipCents)])
  ]
}

export function reportsService(ctx: Ctx) {
  return {
    'reports.services': (input) => services(ctx, input),
    'reports.run': ({ from, to }) => runReport(ctx, { from, to }),
    'reports.exportCsv': ({ kind, from, to }) => {
      if (!['sales', 'lines', 'staff', 'summary'].includes(kind)) throw new AppError('INVALID', 'Choose what to export.', 'Choisissez quoi exporter.')
      const csv = toCsv(exportRows(ctx, kind, from, to), ctx.settings().language === 'fr')
      const name = `register-${kind}-${localDay(new Date(from))}_${localDay(new Date(Date.parse(to) - 1))}.csv`
      ctx.audit('reports.export', name)
      return ctx.platform.saveFile(name, csv)
    }
  } satisfies Pick<Handlers, 'reports.run' | 'reports.services' | 'reports.exportCsv'>
}
