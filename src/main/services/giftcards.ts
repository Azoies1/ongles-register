import { randomInt } from 'node:crypto'
import type { Handlers } from '@shared/api'
import type { GiftCard, GiftCardEntry } from '@shared/types'
import { money } from '@shared/format'
import { AppError, type Ctx } from '../context'

/** Largest single amount the register accepts: $1,000,000. */
const MAX_CENTS = 100_000_000
export const isCents = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= MAX_CENTS
export const invalid = (en: string, fr: string): AppError => new AppError('INVALID', en, fr)
export function cents(n: unknown): number {
  if (!isCents(n)) throw invalid('That amount is not valid. Please type it again.', 'Ce montant n’est pas valide. Veuillez le saisir à nouveau.')
  return n
}

export const normalizeCode = (code: unknown): string => (typeof code === 'string' ? code.toUpperCase().replace(/[\s-]/g, '') : '')
export function giftCodeOf(code: unknown): string {
  const c = normalizeCode(code)
  if (!/^[A-Z0-9]{4,32}$/.test(c)) throw invalid('That gift card code is not valid. Check the code on the card and type it again.', 'Ce code de carte-cadeau n’est pas valide. Vérifiez le code sur la carte et saisissez-le à nouveau.')
  return c
}

export function giftBalance(ctx: Ctx, code: string): number {
  return (ctx.db.prepare('SELECT COALESCE(SUM(delta_cents), 0) AS n FROM gift_entries WHERE code = ?').get(normalizeCode(code)) as { n: number }).n
}

/** Internal: the only way money moves on a gift card. Call it inside the caller's transaction. */
export function addGiftEntry(ctx: Ctx, e: { code: string; deltaCents: number; kind: GiftCardEntry['kind']; saleNumber?: number | null; paymentId?: string | null; note?: string }): void {
  const code = giftCodeOf(e.code), now = ctx.now()
  const left = giftBalance(ctx, code) + e.deltaCents
  if (left < 0) {
    const has = giftBalance(ctx, code)
    throw new AppError('CONFLICT', `This gift card only has ${money(has, 'en')} left. Use a smaller amount.`, `Il reste seulement ${money(has, 'fr')} sur cette carte-cadeau. Utilisez un montant plus petit.`)
  }
  ctx.db.prepare('INSERT INTO gift_cards (code, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT(code) DO UPDATE SET updated_at = excluded.updated_at').run(code, now, now)
  ctx.db.prepare('INSERT INTO gift_entries (id, code, delta_cents, kind, sale_number, payment_id, note, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(ctx.id(), code, e.deltaCents, e.kind, e.saleNumber ?? null, e.paymentId ?? null, e.note ?? '', now)
}

const CARD_SQL = `SELECT c.code, c.active, c.note, c.created_at, c.updated_at,
  COALESCE(SUM(e.delta_cents), 0) AS balance,
  COALESCE(SUM(CASE WHEN e.kind = 'issue' OR (e.kind = 'adjust' AND e.delta_cents > 0) THEN e.delta_cents ELSE 0 END), 0) AS issued
  FROM gift_cards c LEFT JOIN gift_entries e ON e.code = c.code`
interface CardRow { code: string; active: number; note: string; created_at: string; updated_at: string; balance: number; issued: number }
const toCard = (r: CardRow): GiftCard => ({ code: r.code, balanceCents: r.balance, issuedCents: r.issued, active: !!r.active, note: r.note, createdAt: r.created_at, updatedAt: r.updated_at })
const card = (ctx: Ctx, code: string): GiftCard | null => {
  const r = ctx.db.prepare(`${CARD_SQL} WHERE c.code = ? GROUP BY c.code`).get(code) as CardRow | undefined
  return r ? toCard(r) : null
}

export function newGiftCode(ctx: Ctx): string {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  for (;;) {
    const code = Array.from({ length: 12 }, () => abc[randomInt(abc.length)]).join('')
    if (!ctx.db.prepare('SELECT 1 FROM gift_cards WHERE code = ?').get(code)) return code
  }
}

export function giftcardsService(ctx: Ctx) {
  return {
    'giftcards.search': ({ query }) => {
      const like = `%${String(query ?? '').replace(/[\\%_]/g, '\\$&')}%`
      const code = `%${normalizeCode(query).replace(/[\\%_]/g, '\\$&')}%`
      return (ctx.db.prepare(`${CARD_SQL} WHERE c.code LIKE ? ESCAPE '\\' OR c.note LIKE ? ESCAPE '\\' GROUP BY c.code ORDER BY c.updated_at DESC LIMIT 50`)
        .all(code, like) as CardRow[]).map(toCard)
    },
    'giftcards.get': ({ code }) => {
      const found = card(ctx, normalizeCode(code))
      if (!found) return null
      const entries = (ctx.db.prepare('SELECT * FROM gift_entries WHERE code = ? ORDER BY created_at DESC, rowid DESC').all(found.code) as
        { id: string; code: string; delta_cents: number; kind: GiftCardEntry['kind']; sale_number: number | null; note: string; created_at: string }[])
        .map((e): GiftCardEntry => ({ id: e.id, code: e.code, deltaCents: e.delta_cents, kind: e.kind, saleNumber: e.sale_number, note: e.note, createdAt: e.created_at }))
      return { card: found, entries }
    },
    'giftcards.adjust': ({ code, deltaCents, note }) => {
      const c = giftCodeOf(code)
      cents(Math.abs(deltaCents))
      if (!deltaCents) throw invalid('Type an amount to add or remove.', 'Saisissez un montant à ajouter ou à retirer.')
      return ctx.db.transaction(() => {
        if (deltaCents < 0 && !card(ctx, c)) throw new AppError('NOT_FOUND', 'No gift card has this code. Check the code and try again.', 'Aucune carte-cadeau n’a ce code. Vérifiez le code et réessayez.')
        addGiftEntry(ctx, { code: c, deltaCents, kind: 'adjust', note: String(note ?? '').slice(0, 500) })
        ctx.audit('giftcard.adjust', `${c} ${money(deltaCents)} ${note ?? ''}`.trim())
        return card(ctx, c)!
      })()
    },
    'giftcards.newCode': () => newGiftCode(ctx)
  } satisfies Pick<Handlers, 'giftcards.search' | 'giftcards.get' | 'giftcards.adjust' | 'giftcards.newCode'>
}
