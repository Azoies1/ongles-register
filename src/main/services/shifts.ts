import type { Handlers } from '@shared/api'
import type { CashMove, Shift, ShiftReport } from '@shared/types'
import { money } from '@shared/format'
import { AppError, type Ctx } from '../context'
import { cents, invalid } from './giftcards'
import { liveAttemptError } from './tickets'
import { runReport } from './reports'

interface ShiftRow { id: string; number: number; opened_at: string; opened_by: string; closed_at: string | null; closed_by: string | null; float_cents: number; expected_cents: number | null; counted_cents: number | null; note: string }
const toShift = (r: ShiftRow): Shift => ({ id: r.id, number: r.number, openedAt: r.opened_at, openedBy: r.opened_by, closedAt: r.closed_at, closedBy: r.closed_by, floatCents: r.float_cents, expectedCents: r.expected_cents, countedCents: r.counted_cents, note: r.note })

export function currentShift(ctx: Ctx): Shift | null {
  const r = ctx.db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL').get() as ShiftRow | undefined
  return r ? toShift(r) : null
}
export function requireShift(ctx: Ctx): Shift {
  const s = currentShift(ctx)
  if (!s) throw new AppError('NO_SHIFT', 'The cash drawer is not open for the day. Open it first, then try again.', 'La caisse n’est pas ouverte. Ouvrez la caisse, puis réessayez.')
  return s
}

function drawer(ctx: Ctx, shift: Shift): Omit<ShiftReport, 'shift' | 'moves' | 'differenceCents' | 'report'> {
  const pay = ctx.db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN s.type = 'sale' THEN p.amount_cents + p.rounding_cents ELSE 0 END), 0) AS sales,
      COALESCE(SUM(CASE WHEN s.type = 'sale' THEN p.tip_cents ELSE 0 END), 0) AS tips,
      COALESCE(SUM(CASE WHEN s.type = 'refund' THEN -(p.amount_cents + p.tip_cents + p.rounding_cents) ELSE 0 END), 0) AS refunds
    FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.shift_id = ? AND p.method = 'cash' AND p.voided_at IS NULL`)
    .get(shift.id) as { sales: number; tips: number; refunds: number }
  const moved = ctx.db.prepare(`SELECT COALESCE(SUM(CASE WHEN type = 'in' THEN amount_cents ELSE 0 END), 0) AS i,
      COALESCE(SUM(CASE WHEN type = 'out' THEN amount_cents ELSE 0 END), 0) AS o FROM cash_moves WHERE shift_id = ?`).get(shift.id) as { i: number; o: number }
  return {
    cashSalesCents: pay.sales, cashTipsCents: pay.tips, cashRefundsCents: pay.refunds, cashInCents: moved.i, cashOutCents: moved.o,
    expectedCents: shift.floatCents + pay.sales + pay.tips - pay.refunds + moved.i - moved.o
  }
}

export function shiftReport(ctx: Ctx, shiftId: string): ShiftReport {
  const r = ctx.db.prepare('SELECT * FROM shifts WHERE id = ?').get(shiftId) as ShiftRow | undefined
  if (!r) throw new AppError('NOT_FOUND', 'That day was not found. Pick another one from the list.', 'Cette journée est introuvable. Choisissez-en une autre dans la liste.')
  const shift = toShift(r)
  const moves = (ctx.db.prepare('SELECT * FROM cash_moves WHERE shift_id = ? ORDER BY created_at, rowid').all(shiftId) as
    { id: string; type: 'in' | 'out'; amount_cents: number; reason: string; staff_name: string; created_at: string }[])
    .map((m): CashMove => ({ id: m.id, type: m.type, amountCents: m.amount_cents, reason: m.reason, staffName: m.staff_name, createdAt: m.created_at }))
  const d = drawer(ctx, shift)
  return { shift, moves, ...d, differenceCents: shift.countedCents === null ? null : shift.countedCents - d.expectedCents, report: runReport(ctx, { shiftId }) }
}

export function shiftsService(ctx: Ctx) {
  return {
    'shift.current': () => currentShift(ctx),

    'shift.open': ({ floatCents }) => {
      cents(floatCents)
      const who = ctx.actor()
      return ctx.db.transaction(() => {
        if (currentShift(ctx)) throw new AppError('CONFLICT', 'The cash drawer is already open. You can start selling.', 'La caisse est déjà ouverte. Vous pouvez commencer à vendre.')
        const id = ctx.id()
        ctx.db.prepare('INSERT INTO shifts (id, number, opened_at, opened_by, float_cents) VALUES (?,?,?,?,?)').run(id, ctx.nextNumber('shift'), ctx.now(), who.name, floatCents)
        ctx.audit('shift.open', `float ${money(floatCents)}`)
        return currentShift(ctx)!
      })()
    },

    'shift.move': ({ type, amountCents, reason }) => {
      cents(amountCents)
      const why = String(reason ?? '').trim().slice(0, 500)
      if ((type !== 'in' && type !== 'out') || !amountCents) throw invalid('Type an amount larger than zero.', 'Saisissez un montant plus grand que zéro.')
      if (!why) throw invalid('Write why the money is moving (for example: bank deposit).', 'Écrivez pourquoi l’argent est déplacé (par exemple : dépôt à la banque).')
      const who = ctx.actor()
      return ctx.db.transaction((): CashMove => {
        const shift = requireShift(ctx)
        const have = drawer(ctx, shift).expectedCents
        if (type === 'out' && amountCents > have) throw new AppError('CONFLICT', `There should only be ${money(have)} in the drawer. Take out a smaller amount.`, `Il devrait y avoir seulement ${money(have, 'fr')} dans le tiroir. Retirez un montant plus petit.`)
        const move: CashMove = { id: ctx.id(), type, amountCents, reason: why, staffName: who.name, createdAt: ctx.now() }
        ctx.db.prepare('INSERT INTO cash_moves (id, shift_id, type, amount_cents, reason, staff_name, created_at) VALUES (?,?,?,?,?,?,?)').run(move.id, shift.id, type, amountCents, why, who.name, move.createdAt)
        ctx.audit(`cash.${type}`, `${money(amountCents)} ${why}`)
        return move
      })()
    },

    'shift.report': ({ shiftId }) => shiftReport(ctx, shiftId ?? requireShift(ctx).id),

    'shift.close': ({ countedCents, note }) => {
      cents(countedCents)
      const who = ctx.actor()
      const id = ctx.db.transaction(() => {
        const shift = requireShift(ctx)
        if (ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE status IN ('sending','waiting','unknown')").get()) throw liveAttemptError()
        const refund = ctx.db.prepare("SELECT s.number FROM card_refunds r JOIN sales s ON s.id = r.sale_id WHERE r.status IN ('sending','waiting','unknown')").get() as { number: number } | undefined
        if (refund) throw new AppError('CONFLICT', `A card refund is not finished. Open receipt #${refund.number}, press Refund and finish it, then close the day.`, `Un remboursement par carte n’est pas terminé. Ouvrez le reçu nº ${refund.number}, appuyez sur Rembourser et terminez-le, puis fermez la journée.`)
        if (ctx.db.prepare("SELECT 1 FROM payments p JOIN tickets t ON t.id = p.ticket_id WHERE t.status = 'open' AND p.voided_at IS NULL AND p.sale_id IS NULL").get()) {
          throw new AppError('CONFLICT', 'A bill is partly paid. Finish that sale or remove its payment, then close the day.', 'Une facture est payée en partie. Terminez cette vente ou retirez son paiement, puis fermez la journée.')
        }
        const expected = drawer(ctx, shift).expectedCents
        ctx.db.prepare('UPDATE shifts SET closed_at = ?, closed_by = ?, expected_cents = ?, counted_cents = ?, note = ? WHERE id = ?')
          .run(ctx.now(), who.name, expected, countedCents, String(note ?? '').slice(0, 1000), shift.id)
        ctx.audit('shift.close', `expected ${money(expected)}, counted ${money(countedCents)}`)
        return shift.id
      })()
      return shiftReport(ctx, id)
    },

    'shift.list': ({ limit }) => (ctx.db.prepare('SELECT * FROM shifts ORDER BY number DESC LIMIT ?').all(Math.min(Math.max(1, limit ?? 30), 500)) as ShiftRow[]).map(toShift)
  } satisfies Pick<Handlers, 'shift.current' | 'shift.open' | 'shift.move' | 'shift.report' | 'shift.close' | 'shift.list'>
}
