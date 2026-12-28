import type { Handlers } from '@shared/api'
import type { Discount, LineKind, Ticket, TicketLine, Totals } from '@shared/types'
import { can } from '@shared/permissions'
import { priceTicket } from '@shared/pricing'
import { AppError, type Ctx } from '../context'
import { invalid, isCents } from './giftcards'

const MAX_LINES = 200, MAX_QTY = 999, MAX_UNIT_CENTS = 10_000_000
const KINDS: LineKind[] = ['service', 'product', 'custom', 'giftcard']

export function findTicket(ctx: Ctx, id: string): { ticket: Ticket; status: 'open' | 'done' } | null {
  const r = ctx.db.prepare('SELECT json, status FROM tickets WHERE id = ?').get(id) as { json: string; status: 'open' | 'done' } | undefined
  return r ? { ticket: JSON.parse(r.json) as Ticket, status: r.status } : null
}
export const hasPayments = (ctx: Ctx, ticketId: string): boolean => !!ctx.db.prepare('SELECT 1 FROM payments WHERE ticket_id = ? AND voided_at IS NULL').get(ticketId)
export const hasLiveAttempt = (ctx: Ctx, ticketId: string): boolean => !!ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE ticket_id = ? AND status IN ('sending','waiting','unknown')").get(ticketId)

export const hasLiveTerminal = (ctx: Ctx): boolean => !!ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE status IN ('sending','waiting','unknown')").get()
/** Card money may be moving, in or out: not the moment to close, restore or update. */
export const cardBusy = (ctx: Ctx): boolean => !!ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE status IN ('sending','waiting','unknown') UNION ALL SELECT 1 FROM card_refunds WHERE status IN ('sending','waiting','unknown')").get()

export const liveAttemptError = (): AppError => new AppError('CONFLICT',
  'A card payment is still in progress. Look at the card terminal, then finish that payment first.',
  'Un paiement par carte est encore en cours. Regardez le terminal, puis terminez d’abord ce paiement.')
export const doneError = (): AppError => new AppError('CONFLICT', 'This bill is already paid and closed. Start a new one.', 'Cette facture est déjà payée et fermée. Commencez-en une nouvelle.')

function assertNotLocked(ctx: Ctx, id: string): void {
  if (findTicket(ctx, id)?.status === 'done') throw doneError()
  if (hasLiveAttempt(ctx, id)) throw liveAttemptError()
  if (hasPayments(ctx, id)) throw new AppError('CONFLICT', 'A payment was already taken on this bill. Remove the payment before changing it.', 'Un paiement a déjà été pris sur cette facture. Retirez le paiement avant de la modifier.')
}

const isText = (s: unknown, max: number): boolean => typeof s === 'string' && s.length <= max
const isTextOrNull = (s: unknown, max = 200): boolean => s === null || isText(s, max)
const isDiscount = (d: unknown): boolean => {
  if (d === null) return true
  const x = d as Discount
  if (typeof x !== 'object' || !isText(x.reason, 500)) return false
  if (x.type === 'percent') return Number.isFinite(x.value) && x.value >= 0 && x.value <= 100
  return x.type === 'amount' && isCents(x.value)
}
const isLine = (l: TicketLine): boolean => !!l && typeof l === 'object' && isText(l.id, 100) && !!l.id && KINDS.includes(l.kind) && isTextOrNull(l.itemId) && isText(l.name, 200) &&
  Number.isInteger(l.qty) && l.qty >= 1 && l.qty <= MAX_QTY && isCents(l.unitCents) && l.unitCents <= MAX_UNIT_CENTS &&
  Array.isArray(l.taxIds) && l.taxIds.every((t) => isText(t, 50)) && isDiscount(l.discount) && isTextOrNull(l.staffId) && isText(l.note, 1000) && isTextOrNull(l.giftCode, 100)

/** Keeps only the known fields, so nothing unexpected is stored. */
function clean(t: Ticket): Ticket {
  const ok = !!t && typeof t === 'object' && isText(t.id, 100) && !!t.id && isText(t.label, 200) && isTextOrNull(t.customerId) && isTextOrNull(t.customerName) &&
    Array.isArray(t.lines) && t.lines.length <= MAX_LINES && t.lines.every(isLine) && new Set(t.lines.map((l) => l.id)).size === t.lines.length &&
    isDiscount(t.discount) && isText(t.note, 2000) && isTextOrNull(t.appointmentId) && isText(t.createdAt, 40)
  if (!ok) throw invalid('Something on this bill is not valid. Check the quantities and prices, then try again.', 'Un élément de cette facture n’est pas valide. Vérifiez les quantités et les prix, puis réessayez.')
  const disc = (d: Discount | null): Discount | null => (d ? { type: d.type, value: d.value, reason: d.reason } : null)
  return {
    id: t.id, label: t.label, customerId: t.customerId, customerName: t.customerName, discount: disc(t.discount), note: t.note, appointmentId: t.appointmentId,
    createdAt: t.createdAt, updatedAt: t.updatedAt,
    lines: t.lines.map((l) => ({ id: l.id, kind: l.kind, itemId: l.itemId, name: l.name, qty: l.qty, unitCents: l.unitCents, taxIds: [...l.taxIds], discount: disc(l.discount), staffId: l.staffId, note: l.note, giftCode: l.giftCode }))
  }
}

const sameDiscount = (a: Discount | null | undefined, b: Discount | null | undefined): boolean => a?.type === b?.type && a?.value === b?.value

/**
 * What needs a manager: a discount over the staff limit, or a fixed catalog price lowered.
 * Only NEW ones count, so that autosaving after an approval keeps working.
 */
function needsApproval(ctx: Ctx, next: Ticket, prev: Ticket | null): boolean {
  const max = ctx.settings().sale.maxStaffDiscountPct
  const price = (t: Ticket): Totals => priceTicket(t, [])
  const totals = price(next), before = prev ? price(prev) : null
  const over = (discount: number, base: number, slack = 0): boolean => discount > Math.round((base * max) / 100) + slack
  const ratio = (discount: number, base: number): number => (base > 0 ? discount / base : 0)
  const fixedPrice = ctx.db.prepare('SELECT price_cents AS p FROM items WHERE id = ?')

  for (const [i, line] of next.lines.entries()) {
    if (line.kind === 'giftcard') continue
    const j = prev?.lines.findIndex((l) => l.id === line.id) ?? -1
    const old = j >= 0 ? prev!.lines[j] : null
    if (line.itemId && (!old || old.itemId !== line.itemId || old.unitCents !== line.unitCents)) {
      const item = fixedPrice.get(line.itemId) as { p: number | null } | undefined
      if (item?.p != null && line.unitCents < item.p) return true
    }
    // Line discount plus its share of the ticket discount (1 cent of slack for the split).
    const t = totals.lines[i]
    if (!over(t.discountCents, t.grossCents, 1)) continue
    const changed = !old || !sameDiscount(old.discount, line.discount) || !sameDiscount(prev!.discount, next.discount)
    const o = old ? before!.lines[j] : null
    if (changed || (o && ratio(t.discountCents, t.grossCents) > ratio(o.discountCents, o.grossCents) + 0.001)) return true
  }

  // The ticket discount on its own, measured against what is left after line discounts.
  const ticketShare = (t: Ticket): { discount: number; base: number } => {
    const base = price({ ...t, discount: null }).lines.reduce((a, l, i) => a + (t.lines[i].kind === 'giftcard' ? 0 : l.netCents), 0)
    const d = t.discount
    return { base, discount: !d ? 0 : Math.min(base, d.type === 'percent' ? Math.round((base * d.value) / 100) : d.value) }
  }
  const now = ticketShare(next)
  if (!over(now.discount, now.base)) return false
  if (!prev || !sameDiscount(prev.discount, next.discount)) return true
  const was = ticketShare(prev)
  return ratio(now.discount, now.base) > ratio(was.discount, was.base) + 0.001
}

export function ticketsService(ctx: Ctx) {
  return {
    'tickets.list': () => (ctx.db.prepare("SELECT json FROM tickets WHERE status = 'open' ORDER BY created_at, rowid").all() as { json: string }[]).map((r) => JSON.parse(r.json) as Ticket),

    'tickets.save': (input) => {
      const next = clean(input)
      const actor = ctx.actor()
      return ctx.db.transaction(() => {
        assertNotLocked(ctx, next.id)
        const prev = findTicket(ctx, next.id)?.ticket ?? null
        if (!can(actor.role, 'discount') && needsApproval(ctx, next, prev)) {
          if (!can(ctx.approvedBy?.role, 'discount')) throw new AppError('PERMISSION', 'This discount or lower price needs a manager. Ask a manager to type their PIN.', 'Ce rabais ou ce prix réduit doit être approuvé par un gérant. Demandez à un gérant d’entrer son NIP.', 'discount')
          ctx.audit('discount.approved', `ticket ${next.label || next.id}`)
        }
        const now = ctx.now()
        const saved: Ticket = { ...next, createdAt: prev?.createdAt ?? (next.createdAt || now), updatedAt: now }
        ctx.db.prepare('INSERT INTO tickets (id, json, created_at, updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at')
          .run(saved.id, JSON.stringify(saved), saved.createdAt, now)
        return saved
      })()
    },

    'tickets.remove': ({ id }) => {
      ctx.db.transaction(() => {
        assertNotLocked(ctx, id)
        const found = findTicket(ctx, id)
        if (!found) return
        ctx.db.prepare('UPDATE appointments SET ticket_id = NULL WHERE ticket_id = ?').run(id)
        ctx.db.prepare('DELETE FROM tickets WHERE id = ?').run(id)
        const { lines, label } = found.ticket
        if (lines.length) ctx.audit('ticket.remove', `${label || id}: ${lines.map((l) => `${l.qty}× ${l.name}`).join(', ')}`)
      })()
    }
  } satisfies Pick<Handlers, 'tickets.list' | 'tickets.save' | 'tickets.remove'>
}
