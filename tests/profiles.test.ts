import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadProfiles } from '../src/main/services/profiles'

describe('profiles', () => {
  it('ships the blank store and Amy Ongles Spa with only what its website says', () => {
    const [blank, amy] = loadProfiles()
    expect(blank.id).toBe('default')
    expect(amy.id).toBe('amy-ongles-spa')
    expect(amy.settings.store).toMatchObject({ name: 'Amy Ongles Spa', phone: '(514) 630-5999' })
    expect(amy.province).toBe('QC')
    const items = amy.categories.flatMap((c) => c.items)
    expect(items.every((i) => i.priceCents! > 0 && i.name && i.nameFr)).toBe(true)
    expect(items).toHaveLength(52)
    expect(new Set(items.map((i) => i.name)).size).toBe(52)
    expect(items.find((i) => i.name === 'Acrylic Full Set')).toMatchObject({ priceCents: 5500, priceFrom: true })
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
