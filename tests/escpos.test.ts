import { describe, expect, it } from 'vitest'
import { clean, encode, EscPos, wrap } from '../src/main/adapters/printers/escpos'
import { receiptBytes, shiftBytes } from '../src/main/adapters/printers/layout'
import { defaultSettings, merge } from '../src/shared/defaults'
import { provinces } from '../src/shared/regions'
import type { Sale, ShiftReport } from '../src/shared/types'

const settings = merge(defaultSettings, { taxes: provinces[0].taxes.map((t) => ({ ...t, number: `REG-${t.id}` })), store: { name: 'Test Salon' }, receipt: { lang: 'fr' } })
const text = (b: Buffer): string => b.toString('latin1')
const sale = {
  id: 's', number: 42, type: 'sale', refundOf: null, refundOfNumber: null, cashierName: 'Lé', customerName: 'Eve\x1b\x70\x00', createdAt: '2026-03-02T15:00:00.000Z',
  subtotalCents: 5000, discountCents: 500, taxCents: 674, totalCents: 5174, tipCents: 500, roundingCents: 1,
  taxes: [{ taxId: 'gst', name: 'GST', nameFr: 'TPS', ratePpm: 50_000, cents: 225 }],
  lines: [{ name: 'Manicure', nameEn: 'Manicure', nameFr: 'Manucure', qty: 1, unitCents: 5000, grossCents: 5000, discountCents: 500, staffName: 'Mia', kind: 'service', giftCode: null }],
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
  it('prints a receipt in one language, without who did the work', () => {
    const o = { reprint: true, practice: true, giftBalances: { 'GC-1': 826 } }
    const fr = text(receiptBytes(sale, settings, o)), en = text(receiptBytes(sale, merge(settings, { receipt: { lang: 'en' } }), o))
    for (const s of ['Test Salon', 'No 42', 'Manucure', 'TPS 5 %', 'REG-gst', 'TOTAL', 'Pourboire', '**** 1234', 'Monnaie', 'GC-1', '8,26 $', 'COPIE', 'PRATIQUE', 'Merci']) expect(fr).toContain(s)
    for (const s of ['Manicure', 'GST 5%', 'Tip', 'Change', '$8.26', 'COPY', 'PRACTICE', 'Thank you']) { expect(en).toContain(s); expect(fr).not.toContain(s) }
    for (const out of [fr, en]) { expect(out).not.toMatch(/Mia|L\xe9|Served|Servi/); expect(out).not.toContain('\x1b\x70') }
  })
  it('translates what the register names itself and keeps a name typed by hand', () => {
    const line = (l: object): string => text(receiptBytes({ ...sale, lines: [{ ...sale.lines[0], nameEn: null, nameFr: null, ...l }] } as Sale, settings))
    expect(line({ kind: 'giftcard', name: 'Gift card' })).toContain('Carte-cadeau')
    expect(line({ kind: 'custom', name: 'Other' })).toContain('Autre')
    expect(line({ kind: 'custom', name: 'Strass' })).toContain('Strass')
    expect(line({ name: 'Glitter', nameEn: 'Glitter', nameFr: '' })).toContain('Glitter')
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
