import { describe, expect, it } from 'vitest'
import { customersService } from '../src/main/services/customers'
import { testCtx } from './helpers'
import { addSale } from './sales-fixture'

describe('customers', () => {
  it('searches without accents, by phone digits and email', () => {
    const s = customersService(testCtx())
    s['customers.save']({ name: 'Hélène Côté', phone: '(514) 555-1234', email: 'hc@example.com' })
    s['customers.save']({ name: 'Bob' })
    const find = (query: string) => s['customers.search']({ query }).map((c) => c.name)
    expect(find('helene cote')).toEqual(['Hélène Côté'])
    expect(find('5551234')).toEqual(['Hélène Côté'])
    expect(find('HC@EX')).toEqual(['Hélène Côté'])
    expect(find('zzz')).toEqual([])
    expect(find('')).toHaveLength(2)
  })
  it('computes visits and spending net of refunds', () => {
    const ctx = testCtx(), s = customersService(ctx)
    const c = s['customers.save']({ name: 'Ann', birthday: '02-29' })
    const sale = addSale(ctx, { customerId: c.id, at: '2026-12-01T10:00:00.000Z', lines: [{ name: 'Mani', net: 2000 }] })
    addSale(ctx, { customerId: c.id, type: 'refund', refundOf: sale, at: '2026-12-02T10:00:00.000Z', lines: [{ name: 'Mani', net: 1000 }] })
    const got = s['customers.get']({ id: c.id })
    expect(got.customer).toMatchObject({ visits: 1, spentCents: 1050, lastVisitAt: '2026-12-01T10:00:00.000Z' })
    expect(got.sales.map((x) => x.type)).toEqual(['refund', 'sale'])
  })
  it('updates partially, validates and archives', () => {
    const s = customersService(testCtx())
    const c = s['customers.save']({ name: 'Ann', phone: '1', externalId: 'sq1' })
    expect(s['customers.save']({ id: c.id, name: 'Anne' })).toMatchObject({ name: 'Anne', phone: '1', externalId: 'sq1' })
    expect(() => s['customers.save']({ name: 'Other', externalId: 'sq1' })).toThrow(/already linked/)
    expect(() => s['customers.save']({ name: 'x', birthday: '02-30' })).toThrow(/month-day/)
    s['customers.archive']({ id: c.id })
    expect(s['customers.search']({ query: '' })).toEqual([])
  })
})
