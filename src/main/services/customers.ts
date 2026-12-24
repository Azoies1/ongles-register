import type { Handlers } from '@shared/api'
import type { Customer } from '@shared/types'
import { AppError, type Ctx } from '../context'
import { saleSummaries } from './reports'

interface Row { id: string; name: string; phone: string; email: string; notes: string; birthday: string | null; external_id: string | null; created_at: string; visits: number; spent: number; last: string | null }
const toCustomer = (r: Row): Customer => ({
  id: r.id, name: r.name, phone: r.phone, email: r.email, notes: r.notes, birthday: r.birthday, externalId: r.external_id,
  visits: r.visits, spentCents: r.spent, lastVisitAt: r.last, createdAt: r.created_at
})
/** Refunds are negative sales, so the sum is already net; only real sales count as visits. */
const SELECT = `SELECT c.*, COALESCE(t.visits, 0) visits, COALESCE(t.spent, 0) spent, t.last FROM customers c LEFT JOIN (
  SELECT customer_id, SUM(type = 'sale') visits, SUM(total_cents) spent, MAX(CASE WHEN type = 'sale' THEN created_at END) last FROM sales WHERE customer_id IS NOT NULL GROUP BY customer_id
) t ON t.customer_id = c.id`

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const gone = (): AppError => new AppError('NOT_FOUND', 'That client was not found.', 'Ce client est introuvable.')
const bad = (en: string, fr: string): AppError => new AppError('INVALID', en, fr)

function one(ctx: Ctx, id: string): Customer {
  const r = ctx.db.prepare(`${SELECT} WHERE c.id = ?`).get(id) as Row | undefined
  if (!r) throw gone()
  return toCustomer(r)
}

function search(ctx: Ctx, query: string, limit = 50): Customer[] {
  const rows = ctx.db.prepare(`${SELECT} WHERE c.active = 1`).all() as Row[]
  const q = fold(String(query ?? '')).trim()
  const max = Math.max(1, Math.min(limit, 1000))
  const recent = (r: Row): string => (r.last && r.last > r.created_at ? r.last : r.created_at)
  if (!q) return rows.sort((a, b) => recent(b).localeCompare(recent(a))).slice(0, max).map(toCustomer)
  const words = q.split(/\s+/)
  const digits = /^[\d\s().+-]+$/.test(q) ? q.replace(/\D/g, '') : ''
  return rows
    .filter((r) => {
      const name = fold(r.name)
      return words.every((w) => name.includes(w)) || fold(r.email).includes(q) || (digits.length >= 3 && r.phone.replace(/\D/g, '').includes(digits))
    })
    .sort((a, b) => Number(fold(b.name).startsWith(q)) - Number(fold(a.name).startsWith(q)) || a.name.localeCompare(b.name, 'fr'))
    .slice(0, max).map(toCustomer)
}

function birthday(v: string | null): string | null {
  if (!v) return null
  const m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(v)
  // 2000 was a leap year, so 02-29 is accepted when no year is given
  const d = m && new Date(Date.UTC(Number(m[1] ?? 2000), Number(m[2]) - 1, Number(m[3])))
  if (!m || !d || d.getUTCMonth() !== Number(m[2]) - 1) throw bad('Write the birthday as month-day, for example 03-25.', 'Écrivez l’anniversaire sous la forme mois-jour, par exemple 03-25.')
  return v
}

export function customersService(ctx: Ctx) {
  return {
    'customers.search': ({ query, limit }) => search(ctx, query, limit),
    'customers.get': ({ id }) => ({ customer: one(ctx, id), sales: saleSummaries(ctx, 's.customer_id = ?', [id], 100) }),
    'customers.save': (input) => ctx.db.transaction(() => {
      const old = input.id ? one(ctx, input.id) : undefined
      const name = String(input.name ?? '').trim()
      if (!name) throw bad('Please enter the client’s name.', 'Veuillez entrer le nom du client.')
      const c = {
        id: old?.id ?? ctx.id(), name, phone: (input.phone ?? old?.phone ?? '').trim(), email: (input.email ?? old?.email ?? '').trim(),
        notes: input.notes ?? old?.notes ?? '', birthday: birthday(input.birthday !== undefined ? input.birthday : (old?.birthday ?? null)),
        externalId: (input.externalId !== undefined ? input.externalId : old?.externalId) || null, createdAt: old?.createdAt ?? ctx.now()
      }
      if (c.externalId && ctx.db.prepare('SELECT 1 FROM customers WHERE external_id = ? AND id <> ?').get(c.externalId, c.id))
        throw new AppError('CONFLICT', 'Another client is already linked to this appointment profile.', 'Un autre client est déjà lié à ce profil de rendez-vous.')
      ctx.db.prepare(`INSERT INTO customers (id,name,phone,email,notes,birthday,external_id,created_at) VALUES (@id,@name,@phone,@email,@notes,@birthday,@externalId,@createdAt)
        ON CONFLICT(id) DO UPDATE SET name=@name, phone=@phone, email=@email, notes=@notes, birthday=@birthday, external_id=@externalId`).run(c)
      return one(ctx, c.id)
    })(),
    'customers.archive': ({ id }) => {
      const c = one(ctx, id)
      ctx.db.prepare('UPDATE customers SET active = 0 WHERE id = ?').run(id)
      ctx.audit('customers.archive', c.name)
    }
  } satisfies Pick<Handlers, 'customers.search' | 'customers.get' | 'customers.save' | 'customers.archive'>
}
