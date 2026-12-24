import { describe, expect, it } from 'vitest'
import { catalogService, parseCsv } from '../src/main/services/catalog'
import { testCtx } from './helpers'

const make = () => { const ctx = testCtx(); return { ctx, c: catalogService(ctx) } }

describe('catalog', () => {
  it('saves partially, taxes new items, records stock', () => {
    const { ctx, c } = make()
    const item = c['catalog.saveItem']({ name: 'Polish', kind: 'product', priceCents: 1200, stockQty: 5, trackStock: true })
    expect(item.taxIds).toEqual(['gst', 'qst'])
    const next = c['catalog.saveItem']({ id: item.id, name: 'Polish', kind: 'product', nameFr: 'Vernis' })
    expect(next.priceCents).toBe(1200)
    expect(next.stockQty).toBe(5)
    expect(c['catalog.saveItem']({ id: item.id, name: 'Polish', kind: 'product', priceCents: null }).priceCents).toBeNull()
    expect(c['catalog.adjustStock']({ itemId: item.id, delta: -2, reason: 'broken' }).stockQty).toBe(3)
    expect(ctx.db.prepare('SELECT SUM(delta) n FROM stock_moves').get()).toEqual({ n: 3 })
    expect(() => c['catalog.saveItem']({ name: 'x', kind: 'product', priceCents: -1 })).toThrow()
  })
  it('archives and sorts', () => {
    const { c } = make()
    const cat = c['catalog.saveCategory']({ name: 'A' })
    const a = c['catalog.saveItem']({ name: 'a', kind: 'service', categoryId: cat.id })
    const b = c['catalog.saveItem']({ name: 'b', kind: 'service', categoryId: cat.id })
    c['catalog.reorder']({ type: 'item', ids: [b.id, a.id] })
    expect(c['catalog.list']({}).items.map((i) => i.name)).toEqual(['b', 'a'])
    c['catalog.saveItem']({ id: b.id, name: 'b', kind: 'service', active: false })
    expect(c['catalog.list']({}).items.map((i) => i.name)).toEqual(['a'])
    c['catalog.saveCategory']({ id: cat.id, name: 'A', active: false })
    expect(c['catalog.list']({}).items).toEqual([])
    expect(c['catalog.list']({ includeInactive: true }).items).toHaveLength(2)
  })
  it('parses CSV with quotes, BOM and ;', () => {
    expect(parseCsv('\uFEFFa;b\r\n"x;""y""";"two\nlines"\r\n')).toEqual([['a', 'b'], ['x;"y"', 'two\nlines']])
  })
  it('imports, updates by name and reports row errors', () => {
    const { c } = make()
    const first = c['catalog.importCsv']({ csv: '\uFEFFcategory;name;name_fr;price;duration;kind\nManucure;Classique;Classique FR;25,50;30;service\nManucure;Gel;;;45 min;\n;;;1;;\nX;Bad;;abc;;\n' })
    expect(first).toMatchObject({ added: 2, updated: 0 })
    expect(first.errors).toHaveLength(2)
    expect(first.errors[1]).toContain('Line 5')
    const second = c['catalog.importCsv']({ csv: 'name,price\n"classique","30.00"\n' })
    expect(second).toEqual({ added: 0, updated: 1, errors: [] })
    const { categories, items } = c['catalog.list']({})
    expect(categories.map((x) => x.name)).toEqual(['Manucure'])
    expect(items.find((i) => i.name === 'classique')).toMatchObject({ priceCents: 3000, durationMin: 30, nameFr: 'Classique FR', categoryId: categories[0].id })
    expect(items.find((i) => i.name === 'Gel')).toMatchObject({ priceCents: null, durationMin: 45 })
    expect(() => c['catalog.importCsv']({ csv: 'nothing,here\n' })).toThrow(/column titles/)
  })
})
