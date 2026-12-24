import type { Appointment } from '@shared/types'
import type { AdapterEnv, AppointmentAdapter } from '../types'

/** Read-only: this file only ever reads from Square (the POSTs are Square's way of asking for many records). */
const BASE = 'https://connect.squareup.com/v2'
const VERSION = '2025-01-23'
const WINDOW_MS = 31 * 86_400_000

const say = (env: AdapterEnv, en: string, fr: string): string => (env.config.lang === 'fr' ? fr : env.config.lang === 'en' ? en : `${en} / ${fr}`)

/* eslint-disable @typescript-eslint/no-explicit-any */
async function call(env: AdapterEnv, path: string, body?: unknown): Promise<any> {
  const token = (env.secret('accessToken') ?? '').trim()
  if (!token) throw new Error(say(env, 'Enter the Square access token in Settings first.', 'Entrez d’abord le jeton d’accès Square dans les Réglages.'))
  let res: Response
  try {
    res = await env.fetch(BASE + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Square-Version': VERSION, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12_000)
    })
  } catch {
    throw new Error(say(env, 'Could not reach Square. Check the internet connection; the last appointments stay on screen.', 'Impossible de joindre Square. Vérifiez la connexion Internet; les derniers rendez-vous restent affichés.'))
  }
  if (res.status === 401) throw new Error(say(env, 'Square refused the access token. Copy it again from the Square Developer page.', 'Square a refusé le jeton d’accès. Copiez-le de nouveau à partir de la page Développeur de Square.'))
  if (res.status === 403) throw new Error(say(env, 'This Square token is not allowed to read appointments. Give it the appointments permission.', 'Ce jeton Square n’a pas le droit de lire les rendez-vous. Accordez-lui l’autorisation des rendez-vous.'))
  if (!res.ok) throw new Error(say(env, `Square answered with error ${res.status}. It will be tried again.`, `Square a répondu avec l’erreur ${res.status}. Un nouvel essai aura lieu.`))
  return res.json()
}

async function locations(env: AdapterEnv): Promise<{ id: string; name: string; status: string }[]> {
  return (await call(env, '/locations')).locations ?? []
}
async function locationId(env: AdapterEnv): Promise<string> {
  const chosen = (env.config.locationId ?? '').trim()
  if (chosen) return chosen
  const first = (await locations(env)).find((l) => l.status === 'ACTIVE')
  if (!first) throw new Error(say(env, 'No active location was found in Square.', 'Aucun établissement actif n’a été trouvé dans Square.'))
  return first.id
}

const chunk = <X>(list: X[], size: number): X[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))
const unique = (list: unknown[]): string[] => [...new Set(list.filter((x): x is string => typeof x === 'string' && !!x))]
const full = (...parts: (string | undefined)[]): string => parts.filter(Boolean).join(' ')
/** Names are nice to have: a missing permission must never stop the appointments from showing. */
const optional = async (work: () => Promise<void>): Promise<void> => { try { await work() } catch { /* blank names */ } }

const statuses: Record<string, Appointment['status']> = { PENDING: 'pending', ACCEPTED: 'booked', CANCELLED_BY_CUSTOMER: 'cancelled', CANCELLED_BY_SELLER: 'cancelled', DECLINED: 'cancelled', NO_SHOW: 'no_show' }

export const square: AppointmentAdapter = {
  info: {
    id: 'square', name: 'Square Appointments',
    fields: [
      { key: 'locationId', label: 'Location ID (optional)', labelFr: 'ID de l’établissement (facultatif)', secret: false, help: 'Leave blank to use your first active location.', helpFr: 'Laissez vide pour utiliser votre premier établissement actif.' },
      { key: 'accessToken', label: 'Access token', labelFr: 'Jeton d’accès', secret: true, help: 'From developer.squareup.com, production tab.', helpFr: 'Sur developer.squareup.com, onglet Production.' }
    ]
  },

  async fetchRange(env, from, to) {
    const location = await locationId(env)
    const bookings = new Map<string, any>()
    for (let a = from.getTime(); a < to.getTime(); a += WINDOW_MS) {
      const range = { location_id: location, start_at_min: new Date(a).toISOString(), start_at_max: new Date(Math.min(a + WINDOW_MS, to.getTime())).toISOString(), limit: '100' }
      let cursor = ''
      for (let page = 0; ; page++) {
        // Better to fail and keep the old list than to silently drop appointments.
        if (page >= 100) throw new Error('Square: too many pages')
        const body = await call(env, `/bookings?${new URLSearchParams(cursor ? { ...range, cursor } : range)}`)
        for (const b of body.bookings ?? []) bookings.set(b.id, b)
        cursor = body.cursor ?? ''
        if (!cursor) break
      }
    }
    const list = [...bookings.values()]
    const segments = list.flatMap((b) => (b.appointment_segments ?? []) as any[])

    const customers = new Map<string, { name: string; phone: string }>()
    await optional(async () => {
      for (const ids of chunk(unique(list.map((b) => b.customer_id)), 100)) {
        const body = await call(env, '/customers/bulk-retrieve', { customer_ids: ids })
        for (const [id, r] of Object.entries<any>(body.responses ?? {})) if (r.customer) customers.set(id, { name: full(r.customer.given_name, r.customer.family_name), phone: r.customer.phone_number ?? '' })
      }
    })

    const services = new Map<string, { name: string; priceCents: number | null }>()
    await optional(async () => {
      for (const ids of chunk(unique(segments.map((s) => s.service_variation_id)), 500)) {
        const body = await call(env, '/catalog/batch-retrieve', { object_ids: ids, include_related_objects: true })
        const items = new Map<string, string>((body.related_objects ?? []).map((o: any) => [o.id, o.item_data?.name ?? '']))
        for (const o of body.objects ?? []) {
          const v = o.item_variation_data
          if (!v) continue
          const item = items.get(v.item_id) ?? ''
          const variation = v.name && v.name !== 'Regular' && v.name !== item ? v.name : ''
          services.set(o.id, { name: item && variation ? `${item} (${variation})` : item || variation, priceCents: typeof v.price_money?.amount === 'number' ? v.price_money.amount : null })
        }
      }
    })

    const team = new Map<string, string>()
    const wanted = unique(segments.map((s) => s.team_member_id))
    await optional(async () => {
      if (!wanted.length) return
      let cursor: string | undefined
      for (let page = 0; page < 10; page++) {
        const body = await call(env, '/team-members/search', { limit: 200, ...(cursor ? { cursor } : {}) })
        for (const m of body.team_members ?? []) team.set(m.id, full(m.given_name, m.family_name))
        cursor = body.cursor
        if (!cursor) break
      }
    })
    for (const id of wanted.filter((x) => !team.has(x))) {
      await optional(async () => {
        const m = (await call(env, `/team-members/${encodeURIComponent(id)}`)).team_member
        if (m) team.set(id, full(m.given_name, m.family_name))
      })
    }

    return list.map((b) => {
      const parts = (b.appointment_segments ?? []) as any[]
      const customer = customers.get(b.customer_id)
      return {
        id: `square:${b.id}`, provider: 'square', startAt: new Date(b.start_at).toISOString(),
        durationMin: parts.reduce((a, s) => a + (s.duration_minutes ?? 0), 0),
        status: statuses[b.status] ?? 'pending',
        customerExternalId: b.customer_id ?? null, customerName: customer?.name ?? '', customerPhone: customer?.phone ?? '',
        note: [b.customer_note, b.seller_note].filter(Boolean).join('\n'),
        services: parts.map((s) => ({
          externalId: s.service_variation_id ?? null, name: services.get(s.service_variation_id)?.name ?? '', priceCents: services.get(s.service_variation_id)?.priceCents ?? null,
          staffExternalId: s.team_member_id ?? null, staffName: team.get(s.team_member_id) ?? '', durationMin: s.duration_minutes ?? 0
        }))
      }
    })
  },

  async test(env) {
    const all = await locations(env)
    const id = await locationId(env)
    const location = all.find((l) => l.id === id)
    if (!location) throw new Error(say(env, 'Square works, but that location ID was not found. Leave it blank or copy it again.', 'Square fonctionne, mais cet ID d’établissement est introuvable. Laissez-le vide ou copiez-le de nouveau.'))
    await call(env, `/bookings?${new URLSearchParams({ location_id: id, limit: '1' })}`)
    return say(env, `Connected to Square (${location.name}).`, `Connecté à Square (${location.name}).`)
  }
}
