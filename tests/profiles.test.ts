import { addProfile, allProfiles, toProfile } from '../src/main/services/profiles'
import { authService } from '../src/main/services/auth'
import { catalogService } from '../src/main/services/catalog'
import { createContext } from '../src/main/context'
import { openDb } from '../src/main/db'
import { findRegion, provinces, states, taxesFor } from '../src/shared/regions'
import { testPlatform } from './helpers'
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadProfiles } from '../src/main/services/profiles'

describe('profiles', () => {
  it('ships the blank store and Amy Ongles Spa with only what its website says', () => {
    const [blank, amy, salon] = loadProfiles()
    expect(salon.categories.flatMap((c) => c.items).every((i) => i.priceCents === null)).toBe(true)
    expect(blank.id).toBe('default')
    expect(amy.id).toBe('amy-ongles-spa')
    expect(amy.settings.store).toMatchObject({ name: 'Amy Ongles Spa', phone: '(514) 630-5999' })
    expect(amy.province).toBe('QC')
    const items = amy.categories.flatMap((c) => c.items)
    expect(items.every((i) => i.priceCents! > 0 && i.name && i.nameFr)).toBe(true)
    expect(items).toHaveLength(52)
    expect(new Set(items.map((i) => i.name)).size).toBe(52)
    expect(items.find((i) => i.name === 'Acrylic Full Set')).toMatchObject({ priceCents: 5500, priceFrom: true })
    // the store's own Square page
    expect(items.find((i) => i.name === 'Gel X')?.priceCents).toBe(6000)
    expect(items.find((i) => i.name === 'Lash Lift')?.priceCents).toBe(4000)
    const amyItems = amy.categories.map((c) => c.items.filter((i) => !i.addon))
    expect(amyItems.map((l) => new Set(l.map((i) => i.card?.name ?? i.name)).size)).toEqual([6, 4, 9, 3, 1, 1, 3, 1])
    // no two buttons of a card read the same, in either language
    for (const l of amyItems) for (const k of ['option', 'optionFr'] as const) { const seen = l.filter((i) => i.card).map((i) => `${i.card!.name}/${i.card![k]}`); expect(new Set(seen).size).toBe(seen.length) }
    expect(items.filter((i) => i.addon).map((i) => i.name).sort()).toEqual(['Brazilian', 'Chrome', 'Diamond Cateye', 'French Tip', 'Nail removal', 'Ombre'])
  })
  it('skips broken files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prof-'))
    writeFileSync(join(dir, 'a.json'), '{nope')
    writeFileSync(join(dir, 'b.json'), '{"id":"b"}')
    writeFileSync(join(dir, 'c.json'), '{"id":"c","label":"C","description":"","settings":{},"categories":[]}')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(loadProfiles(dir).map((p) => p.id)).toEqual(['c'])
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})

describe('regions', () => {
  it('has all of Canada and the United States', () => {
    expect(provinces).toHaveLength(13)
    expect(states).toHaveLength(51)
    expect(new Set([...provinces, ...states].map((r) => r.code)).size).toBe(64)
    expect([...provinces, ...states].flatMap((r) => r.taxes).every((t) => Number.isInteger(t.ratePpm) && t.ratePpm <= 150_000)).toBe(true)
    expect(states.filter((s) => !s.taxes.length).map((s) => s.code)).toEqual(['DE', 'MT', 'NH', 'OR'])
    expect(findRegion('NY')).toMatchObject({ country: 'US', region: { taxes: [{ ratePpm: 40_000 }] } })
  })
  it('ticks a tax only on what it applies to', () => {
    const bc = findRegion('BC')!.region.taxes
    expect(taxesFor(bc, 'service')).toEqual(['gst'])
    expect(taxesFor(bc, 'product')).toEqual(['gst', 'pst'])
  })
})

describe('store files', () => {
  it('carries a store to another register, and survives an update of the app', async () => {
    const saved: string[] = []
    const one = createContext(openDb(':memory:'), testPlatform({ saveFile: async (_n, c) => { saved.push(c); return 'x' } }))
    const taxes = findRegion('NY')!.region.taxes.map((t) => ({ ...t, ratePpm: 88_750 }))
    authService(one)['setup.complete']({ profileId: 'default', ownerName: 'A', ownerPin: '1234', importCatalog: true, settings: { store: { name: 'Café Été', country: 'US' }, taxes },
      categories: [{ name: 'Hair', nameFr: '', color: '#112233', items: [{ name: 'Cut', nameFr: '', kind: 'service', priceCents: 4000, priceFrom: true }, { name: 'Wash', nameFr: '', kind: 'service', priceCents: null, addon: true, addonWith: ['Colour'] }, { name: 'Gel', nameFr: '', kind: 'product', priceCents: 900 }] }, { name: 'Colour', nameFr: '', color: '#445566', items: [{ name: 'Roots', nameFr: '', kind: 'service', priceCents: 5000, card: { name: 'Colour', nameFr: '', option: 'Roots', optionFr: '' } }] }] })
    one.updateSettings({ backup: { folder: '/Volumes/KEY' } })
    const cat = catalogService(one)
    expect(cat['catalog.list']({}).items.map((i) => [i.name, i.taxIds])).toEqual(expect.arrayContaining([['Cut', []], ['Wash', []], ['Gel', ['sales-tax']], ['Roots', []]]))
    await authService(one)['profile.export']()
    expect(saved[0]).not.toMatch(/KEY|setupDone|1234/)

    const platform = testPlatform(), path = join(platform.dataDir, 'incoming.json')
    writeFileSync(path, saved[0])
    const p = addProfile(platform.dataDir, path)!
    expect(p.id).toBe('my-cafe-ete')
    expect(allProfiles(platform.dataDir).map((x) => x.id)).toEqual(['default', 'my-cafe-ete', 'amy-ongles-spa', 'nail-salon'])
    const two = createContext(openDb(':memory:'), platform)
    authService(two)['setup.complete']({ profileId: p.id, ownerName: 'B', ownerPin: '1234', importCatalog: true, settings: {} })
    expect(two.settings()).toMatchObject({ store: { country: 'US', name: 'Café Été' }, taxes: [{ ratePpm: 88_750 }], backup: { folder: null } })
    const copy = catalogService(two)['catalog.list']({})
    expect(toProfile(two.settings(), copy.categories, copy.items).categories).toEqual(JSON.parse(saved[0]).categories)
    writeFileSync(path, '{"id":"x"}')
    expect(addProfile(platform.dataDir, path)).toBeNull()
  })
})
