import { describe, expect, it } from 'vitest'
import { reportsService, runReport, saleSummaries } from '../src/main/services/reports'
import { addStaff, testCtx, testPlatform } from './helpers'
import { addSale } from './sales-fixture'

const at = (d: number, h = 10) => new Date(2026, 11, d, h).toISOString()
const range = { from: new Date(2026, 11, 1).toISOString(), to: new Date(2026, 11, 4).toISOString() }

function scenario(platform = testPlatform()) {
  const ctx = testCtx(platform)
  const ann = addStaff(ctx, 'Ann', 'staff', 40)
  const first = addSale(ctx, { at: at(1), tip: 500, rounding: 2, method: 'cash', lines: [
    { name: 'Mani', net: 3333, discount: 100, staff: ann, pct: 40, category: 'Manicure' }, { name: '=Polish', kind: 'product', net: 1000, staff: ann, pct: 40 },
    { name: 'Gift card', kind: 'giftcard', net: 5000 }] })
  addSale(ctx, { at: at(3, 15), lines: [{ name: 'Mani', net: 3333, staff: ann, pct: 40, category: 'Manicure' }] })
  addSale(ctx, { at: at(3, 16), type: 'refund', refundOf: first, lines: [{ name: 'Mani', net: 1000, staff: ann, pct: 40, category: 'Manicure' }] })
  addSale(ctx, { at: at(9), lines: [{ name: 'Outside', net: 9999 }] })
  return { ctx, ann, first }
}

describe('reports', () => {
  it('adds up, and collected equals payments plus tips', () => {
    const r = runReport(scenario().ctx, range)
    expect(r).toMatchObject({ salesCount: 2, refundsCount: 1, grossCents: 7766, discountCents: 100, refundsCents: 1000, netCents: 6666, giftSoldCents: 5000, tipCents: 500, roundingCents: 2 })
    expect(r.collectedCents).toBe(r.netCents + r.giftSoldCents + r.taxCents + r.tipCents + r.roundingCents)
    expect(r.byMethod.reduce((a, m) => a + m.amountCents + m.tipCents, 0)).toBe(r.collectedCents)
    expect(r.byTax).toEqual([{ taxId: 'gst', name: 'GST', nameFr: 'TPS', cents: r.taxCents }])
    expect(r.byItem.map((i) => i.name)).not.toContain('Gift card')
    expect(r.byCategory.reduce((a, c) => a + c.netCents, 0)).toBe(r.netCents)
    expect(r.byDay.map((d) => [d.day, d.count, d.netCents])).toEqual([['2026-12-01', 1, 4333], ['2026-12-02', 0, 0], ['2026-12-03', 1, 2333]])
    expect(r.byHour.map((h) => h.hour)).toEqual([10, 15, 16])
  })
  it('computes commission on services only, rounded once', () => {
    const { ctx, ann } = scenario()
    const s = runReport(ctx, range).byStaff.find((x) => x.staffId === ann.id)!
    expect(s).toMatchObject({ count: 2, servicesNetCents: 5666, productsNetCents: 1000, tipCents: 500, commissionPct: 40, commissionCents: Math.round(5666 * 0.4) })
  })
  it('reports a shift', () => {
    const { ctx } = scenario()
    const shift = (ctx.db.prepare('SELECT id FROM shifts').get() as { id: string }).id
    expect(runReport(ctx, { shiftId: shift }).salesCount).toBe(3)
    expect(() => runReport(ctx, { shiftId: 'nope' })).toThrow()
  })
  it('summarises sales with what was refunded', () => {
    const { ctx, first } = scenario()
    const s = saleSummaries(ctx, 's.id = ?', [first], 5)[0]
    expect(s).toMatchObject({ refundedCents: 1050, methods: ['cash'], itemsText: 'Mani, =Polish, Gift card' })
  })
  it('exports CSV with BOM and no formulas', async () => {
    let csv = ''
    const { ctx } = scenario(testPlatform({ saveFile: async (name, content) => { csv = content; return name } }))
    const r = reportsService(ctx)
    for (const kind of ['sales', 'lines', 'staff', 'summary'] as const) {
      expect(await r['reports.exportCsv']({ kind, ...range })).toBe(`register-${kind}-2026-12-01_2026-12-03.csv`)
      expect(csv.startsWith('\uFEFF')).toBe(true)
    }
    await r['reports.exportCsv']({ kind: 'lines', ...range })
    expect(csv).toContain(",'=Polish,")
    expect(csv).toContain(',-10.00,')
    ctx.updateSettings({ language: 'fr' })
    await r['reports.exportCsv']({ kind: 'lines', ...range })
    expect(csv).toContain(';-10,00;')
  })
})
