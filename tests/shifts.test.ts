import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sale, ShiftReport, TicketLine } from '../src/shared/types'
import { testCtx } from './helpers'
import type { Ctx } from '../src/main/context'
vi.mock('../src/main/adapters/terminals/helcim', () => ({ helcim: {} }))
vi.mock('../src/main/services/printing', () => ({ printReceipt: vi.fn(async () => ({})), kickDrawer: vi.fn(async () => ({})) }))
import { checkoutService } from '../src/main/services/checkout'
import { ticketsService } from '../src/main/services/tickets'
import { shiftsService, shiftReport } from '../src/main/services/shifts'
import { salesService } from '../src/main/services/sales'

let ctx: Ctx, shifts: ReturnType<typeof shiftsService>
beforeEach(() => { ctx = testCtx(); shifts = shiftsService(ctx) })

function bill(unitCents: number): string {
  const l: TicketLine = { id: crypto.randomUUID(), kind: 'custom', itemId: null, name: 'x', qty: 1, unitCents, taxIds: [], discount: null, staffId: null, note: '', giftCode: null }
  const id = crypto.randomUUID()
  ticketsService(ctx)['tickets.save']({ id, label: '', customerId: null, customerName: null, lines: [l], discount: null, note: '', appointmentId: null, createdAt: '', updatedAt: '' })
  return id
}
const complete = (ticketId: string): Sale => (checkoutService(ctx)['checkout.complete']({ ticketId }) as { sale: Sale }).sale
const close = (counted: number): ShiftReport => shifts['shift.close']({ countedCents: counted, note: '' }) as ShiftReport

describe('shifts', () => {
  it('opens once and needs a shift', () => {
    expect(shifts['shift.current']()).toBeNull()
    expect(() => shifts['shift.report']({})).toThrow(expect.objectContaining({ code: 'NO_SHIFT' }))
    expect(() => shifts['shift.move']({ type: 'in', amountCents: 1, reason: 'x' })).toThrow(expect.objectContaining({ code: 'NO_SHIFT' }))
    shifts['shift.open']({ floatCents: 100 })
    expect(() => shifts['shift.open']({ floatCents: 100 })).toThrow(/already open/)
  })
  it('counts the drawer: float + cash sales + tips - refunds + in - out', () => {
    shifts['shift.open']({ floatCents: 10_000 })
    const pay = checkoutService(ctx)
    const a = bill(1003)
    pay['checkout.pay']({ ticketId: a, method: 'cash', tipCents: 200, tenderedCents: 2000 }) // keeps 1205
    const sale = complete(a)
    const b = bill(5000)
    pay['checkout.pay']({ ticketId: b, method: 'card' })
    complete(b)
    salesService(ctx)['sales.refund']({ saleId: sale.id, lines: [{ saleLineId: sale.lines[0].id, qty: 1 }], tipCents: 0, method: 'cash', reason: 'r', restock: false }) // gives 1005
    shifts['shift.move']({ type: 'in', amountCents: 500, reason: 'change' })
    shifts['shift.move']({ type: 'out', amountCents: 2000, reason: 'bank' })
    const expected = 10_000 + 1205 - 1005 + 500 - 2000
    const r = shifts['shift.report']({}) as ShiftReport
    expect(r).toMatchObject({ cashSalesCents: 1005, cashTipsCents: 200, cashRefundsCents: 1005, cashInCents: 500, cashOutCents: 2000, expectedCents: expected, differenceCents: null })
    expect(() => shifts['shift.move']({ type: 'out', amountCents: expected + 1, reason: 'x' })).toThrow(/only be/)
    const closed = close(expected - 25)
    expect(closed.differenceCents).toBe(-25)
    expect(closed.shift).toMatchObject({ expectedCents: expected, countedCents: expected - 25, closedBy: 'Olive Owner' })
    expect(shiftReport(ctx, closed.shift.id).expectedCents).toBe(expected)
    expect(shifts['shift.current']()).toBeNull()
    expect(shifts['shift.list']({})).toHaveLength(1)
  })
  it('will not close with a partly paid bill; removing the payment frees it', () => {
    shifts['shift.open']({ floatCents: 0 })
    const t = bill(1000)
    const c = checkoutService(ctx)['checkout.pay']({ ticketId: t, method: 'cash', amountCents: 500 }) as { payments: { id: string }[] }
    expect(() => close(0)).toThrow(/partly paid/)
    checkoutService(ctx)['checkout.unpay']({ ticketId: t, paymentId: c.payments[0].id, reason: '' })
    expect(close(0).expectedCents).toBe(0)
  })
})
