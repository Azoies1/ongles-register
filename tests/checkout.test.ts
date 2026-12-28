import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sale, Ticket, TicketLine } from '../src/shared/types'
import { NotSentError, type TerminalOutcome } from '../src/main/adapters/types'
import { addStaff, testCtx, testPlatform } from './helpers'
import { createContext, type Ctx } from '../src/main/context'
import { openDb } from '../src/main/db'

const term = vi.hoisted(() => ({ start: vi.fn(), check: vi.fn(), test: vi.fn() }))
vi.mock('../src/main/adapters/terminals/helcim', () => ({ helcim: { info: { id: 'helcim', name: 'Helcim', fields: [] }, automatic: true, ...term } }))
const printer = vi.hoisted(() => ({ printReceipt: vi.fn(async () => ({ ok: true, message: '' })), kickDrawer: vi.fn(async () => ({ ok: true, message: '' })) }))
vi.mock('../src/main/services/printing', () => printer)

import { NeedsPersonError } from '../src/main/adapters/terminals'
import { checkoutService, recoverAttempts, watchAttempt } from '../src/main/services/checkout'
import { ticketsService } from '../src/main/services/tickets'
import { salesService } from '../src/main/services/sales'
import { shiftsService } from '../src/main/services/shifts'
import { giftBalance, giftcardsService } from '../src/main/services/giftcards'

const timing = { intervalMs: 5, timeoutMs: 150, practiceMs: 5, lingerMs: 60, recheckMs: 50, lostMs: 15 }
const approved = (tipCents: number | null = null): TerminalOutcome => ({ status: 'approved', transactionId: 'T1', tipCents, cardLast4: '4242', cardBrand: 'Visa' })
const line = (over: Partial<TicketLine> = {}): TicketLine => ({ id: crypto.randomUUID(), kind: 'custom', itemId: null, name: 'Manicure', qty: 1, unitCents: 4000, taxIds: ['gst', 'qst'], discount: null, staffId: null, note: '', giftCode: null, ...over })
const ticket = (lines: TicketLine[], over: Partial<Ticket> = {}): Ticket => ({ id: crypto.randomUUID(), label: 'T', customerId: null, customerName: null, lines, discount: null, note: '', appointmentId: null, createdAt: '', updatedAt: '', ...over })

let ctx: Ctx, pay: ReturnType<typeof checkoutService>, tickets: ReturnType<typeof ticketsService>
function setup(c: Ctx = testCtx()): void {
  ctx = c
  pay = checkoutService(ctx, timing)
  tickets = ticketsService(ctx)
}
const open = (lines: TicketLine[] = [line()], over: Partial<Ticket> = {}): Ticket => tickets['tickets.save'](ticket(lines, over)) as Ticket
const bill = (cents: number): Ticket => open([line({ unitCents: cents, taxIds: [] })])
const attempts = (): { status: string; message: string; reference: string; id: string }[] => ctx.db.prepare('SELECT * FROM terminal_attempts ORDER BY rowid').all() as never
const payments = (): { amount_cents: number; tip_cents: number }[] => ctx.db.prepare('SELECT * FROM payments').all() as never
const until = (f: () => boolean): Promise<unknown> => vi.waitFor(() => { if (!f()) throw new Error('not yet') }, { timeout: 2000, interval: 5 })
const wait = (ms: number): Promise<unknown> => new Promise((r) => setTimeout(r, ms))
const get = (t: Ticket): { dueCents: number; payments: { id: string }[] } => pay['checkout.get']({ ticketId: t.id }) as never

beforeEach(() => {
  term.start.mockReset().mockResolvedValue(undefined)
  term.check.mockReset().mockResolvedValue({ status: 'waiting' })
  printer.printReceipt.mockClear(); printer.kickDrawer.mockClear()
  setup()
  shiftsService(ctx)['shift.open']({ floatCents: 10_000 })
})
afterEach(() => { ctx.db.close() })

describe('cash', () => {
  it('needs an open drawer', () => {
    ctx.db.close()
    setup()
    expect(() => pay['checkout.pay']({ ticketId: open().id, method: 'cash' })).toThrow(expect.objectContaining({ code: 'NO_SHIFT' }))
  })
  it('keeps tendered - change = amount + tip + rounding for many amounts', () => {
    for (let due = 1001; due <= 1010; due++) {
      for (const tip of [0, 1, 3]) {
        for (const extra of [-3, -1, 0, 1, 2, 500]) {
          const R = Math.round((due + tip) / 5) * 5
          const c = pay['checkout.pay']({ ticketId: bill(due).id, method: 'cash', tipCents: tip, tenderedCents: R + extra }) as { payments: { amountCents: number; tipCents: number; roundingCents: number; changeCents: number; tenderedCents: number }[]; dueCents: number }
          const p = c.payments[0]
          expect(p.tenderedCents - p.changeCents).toBe(p.amountCents + p.tipCents + p.roundingCents)
          expect(c.dueCents).toBeGreaterThanOrEqual(0)
          if (extra >= 0) expect(c.dueCents).toBe(0)
        }
      }
    }
  })
  it('handles bills of a few cents', () => {
    const c = pay['checkout.pay']({ ticketId: bill(2).id, method: 'cash' }) as { dueCents: number; payments: { roundingCents: number }[] }
    expect([c.dueCents, c.payments[0].roundingCents]).toEqual([0, -2])
  })
  it('takes a partial amount without rounding, then settles with rounding', () => {
    const t = bill(1002)
    let c = pay['checkout.pay']({ ticketId: t.id, method: 'cash', amountCents: 501, tenderedCents: 1000 }) as never as { dueCents: number; payments: { changeCents: number; roundingCents: number }[] }
    expect(c.payments[0]).toMatchObject({ changeCents: 499, roundingCents: 0 })
    expect(c.dueCents).toBe(501)
    c = pay['checkout.pay']({ ticketId: t.id, method: 'cash', tenderedCents: 500 }) as never
    expect(c.payments[1]).toMatchObject({ changeCents: 0, roundingCents: -1 })
    expect(c.dueCents).toBe(0)
  })
  it('refuses overpaying, zero, negatives, and a tip with no cash for the bill', () => {
    const t = bill(1000)
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'card', amountCents: 1001 })).toThrow(/more than/)
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'card', amountCents: 0 })).toThrow(/larger than zero/)
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'cash', tipCents: 500, tenderedCents: 400 })).toThrow(/tip/)
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'card', amountCents: -5 })).toThrow()
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'other' })).toThrow(/turned off/)
    expect(payments()).toHaveLength(0)
  })
})

it('keeps both catalog names with the sale and its refund, even after a rename', () => {
  ctx.db.prepare("INSERT INTO items (id, kind, name, name_fr, price_cents) VALUES ('i', 'service', 'Manicure', 'Manucure', 4000)").run()
  const t = open([line({ kind: 'service', itemId: 'i' })])
  pay['checkout.pay']({ ticketId: t.id, method: 'card' })
  const { sale } = pay['checkout.complete']({ ticketId: t.id }) as { sale: Sale }
  ctx.db.prepare("UPDATE items SET name = 'New', name_fr = 'Nouveau'").run()
  const back = salesService(ctx)['sales.refund']({ saleId: sale.id, lines: [{ saleLineId: sale.lines[0].id, qty: 1 }], tipCents: 0, method: 'card', reason: 'Test', restock: false }) as Sale
  for (const s of [sale, back]) expect(s.lines[0]).toMatchObject({ nameEn: 'Manicure', nameFr: 'Manucure' })
})

describe('gift cards', () => {
  it('redeems, restores on unpay, and refuses short balance or buying a card', () => {
    giftcardsService(ctx)['giftcards.adjust']({ code: 'abcd-1234', deltaCents: 3000, note: 'x' })
    const t = bill(4000)
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'giftcard', giftCode: 'ABCD1234' })).toThrow(/only has/)
    const c = pay['checkout.pay']({ ticketId: t.id, method: 'giftcard', giftCode: ' abcd 1234', amountCents: 2500, tipCents: 500 }) as never as { payments: { id: string }[] }
    expect(giftBalance(ctx, 'ABCD1234')).toBe(0)
    pay['checkout.unpay']({ ticketId: t.id, paymentId: c.payments[0].id, reason: '' })
    expect(giftBalance(ctx, 'ABCD1234')).toBe(3000)
    expect(() => pay['checkout.unpay']({ ticketId: t.id, paymentId: c.payments[0].id, reason: '' })).toThrow(/already removed/)
    const g = open([line({ kind: 'giftcard', giftCode: 'NEW12345', unitCents: 1000, taxIds: [] })])
    expect(() => pay['checkout.pay']({ ticketId: g.id, method: 'giftcard', giftCode: 'ABCD1234' })).toThrow(/cannot be used to buy/)
  })
  it('refuses to take money on a gift card line without a code', () => {
    const g = open([line({ kind: 'giftcard', unitCents: 1000, taxIds: [] })])
    expect(() => pay['checkout.pay']({ ticketId: g.id, method: 'card' })).toThrow(/gift card code/)
  })
})

describe('complete', () => {
  it('saves one sale however many times it is asked', async () => {
    const tess = addStaff(ctx, 'Tess', 'staff', 40)
    ctx.db.prepare("INSERT INTO categories (id,name,color) VALUES ('c','Nails','#000')").run()
    ctx.db.prepare("INSERT INTO items (id,category_id,kind,name,price_cents,track_stock,stock_qty) VALUES ('p','c','product','Oil',1200,1,5)").run()
    const t = open([line({ staffId: tess.id }), line({ kind: 'product', itemId: 'p', unitCents: 1200, qty: 2 }), line({ kind: 'giftcard', giftCode: 'gift-0001', unitCents: 2500, taxIds: [], staffId: tess.id })])
    ctx.updateSettings({ receipt: { autoPrint: 'always' } })
    const due = get(t).dueCents
    expect(() => pay['checkout.complete']({ ticketId: t.id })).toThrow(/still/)
    pay['checkout.pay']({ ticketId: t.id, method: 'cash', tipCents: 700, tenderedCents: 100_000 })
    const a = pay['checkout.complete']({ ticketId: t.id }) as never as { sale: Sale; changeCents: number }
    const b = pay['checkout.complete']({ ticketId: t.id }) as never as typeof a
    expect(b.sale.id).toBe(a.sale.id)
    expect(b.changeCents).toBe(a.changeCents)
    expect(a.sale.totalCents).toBe(due)
    expect(a.sale.tips).toEqual([{ staffId: tess.id, staffName: 'Tess', cents: 700 }])
    expect(a.sale.lines[1]).toMatchObject({ categoryName: 'Nails' })
    expect(giftBalance(ctx, 'GIFT0001')).toBe(2500)
    expect(ctx.db.prepare("SELECT stock_qty AS n FROM items WHERE id='p'").get()).toEqual({ n: 3 })
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM sales').get()).toEqual({ n: 1 })
    expect(() => tickets['tickets.save'](t)).toThrow(/already paid/)
    expect(() => tickets['tickets.remove']({ id: t.id })).toThrow(/already paid/)
    await wait(10)
    expect(printer.kickDrawer).toHaveBeenCalledTimes(1)
    expect(printer.printReceipt).toHaveBeenCalledTimes(1)
  })
  it('never fails the sale when the drawer does', async () => {
    printer.kickDrawer.mockRejectedValueOnce(new Error('jam'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = bill(500)
    pay['checkout.pay']({ ticketId: t.id, method: 'cash' })
    expect(() => pay['checkout.complete']({ ticketId: t.id })).not.toThrow()
    await wait(10)
    spy.mockRestore()
  })
  it('completes a free bill with no payment and rolls back everything on failure', () => {
    const t = bill(0)
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'cash' })).toThrow(/nothing left/)
    ctx.db.exec("CREATE TRIGGER boom BEFORE INSERT ON sale_lines BEGIN SELECT RAISE(ABORT,'boom'); END")
    expect(() => pay['checkout.complete']({ ticketId: t.id })).toThrow(/boom/)
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM sales').get()).toEqual({ n: 0 })
    ctx.db.exec('DROP TRIGGER boom')
    expect((pay['checkout.complete']({ ticketId: t.id }) as { sale: { number: number } }).sale.number).toBe(1)
  })
})

describe('terminal', () => {
  const start = (t: Ticket, amount = 1000, tip = 0): unknown => pay['checkout.terminalStart']({ ticketId: t.id, amountCents: amount, tipCents: tip })
  const resolve = async (outcome: 'approved' | 'declined' | 'cancelled', tipCents?: number): Promise<unknown> => pay['checkout.terminalResolve']({ attemptId: attempts()[0].id, outcome, tipCents })
  beforeEach(() => { ctx.updateSettings({ terminal: { provider: 'helcim' } }) })

  it('saves the attempt before talking to the terminal, then adds one payment', async () => {
    let seen = ''
    term.start.mockImplementation(async () => { seen = attempts()[0].status })
    term.check.mockResolvedValueOnce({ status: 'waiting' }).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(approved(150))
    start(bill(1000), 1000, 100)
    expect(attempts()[0].status).toBe('sending')
    await until(() => attempts()[0].status === 'approved')
    expect(seen).toBe('sending')
    expect(attempts()[0].reference).toMatch(/^[A-Z0-9]{1,20}$/)
    expect(payments()).toEqual([expect.objectContaining({ amount_cents: 1000, tip_cents: 150 })])
    await watchAttempt(ctx, attempts()[0].id, timing)
    await pay['checkout.terminalCheck']({ attemptId: attempts()[0].id })
    expect(payments()).toHaveLength(1)
  })
  it('allows one live attempt and locks the bill', () => {
    const a = bill(1000), b = bill(1000)
    start(a)
    expect(() => start(a)).toThrow(/still in progress/)
    expect(() => start(b)).toThrow(/still in progress/)
    expect(() => pay['checkout.pay']({ ticketId: a.id, method: 'cash' })).toThrow(/still in progress/)
    expect(() => tickets['tickets.save'](a)).toThrow(/still in progress/)
    expect(() => tickets['tickets.remove']({ id: a.id })).toThrow(/still in progress/)
    expect(() => shiftsService(ctx)['shift.close']({ countedCents: 0, note: '' })).toThrow(/still in progress/)
    expect(() => pay['checkout.pay']({ ticketId: b.id, method: 'cash' })).not.toThrow()
  })
  it('marks a request that never left as failed, so it can be retried', async () => {
    term.start.mockRejectedValue(new NotSentError('no internet'))
    const t = bill(1000)
    start(t)
    await until(() => attempts()[0].status === 'failed')
    expect(term.check).not.toHaveBeenCalled()
    await start(t)
    expect(attempts()).toHaveLength(2)
  })
  it('stays unknown after an uncertain send, and a person decides', async () => {
    term.start.mockRejectedValue(new Error('timeout'))
    const t = bill(1000)
    start(t)
    await until(() => attempts()[0].status === 'unknown')
    await resolve('approved', 50)
    await resolve('approved')
    expect(payments()).toEqual([expect.objectContaining({ amount_cents: 1000, tip_cents: 50 })])
    await expect(resolve('declined')).rejects.toThrow(/already settled/)
  })
  it('times out to unknown', async () => {
    start(bill(1000))
    await until(() => attempts()[0].status === 'unknown')
    expect(payments()).toHaveLength(0)
  })
  it('records a decline', async () => {
    term.check.mockResolvedValue({ status: 'declined', message: 'No funds' })
    start(bill(1000))
    await until(() => attempts()[0].status === 'declined')
    expect(attempts()[0].message).toBe('No funds')
  })
  it('cancels by hand, and only then lets the bill be paid another way', async () => {
    const t = bill(1000)
    start(t)
    await expect(resolve('cancelled')).rejects.toThrow(/still in progress/) // not on the terminal yet
    await until(() => attempts()[0].status === 'waiting')
    await resolve('cancelled')
    expect(attempts()[0].status).toBe('cancelled')
    expect(() => pay['checkout.pay']({ ticketId: t.id, method: 'cash' })).not.toThrow()
  })
  it('records a card approved just before the cancel', async () => {
    let answer: TerminalOutcome = { status: 'waiting' }
    term.check.mockImplementation(async () => answer)
    const t = bill(1000)
    start(t)
    await until(() => attempts()[0].status === 'waiting')
    answer = approved(200)
    await resolve('cancelled')
    expect(attempts()[0].status).toBe('approved')
    await wait(30)
    expect(payments()).toEqual([expect.objectContaining({ amount_cents: 1000, tip_cents: 200 })])
    expect(get(t).dueCents).toBe(0)
  })
  it('records an approval that arrives just after the cancel, once', async () => {
    let answer: TerminalOutcome = { status: 'waiting' }
    term.check.mockImplementation(async () => answer)
    const t = bill(1000)
    start(t)
    await until(() => attempts()[0].status === 'waiting')
    await resolve('cancelled')
    answer = approved()
    await until(() => attempts()[0].status === 'approved')
    expect(() => start(t)).toThrow(/more than what is left/)
    expect(term.start).toHaveBeenCalledTimes(1)
    expect(payments()).toHaveLength(1)
  })
  it('lets a person decide with no contact, or once they have read a warning', async () => {
    start(bill(1000))
    await until(() => attempts()[0].status === 'waiting')
    term.check.mockRejectedValue(new NeedsPersonError('no access'))
    await resolve('cancelled')
    expect(attempts()[0]).toMatchObject({ status: 'unknown', message: 'no access' })
    await resolve('cancelled')
    expect(attempts()[0].status).toBe('cancelled')
    term.check.mockReset().mockResolvedValue({ status: 'waiting' })
    start(bill(1000))
    await until(() => attempts()[1].status === 'waiting')
    term.check.mockReturnValue(new Promise(() => {})) // never answers
    await pay['checkout.terminalResolve']({ attemptId: attempts()[1].id, outcome: 'cancelled' })
    expect(attempts()[1].status).toBe('cancelled')
  })
  it('asks a person only when contact is really lost, and goes back to waiting when it returns', async () => {
    const seen: string[] = []
    ctx.emit = ((name: string, a: { status: string }) => { if (name === 'attempt') seen.push(a.status) }) as never
    let down = false, n = 0
    term.check.mockImplementation(async () => { if (++n > 3 && n < 12) down = true; else down = false; if (down) throw new Error('offline'); return { status: 'waiting' } })
    start(bill(1000))
    await until(() => seen.lastIndexOf('waiting') > seen.indexOf('unknown') && seen.includes('unknown'))
    expect(seen.slice(0, 4)).toEqual(['sending', 'waiting', 'unknown', 'waiting'])
    expect(ctx.db.prepare("SELECT detail FROM audit WHERE action='terminal.attention'").all()).toHaveLength(1)
  })
  it('warns out loud when a cancelled card was charged after the bill was paid another way', async () => {
    let answer: TerminalOutcome = { status: 'waiting' }
    term.check.mockImplementation(async () => answer)
    const warned: string[] = []
    const t = bill(1000)
    start(t)
    await until(() => attempts()[0].status === 'waiting')
    ctx.emit = ((name: string, text: string) => { if (name === 'terminalWarning') warned.push(text) }) as never
    await resolve('cancelled')
    pay['checkout.pay']({ ticketId: t.id, method: 'cash' })
    answer = approved()
    await until(() => warned.length > 0)
    await pay['checkout.terminalCheck']({ attemptId: attempts()[0].id })
    expect(warned).toEqual([expect.stringMatching(/^WARNING.*CHARGED/)])
    expect(attempts()[0].status).toBe('cancelled')
    expect(payments()).toHaveLength(1)
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='terminal.conflict'").get()).toEqual({ n: 1 })
  })
  it('turns a failed manual check into friendly advice', async () => {
    term.start.mockRejectedValue(new Error('timeout'))
    start(bill(1000))
    await until(() => attempts()[0].status === 'unknown')
    term.check.mockRejectedValue(new Error('offline'))
    await expect(pay['checkout.terminalCheck']({ attemptId: attempts()[0].id })).rejects.toThrow(/Could not reach/)
  })
  it('gets a person at once when the provider answer looks wrong', async () => {
    term.check.mockRejectedValue(new NeedsPersonError('approved twice'))
    start(bill(1000))
    await until(() => attempts()[0].status === 'unknown')
    await wait(30)
    expect(attempts()[0].message).toBe('approved twice')
    expect(term.check).toHaveBeenCalledTimes(1)
    await pay['checkout.terminalCheck']({ attemptId: attempts()[0].id })
    expect(payments()).toHaveLength(0)
  })
  it('records an approval that follows a decline while the bill is untouched', async () => {
    term.check.mockResolvedValueOnce({ status: 'declined', message: 'no' }).mockResolvedValue(approved())
    start(bill(1000))
    await until(() => attempts()[0].status === 'approved')
    expect(payments()).toEqual([expect.objectContaining({ amount_cents: 1000 })])
  })
  it('only warns about a late approval if the bill moved on', async () => {
    let answer: TerminalOutcome = { status: 'declined', message: 'no' }
    term.check.mockImplementation(async () => answer)
    const t = bill(1000)
    start(t)
    await until(() => attempts()[0].status === 'declined')
    pay['checkout.pay']({ ticketId: t.id, method: 'cash' })
    answer = approved()
    await until(() => attempts()[0].message.startsWith('WARNING'))
    expect(payments()).toHaveLength(1)
  })

  /** A declined try whose quiet follow-up polling is over. */
  const declinedBill = async (): Promise<Ticket> => {
    term.check.mockResolvedValue({ status: 'declined', message: 'no' })
    const t = bill(1000)
    start(t)
    await until(() => attempts()[0].status === 'declined')
    await wait(100)
    return t
  }
  it('does not charge again when the earlier try turns out approved', async () => {
    const t = await declinedBill()
    term.check.mockResolvedValue(approved())
    const c = await (start(t) as Promise<{ dueCents: number }>)
    expect(c.dueCents).toBe(0)
    expect(attempts()).toHaveLength(1)
    expect(term.start).toHaveBeenCalledTimes(1)
    expect(payments()).toHaveLength(1)
  })
  it('charges again after a definite decline even if the re-check fails, but never over an unknown one', async () => {
    const t = await declinedBill()
    term.check.mockRejectedValue(new Error('offline'))
    await start(t)
    expect(attempts()).toHaveLength(2)
    await until(() => attempts()[1].status === 'unknown')
    await expect(start(t) as Promise<unknown>).rejects.toThrow(/still in progress/)
    expect(term.start).toHaveBeenCalledTimes(2)
  })
  it('stops if a person is needed, and does not wait forever on a slow re-check', async () => {
    const t = await declinedBill()
    term.check.mockRejectedValue(new NeedsPersonError('reversed'))
    await expect(start(t) as Promise<unknown>).rejects.toThrow('reversed')
    expect(attempts()).toHaveLength(1)
    term.check.mockReturnValue(new Promise(() => {}))
    await start(t)
    expect(attempts()).toHaveLength(2)
  })
  it('gives the adapter the register language', async () => {
    ctx.updateSettings({ language: 'fr' })
    start(bill(1000))
    await until(() => term.start.mock.calls.length === 1)
    expect(term.start.mock.calls[0][0].config.lang).toBe('fr')
  })
  it('needs a connected terminal', () => {
    ctx.updateSettings({ terminal: { provider: 'manual' } })
    expect(() => start(bill(1000))).toThrow(/No connected terminal/)
  })
  it('requires a reason to remove a terminal payment', async () => {
    term.check.mockResolvedValue(approved())
    const t = bill(1000)
    start(t)
    await until(() => payments().length === 1)
    const id = get(t).payments[0].id
    expect(() => pay['checkout.unpay']({ ticketId: t.id, paymentId: id, reason: ' ' })).toThrow(/why/)
    pay['checkout.unpay']({ ticketId: t.id, paymentId: id, reason: 'reversed' })
    expect(get(t).dueCents).toBe(1000)
  })
})

describe('recovery and practice', () => {
  it('after a crash, in-flight attempts become unknown and are checked', async () => {
    const t = bill(1000)
    ctx.db.prepare("INSERT INTO terminal_attempts (id,ticket_id,provider,reference,amount_cents,tip_cents,status,created_at,updated_at) VALUES ('x',?,'helcim','R1',1000,0,'sending',?,?)").run(t.id, ctx.now(), ctx.now())
    term.check.mockRejectedValueOnce(new Error('offline'))
    await recoverAttempts(ctx)
    expect(attempts()[0].status).toBe('unknown')
    term.check.mockResolvedValue(approved())
    await recoverAttempts(ctx)
    await recoverAttempts(ctx)
    expect(attempts()[0].status).toBe('approved')
    expect(payments()).toHaveLength(1)
    expect(term.start).not.toHaveBeenCalled()
  })
  it('never contacts a terminal in practice mode', async () => {
    ctx.db.close()
    const c = createContext(openDb(':memory:'), testPlatform(), { practice: true })
    c.session = addStaff(c, 'P', 'owner')
    setup(c)
    ctx.updateSettings({ terminal: { provider: 'helcim' } })
    shiftsService(ctx)['shift.open']({ floatCents: 0 })
    pay['checkout.terminalStart']({ ticketId: bill(1000).id, amountCents: 1000, tipCents: 0 })
    await until(() => payments().length === 1)
    await recoverAttempts(ctx)
    expect(term.start).not.toHaveBeenCalled()
    expect(term.check).not.toHaveBeenCalled()
  })
  it('stops polling quietly when the database is closed', async () => {
    ctx.updateSettings({ terminal: { provider: 'helcim' } })
    pay['checkout.terminalStart']({ ticketId: bill(1000).id, amountCents: 1000, tipCents: 0 })
    const id = attempts()[0].id
    ctx.db.close()
    await expect(watchAttempt(ctx, id, timing)).resolves.toBeUndefined()
    setup()
  })
})
