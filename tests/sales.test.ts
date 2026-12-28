import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sale, TicketLine } from '../src/shared/types'
import { addStaff, testCtx } from './helpers'
import type { Ctx } from '../src/main/context'
vi.mock('../src/main/adapters/terminals/helcim', () => ({ helcim: {} }))
vi.mock('../src/main/services/printing', () => ({ printReceipt: vi.fn(async () => ({})), kickDrawer: vi.fn(async () => ({})) }))
import { checkoutService } from '../src/main/services/checkout'
import { ticketsService } from '../src/main/services/tickets'
import { shiftsService } from '../src/main/services/shifts'
import { salesService, loadSale } from '../src/main/services/sales'
import { reportsService } from '../src/main/services/reports'
import { giftBalance, giftcardsService } from '../src/main/services/giftcards'

let ctx: Ctx
const line = (over: Partial<TicketLine> = {}): TicketLine => ({ id: crypto.randomUUID(), kind: 'custom', itemId: null, name: 'Pedicure', qty: 1, unitCents: 1999, taxIds: ['gst', 'qst'], discount: null, staffId: null, note: '', giftCode: null, ...over })
function sell(lines: TicketLine[], tip = 0, method: 'cash' | 'card' = 'card'): Sale {
  const t = { id: crypto.randomUUID(), label: '', customerId: null, customerName: 'Marie', lines, discount: null, note: '', appointmentId: null, createdAt: '', updatedAt: '' }
  ticketsService(ctx)['tickets.save'](t)
  const pay = checkoutService(ctx)
  pay['checkout.pay']({ ticketId: t.id, method, tipCents: tip })
  return (pay['checkout.complete']({ ticketId: t.id }) as { sale: Sale }).sale
}
const refund = (sale: Sale, qty: number[], over: Partial<Parameters<ReturnType<typeof salesService>['sales.refund']>[0]> = {}): Sale =>
  salesService(ctx)['sales.refund']({ saleId: sale.id, lines: qty.map((q, i) => ({ saleLineId: sale.lines[i].id, qty: q })), tipCents: 0, method: 'card', reason: 'unhappy', restock: true, ...over }) as Sale

beforeEach(() => { ctx = testCtx(); shiftsService(ctx)['shift.open']({ floatCents: 10_000 }) })

describe('refunds', () => {
  it('many partial refunds add up exactly to the original, per tax', () => {
    const s = sell([line({ qty: 7, discount: { type: 'amount', value: 101, reason: '' } }), line({ qty: 3, unitCents: 333 })])
    const parts = [refund(s, [1, 1]), refund(s, [2]), refund(s, [1, 1]), refund(s, [3, 1])]
    const sum = (f: (x: Sale) => number): number => parts.reduce((a, x) => a + f(x), 0)
    expect(sum((r) => r.netCents)).toBe(-s.netCents)
    expect(sum((r) => r.taxCents)).toBe(-s.taxCents)
    expect(sum((r) => r.totalCents)).toBe(-s.totalCents)
    expect(sum((r) => r.subtotalCents)).toBe(-s.subtotalCents)
    expect(sum((r) => r.discountCents)).toBe(-s.discountCents)
    for (const tax of s.taxes) expect(sum((r) => r.taxes.find((t) => t.taxId === tax.taxId)!.cents)).toBe(-tax.cents)
    for (const r of parts) expect(r.payments[0].amountCents).toBe(r.totalCents)
    expect(loadSale(ctx, s.id).lines.map((l) => [l.refundedQty, l.refundedNetCents])).toEqual(s.lines.map((l) => [l.qty, l.netCents]))
    expect(() => refund(s, [1])).toThrow(/Only 0/)
    expect(() => refund(parts[0], [1])).toThrow(/cannot be refunded/)
  })
  it('refunds cash to the nickel and reverses tips proportionally', () => {
    const a = addStaff(ctx, 'A', 'staff', 40), b = addStaff(ctx, 'B', 'staff')
    const s = sell([line({ staffId: a.id }), line({ staffId: b.id, unitCents: 1000 })], 1000, 'cash')
    const r1 = refund(s, [1], { tipCents: 333, method: 'cash' })
    const r2 = refund(s, [0, 1], { tipCents: 667, method: 'cash' })
    for (const r of [r1, r2]) {
      const p = r.payments[0]
      expect(Math.abs(p.amountCents + p.tipCents + p.roundingCents) % 5).toBe(0)
      expect(r.roundingCents).toBe(p.roundingCents)
      expect(r.tips.reduce((n, t) => n + t.cents, 0)).toBe(r.tipCents)
    }
    for (const t of s.tips) expect([...r1.tips, ...r2.tips].filter((x) => x.staffId === t.staffId).reduce((n, x) => n + x.cents, 0)).toBe(-t.cents)
    expect(() => refund(s, [], { tipCents: 1 })).toThrow(/Only/)
    expect(() => salesService(ctx)['sales.setTips']({ saleId: s.id, shares: [{ staffId: a.id, cents: 1000 }] })).toThrow(/refunded/)
  })
  it('two of the same service by two people: each keeps their own pay, tip and refund', () => {
    const a = addStaff(ctx, 'A', 'staff', 40), b = addStaff(ctx, 'B', 'staff', 50)
    const s = sell([line({ staffId: a.id, unitCents: 3000 }), line({ staffId: b.id, unitCents: 3000 })], 600)
    const together = sell([line({ qty: 2, staffId: a.id, unitCents: 3000 })])
    expect([s.netCents, s.taxCents, s.totalCents]).toEqual([together.netCents, together.taxCents, together.totalCents])
    expect(s.tips.map((t) => [t.staffName, t.cents])).toEqual([['A', 300], ['B', 300]])
    refund(together, [2])
    const pay = () => reportsService(ctx)['reports.run']({ from: '2000-01-01T00:00:00.000Z', to: '2100-01-01T00:00:00.000Z' }).byStaff.map((p) => [p.name, p.servicesNetCents, p.commissionCents]).sort()
    expect(pay()).toEqual([['A', 3000, 1200], ['B', 3000, 1500]])
    refund(s, [0, 1]) // only the second one
    expect(pay()).toEqual([['A', 3000, 1200], ['B', 0, 0]])
  })
  it('shares one service between two people, and the sale itself does not move', () => {
    const a = addStaff(ctx, 'A', 'staff', 40), b = addStaff(ctx, 'B', 'staff', 50)
    const all = { from: '2000-01-01T00:00:00.000Z', to: '2100-01-01T00:00:00.000Z' }
    const run = () => reportsService(ctx)['reports.run'](all)
    const pay = () => run().byStaff.map((p) => [p.name, p.servicesNetCents, p.commissionCents, p.tipCents]).sort()
    const share = (s: Sale, shares: [string, number][]) => salesService(ctx)['sales.setShares']({ saleId: s.id, lineId: s.lines[0].id, shares: shares.map(([staffId, cents]) => ({ staffId, cents })) }) as Sale
    const s = sell([line({ kind: 'service', staffId: a.id, unitCents: 5000 })], 1000)
    const before = run()
    const after = share(s, [[a.id, 2000], [b.id, 3000]])
    expect({ ...after, tips: [], lines: after.lines.map((l) => ({ ...l, shares: [] })) }).toEqual({ ...s, tips: [] })
    expect({ ...run(), byStaff: [] }).toEqual({ ...before, byStaff: [] })
    expect(pay()).toEqual([['A', 2000, 800, 400], ['B', 3000, 1500, 600]])
    for (const id of [a.id, b.id]) expect(reportsService(ctx)['reports.services']({ ...all, staffId: id })).toMatchObject([{ id: s.lines[0].id, shares: [{ cents: 2000 }, { cents: 3000 }] }])

    // must be exact, each person once, and only on the original sale
    expect(() => share(s, [[a.id, 2000], [b.id, 2999]])).toThrow(/exactly/)
    expect(() => share(s, [[a.id, 2000], [a.id, 3000]])).toThrow(/once/)
    expect(() => share(s, [[a.id, 2000], ['nobody', 3000]])).toThrow(/once/)

    // a rate changed later leaves those already on it alone; a tip shared by hand stays
    ctx.db.prepare('UPDATE staff SET commission_pct = 90').run()
    salesService(ctx)['sales.setTips']({ saleId: s.id, shares: [{ staffId: b.id, cents: 1000 }] })
    share(s, [[a.id, 2500], [b.id, 2500]])
    expect(pay()).toEqual([['A', 2500, 1000, 0], ['B', 2500, 1250, 1000]])

    const back = refund(s, [1])
    expect(() => share(back, [[a.id, 5000]])).toThrow(/original/)
    expect(pay()).toEqual([['A', 0, 0, 0], ['B', 0, 0, 1000]])
    expect(share(s, [[a.id, 5000]]).lines[0].shares).toEqual([])
    expect((ctx.db.prepare("SELECT detail FROM audit WHERE action = 'sale.shares' ORDER BY id").all() as { detail: string }[])[0].detail).toContain('A $50.00 → A $20.00, B $30.00')
  })
  it('restocks only when asked', () => {
    ctx.db.prepare("INSERT INTO items (id,kind,name,price_cents,track_stock,stock_qty) VALUES ('p','product','Oil',500,1,10)").run()
    const s = sell([line({ kind: 'product', itemId: 'p', qty: 4, unitCents: 500 })])
    const stock = (): unknown => ctx.db.prepare("SELECT stock_qty AS n FROM items WHERE id='p'").get()
    refund(s, [1])
    expect(stock()).toEqual({ n: 7 })
    refund(s, [1], { restock: false })
    expect(stock()).toEqual({ n: 7 })
  })
  it('handles gift cards: credit, and only takes back an unused sold card', () => {
    const s = sell([line()])
    const r = refund(s, [1], { method: 'giftcard' })
    expect(giftBalance(ctx, r.payments[0].giftCode!)).toBe(s.totalCents)
    const g = sell([line({ kind: 'giftcard', giftCode: 'SOLD0001', unitCents: 5000, taxIds: [] })])
    expect(() => refund(g, [1], { method: 'giftcard' })).toThrow(/onto a gift card/)
    giftcardsService(ctx)['giftcards.adjust']({ code: 'SOLD0001', deltaCents: -1, note: '' })
    expect(() => refund(g, [1])).toThrow(/already used/)
    giftcardsService(ctx)['giftcards.adjust']({ code: 'SOLD0001', deltaCents: 1, note: '' })
    refund(g, [1])
    expect(giftBalance(ctx, 'SOLD0001')).toBe(0)
  })
  it('needs an open drawer, a reason and something to refund', () => {
    const s = sell([line()])
    expect(() => refund(s, [1], { reason: ' ' })).toThrow(/why/)
    expect(() => refund(s, [])).toThrow(/Choose what/)
    shiftsService(ctx)['shift.close']({ countedCents: 0, note: '' })
    expect(() => refund(s, [1])).toThrow(expect.objectContaining({ code: 'NO_SHIFT' }))
  })
})

describe('search and tips', () => {
  it('finds by number, customer, item and card digits', () => {
    const s = sell([line()])
    ctx.db.prepare("UPDATE payments SET card_last4 = '9911' WHERE sale_id = ?").run(s.id)
    const find = (query: string): number => (salesService(ctx)['sales.search']({ query }) as unknown[]).length
    expect([find(String(s.number)), find(`#${s.number}`), find('mari'), find('pedi'), find('9911'), find('zzz'), find('%')]).toEqual([1, 1, 1, 1, 1, 0, 0])
    expect(salesService(ctx)['sales.search']({})).toHaveLength(1)
    expect(salesService(ctx)['sales.search']({ to: '2000-01-01T00:00:00.000Z' })).toEqual([])
    expect(() => salesService(ctx)['sales.get']({ id: 'no' })).toThrow(/not found/)
  })
  it('replaces tip shares only when they add up', () => {
    const a = addStaff(ctx, 'A', 'staff'), s = sell([line()], 500)
    const set = (shares: { staffId: string; cents: number }[]): Sale => salesService(ctx)['sales.setTips']({ saleId: s.id, shares }) as Sale
    expect(() => set([{ staffId: a.id, cents: 499 }])).toThrow(/add up/)
    expect(() => set([{ staffId: 'ghost', cents: 500 }])).toThrow(/team member/)
    expect(set([{ staffId: a.id, cents: 500 }]).tips).toEqual([{ staffId: a.id, staffName: 'A', cents: 500 }])
  })
})
