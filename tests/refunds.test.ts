import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardRefund, Sale } from '../src/shared/types'
import type { TerminalRefunds } from '../src/main/adapters/types'
import { NotSentError } from '../src/main/adapters/types'
import { addStaff, testCtx } from './helpers'
import type { Ctx } from '../src/main/context'
const { refunds } = vi.hoisted(() => ({ refunds: { plan: vi.fn(), send: vi.fn(), check: vi.fn() } }))
vi.mock('../src/main/adapters/terminals/helcim', () => ({ helcim: { info: { id: 'helcim', name: 'H', fields: [] }, automatic: true, refunds } }))
vi.mock('../src/main/services/printing', () => ({ printReceipt: vi.fn(async () => ({})), kickDrawer: vi.fn(async () => ({})) }))
import { checkoutService } from '../src/main/services/checkout'
import { ticketsService } from '../src/main/services/tickets'
import { shiftsService } from '../src/main/services/shifts'
import { loadSale, salesService } from '../src/main/services/sales'
import { recoverRefunds, refundsService } from '../src/main/services/refunds'
import { authService } from '../src/main/services/auth'
import { createRouter } from '../src/main/router'

let ctx: Ctx
const timing = { intervalMs: 5, timeoutMs: 60, practiceMs: 1 }
const plan = { how: 'refund', transactionId: '900', amountCents: 0, cardLast4: '4242', since: '2026-01-01', before: [] as string[] }
const ok = (id = '901') => ({ status: 'approved' as const, transactionId: id, cardLast4: '4242', cardBrand: 'Visa' })
/** A $20 and a $10 service, $5 tip, paid through the terminal. */
function sell(cash = 0, tip = 500): Sale {
  const line = (name: string, unitCents: number) => ({ id: crypto.randomUUID(), kind: 'custom' as const, itemId: null, name, qty: 1, unitCents, taxIds: [], discount: null, staffId: null, note: '', giftCode: null })
  const t = { id: crypto.randomUUID(), label: '', customerId: null, customerName: null, lines: [line('Gel', 2000), line('Polish', 1000)], discount: null, note: '', appointmentId: null, createdAt: '', updatedAt: '' }
  ticketsService(ctx)['tickets.save'](t)
  const pay = checkoutService(ctx), attempt = ctx.id()
  if (cash) pay['checkout.pay']({ ticketId: t.id, method: 'cash', amountCents: cash, tenderedCents: cash })
  ctx.db.prepare("INSERT INTO terminal_attempts VALUES (?,?,'helcim',?,?,?,'approved','','900','4242','Visa','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')").run(attempt, t.id, attempt, 3000 - cash, tip)
  ctx.db.prepare("INSERT INTO payments (id, ticket_id, method, amount_cents, tip_cents, reference, card_last4, card_brand, attempt_id, created_at) VALUES (?,?,'card',?,?,'900','4242','Visa',?,?)").run(ctx.id(), t.id, 3000 - cash, tip, attempt, ctx.now())
  return (pay['checkout.complete']({ ticketId: t.id }) as { sale: Sale }).sale
}
const ask = (s: Sale, lines = [0, 1], tipCents = 500) => ({ saleId: s.id, lines: lines.map((i) => ({ saleLineId: s.lines[i].id, qty: 1 })), tipCents, reason: 'unhappy', restock: false })
const svc = () => refundsService(ctx, timing)
const start = (s: Sale, lines?: number[], tip?: number): CardRefund => svc()['refund.card'](ask(s, lines, tip)) as CardRefund
const status = (id: string): CardRefund & { transaction_id: string | null } => ctx.db.prepare('SELECT *, refund_sale_id AS refundSaleId FROM card_refunds WHERE id = ?').get(id) as never
const until = (id: string, want: string) => vi.waitFor(() => expect(status(id).status).toBe(want), { timeout: 2000, interval: 2 })
const refundsOf = (s: Sale): number => (ctx.db.prepare('SELECT COUNT(*) AS n FROM sales WHERE refund_of = ?').get(s.id) as { n: number }).n

beforeEach(() => {
  ctx = testCtx(); shiftsService(ctx)['shift.open']({ floatCents: 0 })
  refunds.plan.mockReset().mockImplementation(async (_e: unknown, p: { amountCents: number }) => ({ ...plan, amountCents: p.amountCents }))
  refunds.send.mockReset().mockResolvedValue(ok()); refunds.check.mockReset().mockResolvedValue({ status: 'waiting' })
})

describe('card refunds', () => {
  it('sends the money once, then makes the refund receipt', async () => {
    const s = sell(), r = start(s)
    expect(r).toMatchObject({ status: 'sending', amountCents: 3500 })
    expect(refundsOf(s)).toBe(0)
    await until(r.id, 'approved')
    expect(refunds.plan.mock.calls[0][1]).toEqual({ transactionId: '900', amountCents: 3500 })
    expect(refunds.send).toHaveBeenCalledTimes(1)
    const back = loadSale(ctx, status(r.id).refundSaleId!)
    expect(back).toMatchObject({ totalCents: -3000, tipCents: -500, reason: 'unhappy' })
    expect(back.payments[0]).toMatchObject({ method: 'card', amountCents: -3000, tipCents: -500, reference: '901', cardLast4: '4242' })
    expect(() => start(s)).toThrow(/Only 0/)
  })
  it('never gives back more than the card paid', async () => {
    const s = sell(2000) // $20 cash, $10 + $5 tip on the card
    expect(svc()['refund.state']({ saleId: s.id })).toMatchObject({ cards: [{ last4: '4242', leftCents: 1500 }], pending: null })
    expect(() => start(s, [0], 0)).toThrow(/cannot be sent/)
    const r = start(s, [1], 0)
    await until(r.id, 'approved')
    expect(svc()['refund.state']({ saleId: s.id })).toMatchObject({ cards: [{ leftCents: 500 }] })
    // one recorded by hand counts too
    const t = sell()
    salesService(ctx)['sales.refund']({ ...ask(t, [0], 0), method: 'card' })
    expect(svc()['refund.state']({ saleId: t.id })).toMatchObject({ cards: [{ leftCents: 1500 }] })
  })
  it('a payment typed on the terminal by hand cannot be sent from here', () => {
    const s = sell()
    ctx.db.prepare('UPDATE terminal_attempts SET transaction_id = NULL').run()
    expect(svc()['refund.state']({ saleId: s.id })).toEqual({ cards: [], pending: null })
    expect(() => start(s)).toThrow(/cannot be sent/)
    expect(refunds.plan).not.toHaveBeenCalled()
  })
  it('one at a time: no second refund, by card or by hand, and the day stays open', async () => {
    refunds.send.mockResolvedValue({ status: 'waiting' })
    const s = sell(), r = start(s, [0], 0)
    await until(r.id, 'waiting')
    expect(() => start(s, [1], 0)).toThrow(/not finished/)
    expect(() => salesService(ctx)['sales.refund']({ ...ask(s, [1], 0), method: 'cash' })).toThrow(/not finished/)
    expect(() => shiftsService(ctx)['shift.close']({ countedCents: 0, note: '' })).toThrow(/receipt #1/)
    refunds.check.mockResolvedValue(ok())
    await until(r.id, 'approved')
    expect(refundsOf(s)).toBe(1)
  })
  it.each([[new NotSentError('no key'), 'failed'], [null, 'declined']])('nothing is recorded when it did not happen (%#)', async (error, want) => {
    if (error) refunds.send.mockRejectedValue(error); else refunds.send.mockResolvedValue({ status: 'declined', message: 'no' })
    const s = sell(), r = start(s)
    await until(r.id, want)
    expect(refundsOf(s)).toBe(0)
    salesService(ctx)['sales.refund']({ ...ask(s), method: 'card' })
  })
  it('a problem before sending means nothing was sent', async () => {
    refunds.plan.mockRejectedValue(new Error('boom'))
    const r = start(sell())
    await until(r.id, 'failed')
    expect(refunds.send).not.toHaveBeenCalled()
  })
  it('a lost answer is looked for, never sent again', async () => {
    refunds.send.mockRejectedValue(new Error('timeout'))
    const s = sell(), r = start(s)
    await until(r.id, 'unknown')
    refunds.check.mockResolvedValue(ok())
    await until(r.id, 'approved')
    expect(refunds.send).toHaveBeenCalledTimes(1)
    expect(refundsOf(s)).toBe(1)
  })
  it('finds an earlier refund that a person had called not refunded, and sends nothing new', async () => {
    refunds.send.mockRejectedValue(new Error('timeout'))
    const s = sell(), r = start(s)
    await until(r.id, 'unknown')
    await svc()['refund.resolve']({ id: r.id, outcome: 'declined' })
    await new Promise((x) => setTimeout(x, 90)) // stopped looking
    refunds.check.mockResolvedValue(ok())
    const again = start(s)
    await until(again.id, 'failed')
    expect(status(again.id).message).toMatch(/earlier refund .* did go through/)
    expect(status(r.id).status).toBe('approved')
    expect(refunds.send).toHaveBeenCalledTimes(1)
    expect(refundsOf(s)).toBe(1)
  })
  it('does not send when the earlier one cannot be looked up', async () => {
    refunds.send.mockRejectedValue(new Error('timeout'))
    const s = sell(), r = start(s)
    await until(r.id, 'unknown')
    await svc()['refund.resolve']({ id: r.id, outcome: 'declined' })
    refunds.check.mockRejectedValue(new Error('offline'))
    const again = start(s)
    await until(again.id, 'failed')
    expect(refunds.send).toHaveBeenCalledTimes(1)
  })
  it('a person can confirm it, once', async () => {
    refunds.send.mockRejectedValue(new Error('timeout'))
    const s = sell(), r = start(s)
    await until(r.id, 'unknown')
    await Promise.all([1, 2].map(() => svc()['refund.resolve']({ id: r.id, outcome: 'approved' })))
    expect(refundsOf(s)).toBe(1)
    await expect(svc()['refund.resolve']({ id: r.id, outcome: 'declined' })).rejects.toThrow(/already settled/)
  })
  it('looks once more before believing "not refunded"', async () => {
    refunds.send.mockRejectedValue(new Error('timeout'))
    const s = sell(), r = start(s)
    await until(r.id, 'unknown')
    refunds.check.mockResolvedValue(ok())
    expect(await svc()['refund.resolve']({ id: r.id, outcome: 'declined' })).toMatchObject({ status: 'approved' })
    expect(refundsOf(s)).toBe(1)
  })
  it('after a crash: looks for a sent refund, and drops one that never left', async () => {
    const s = sell(), t = sell()
    refunds.send.mockReturnValue(new Promise(() => {}))
    const r = start(s)
    await vi.waitFor(() => expect(refunds.send).toHaveBeenCalled())
    refunds.plan.mockReturnValue(new Promise(() => {}))
    const never = start(t)
    refunds.check.mockResolvedValue(ok('977'))
    await recoverRefunds(ctx)
    expect(status(r.id)).toMatchObject({ status: 'approved', transaction_id: '977' })
    expect(status(never.id).status).toBe('failed')
    expect(refunds.send).toHaveBeenCalledTimes(1)
  })
  it('practice mode never reaches the card company', async () => {
    const s = sell()
    ctx.practice = true
    const r = start(s)
    await until(r.id, 'approved')
    for (const f of Object.values(refunds)) expect(f).not.toHaveBeenCalled()
  })
  it('needs a manager, and the log says who approved, even after signing out', async () => {
    const s = sell(), boss = ctx.session!, mai = addStaff(ctx, 'Mai', 'staff')
    const handlers = { ...authService(ctx), ...svc() } as never as Parameters<typeof createRouter>[1] & object
    await (handlers as ReturnType<typeof authService>)['staff.save']({ ...boss, pin: '5555' } as never)
    ctx.session = mai
    const call = createRouter(ctx, handlers)
    expect(await call('refund.card', ask(s))).toMatchObject({ ok: false, error: { permission: 'refund' } })
    let answer!: (r: Awaited<ReturnType<TerminalRefunds['send']>>) => void
    refunds.send.mockReturnValue(new Promise((r) => { answer = r }))
    const r = (await call('refund.card', ask(s), '5555')) as { ok: true; data: CardRefund }
    expect(r.ok).toBe(true)
    await vi.waitFor(() => expect(refunds.send).toHaveBeenCalled())
    ctx.session = null; answer(ok())
    await until(r.data.id, 'approved')
    expect(ctx.db.prepare("SELECT staff_name AS n FROM audit WHERE action = 'sale.refund'").get()).toEqual({ n: `Mai (OK: ${boss.name})` })
    expect(loadSale(ctx, status(r.data.id).refundSaleId!).cashierName).toBe('Mai')
  })
})
