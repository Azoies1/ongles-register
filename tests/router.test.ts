import { describe, expect, it, vi } from 'vitest'

// The router only needs these to exist; their own tests cover them.
vi.mock('../src/main/adapters/terminals', () => ({ terminals: {} }))
vi.mock('../src/main/adapters/appointments', () => ({ appointmentAdapters: {} }))
vi.mock('../src/main/services/tickets', () => ({ ticketsService: () => ({}) }))
vi.mock('../src/main/services/checkout', () => ({ checkoutService: () => ({}) }))
vi.mock('../src/main/services/sales', () => ({ salesService: () => ({}) }))
vi.mock('../src/main/services/giftcards', () => ({ giftcardsService: () => ({}) }))
vi.mock('../src/main/services/shifts', () => ({ shiftsService: () => ({}) }))
vi.mock('../src/main/services/printing', () => ({ printingService: () => ({}) }))
vi.mock('../src/main/services/appointments', () => ({ appointmentsService: () => ({}) }))
vi.mock('../src/main/services/system', () => ({ systemService: () => ({}) }))

import { createRouter, createHandlers } from '../src/main/router'
import { authService } from '../src/main/services/auth'
import { channelAccess, can } from '../src/shared/permissions'
import type { Channel } from '../src/shared/api'
import type { Role } from '../src/shared/types'
import { addStaff, testCtx } from './helpers'

function stub(ctx: ReturnType<typeof testCtx>) {
  const seen: (string | null)[] = []
  const handlers = Object.fromEntries(Object.keys(channelAccess).map((c) => [c, () => { seen.push(ctx.approvedBy?.name ?? null); return c }])) as never
  return { call: createRouter(ctx, handlers), seen }
}

describe('router', () => {
  it('enforces every channel for every role', async () => {
    for (const role of ['owner', 'manager', 'staff'] as Role[]) {
      const ctx = testCtx()
      ctx.session = addStaff(ctx, role, role)
      const { call } = stub(ctx)
      for (const [channel, need] of Object.entries(channelAccess) as [Channel, string][]) {
        const r = await call(channel, {})
        const ok = need === 'public' || (need !== 'setup' && can(role, need as never))
        expect(r.ok, `${role} ${channel}`).toBe(ok)
      }
    }
  })
  it('needs a session, and setup only before setup', async () => {
    const ctx = testCtx()
    ctx.session = null
    const { call } = stub(ctx)
    expect(await call('catalog.list', {})).toMatchObject({ ok: false, error: { code: 'PERMISSION' } })
    expect(await call('setup.complete', {})).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(await call('toString', {})).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
  })
  it('lets a manager PIN approve one call only', async () => {
    const ctx = testCtx()
    authService(ctx)['staff.save']({ name: 'Mo', role: 'manager', pin: '5555' })
    ctx.session = addStaff(ctx, 'Sam', 'staff')
    const { call, seen } = stub(ctx)
    expect(await call('sales.refund', {})).toMatchObject({ ok: false, error: { permission: 'refund' } })
    expect((await call('sales.refund', {}, '0000')).ok).toBe(false)
    expect((await call('sales.refund', {}, '5555')).ok).toBe(true)
    expect(ctx.approvedBy).toBeNull()
    await call('catalog.list', {})
    expect(seen).toEqual(['Mo', null])
    expect((await call('sales.refund', {})).ok).toBe(false)
    // a manager's approval never grants what only the owner can do
    expect((await call('staff.save', {}, '5555')).ok).toBe(false)
  })
  it('never leaks a raw error', async () => {
    const ctx = testCtx()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const call = createRouter(ctx, { ...createHandlers(ctx), 'catalog.list': () => { throw new Error('SQLITE secret /path') } })
    const r = await call('catalog.list', {})
    expect(r).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
    expect(JSON.stringify(r)).not.toContain('SQLITE')
    log.mockRestore()
  })
})
