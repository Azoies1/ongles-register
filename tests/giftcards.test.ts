import { describe, expect, it } from 'vitest'
import { testCtx } from './helpers'
import { addGiftEntry, giftBalance, giftcardsService } from '../src/main/services/giftcards'

describe('gift cards', () => {
  const ctx = testCtx(), svc = giftcardsService(ctx)
  it('balance is the sum of entries and never goes below zero', () => {
    svc['giftcards.adjust']({ code: 'ab cd-1111', deltaCents: 5000, note: 'promo' })
    addGiftEntry(ctx, { code: 'ABCD1111', deltaCents: -1500, kind: 'redeem' })
    expect(giftBalance(ctx, 'abcd-1111')).toBe(3500)
    expect(() => svc['giftcards.adjust']({ code: 'ABCD1111', deltaCents: -3501, note: '' })).toThrow(/only has/)
    expect(giftBalance(ctx, 'ABCD1111')).toBe(3500)
    const got = svc['giftcards.get']({ code: 'abcd1111' }) as { card: object; entries: unknown[] }
    expect(got.card).toMatchObject({ issuedCents: 5000, balanceCents: 3500 })
    expect(got.entries).toHaveLength(2)
  })
  it('handles unknown and bad codes', () => {
    expect(svc['giftcards.get']({ code: 'NOPE0000' })).toBeNull()
    expect(() => svc['giftcards.adjust']({ code: 'NOPE0000', deltaCents: -1, note: '' })).toThrow(/No gift card/)
    expect(() => svc['giftcards.adjust']({ code: 'a', deltaCents: 1, note: '' })).toThrow(/not valid/)
    expect(() => svc['giftcards.adjust']({ code: 'NOPE0000', deltaCents: 0, note: '' })).toThrow(/amount/)
    expect(svc['giftcards.search']({ query: 'ab-cd' })).toHaveLength(1)
    expect(svc['giftcards.search']({ query: '%' })).toEqual([])
  })
  it('makes 12 character codes without look-alikes', () => {
    for (let i = 0; i < 50; i++) expect(svc['giftcards.newCode']()).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{12}$/)
  })
})
