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

describe('starting prices', () => {
  it('reads "55+" as from $55, and forgets it when the price is removed', async () => {
    const { catalogService } = await import('../src/main/services/catalog')
    const { testCtx } = await import('./helpers')
    const s = catalogService(testCtx())
    expect(s['catalog.importCsv']({ csv: 'name,price\nGel X,65+\nChin,10' }).errors).toEqual([])
    const by = (n: string) => s['catalog.list']({}).items.find((i) => i.name === n)!
    expect(by('Gel X')).toMatchObject({ priceCents: 6500, priceFrom: true })
    expect(by('Chin')).toMatchObject({ priceCents: 1000, priceFrom: false })
    expect(s['catalog.saveItem']({ id: by('Gel X').id, name: 'Gel X', kind: 'service', priceCents: null }).priceFrom).toBe(false)
  })
})

it('upgrades data made by the first version', async () => {
  const { default: Database } = await import('better-sqlite3')
  const { migrate, migrations } = await import('../src/main/db/schema')
  const db = new Database(':memory:')
  db.exec(migrations[0]); db.pragma('user_version = 1')
  db.prepare("INSERT INTO items (id, kind, name, price_cents) VALUES ('a', 'service', 'Old', 2500)").run()
  migrate(db)
  expect(db.prepare('SELECT price_cents, price_from FROM items').get()).toEqual({ price_cents: 2500, price_from: 0 })
})

it('continues a bilingual store in one receipt language', async () => {
  const { default: Database } = await import('better-sqlite3')
  const { migrate, migrations } = await import('../src/main/db/schema')
  const after = (json: object): unknown => {
    const db = new Database(':memory:')
    for (const m of migrations.slice(0, 6)) db.exec(m)
    db.pragma('user_version = 6')
    db.prepare('INSERT INTO settings (id, json) VALUES (1, ?)').run(JSON.stringify(json))
    migrate(db)
    return JSON.parse((db.prepare('SELECT json FROM settings').get() as { json: string }).json)
  }
  const gst = { id: 'gst' }, qst = { id: 'qst' }
  expect(after({ language: 'en', taxes: [gst, qst], receipt: { lang: 'both', footer: 'Hi' } })).toEqual({ language: 'en', taxes: [gst, qst], receipt: { lang: 'fr', footer: 'Hi' } })
  expect(after({ language: 'en', taxes: [gst], receipt: { lang: 'both' } })).toMatchObject({ receipt: { lang: 'en' } })
  expect(after({ language: 'en', taxes: [gst, qst], receipt: { lang: 'en' } })).toMatchObject({ receipt: { lang: 'en' } })
})

it('imports add-ons with the categories they go with', async () => {
  const { catalogService } = await import('../src/main/services/catalog')
  const { testCtx } = await import('./helpers')
  const s = catalogService(testCtx())
  s['catalog.importCsv']({ csv: 'category,name,addon\nNails,Chrome,Hands|Feet\nWax,Brazilian,yes\nHands,Manicure,no' })
  const { items, categories } = s['catalog.list']({}), by = (n: string) => items.find((i) => i.name === n)!
  expect(by('Chrome').addonWith.map((id) => categories.find((c) => c.id === id)?.name)).toEqual(['Hands', 'Feet'])
  expect([by('Brazilian').addon, by('Brazilian').addonWith, by('Manicure').addon]).toEqual([true, [], false])
})

it('puts services on a shared card, from a spreadsheet or by hand', async () => {
  const { catalogService } = await import('../src/main/services/catalog')
  const { testCtx } = await import('./helpers')
  const s = catalogService(testCtx()), one = () => s['catalog.list']({}).items[0]
  s['catalog.importCsv']({ csv: 'name,price,card,card_fr,option,option_fr\nColor Change - Hands,15,Color Change,Changement,Hands,Mains' })
  const card = { name: 'Color Change', nameFr: 'Changement', option: 'Hands', optionFr: 'Mains' }
  expect(one().card).toEqual(card)
  s['catalog.importCsv']({ csv: 'name,price\nColor Change - Hands,16' }) // no such column: kept
  expect(one()).toMatchObject({ priceCents: 1600, card })
  expect(() => s['catalog.saveItem']({ id: one().id, name: one().name, kind: 'service', card: { ...card, option: '', optionFr: '' } })).toThrow(/card name and a choice/)
  s['catalog.saveItem']({ id: one().id, name: one().name, kind: 'service', card: null })
  expect(one().card).toBeNull()
})
