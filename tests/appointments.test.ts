import { afterEach, describe, expect, it, vi } from 'vitest'
import { appointmentAdapters } from '../src/main/adapters/appointments'
import { appointmentsService, startAppointmentSync } from '../src/main/services/appointments'
import type { Appointment } from '../src/shared/types'
import { addStaff, testCtx } from './helpers'

vi.mock('../src/main/adapters/terminals', () => ({ terminals: { manual: {} }, terminalFor: () => ({ adapter: { test: async (env: { config: { lang: string } }) => `terminal ${env.config.lang}` }, env: { config: {} } }) }))
afterEach(() => vi.restoreAllMocks())

const soon = (hours = 1): string => new Date(Date.now() + hours * 3_600_000).toISOString()
const appt = (id: string, over: Partial<Appointment> = {}): Appointment => ({
  id: `square:${id}`, provider: 'square', startAt: soon(), durationMin: 60, status: 'booked', customerExternalId: 'C1', customerName: 'Ana', customerPhone: '555', note: 'n',
  services: [
    { externalId: 'V1', name: 'Other name', priceCents: 999, staffExternalId: null, staffName: 'mia', durationMin: 30 },
    { externalId: null, name: 'PEDICURE', priceCents: null, staffExternalId: 'T9', staffName: 'x', durationMin: 15 },
    { externalId: null, name: 'Nail art', priceCents: null, staffExternalId: null, staffName: '', durationMin: 15 }
  ], ticketId: null, saleId: null, ...over
})
const all = { from: '2000-01-01', to: '2100-01-01' }
function setup() {
  const ctx = testCtx()
  ctx.updateSettings({ appointments: { provider: 'square' } })
  const mia = addStaff(ctx, 'Mia', 'staff')
  const item = ctx.db.prepare("INSERT INTO items (id, kind, name, price_cents, tax_ids, external_id) VALUES (?, 'service', ?, ?, '[\"gst\"]', ?)")
  item.run('i1', 'Manicure', 3500, 'V1')
  item.run('i2', 'Pedicure', 4500, null)
  const fetchRange = vi.spyOn(appointmentAdapters.square, 'fetchRange')
  return { ctx, mia, fetchRange, s: appointmentsService(ctx) }
}

describe('appointments', () => {
  it('caches, keeps old data on failure, and removes vanished ones unless linked', async () => {
    const { ctx, s, fetchRange } = setup()
    fetchRange.mockResolvedValueOnce([appt('1'), appt('2')])
    expect((await s['appointments.sync']()).ok).toBe(true)
    expect(s['appointments.list'](all).appointments).toHaveLength(2)
    s['appointments.toTicket']({ id: 'square:1' })
    fetchRange.mockRejectedValueOnce(new Error('offline'))
    expect(await s['appointments.sync']()).toEqual({ ok: false, message: 'offline' })
    const failed = s['appointments.list'](all)
    expect(failed.appointments).toHaveLength(2)
    expect(failed.error).toBe('offline')
    expect(failed.syncedAt).not.toBeNull()
    fetchRange.mockResolvedValueOnce([])
    await s['appointments.sync']()
    const after = s['appointments.list'](all)
    expect(after.appointments.map((a) => a.id)).toEqual(['square:1'])
    expect(after.appointments[0].ticketId).not.toBeNull()
    expect(after.error).toBeNull()
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM appointments').get()).toEqual({ n: 1 })
  })
  it('runs one sync at a time', async () => {
    const { s, fetchRange } = setup()
    fetchRange.mockResolvedValue([])
    await Promise.all([s['appointments.sync'](), s['appointments.sync']()])
    expect(fetchRange).toHaveBeenCalledTimes(1)
  })
  it('syncs at start and on a timer', async () => {
    const { ctx, fetchRange } = setup()
    vi.useFakeTimers()
    fetchRange.mockResolvedValue([])
    const stop = startAppointmentSync(ctx)
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10)
    stop()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(fetchRange).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
  it('turns an appointment into one ticket with matched items, staff and customer', async () => {
    const { ctx, s, mia, fetchRange } = setup()
    fetchRange.mockResolvedValueOnce([appt('1')])
    await s['appointments.sync']()
    const t = s['appointments.toTicket']({ id: 'square:1' })
    expect(t.lines.map((l) => [l.kind, l.itemId, l.unitCents, l.staffId, l.note])).toEqual([
      ['service', 'i1', 3500, mia.id, ''], ['service', 'i2', 4500, null, ''], ['custom', null, 0, null, 'Check price']
    ])
    expect(t.lines[2].taxIds).toEqual(['gst', 'qst'])
    expect(t.appointmentId).toBe('square:1')
    expect(ctx.db.prepare('SELECT phone FROM customers WHERE id = ?').get(t.customerId)).toEqual({ phone: '555' })
    expect(s['appointments.toTicket']({ id: 'square:1' }).id).toBe(t.id)
    ctx.db.prepare("UPDATE tickets SET status = 'done'").run()
    expect(() => s['appointments.toTicket']({ id: 'square:1' })).toThrow('already paid')
    ctx.db.prepare('DELETE FROM tickets').run()
    expect(s['appointments.toTicket']({ id: 'square:1' }).id).not.toBe(t.id)
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM customers').get()).toEqual({ n: 1 })
  })
  it('uses no network in practice mode', async () => {
    const { ctx, s, fetchRange } = setup()
    ctx.practice = true
    await s['appointments.sync']()
    const list = s['appointments.list']({ from: new Date(Date.now() - 86_400_000).toISOString(), to: soon(48) }).appointments
    expect(list).toHaveLength(3)
    const ticket = s['appointments.toTicket']({ id: list[0].id })
    expect(ticket.lines[0].unitCents).toBeGreaterThan(0)
    expect(s['appointments.list'](all).appointments[0].ticketId).toBe(ticket.id)
    expect(fetchRange).not.toHaveBeenCalled()
  })
  it('tests integrations without throwing', async () => {
    const { s } = setup()
    expect(await s['integrations.test']({ kind: 'terminal' })).toEqual({ ok: true, message: 'terminal en' })
    expect((await s['integrations.test']({ kind: 'appointments' })).message).toContain('token')
  })
})

it('uses the booking id to tell two services with the same name apart', async () => {
  const { appointmentsService } = await import('../src/main/services/appointments')
  const { authService } = await import('../src/main/services/auth')
  const { createContext } = await import('../src/main/context')
  const { openDb } = await import('../src/main/db')
  const { testPlatform } = await import('./helpers')
  const { provinces } = await import('../src/shared/regions')
  const ctx = createContext(openDb(':memory:'), testPlatform())
  authService(ctx)['setup.complete']({ profileId: 'amy-ongles-spa', ownerName: 'A', ownerPin: '1234', importCatalog: true, settings: { taxes: provinces[0].taxes } })
  const service = (externalId: string, name: string) => ({ externalId, name, priceCents: null, staffExternalId: null, staffName: '', durationMin: 60 })
  const appt = { id: 'square:1', provider: 'square', startAt: ctx.now(), durationMin: 60, status: 'booked', customerExternalId: null, customerName: 'X', customerPhone: '', note: '', ticketId: null, saleId: null,
    services: [service('RTTNX4VYBN7XT45UAP4Z27PL', 'Eyebrows'), service('CPP4FDLLVPDFGDJSC7ENRXYC', 'Eyebrows'), service('SSNH4EYQ5EGNVMW5JPWIPYBG', 'Acrylic Full Set & Shellac')] }
  ctx.db.prepare('INSERT INTO appointments (id, start_at, json) VALUES (?,?,?)').run(appt.id, appt.startAt, JSON.stringify(appt))
  const t = await appointmentsService(ctx)['appointments.toTicket']({ id: 'square:1' })
  expect(t.lines.map((l) => [l.name, l.unitCents, l.note])).toEqual([['Permanent Eyebrows', 40000, ''], ['Eyebrows', 2000, ''], ['Acrylic Full Set', 5500, 'Check price']])
})
