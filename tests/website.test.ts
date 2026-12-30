import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { runReport } from '../src/main/services/reports'
import { salesService } from '../src/main/services/sales'
import { sendDays, websiteService } from '../src/main/services/website'
import { addDays, type Push, type SiteData } from '../src/shared/website'
import { exampleData } from '../src/website/example'
import worker, { type Env } from '../src/website/worker'
import { addSale } from './sales-fixture'
import { addStaff, testCtx } from './helpers'

vi.stubGlobal('PAGE', { js: 'JS', css: 'CSS' })
const real = globalThis.fetch
afterEach(() => { globalThis.fetch = real })

/** Cloudflare's database, played by SQLite. */
function site(): Env {
  const db = new Database(':memory:')
  db.exec(readFileSync('src/website/schema.sql', 'utf8'))
  const prepare = (sql: string, v: unknown[] = []): any => ({ bind: (...x: unknown[]) => prepare(sql, x), all: async () => ({ results: db.prepare(sql).all(...v) }), first: async () => db.prepare(sql).get(...v) ?? null, run: () => db.prepare(sql).run(...v) })
  return { DB: { prepare, batch: async (list: any[]) => db.transaction(() => list.forEach((s) => s.run()))() } }
}
const jwt = (claims: object): string => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const person = { 'cf-access-jwt-assertion': jwt({ email: 'a@example.com' }) }, register = { 'cf-access-jwt-assertion': jwt({ common_name: 'k.access', sub: '' }) }
const ask = (env: Env, path: string, headers: Record<string, string> = person, init: RequestInit = {}, access: object | undefined = { aud: 'x' }): Promise<Response> =>
  worker.fetch(new Request(`https://site.example.com${path}`, { ...init, headers }), env, { access } as never)

function connected() {
  const ctx = testCtx(), env = site(), pushes: Push[] = []
  ctx.updateSettings({ website: { on: true, url: 'https://site.example.com' } })
  ctx.setSecret('website.access.clientId', 'k.access'); ctx.setSecret('website.access.clientSecret', 's')
  globalThis.fetch = (async (url: string, init: RequestInit) => { pushes.push(JSON.parse(init.body as string)); return ask(env, new URL(url).pathname, register, { method: 'POST', body: init.body }) }) as never
  const read = async (from: string, to: string): Promise<SiteData> => (await ask(env, `/api/days?from=${from}&to=${to}`)).json()
  return { ctx, env, pushes, read }
}
const noon = (day: string): string => new Date(`${day}T12:00:00`).toISOString()

describe('reports website', () => {
  it('shows the same figures as the register', async () => {
    const { ctx, read, pushes } = connected()
    const ann = addStaff(ctx, 'Ann', 'staff', 33.3), bo = addStaff(ctx, 'Bo', 'staff', 45)
    let first = ''
    for (let i = 0; i < 45; i++) {
      const day = `2026-${String(1 + Math.floor(i / 15)).padStart(2, '0')}-${String(1 + (i % 15)).padStart(2, '0')}`
      const id = addSale(ctx, { at: noon(day), tip: i * 7, method: i % 3 ? 'card' : 'cash', rounding: i % 3 ? 0 : 2, lines: [{ name: 'Gel', net: 3333 + i, discount: i % 4 ? 0 : 500, staff: ann, pct: 33.3, category: 'Hands' }, { name: 'Oil', kind: 'product', net: 1099, staff: bo, category: 'Shop' }] })
      first ||= id
      if (i % 9 === 0) addSale(ctx, { at: noon(day), type: 'refund', refundOf: id, lines: [{ name: 'Gel', net: 1000, staff: ann, pct: 33.3, category: 'Hands' }] })
    }
    addSale(ctx, { at: noon('2026-02-02'), lines: [{ name: 'Card', kind: 'giftcard', net: 5000 }] })
    expect((await sendDays(ctx)).ok).toBe(true)
    expect(pushes.map((p) => [p.reset, p.days.length])).toEqual([[true, 20], [false, 20], [false, 5]])
    const same = async (): Promise<void> => {
      const { from, to, ...own } = runReport(ctx, { from: new Date('2026-01-01T00:00:00').toISOString(), to: new Date('2026-04-01T00:00:00').toISOString() })
      const seen = addDays((await read('2026-01-01', '2026-03-31')).days), raw = (r: typeof own) => ({ ...r, byDay: r.byDay.filter((d) => d.count), byStaff: r.byStaff.map((s) => ({ ...s, commissionRaw: Math.round(s.commissionRaw * 1000) })) })
      expect(raw(seen)).toEqual(raw(own))
    }
    await same()
    // a tip shared again later changes a past day
    salesService(ctx)['sales.setTips']({ saleId: first, shares: [] })
    const tipped = ctx.db.prepare("SELECT id, tip_cents AS tip FROM sales WHERE tip_cents > 0 AND type = 'sale' ORDER BY created_at LIMIT 1").get() as { id: string; tip: number }
    salesService(ctx)['sales.setTips']({ saleId: tipped.id, shares: [{ staffId: bo.id, cents: tipped.tip }] })
    const line = ctx.db.prepare("SELECT id, net_cents AS net FROM sale_lines WHERE sale_id = ? AND kind = 'service'").get(tipped.id) as { id: string; net: number }
    salesService(ctx)['sales.setShares']({ saleId: tipped.id, lineId: line.id, shares: [{ staffId: ann.id, cents: 1000 }, { staffId: bo.id, cents: line.net - 1000 }] })
    expect(websiteService(ctx)['website.state']().waiting).toBe(1)
    await sendDays(ctx)
    await same()
  })
  it('never sends clients, sale numbers or keys', async () => {
    const { ctx, pushes } = connected()
    ctx.db.prepare("INSERT INTO customers (id,name,phone,created_at) VALUES ('c1','Zelda Client','5145550000','x')").run()
    addSale(ctx, { at: noon('2026-01-05'), customerId: 'c1', lines: [{ name: 'Gel', net: 3000 }] })
    await sendDays(ctx)
    expect(pushes[0].days).toHaveLength(1)
    expect(JSON.stringify(pushes)).not.toMatch(/Zelda|5145550000|c1|clientSecret/)
  })
  it('keeps the days while offline, and a sale made during sending goes out again', async () => {
    const { ctx, read } = connected(), online = globalThis.fetch
    addSale(ctx, { at: noon('2026-01-05'), lines: [{ name: 'Gel', net: 3000 }] })
    globalThis.fetch = (async () => { throw new Error('offline') }) as never
    expect(await sendDays(ctx)).toMatchObject({ ok: false, message: expect.stringContaining('keeps trying') })
    expect(websiteService(ctx)['website.state']()).toMatchObject({ waiting: 1, sentAt: null })
    globalThis.fetch = (async (...a: Parameters<typeof fetch>) => { const r = await online(...a); if (ctx.db.prepare('SELECT COUNT(*) n FROM sales').pluck().get() === 1) addSale(ctx, { at: noon('2026-01-05'), lines: [{ name: 'Gel', net: 500 }] }); return r }) as never
    expect((await sendDays(ctx)).ok).toBe(true)
    expect(websiteService(ctx)['website.state']()).toMatchObject({ waiting: 1, error: null })
    await sendDays(ctx)
    expect((await read('2026-01-05', '2026-01-05')).days[0].report.netCents).toBe(3500)
  })
  it('says so when the key is refused, and sends nothing when off', async () => {
    const { ctx } = connected()
    let asked = 0
    globalThis.fetch = (async () => { asked++; return new Response(null, { status: 302, headers: { location: 'https://login' } }) }) as never
    expect((await sendDays(ctx)).message).toContain('refused the key')
    ctx.updateSettings({ website: { on: false } })
    expect((await sendDays(ctx)).ok).toBe(false)
    expect(asked).toBe(1)
  })
  it('lets nobody in without Access, and keeps people and the register apart', async () => {
    const env = site(), push = { method: 'POST', body: JSON.stringify({ reset: true, store: { name: 'X' }, days: [] }) }
    for (const path of ['/', '/api/days?from=2026-01-01&to=2026-01-02']) {
      expect((await ask(env, path, person, {}, null as never)).status).toBe(403)
      expect((await ask(env, path, {})).status).toBe(403)
      expect((await ask(env, path, register)).status).toBe(403)
      expect((await ask(env, path)).status).toBe(200)
    }
    expect((await ask(env, '/api/push', person, push)).status).toBe(403)
    expect((await ask(env, '/api/push', register, { method: 'POST', body: '{"days":[{"day":"x\'"}]}' })).status).toBe(400)
    expect((await ask(env, '/api/days?from=x&to=y')).status).toBe(400)
  })
  it('has example days that add up and stop at the present', () => {
    const now = new Date('2026-06-10T18:30:00Z'), d = exampleData('2026-06-01', '2026-06-30', now) // 2:30 PM in Toronto
    expect(d.example).toBe(true)
    expect(d.days.at(-1)!.day).toBe('2026-06-10')
    expect(Math.max(...d.days.at(-1)!.report.byHour.map((h) => h.hour))).toBeLessThan(14)
    const r = addDays(d.days), sum = (l: { netCents: number }[]): number => l.reduce((a, x) => a + x.netCents, 0)
    expect(sum(r.byItem)).toBe(r.netCents); expect(sum(r.byDay)).toBe(r.netCents); expect(sum(r.byHour)).toBe(r.netCents)
    expect(r.byStaff.reduce((a, s) => a + s.servicesNetCents + s.productsNetCents, 0)).toBe(r.netCents)
    expect(r.byMethod.reduce((a, m) => a + m.amountCents + m.tipCents, 0)).toBe(r.collectedCents)
  })
})
