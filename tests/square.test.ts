import { describe, expect, it, vi } from 'vitest'
import { appointmentAdapters } from '../src/main/adapters/appointments'
import type { AdapterEnv } from '../src/main/adapters/types'

const square = appointmentAdapters.square
const booking = (id: string, status = 'ACCEPTED') => ({ id, status, start_at: '2026-03-02T15:00:00Z', customer_id: 'C1', customer_note: 'red please', appointment_segments: [{ duration_minutes: 45, service_variation_id: 'V1', team_member_id: 'T1' }] })
function fake(over: Record<string, (url: URL) => unknown> = {}) {
  const calls: { method: string; path: string; headers: Record<string, string> }[] = []
  const routes: Record<string, (url: URL) => unknown> = {
    '/v2/locations': () => ({ locations: [{ id: 'OLD', status: 'INACTIVE', name: 'Old' }, { id: 'L1', status: 'ACTIVE', name: 'Main' }] }),
    '/v2/bookings': (u) => (u.searchParams.get('cursor') ? { bookings: [booking('B2', 'CANCELLED_BY_SELLER')] } : { bookings: [booking('B1')], cursor: 'next' }),
    '/v2/customers/bulk-retrieve': () => ({ responses: { C1: { customer: { given_name: 'Ana', family_name: 'Roy', phone_number: '555' } } } }),
    '/v2/catalog/batch-retrieve': () => ({ objects: [{ id: 'V1', item_variation_data: { item_id: 'I1', name: 'Regular', price_money: { amount: 3500 } } }], related_objects: [{ id: 'I1', item_data: { name: 'Manicure' } }] }),
    '/v2/team-members/search': () => ({ team_members: [{ id: 'T1', given_name: 'Mia' }] }),
    ...over
  }
  const env: AdapterEnv = {
    config: { lang: 'en' }, secret: () => 'tok',
    fetch: vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input)
      calls.push({ method: init.method!, path: url.pathname + url.search, headers: init.headers as Record<string, string> })
      const r = routes[url.pathname]?.(url)
      return r instanceof Response ? r : new Response(JSON.stringify(r ?? {}), { status: r ? 200 : 404 })
    }) as never
  }
  return { env, calls }
}
const from = new Date('2026-03-01T00:00:00Z'), to = new Date('2026-03-16T00:00:00Z')

describe('square', () => {
  it('reads bookings, pages through them and fills in names', async () => {
    const { env, calls } = fake()
    const list = await square.fetchRange(env, from, to)
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ id: 'square:B1', status: 'booked', customerName: 'Ana Roy', customerPhone: '555', durationMin: 45, note: 'red please' })
    expect(list[0].services[0]).toMatchObject({ name: 'Manicure', priceCents: 3500, staffName: 'Mia', externalId: 'V1', staffExternalId: 'T1' })
    expect(list[1].status).toBe('cancelled')
    expect(calls[1].path).toContain('location_id=L1')
    expect(calls[1].headers['Square-Version']).toBe('2025-01-23')
    // Read-only: the only POSTs are bulk reads.
    expect(calls.filter((c) => c.method === 'POST').every((c) => /retrieve|search/.test(c.path))).toBe(true)
  })
  it('splits ranges longer than 31 days', async () => {
    const { env, calls } = fake({ '/v2/bookings': () => ({}) })
    await square.fetchRange(env, from, new Date(from.getTime() + 40 * 86_400_000))
    expect(calls.filter((c) => c.path.startsWith('/v2/bookings'))).toHaveLength(2)
  })
  it('still lists appointments when names are not allowed', async () => {
    const no = () => new Response('{}', { status: 403 })
    const { env } = fake({ '/v2/customers/bulk-retrieve': no, '/v2/catalog/batch-retrieve': no, '/v2/team-members/search': no })
    const list = await square.fetchRange(env, from, to)
    expect(list[0]).toMatchObject({ customerName: '', durationMin: 45 })
    expect(list[0].services[0]).toMatchObject({ name: '', priceCents: null, staffName: '' })
  })
  it('explains a bad token and tests the connection', async () => {
    await expect(square.fetchRange(fake({ '/v2/locations': () => new Response('{}', { status: 401 }) }).env, from, to)).rejects.toThrow('access token')
    expect(await square.test(fake().env)).toContain('Main')
  })
})
