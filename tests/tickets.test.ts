import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ticket, TicketLine } from '../src/shared/types'
import { addStaff, testCtx } from './helpers'
import { ticketsService } from '../src/main/services/tickets'
import type { Ctx } from '../src/main/context'
vi.mock('../src/main/adapters/terminals/helcim', () => ({ helcim: {} }))

const line = (over: Partial<TicketLine> = {}): TicketLine => ({ id: crypto.randomUUID(), kind: 'service', itemId: 'mani', name: 'Manicure', qty: 1, unitCents: 4000, taxIds: ['gst'], discount: null, staffId: null, note: '', giftCode: null, ...over })
const ticket = (lines: TicketLine[], over: Partial<Ticket> = {}): Ticket => ({ id: 't1', label: 'T', customerId: null, customerName: null, lines, discount: null, note: '', appointmentId: null, createdAt: '', updatedAt: '', ...over })
const pct = (value: number) => ({ type: 'percent' as const, value, reason: 'x' })
const amt = (value: number) => ({ type: 'amount' as const, value, reason: 'x' })

let ctx: Ctx, svc: ReturnType<typeof ticketsService>
const save = (t: Ticket): Ticket => svc['tickets.save'](t) as Ticket
const denied = expect.objectContaining({ code: 'PERMISSION', permission: 'discount' })
function as(role: 'staff' | 'manager'): void { ctx.session = addStaff(ctx, role, role) }
beforeEach(() => {
  ctx = testCtx()
  svc = ticketsService(ctx)
  ctx.db.prepare("INSERT INTO items (id,kind,name,price_cents) VALUES ('mani','service','Manicure',4000), ('ask','service','Art',NULL)").run()
})

describe('tickets', () => {
  it('upserts and lists, keeping the creation time', () => {
    const a = save(ticket([line()]))
    const b = save({ ...a, label: 'New', createdAt: '1999' })
    expect(b.createdAt).toBe(a.createdAt)
    expect(svc['tickets.list']()).toEqual([b])
  })
  it('rejects bad shapes', () => {
    for (const bad of [line({ qty: 0 }), line({ qty: 1.5 }), line({ unitCents: -1 }), line({ unitCents: 1e12 }), line({ discount: pct(101) }), line({ discount: amt(1.5) }), line({ kind: 'x' as never })]) {
      expect(() => save(ticket([bad]))).toThrow(/not valid/)
    }
    expect(() => save(null as never)).toThrow(/not valid/)
  })
  it('lets staff discount up to the limit only', () => {
    as('staff')
    expect(() => save(ticket([line({ discount: pct(10) })]))).not.toThrow()
    expect(() => save(ticket([line({ discount: pct(11) })]))).toThrow(denied)
    expect(() => save(ticket([line()], { discount: amt(401) }))).toThrow(denied)
    expect(() => save(ticket([line({ discount: pct(10) })], { discount: pct(10) }))).toThrow(denied)
    expect(() => save(ticket([line({ unitCents: 3999 })]))).toThrow(denied)
    expect(() => save(ticket([line({ itemId: 'ask', unitCents: 1 })]))).not.toThrow()
    expect(() => save(ticket([line({ unitCents: 5000 })]))).not.toThrow()
  })
  it('keeps autosaving after a manager approves', () => {
    as('staff')
    const t = ticket([line({ unitCents: 3000, discount: pct(50) })], { discount: amt(500) })
    ctx.approvedBy = addStaff(ctx, 'Max', 'manager')
    save(t)
    ctx.approvedBy = null
    expect(() => save(t)).not.toThrow()
    expect(() => save({ ...t, note: 'n', lines: [...t.lines, line()] })).not.toThrow()
    expect(() => save({ ...t, lines: [{ ...t.lines[0], discount: pct(60) }] })).toThrow(denied)
  })
  it('does not let an approved amount discount grow by removing lines', () => {
    as('staff')
    const keep = line(), drop = line({ unitCents: 16_000, itemId: null })
    const t = ticket([keep, drop], { discount: amt(1500) })
    save(t)
    expect(() => save({ ...t, lines: [keep] })).toThrow(denied)
  })
  it('lets managers do anything', () => {
    as('manager')
    expect(() => save(ticket([line({ unitCents: 1, discount: pct(100) })]))).not.toThrow()
  })
  it('refuses changes once paid, and audits removal', () => {
    save(ticket([line()]))
    ctx.db.prepare("INSERT INTO payments (id,ticket_id,method,amount_cents,created_at) VALUES ('p','t1','cash',1,?)").run(ctx.now())
    expect(() => save(ticket([line()]))).toThrow(/already taken/)
    expect(() => svc['tickets.remove']({ id: 't1' })).toThrow(/already taken/)
    ctx.db.prepare('UPDATE payments SET voided_at = ?').run(ctx.now())
    ctx.db.prepare("INSERT INTO appointments (id,start_at,json,ticket_id) VALUES ('a','x','{}','t1')").run()
    svc['tickets.remove']({ id: 't1' })
    expect(ctx.db.prepare('SELECT ticket_id FROM appointments').get()).toEqual({ ticket_id: null })
    expect(svc['tickets.list']()).toEqual([])
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action='ticket.remove'").get()).toEqual({ n: 1 })
  })
})
