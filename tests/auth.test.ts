import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('../src/main/adapters/terminals', () => ({ terminals: { helcim: { info: { id: 'helcim', name: 'Helcim', fields: [] } } } }))
vi.mock('../src/main/adapters/appointments', () => ({ appointmentAdapters: [{ info: { id: 'square', name: 'Square', fields: [] } }] }))

import { authService, checkPin, hashPin, PRACTICE_MARKER, seedPractice, verifyManagerPin } from '../src/main/services/auth'
import { createContext } from '../src/main/context'
import { openDb } from '../src/main/db'
import { addStaff, testCtx, testPlatform } from './helpers'

const fresh = () => createContext(openDb(':memory:'), testPlatform())
const setup = { profileId: 'amy-ongles-spa', ownerName: 'Amy', ownerPin: '1234', settings: { taxes: [{ id: 'gst', name: 'GST', nameFr: 'TPS', ratePpm: 50_000, number: '' }] }, importCatalog: true }
afterEach(() => vi.useRealTimers())

describe('PINs', () => {
  it('hashes with a random salt and checks', () => {
    const h = hashPin('1234')
    expect(h).not.toBe(hashPin('1234'))
    expect(checkPin('1234', h)).toBe(true)
    expect(checkPin('1235', h)).toBe(false)
    expect(checkPin('1234', null)).toBe(false)
  })
  it('locks after 5 wrong PINs, longer each time', () => {
    vi.useFakeTimers()
    const ctx = testCtx(), a = authService(ctx)
    const m = a['staff.save']({ name: 'Mo', role: 'manager', pin: '5555' })
    const wrong = () => a['auth.login']({ staffId: m.id, pin: '0000' })
    for (let i = 0; i < 5; i++) expect(wrong).toThrow(/Wrong PIN/)
    expect(() => a['auth.login']({ staffId: m.id, pin: '5555' })).toThrow(/wait 30 seconds/)
    vi.advanceTimersByTime(31_000)
    expect(wrong).toThrow(/Wrong PIN/)
    expect(wrong).toThrow(/wait 60 seconds/)
    vi.advanceTimersByTime(61_000)
    expect(a['auth.login']({ staffId: m.id, pin: '5555' }).name).toBe('Mo')
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM audit WHERE action = 'pin.lockout'").get()).toEqual({ n: 2 })
  })
  it('manager approval identifies the person and locks too', () => {
    const ctx = testCtx(), a = authService(ctx)
    a['staff.save']({ name: 'Mo', role: 'manager', pin: '5555' })
    a['staff.save']({ name: 'Sam', role: 'staff', pin: '7777' })
    expect(verifyManagerPin(ctx, '5555').name).toBe('Mo')
    for (let i = 0; i < 5; i++) expect(() => verifyManagerPin(ctx, '7777')).toThrow(/not a manager PIN/)
    expect(() => verifyManagerPin(ctx, '5555')).toThrow(/wait/)
  })
})

describe('staff', () => {
  it('requires unique manager PINs and a shape', () => {
    const a = authService(testCtx())
    a['staff.save']({ name: 'Mo', role: 'manager', pin: '5555' })
    expect(() => a['staff.save']({ name: 'Bo', role: 'owner', pin: '5555' })).toThrow(/different PIN/)
    expect(() => a['staff.save']({ name: 'Bo', pin: '12' })).toThrow(/4 to 6/)
    const s = a['staff.save']({ name: 'Sam', pin: '5555' })
    expect(s.hasPin).toBe(true)
    expect(JSON.stringify(a['staff.list']({}))).not.toContain('pin_hash')
    expect(() => a['staff.save']({ id: s.id, name: 'Sam', role: 'manager' })).toThrow(/new PIN/)
  })
  it('never leaves the store without an active owner', () => {
    const ctx = testCtx(), a = authService(ctx), me = ctx.session!
    expect(() => a['staff.save']({ id: me.id, name: me.name, role: 'staff' })).toThrow(/at least one active owner/)
    expect(() => a['staff.save']({ id: me.id, name: me.name, active: false })).toThrow(/at least one/)
    a['staff.save']({ name: 'Two', role: 'owner', pin: '2222' })
    a['staff.save']({ id: me.id, name: me.name, active: false })
    expect(ctx.session).toBeNull()
  })
  it('hides private fields on the public state', () => {
    const ctx = testCtx(), a = authService(ctx)
    addStaff(ctx, 'Sam', 'staff', 40)
    ctx.session = null
    expect(a['auth.state']().staff.every((s) => s.commissionPct === 0)).toBe(true)
  })
})

describe('settings', () => {
  it('validates and audits', () => {
    const ctx = testCtx(), a = authService(ctx)
    for (const patch of [
      { taxes: [{ id: 'x', name: 'X', nameFr: 'X', ratePpm: 1.5, number: '' }] },
      { taxes: [{ id: 'x', name: 'X', nameFr: 'X', ratePpm: 1, number: '' }, { id: 'x', name: 'Y', nameFr: 'Y', ratePpm: 2, number: '' }] },
      { appearance: { accent: 'red' } }, { printer: { port: 70000 } }, { modules: { register: false } }, { modules: { settings: false } },
      { store: { logo: 'data:image/svg+xml;base64,AAAA' } }, { store: { logo: `data:image/png;base64,${'A'.repeat(600_000)}` } }, { store: 'x' }
    ]) expect(() => a['settings.update'](patch as never), JSON.stringify(patch).slice(0, 80)).toThrow()
    const next = a['settings.update']({ setupDone: false, modules: { giftcards: false }, store: { logo: 'data:image/png;base64,AAAA' } })
    expect(next.setupDone).toBe(true)
    expect(next.modules.giftcards).toBe(false)
    expect(ctx.db.prepare("SELECT detail FROM audit WHERE action = 'settings.update'").get()).toEqual({ detail: 'modules, store' })
  })
  it('keeps secrets write-only and checks the key', () => {
    const a = authService(testCtx())
    a['settings.setSecret']({ key: 'terminal.helcim.apiToken', value: 'tok' })
    expect(a['settings.secrets']()).toEqual({ 'terminal.helcim.apiToken': true })
    expect(() => a['settings.setSecret']({ key: 'evil', value: 'x' })).toThrow()
    expect(a['settings.adapters']()).toMatchObject({ terminals: [{ id: 'helcim' }], appointments: [{ id: 'square' }] })
  })
})

describe('setup and practice', () => {
  it('sets up the store with the Amy profile', () => {
    const ctx = fresh(), a = authService(ctx)
    a['setup.complete'](setup)
    const s = ctx.settings()
    expect(s.setupDone).toBe(true)
    expect(s.store.name).toBe('Amy Ongles Spa')
    expect(s.terminal.provider).toBe('helcim')
    expect(s.appointments.provider).toBe('square')
    expect(s.receipt.lang).toBe('both')
    expect(ctx.session?.role).toBe('owner')
    const items = ctx.db.prepare('SELECT price_cents p, tax_ids t FROM items').all() as { p: number | null; t: string }[]
    expect(items.length).toBeGreaterThan(20)
    expect(items.every((i) => i.p === null && i.t === '["gst"]')).toBe(true)
    expect(() => a['setup.complete'](setup)).toThrow(/already done/)
  })
  it('changes nothing when setup input is bad', () => {
    const ctx = fresh(), a = authService(ctx)
    expect(() => a['setup.complete']({ ...setup, ownerPin: '1' })).toThrow()
    expect(() => a['setup.complete']({ ...setup, settings: { appearance: { accent: 'no' } } })).toThrow()
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM staff').get()).toEqual({ n: 0 })
    expect(ctx.settings().setupDone).toBe(false)
  })
  it('switches practice mode with a marker and restarts', () => {
    const restart = vi.fn()
    const platform = testPlatform({ restart })
    const ctx = testCtx(platform), a = authService(ctx)
    a['practice.set']({ on: true })
    expect(existsSync(join(platform.dataDir, PRACTICE_MARKER))).toBe(true)
    a['practice.set']({ on: false })
    expect(existsSync(join(platform.dataDir, PRACTICE_MARKER))).toBe(false)
    expect(restart).toHaveBeenCalledTimes(2)
  })
  it('seeds practice without secrets', () => {
    const from = fresh()
    authService(from)['setup.complete'](setup)
    from.setSecret('terminal.helcim.apiToken', 'tok')
    const to = fresh()
    seedPractice(from, to)
    expect(to.settings()).toMatchObject({ setupDone: true, terminal: { provider: 'helcim' } })
    expect(to.secret('terminal.helcim.apiToken')).toBeNull()
    const count = (t: string) => (to.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n
    expect(count('items')).toBeGreaterThan(20)
    expect(count('staff')).toBe(1)
    const owner = to.db.prepare('SELECT id FROM staff').get() as { id: string }
    expect(authService(to)['auth.login']({ staffId: owner.id, pin: '1234' }).name).toBe('Amy')
  })
})

describe('practice mode guard', () => {
  it('needs a manager to start, so real cash is never taken off the books', async () => {
    const { createRouter } = await import('../src/main/router')
    const { addStaff, testCtx } = await import('./helpers')
    const ctx = testCtx()
    ctx.session = addStaff(ctx, 'Sophie', 'staff')
    const r = await createRouter(ctx)('practice.set', { on: true })
    expect(r).toMatchObject({ ok: false, error: { code: 'PERMISSION', permission: 'drawer' } })
  })
})
