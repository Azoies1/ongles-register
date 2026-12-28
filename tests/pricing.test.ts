import { describe, expect, it } from 'vitest'
import { allocate, cashPart, priceTicket, roundCash, splitTips } from '../src/shared/pricing'
import { money, parseMoney } from '../src/shared/format'
import { merge } from '../src/shared/defaults'
import { provinces } from '../src/shared/regions'
import type { TicketLine } from '../src/shared/types'
const L = (p: Partial<TicketLine>): TicketLine => ({ id: Math.random() + '', kind: 'service', itemId: null, name: 'x', qty: 1, unitCents: 0, taxIds: ['gst', 'qst'], discount: null, staffId: null, note: '', giftCode: null, ...p })
const qc = provinces[0].taxes
describe('pricing', () => {
  it('computes GST and QST side by side', () => {
    const t = priceTicket({ lines: [L({ unitCents: 10000 })], discount: null }, qc)
    expect(t.taxes.map((x) => x.cents)).toEqual([500, 998]); expect(t.totalCents).toBe(11498)
  })
  it('line parts always add up to the totals', () => {
    for (let n = 0; n < 500; n++) {
      const lines = Array.from({ length: 1 + (n % 7) }, () => L({ unitCents: Math.floor(Math.random() * 9999), qty: 1 + Math.floor(Math.random() * 3), kind: Math.random() < 0.15 ? 'giftcard' : 'service', discount: Math.random() < 0.3 ? { type: 'percent', value: 15, reason: '' } : null }))
      const t = priceTicket({ lines, discount: { type: 'amount', value: Math.floor(Math.random() * 5000), reason: '' } }, qc)
      expect(t.lines.reduce((a, l) => a + l.netCents + l.taxCents, 0)).toBe(t.totalCents)
      expect(t.subtotalCents - t.discountCents).toBe(t.netCents)
      expect(t.lines.every((l) => l.netCents >= 0)).toBe(true)
    }
  })
  it('never taxes or discounts gift cards', () => {
    const t = priceTicket({ lines: [L({ kind: 'giftcard', unitCents: 5000 })], discount: { type: 'percent', value: 50, reason: '' } }, qc)
    expect(t.totalCents).toBe(5000)
  })
  it('caps discounts at the price', () => expect(priceTicket({ lines: [L({ unitCents: 500 })], discount: { type: 'amount', value: 900, reason: '' } }, qc).totalCents).toBe(0))
  it('allocates and rounds', () => { expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]); expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]); expect([1, 2, 3, 7, 8].map((c) => roundCash(c, true))).toEqual([0, 0, 5, 5, 10]) })
  it('takes off the bill what a cash part collects', () => {
    expect([cashPart(5749, 0, 11498, true), cashPart(2587, 0, 5174, true), cashPart(2587, 101, 5174, true)]).toEqual([5750, 2585, 2589])
    expect([cashPart(5174, 0, 5174, true), cashPart(5003, 0, 5004, true), cashPart(2587, 0, 5174, false)]).toEqual([5174, 5004, 2587])
  })
  it('splits tips by work done', () => expect(splitTips(1000, [{ staffId: 'a', staffName: 'A', netCents: 3000 }, { staffId: 'b', staffName: 'B', netCents: 1000 }], { id: 'c', name: 'C' }).map((s) => s.cents)).toEqual([750, 250]))
  it('reads and writes money', () => { expect(parseMoney('12,5')).toBe(1250); expect(parseMoney('$1,200.50')).toBe(120050); expect(parseMoney('abc')).toBeNull(); expect(money(123456, 'fr')).toBe('1\u00a0234,56\u00a0$'); expect(money(-5)).toBe('-$0.05') })
  it('merges without touching the prototype', () => { merge({ a: 1 }, JSON.parse('{"__proto__":{"bad":1}}')); expect(({} as Record<string, unknown>).bad).toBeUndefined() })
})
