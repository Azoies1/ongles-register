import type { Discount, LineTotals, TaxAmount, TaxRate, Ticket, TipShare, Totals } from './types'

/** Split `total` in proportion to `weights` so the parts always add up exactly (largest remainder). */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (!sum || !total) return weights.map(() => 0)
  const sign = total < 0 ? -1 : 1, abs = Math.abs(total)
  const raw = weights.map((w) => (abs * w) / sum)
  const out = raw.map(Math.floor)
  let left = abs - out.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  for (const [, i] of order) { if (left <= 0) break; if (weights[i]) { out[i]++; left-- } }
  return out.map((x) => (x ? x * sign : 0))
}
const discountOf = (base: number, d: Discount | null): number =>
  !d ? 0 : Math.max(0, Math.min(base, d.type === 'percent' ? Math.round((base * d.value) / 100) : Math.round(d.value)))

/**
 * Line discounts, then the ticket discount spread over lines, then each tax computed once on
 * the whole taxable base (as on a normal Canadian receipt) and spread back to lines for refunds.
 * Gift cards are money, not goods: no tax, no discount.
 */
export function priceTicket(ticket: Pick<Ticket, 'lines' | 'discount'>, taxes: TaxRate[]): Totals {
  const gross = ticket.lines.map((l) => Math.round(l.unitCents * l.qty))
  const own = ticket.lines.map((l, i) => (l.kind === 'giftcard' ? 0 : discountOf(gross[i], l.discount)))
  const base = ticket.lines.map((l, i) => (l.kind === 'giftcard' ? 0 : gross[i] - own[i]))
  const spread = allocate(discountOf(base.reduce((a, b) => a + b, 0), ticket.discount), base)
  const net = gross.map((g, i) => g - own[i] - spread[i])
  const perLine: TaxAmount[][] = ticket.lines.map(() => [])
  const taxTotals: TaxAmount[] = []
  for (const t of taxes) {
    const w = ticket.lines.map((l, i) => (l.kind !== 'giftcard' && l.taxIds.includes(t.id) ? net[i] : 0))
    const sum = w.reduce((a, b) => a + b, 0)
    if (!sum) continue
    const cents = Math.round((sum * t.ratePpm) / 1_000_000)
    const mk = (c: number): TaxAmount => ({ taxId: t.id, name: t.name, nameFr: t.nameFr, ratePpm: t.ratePpm, cents: c })
    taxTotals.push(mk(cents))
    allocate(cents, w).forEach((c, i) => { if (w[i]) perLine[i].push(mk(c)) })
  }
  const lines: LineTotals[] = ticket.lines.map((l, i) => ({
    lineId: l.id, grossCents: gross[i], discountCents: own[i] + spread[i], netCents: net[i], taxes: perLine[i],
    taxCents: perLine[i].reduce((a, t) => a + t.cents, 0)
  }))
  const add = (f: (l: LineTotals) => number): number => lines.reduce((a, l) => a + f(l), 0)
  const netCents = add((l) => l.netCents), taxCents = taxTotals.reduce((a, t) => a + t.cents, 0)
  return { lines, subtotalCents: add((l) => l.grossCents), discountCents: add((l) => l.discountCents), netCents, taxes: taxTotals, taxCents, totalCents: netCents + taxCents }
}

/** Canada has no pennies: cash amounts go to the nearest 5 cents. */
export const roundCash = (cents: number, on: boolean): number => (on ? Math.round(cents / 5) * 5 : cents)
/** What one cash payment takes off the bill: exactly what was collected, so a split leaves the odd cents for the last payment. */
export const cashPart = (amount: number, tip: number, due: number, on: boolean): number => Math.min(due, amount < due ? roundCash(amount + tip, on) - tip : amount)

export function splitTips(tipCents: number, lines: { staffId: string | null; staffName: string | null; netCents: number }[], fallback: { id: string; name: string }): TipShare[] {
  if (tipCents <= 0) return []
  const by = new Map<string, { name: string; w: number }>()
  for (const l of lines) if (l.staffId) { const e = by.get(l.staffId) ?? { name: l.staffName ?? '', w: 0 }; e.w += Math.max(0, l.netCents); by.set(l.staffId, e) }
  const all = [...by.entries()]
  if (!all.length) return [{ staffId: fallback.id, staffName: fallback.name, cents: tipCents }]
  const weights = all.map(([, e]) => e.w)
  const parts = allocate(tipCents, weights.some(Boolean) ? weights : weights.map(() => 1))
  return all.map(([id, e], i) => ({ staffId: id, staffName: e.name, cents: parts[i] })).filter((s) => s.cents > 0)
}
