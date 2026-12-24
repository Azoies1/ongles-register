import { taxesFor } from '@shared/regions'
import type { Handlers } from '@shared/api'
import { dayRange } from '@shared/format'
import type { Appointment, Item, ItemKind, Ticket, TicketLine } from '@shared/types'
import { AppError, type Ctx } from '../context'
import { appointmentAdapters } from '../adapters/appointments'
import { terminalFor } from '../adapters/terminals'
import type { AdapterEnv } from '../adapters/types'

const text = (ctx: Ctx, en: string, fr: string): string => (ctx.settings().language === 'fr' ? fr : en)
const getKv = (ctx: Ctx, key: string): string | null => (ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null
const setKv = (ctx: Ctx, key: string, value: string): void => {
  ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

function environment(ctx: Ctx, provider: string): AdapterEnv {
  return {
    config: { ...ctx.settings().appointments.config, lang: ctx.settings().language },
    secret: (key) => ctx.secret(`appointments.${provider}.${key}`),
    fetch: (...args) => fetch(...args)
  }
}

type SyncResult = { ok: boolean; message: string }
const running = new WeakMap<Ctx, Promise<SyncResult>>()

/** Yesterday through two weeks ahead. A failure keeps what we already have. */
function sync(ctx: Ctx): Promise<SyncResult> {
  let job = running.get(ctx)
  if (!job) {
    job = doSync(ctx).finally(() => running.delete(ctx))
    running.set(ctx, job)
  }
  return job
}

async function doSync(ctx: Ctx): Promise<SyncResult> {
  if (ctx.practice) return { ok: true, message: text(ctx, 'Practice mode: these are pretend appointments.', 'Mode pratique : ce sont des rendez-vous fictifs.') }
  const provider = ctx.settings().appointments.provider
  const adapter = appointmentAdapters[provider]
  if (!adapter) return { ok: false, message: text(ctx, 'No appointment system is set up. The owner can add one in Settings.', 'Aucun système de rendez-vous n’est configuré. Le propriétaire peut en ajouter un dans les Réglages.') }
  const now = new Date()
  const { from, to } = dayRange(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1), 16)
  let result: SyncResult
  try {
    const list = await adapter.fetchRange(environment(ctx, provider), new Date(from), new Date(to))
    ctx.db.transaction(() => {
      const upsert = ctx.db.prepare('INSERT INTO appointments (id, start_at, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET start_at = excluded.start_at, json = excluded.json')
      for (const a of list) upsert.run(a.id, a.startAt, JSON.stringify({ ...a, ticketId: null, saleId: null }))
      const keep = new Set(list.map((a) => a.id))
      const future = ctx.db.prepare(`SELECT id FROM appointments WHERE start_at >= ? AND start_at < ? AND sale_id IS NULL
        AND (ticket_id IS NULL OR ticket_id NOT IN (SELECT id FROM tickets))`).all(ctx.now(), to) as { id: string }[]
      const drop = ctx.db.prepare('DELETE FROM appointments WHERE id = ?')
      for (const row of future) if (!keep.has(row.id)) drop.run(row.id)
      setKv(ctx, 'appointments.syncedAt', ctx.now())
      setKv(ctx, 'appointments.error', '')
    })()
    result = { ok: true, message: text(ctx, 'Appointments are up to date.', 'Les rendez-vous sont à jour.') }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    setKv(ctx, 'appointments.error', message)
    result = { ok: false, message }
  }
  ctx.emit('appointments', null)
  return result
}

/** Runs now, then every few minutes. Returns a function that stops it. */
export function startAppointmentSync(ctx: Ctx): () => void {
  let timer: NodeJS.Timeout | undefined, stopped = false
  const tick = async (): Promise<void> => {
    try {
      if (!ctx.practice && appointmentAdapters[ctx.settings().appointments.provider]) await sync(ctx)
    } catch (e) {
      console.error('appointment sync', e)
    }
    if (stopped) return
    timer = setTimeout(tick, Math.max(1, ctx.settings().appointments.syncMinutes || 5) * 60_000)
    timer.unref()
  }
  void tick()
  return () => { stopped = true; clearTimeout(timer) }
}

/** Made-up appointments for practice mode, built from the store's own staff and services. */
function samples(ctx: Ctx): Appointment[] {
  const staff = ctx.db.prepare('SELECT name, external_id FROM staff WHERE active = 1 ORDER BY created_at').all() as { name: string; external_id: string | null }[]
  const items = ctx.db.prepare(`SELECT ${ctx.settings().language === 'fr' ? "COALESCE(NULLIF(name_fr, ''), name)" : 'name'} AS name, price_cents, duration_min FROM items WHERE active = 1 AND kind = 'service' ORDER BY sort, name LIMIT 4`).all() as { name: string; price_cents: number | null; duration_min: number | null }[]
  const today = new Date()
  return [[10, 0, 'Marie'], [13, 30, 'Sophie'], [16, 0, 'Julie']].map(([hour, minute, name], i) => {
    const item = items[i % Math.max(1, items.length)] ?? { name: 'Service', price_cents: 3500, duration_min: 45 }
    const person = staff[i % Math.max(1, staff.length)]
    const durationMin = item.duration_min ?? 45
    return {
      id: `practice:${i + 1}`, provider: 'practice', status: 'booked', durationMin,
      startAt: new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour as number, minute as number).toISOString(),
      customerExternalId: null, customerName: `${name} (${text(ctx, 'practice', 'pratique')})`, customerPhone: '', note: '',
      services: [{ externalId: null, name: item.name, priceCents: item.price_cents, staffExternalId: person?.external_id ?? null, staffName: person?.name ?? '', durationMin }],
      ticketId: null, saleId: null
    }
  })
}

type Row = { json: string; ticket_id: string | null; sale_id: string | null }
/** The links come from the columns; a ticket that was thrown away no longer counts. */
const select = `SELECT a.json AS json, t.id AS ticket_id, COALESCE(a.sale_id, s.id) AS sale_id FROM appointments a
  LEFT JOIN tickets t ON t.id = a.ticket_id LEFT JOIN sales s ON s.ticket_id = a.ticket_id`
const fromRow = (r: Row): Appointment => ({ ...(JSON.parse(r.json) as Appointment), ticketId: r.ticket_id, saleId: r.sale_id })

type ItemRow = { id: string; kind: ItemKind; name: string; name_fr: string; price_cents: number | null; price_from: number; tax_ids: string; external_id: string | null }
const same = (a: string, b: string): boolean => !!a.trim() && a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()

function lines(ctx: Ctx, a: Appointment): TicketLine[] {
  const items = ctx.db.prepare('SELECT id, kind, name, name_fr, price_cents, price_from, tax_ids, external_id FROM items WHERE active = 1').all() as ItemRow[]
  const staff = ctx.db.prepare('SELECT id, name, external_id FROM staff WHERE active = 1').all() as { id: string; name: string; external_id: string | null }[]
  return a.services.map((s) => {
    const item = items.find((i) => !!s.externalId && i.external_id === s.externalId) ?? items.find((i) => same(i.name, s.name) || same(i.name_fr, s.name))
    const person = staff.find((p) => !!s.staffExternalId && p.external_id === s.staffExternalId) ?? staff.find((p) => same(p.name, s.staffName))
    const price = item?.price_cents ?? s.priceCents
    const french = ctx.settings().language === 'fr'
    return {
      id: ctx.id(), kind: item?.kind ?? 'custom', itemId: item?.id ?? null,
      name: (item && ((french && item.name_fr) || item.name)) || s.name || text(ctx, 'Service', 'Service'),
      qty: 1, unitCents: price ?? 0,
      taxIds: item ? (JSON.parse(item.tax_ids) as Item['taxIds']) : taxesFor(ctx.settings().taxes, 'service'),
      discount: null, staffId: person?.id ?? null, note: price == null || item?.price_from ? text(ctx, 'Check price', 'Vérifier le prix') : '', giftCode: null
    }
  })
}

function customerId(ctx: Ctx, a: Appointment): string | null {
  if (!a.customerExternalId) return null
  const found = ctx.db.prepare('SELECT id FROM customers WHERE external_id = ?').get(a.customerExternalId) as { id: string } | undefined
  if (found) return found.id
  if (!a.customerName) return null
  const id = ctx.id()
  ctx.db.prepare('INSERT INTO customers (id, name, phone, external_id, created_at) VALUES (?, ?, ?, ?, ?)').run(id, a.customerName, a.customerPhone, a.customerExternalId, ctx.now())
  return id
}

function toTicket(ctx: Ctx, id: string): Ticket {
  return ctx.db.transaction((): Ticket => {
    if (ctx.practice) {
      const sample = samples(ctx).find((s) => s.id === id)
      if (sample) ctx.db.prepare('INSERT OR IGNORE INTO appointments (id, start_at, json) VALUES (?, ?, ?)').run(id, sample.startAt, JSON.stringify(sample))
    }
    const row = ctx.db.prepare(`${select} WHERE a.id = ?`).get(id) as Row | undefined
    if (!row) throw new AppError('NOT_FOUND', 'This appointment is no longer in the list. Refresh the appointments and try again.', 'Ce rendez-vous n’est plus dans la liste. Actualisez les rendez-vous et réessayez.')
    const a = fromRow(row)
    const paid = new AppError('CONFLICT', 'This appointment was already paid. Look for it in Sales.', 'Ce rendez-vous a déjà été payé. Cherchez-le dans les Ventes.')
    if (a.saleId) throw paid
    if (a.ticketId) {
      const t = ctx.db.prepare('SELECT json, status FROM tickets WHERE id = ?').get(a.ticketId) as { json: string; status: string }
      if (t.status !== 'open') throw paid
      return JSON.parse(t.json) as Ticket
    }
    const now = ctx.now()
    const ticket: Ticket = {
      id: ctx.id(), label: a.customerName || text(ctx, 'Appointment', 'Rendez-vous'), customerId: customerId(ctx, a), customerName: a.customerName || null,
      lines: lines(ctx, a), discount: null, note: a.note, appointmentId: a.id, createdAt: now, updatedAt: now
    }
    ctx.db.prepare('INSERT INTO tickets (id, json, created_at, updated_at) VALUES (?, ?, ?, ?)').run(ticket.id, JSON.stringify(ticket), now, now)
    ctx.db.prepare('UPDATE appointments SET ticket_id = ? WHERE id = ?').run(ticket.id, a.id)
    return ticket
  })()
}

export function appointmentsService(ctx: Ctx) {
  return {
    'appointments.list': ({ from, to }) => {
      if (ctx.practice) {
        const appointments = samples(ctx).filter((a) => a.startAt >= from && a.startAt < to).map((a) => {
          const row = ctx.db.prepare(`${select} WHERE a.id = ?`).get(a.id) as Row | undefined
          return row ? { ...a, ticketId: row.ticket_id, saleId: row.sale_id } : a
        })
        return { appointments, syncedAt: ctx.now(), error: null }
      }
      const rows = ctx.db.prepare(`${select} WHERE a.start_at >= ? AND a.start_at < ? ORDER BY a.start_at`).all(from, to) as Row[]
      return { appointments: rows.map(fromRow), syncedAt: getKv(ctx, 'appointments.syncedAt'), error: getKv(ctx, 'appointments.error') || null }
    },
    'appointments.sync': () => sync(ctx),
    'appointments.toTicket': ({ id }) => toTicket(ctx, id),
    'integrations.test': async ({ kind }) => {
      try {
        if (kind === 'terminal') {
          const { adapter, env } = terminalFor(ctx)
          return { ok: true, message: await adapter.test({ ...env, config: { ...env.config, lang: ctx.settings().language } }) }
        }
        const provider = ctx.settings().appointments.provider
        const adapter = appointmentAdapters[provider]
        if (!adapter) return { ok: false, message: text(ctx, 'Choose an appointment system first.', 'Choisissez d’abord un système de rendez-vous.') }
        if (ctx.practice) return { ok: false, message: text(ctx, 'Leave practice mode to test the connection.', 'Quittez le mode pratique pour tester la connexion.') }
        return { ok: true, message: await adapter.test(environment(ctx, provider)) }
      } catch (e) {
        if (e instanceof AppError) return { ok: false, message: text(ctx, e.en, e.fr) }
        return { ok: false, message: e instanceof Error ? e.message : String(e) }
      }
    }
  } satisfies Pick<Handlers, 'appointments.list' | 'appointments.sync' | 'appointments.toTicket' | 'integrations.test'>
}
