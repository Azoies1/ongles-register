import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadProfiles } from '../src/main/services/profiles'
import { priceTicket } from '../src/shared/pricing'

describe('profiles', () => {
  it('ships the blank store and Amy Ongles Spa with only what its website says', () => {
    const [blank, amy] = loadProfiles()
    expect(blank.id).toBe('default')
    expect(amy.id).toBe('amy-ongles-spa')
    expect(amy.settings.store).toMatchObject({ name: 'Amy Ongles Spa', phone: '(514) 630-5999' })
    expect(amy.province).toBe('QC')
    const items = amy.categories.flatMap((c) => c.items)
    expect(items.every((i) => i.priceCents === null && i.name && i.nameFr)).toBe(true)
    expect(priceTicket({ lines: [], discount: null }, []).totalCents).toBe(0)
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
