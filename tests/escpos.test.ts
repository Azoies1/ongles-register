import { describe, expect, it } from 'vitest'
import { clean, encode, EscPos, wrap } from '../src/main/adapters/printers/escpos'
import { receiptBytes, shiftBytes } from '../src/main/adapters/printers/layout'
import { defaultSettings, merge } from '../src/shared/defaults'
import { provinces } from '../src/shared/regions'
import type { Sale, ShiftReport } from '../src/shared/types'

const settings = merge(defaultSettings, { taxes: provinces[0].taxes.map((t) => ({ ...t, number: `REG-${t.id}` })), store: { name: 'Test Salon' }, receipt: { lang: 'both' } })
const text = (b: Buffer): string => b.toString('latin1')
const sale = {
  id: 's', number: 42, type: 'sale', refundOf: null, refundOfNumber: null, cashierName: 'Lé', customerName: 'Eve\x1b\x70\x00', createdAt: '2026-03-02T15:00:00.000Z',
  subtotalCents: 5000, discountCents: 500, taxCents: 674, totalCents: 5174, tipCents: 500, roundingCents: 1,
  taxes: [{ taxId: 'gst', name: 'GST', nameFr: 'TPS', ratePpm: 50_000, cents: 225 }],
  lines: [{ name: 'Manicure', qty: 1, unitCents: 5000, grossCents: 5000, discountCents: 500, staffName: 'Mia', kind: 'service', giftCode: null }],
  payments: [
    { method: 'cash', amountCents: 2000, tipCents: 0, roundingCents: 1, tenderedCents: 3000, changeCents: 999, cardLast4: null, cardBrand: null, giftCode: null },
    { method: 'card', amountCents: 2000, tipCents: 500, roundingCents: 0, tenderedCents: null, changeCents: 0, cardLast4: '1234', cardBrand: 'Visa', giftCode: null },
    { method: 'giftcard', amountCents: 1174, tipCents: 0, roundingCents: 0, tenderedCents: null, changeCents: 0, cardLast4: null, cardBrand: null, giftCode: 'GC-1' }
  ]
} as unknown as Sale

describe('escpos', () => {
  it('removes control characters so text cannot command the printer', () => {
    expect(clean('a\x1bp\x00\x19\x9db\nc')).toBe('apb c')
    expect([...encode('\x1b\x1d', true)]).toEqual([])
  })
  it('encodes windows-1252, or strips accents', () => {
    expect([...encode('é’€', true)]).toEqual([0xe9, 0x92, 0x80])
    expect(encode('Éœ’ à 漢', false).toString()).toBe("Eoe' a ?")
  })
  it('wraps long names and keeps every row inside the paper', () => {
    expect(wrap('aaaa bbbb cccc', 9)).toEqual(['aaaa bbbb', 'cccc'])
    expect(wrap('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij'])
    for (const widthChars of [48, 42, 32] as const) {
      const p = new EscPos({ widthChars, codepage: 16, accents: true })
      p.row('Pose complète de faux ongles en gel avec french et décorations', '$1,234.56')
      const lines = text(p.build()).slice(5).split('\n').filter(Boolean)
      expect(lines.length).toBeGreaterThan(1)
      expect(lines[0]).toHaveLength(widthChars)
      expect(lines.every((l) => l.length <= widthChars)).toBe(true)
    }
  })
  it('sends the codepage, cut and drawer commands', () => {
    const b = new EscPos({ widthChars: 48, codepage: 16, accents: true }).drawer(1).cut().build()
    expect([...b]).toEqual([0x1b, 0x40, 0x1b, 0x74, 16, 0x1b, 0x70, 1, 25, 250, 0x1d, 0x56, 0x42, 0])
  })
  it('prints a bilingual receipt with everything on it', () => {
    const out = text(receiptBytes(sale, settings, { reprint: true, giftBalances: { 'GC-1': 826 } }))
    for (const s of ['Test Salon', 'No./No 42', 'Manicure', 'GST/TPS 5%', 'REG-gst', 'TOTAL', 'Tip/Pourboire', '**** 1234', 'Change/Monnaie', 'GC-1', '$8.26', 'reprint', 'with/avec Mia']) expect(out).toContain(s)
    expect(out).not.toContain('\x1b\x70')
    expect(out).not.toContain('PRACTICE')
  })
  it('marks refunds and practice receipts', () => {
    const out = text(receiptBytes({ ...sale, type: 'refund', refundOfNumber: 41 }, merge(settings, { receipt: { lang: 'en' } }), { practice: true }))
    expect(out).toContain('REFUND')
    expect(out).toContain('PRACTICE - NOT A RECEIPT')
  })
  it('prints a drawer report', () => {
    const report = { salesCount: 1, refundsCount: 0, refundsCents: 0, grossCents: 100, discountCents: 0, netCents: 100, giftSoldCents: 0, byTax: [], tipCents: 0, roundingCents: 0, collectedCents: 100, byMethod: [], byStaff: [] }
    const x = { shift: { number: 3, openedAt: sale.createdAt, openedBy: 'A', closedAt: null, floatCents: 10000, countedCents: null, note: '' }, moves: [], cashSalesCents: 0, cashTipsCents: 0, cashRefundsCents: 0, cashInCents: 0, cashOutCents: 0, expectedCents: 10000, differenceCents: null, report } as unknown as ShiftReport
    expect(text(shiftBytes(x, settings))).toContain('$100.00')
  })
})
