import type { Ctx } from '../src/main/context'
import type { Staff } from '../src/shared/types'

type Line = { kind?: 'service' | 'product' | 'custom' | 'giftcard'; name: string; net: number; discount?: number; qty?: number; staff?: Staff; pct?: number; category?: string }
/** Writes a sale or refund straight into the tables, the way the sales service stores them. */
export function addSale(ctx: Ctx, o: { at?: string; type?: 'sale' | 'refund'; refundOf?: string; customerId?: string; lines: Line[]; tip?: number; rounding?: number; method?: 'cash' | 'card'; shiftId?: string }): string {
  const sign = o.type === 'refund' ? -1 : 1
  let shift = o.shiftId ?? (ctx.db.prepare('SELECT id FROM shifts').get() as { id: string } | undefined)?.id
  if (!shift) { shift = ctx.id(); ctx.db.prepare('INSERT INTO shifts (id,number,opened_at,opened_by,float_cents) VALUES (?,1,?,?,0)').run(shift, o.at ?? ctx.now(), 'x') }
  const rows = o.lines.map((l) => ({ ...l, net: l.net * sign, discount: (l.discount ?? 0) * sign, tax: l.kind === 'giftcard' ? 0 : Math.round(l.net * 0.05) * sign }))
  const sum = (f: (l: (typeof rows)[number]) => number) => rows.reduce((a, l) => a + f(l), 0)
  const net = sum((l) => l.net), tax = sum((l) => l.tax), tip = (o.tip ?? 0) * sign, rounding = o.rounding ?? 0, id = ctx.id()
  ctx.db.prepare(`INSERT INTO sales (id,number,type,refund_of,shift_id,cashier_id,cashier_name,customer_id,customer_name,subtotal_cents,discount_cents,net_cents,tax_cents,taxes,total_cents,tip_cents,rounding_cents,created_at)
    VALUES (?,?,?,?,?,'c','Cash Ier',?,NULL,?,?,?,?,?,?,?,?,?)`)
    .run(id, ctx.nextNumber('sale'), o.type ?? 'sale', o.refundOf ?? null, shift, o.customerId ?? null, net + sum((l) => l.discount), sum((l) => l.discount), net, tax,
      JSON.stringify(tax ? [{ taxId: 'gst', name: 'GST', nameFr: 'TPS', ratePpm: 50_000, cents: tax }] : []), net + tax, tip, rounding, o.at ?? ctx.now())
  rows.forEach((l, i) => ctx.db.prepare(`INSERT INTO sale_lines (id,sale_id,pos,kind,category_name,name,qty,unit_cents,gross_cents,discount_cents,net_cents,tax_cents,taxes,staff_id,staff_name,commission_pct)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'[]',?,?,?)`)
    .run(ctx.id(), id, i, l.kind ?? 'service', l.category ?? null, l.name, (l.qty ?? 1) * sign, Math.abs(l.net), l.net + l.discount, l.discount, l.net, l.tax, l.staff?.id ?? null, l.staff?.name ?? null, l.pct ?? 0))
  ctx.db.prepare('INSERT INTO payments (id,sale_id,method,amount_cents,tip_cents,rounding_cents,created_at) VALUES (?,?,?,?,?,?,?)').run(ctx.id(), id, o.method ?? 'card', net + tax, tip, rounding, o.at ?? ctx.now())
  const staff = rows.find((l) => l.staff)?.staff
  if (tip && staff) ctx.db.prepare('INSERT INTO tip_shares (sale_id,staff_id,staff_name,cents) VALUES (?,?,?,?)').run(id, staff.id, staff.name, tip)
  return id
}
