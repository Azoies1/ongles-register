import type { Handlers, In } from '@shared/api'
import type { AttemptStatus, CardRefund, CardRefundState } from '@shared/types'
import { money } from '@shared/format'
import { AppError, type Ctx } from '../context'
import { NotSentError, type RefundOutcome, type RefundPlan } from '../adapters/types'
import { NeedsPersonError, terminalFor } from '../adapters/terminals'
import { invalid } from './giftcards'
import { hasLiveTerminal, liveAttemptError } from './tickets'
import { refund } from './sales'

export interface RefundTiming { intervalMs: number; timeoutMs: number; practiceMs: number }
const defaultTiming: RefundTiming = { intervalMs: 3000, timeoutMs: 180_000, practiceMs: 1500 }

interface Row { id: string; sale_id: string; payment_id: string; provider: string; original_id: string; amount_cents: number; input: string; plan: string | null; staff_id: string; staff_name: string; audit_name: string; status: AttemptStatus; message: string; refund_sale_id: string | null }
const isLive = (s: AttemptStatus): boolean => s === 'sending' || s === 'waiting' || s === 'unknown'
const planOf = (r: Row): RefundPlan | null => (r.plan ? JSON.parse(r.plan) : null)
const toRefund = (r: Row): CardRefund => ({ id: r.id, saleId: r.sale_id, amountCents: r.amount_cents, status: r.status, onTerminal: planOf(r)?.how === 'terminal', message: r.message, refundSaleId: r.refund_sale_id })
const rowOf = (ctx: Ctx, id: string): Row => {
  const r = ctx.db.prepare('SELECT * FROM card_refunds WHERE id = ?').get(id) as Row | undefined
  if (!r) throw new AppError('NOT_FOUND', 'That refund was not found. Open the receipt again.', 'Ce remboursement est introuvable. Ouvrez le reçu de nouveau.')
  return r
}
const say = (ctx: Ctx, en: string, fr: string): string => (ctx.settings().language === 'fr' ? fr : en)

function setStatus(ctx: Ctx, id: string, status: AttemptStatus, message = ''): void {
  ctx.db.prepare('UPDATE card_refunds SET status = ?, message = ?, updated_at = ? WHERE id = ?').run(status, message, ctx.now(), id)
  ctx.emit('cardRefund', toRefund(rowOf(ctx, id)))
}
/** A person has to look: keep the refund open (or as decided) and say why, once. */
function attention(ctx: Ctx, r: Row, message: string): void {
  if (rowOf(ctx, r.id).message === message) return
  setStatus(ctx, r.id, isLive(r.status) ? 'unknown' : r.status, message)
  ctx.audit('refund.attention', `${money(r.amount_cents)}: ${message}`, r.audit_name)
}

/** One transaction: the money went back and its receipt exists, or neither. Returns false if it could not be recorded. */
function settle(ctx: Ctx, id: string, got: { transactionId: string | null; cardLast4: string | null; cardBrand: string | null }): boolean {
  const r = rowOf(ctx, id)
  if (r.status === 'approved') return true
  try {
    ctx.db.transaction(() => {
      const made = refund(ctx, { ...JSON.parse(r.input), method: 'card' }, { ...got, by: { id: r.staff_id, name: r.staff_name }, auditName: r.audit_name })
      ctx.db.prepare('UPDATE card_refunds SET transaction_id = ?, refund_sale_id = ? WHERE id = ?').run(got.transactionId, made.id, id)
      setStatus(ctx, id, 'approved')
    })()
    return true
  } catch (e) {
    const why = e instanceof AppError ? say(ctx, e.en, e.fr) : String(e)
    attention(ctx, r, say(ctx, `${money(r.amount_cents)} went back to the card, but the register could not record it: ${why}`, `${money(r.amount_cents, 'fr')} ont été remis sur la carte, mais la caisse n’a pas pu le noter : ${why}`))
    return false
  }
}

function apply(ctx: Ctx, id: string, outcome: RefundOutcome): void {
  if (outcome.status === 'approved') settle(ctx, id, outcome)
  else if (isLive(rowOf(ctx, id).status)) {
    if (outcome.status === 'declined') setStatus(ctx, id, 'declined', outcome.message)
    else if (rowOf(ctx, id).status === 'sending') setStatus(ctx, id, 'waiting')
  }
}

/** Look for the refund at the card company. Never sends one. */
function checkOnce(ctx: Ctx, r: Row): Promise<RefundOutcome> {
  const plan = planOf(r)
  if (ctx.practice || !plan) return Promise.resolve({ status: 'waiting' })
  const { adapter, env } = terminalFor(ctx, r.provider)
  if (!adapter.refunds) return Promise.resolve({ status: 'waiting' })
  const known = ctx.db.prepare('SELECT transaction_id AS id FROM card_refunds WHERE transaction_id IS NOT NULL').all() as { id: string }[]
  return adapter.refunds.check(env, { ...plan, before: [...plan.before, ...known.map((k) => k.id)] })
}

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms).unref() })

/** Keeps looking for about three minutes, even after a person said it did not go through. */
async function watch(ctx: Ctx, id: string, t: RefundTiming): Promise<void> {
  const end = Date.now() + t.timeoutMs
  while (Date.now() < end) {
    await sleep(t.intervalMs)
    if (!ctx.db.open) return
    const r = rowOf(ctx, id)
    if (r.status === 'approved') return
    try {
      const outcome = await checkOnce(ctx, r)
      if (!ctx.db.open) return
      if (outcome.status !== 'waiting') return apply(ctx, id, outcome)
    } catch (e) {
      if (!ctx.db.open) return
      if (e instanceof NeedsPersonError) return attention(ctx, rowOf(ctx, id), e.message)
      // weak internet: try again
    }
  }
  if (rowOf(ctx, id).status === 'waiting') setStatus(ctx, id, 'unknown')
}

/** A person may have said "it did not go through" about a refund that did. Find out before sending another.
 *  Skipped when a person also confirmed one of the same amount: the two could not be told apart. */
async function earlierWentThrough(ctx: Ctx, r: Row): Promise<boolean> {
  const tries = ctx.db.prepare(`SELECT * FROM card_refunds WHERE sale_id = ? AND id <> ? AND status = 'declined' AND plan IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM card_refunds x WHERE x.sale_id = card_refunds.sale_id AND x.amount_cents = card_refunds.amount_cents AND x.status = 'approved' AND x.transaction_id IS NULL)`).all(r.sale_id, r.id) as Row[]
  for (const old of tries) {
    const outcome = await checkOnce(ctx, old)
    if (!ctx.db.open) return true
    if (outcome.status !== 'approved') continue
    const saved = settle(ctx, old.id, outcome)
    setStatus(ctx, r.id, 'failed', saved
      ? say(ctx, `The earlier refund of ${money(old.amount_cents)} did go through, and is now recorded. Nothing new was sent.`, `Le remboursement précédent de ${money(old.amount_cents, 'fr')} avait bien fonctionné; il est maintenant noté. Rien de nouveau n’a été envoyé.`)
      : rowOf(ctx, old.id).message)
    return true
  }
  return false
}

async function run(ctx: Ctx, id: string, t: RefundTiming): Promise<void> {
  // Let the handler return the saved refund first.
  await Promise.resolve()
  const r = rowOf(ctx, id)
  // Practice mode must never reach the card company.
  if (ctx.practice) {
    await sleep(t.practiceMs)
    if (ctx.db.open) settle(ctx, id, { transactionId: `PRACTICE-${id}`, cardLast4: '0000', cardBrand: 'Practice' })
    return
  }
  const { adapter, env } = terminalFor(ctx, r.provider)
  let plan: RefundPlan
  try {
    if (await earlierWentThrough(ctx, r)) return
    plan = await adapter.refunds!.plan(env, { transactionId: r.original_id, amountCents: r.amount_cents })
  } catch (e) {
    if (ctx.db.open) setStatus(ctx, id, 'failed', e instanceof NotSentError || e instanceof NeedsPersonError ? e.message : say(ctx, 'Could not reach the card company, so nothing was refunded. Check the internet and try again.', 'Impossible de joindre le fournisseur : rien n’a été remboursé. Vérifiez l’Internet et réessayez.'))
    return
  }
  if (!ctx.db.open) return
  ctx.db.prepare('UPDATE card_refunds SET plan = ? WHERE id = ?').run(JSON.stringify(plan), id)
  try {
    const outcome = await adapter.refunds!.send(env, plan, id)
    if (!ctx.db.open) return
    apply(ctx, id, outcome)
    if (outcome.status !== 'waiting') return
  } catch (e) {
    if (!ctx.db.open) return
    if (e instanceof NotSentError) return setStatus(ctx, id, 'failed', e.message)
    setStatus(ctx, id, 'unknown')
  }
  await watch(ctx, id, t)
}

/** At app start: a refund that was being sent is now uncertain, so look for it once. */
export async function recoverRefunds(ctx: Ctx): Promise<void> {
  for (const r of ctx.db.prepare("SELECT * FROM card_refunds WHERE status IN ('sending','waiting','unknown')").all() as Row[]) {
    if (!r.plan) { setStatus(ctx, r.id, 'failed', say(ctx, 'The register closed before the refund was sent. Nothing was refunded.', 'La caisse s’est fermée avant l’envoi. Rien n’a été remboursé.')); continue }
    if (r.status !== 'unknown') setStatus(ctx, r.id, 'unknown')
    try {
      const outcome = await checkOnce(ctx, r)
      if (ctx.db.open) apply(ctx, r.id, outcome)
    } catch { /* offline: the person can check again from the receipt */ }
  }
}

interface Card { paymentId: string; provider: string; transactionId: string; last4: string | null; brand: string | null; leftCents: number }
/** Card payments of a sale that came through a terminal able to refund, with what can still go back to each. */
function cardsOf(ctx: Ctx, saleId: string): Card[] {
  const sent = ctx.db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM card_refunds WHERE status = 'approved' AND payment_id = ?")
  // Card refunds recorded by hand don't say which card they went to, so they count against each.
  const byHand = (ctx.db.prepare(`SELECT COALESCE(-SUM(p.amount_cents + p.tip_cents), 0) AS n FROM payments p JOIN sales s ON s.id = p.sale_id
    WHERE s.refund_of = ? AND p.method = 'card' AND NOT EXISTS (SELECT 1 FROM card_refunds r WHERE r.refund_sale_id = s.id)`).get(saleId) as { n: number }).n
  return (ctx.db.prepare(`SELECT p.id AS paymentId, a.provider, a.transaction_id AS transactionId, p.card_last4 AS last4, p.card_brand AS brand, p.amount_cents + p.tip_cents AS paid
    FROM payments p JOIN terminal_attempts a ON a.id = p.attempt_id WHERE p.sale_id = ? AND p.voided_at IS NULL AND p.method = 'card' AND a.transaction_id IS NOT NULL`).all(saleId) as (Card & { paid: number })[])
    .filter((c) => ctx.practice || (terminalFor(ctx, c.provider).adapter.refunds && !c.transactionId.startsWith('PRACTICE-')))
    .map(({ paid, ...c }) => ({ ...c, leftCents: Math.max(0, paid - byHand - (sent.get(c.paymentId) as { n: number }).n) }))
}

class Undo extends Error { constructor(public cents: number) { super('undo') } }
/** Runs every check of a refund and says what it comes to, without keeping anything. */
function amountOf(ctx: Ctx, input: In<'refund.card'>): number {
  try {
    ctx.db.transaction(() => { const s = refund(ctx, { ...input, method: 'card' }); throw new Undo(-(s.totalCents + s.tipCents)) })()
  } catch (e) { if (e instanceof Undo) return e.cents; throw e }
  return 0
}

export function refundsService(ctx: Ctx, timing: Partial<RefundTiming> = {}) {
  const t = { ...defaultTiming, ...timing }
  return {
    'refund.state': ({ saleId }): CardRefundState => {
      const live = ctx.db.prepare("SELECT * FROM card_refunds WHERE sale_id = ? AND status IN ('sending','waiting','unknown')").get(saleId) as Row | undefined
      return { cards: cardsOf(ctx, saleId).map(({ last4, brand, leftCents }) => ({ last4, brand, leftCents })), pending: live ? toRefund(live) : null }
    },

    'refund.card': ({ saleId, lines, tipCents, reason, restock }) => {
      const who = ctx.actor(), input = { saleId, lines, tipCents, reason, restock }
      const id = ctx.id(), now = ctx.now()
      ctx.db.transaction(() => {
        const amount = amountOf(ctx, input)
        const card = cardsOf(ctx, saleId).find((c) => c.leftCents >= amount)
        if (!card || amount <= 0) throw new AppError('CONFLICT', 'This amount cannot be sent back to the card from here. Do the refund on the terminal or in your card company’s account, then record it.', 'Ce montant ne peut pas être remis sur la carte à partir d’ici. Faites le remboursement sur le terminal ou dans le compte de votre fournisseur, puis notez-le.')
        if (hasLiveTerminal(ctx)) throw liveAttemptError()
        const auditName = ctx.approvedBy && ctx.approvedBy.id !== who.id ? `${who.name} (OK: ${ctx.approvedBy.name})` : who.name
        ctx.db.prepare("INSERT INTO card_refunds (id, sale_id, payment_id, provider, original_id, amount_cents, input, staff_id, staff_name, audit_name, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,'sending',?,?)")
          .run(id, saleId, card.paymentId, card.provider, card.transactionId, amount, JSON.stringify(input), who.id, who.name, auditName, now, now)
      })()
      void run(ctx, id, t).catch((e) => console.error('refund', e))
      return toRefund(rowOf(ctx, id))
    },

    'refund.check': async ({ id }) => {
      const r = rowOf(ctx, id)
      if (isLive(r.status)) {
        try { apply(ctx, id, await checkOnce(ctx, r)) } catch (e) {
          if (!(e instanceof NeedsPersonError)) throw new AppError('CONFLICT', 'Could not reach the card company. Check the internet and try again.', 'Impossible de joindre le fournisseur. Vérifiez l’Internet et réessayez.')
          attention(ctx, r, e.message)
        }
      }
      return toRefund(rowOf(ctx, id))
    },

    'refund.resolve': async ({ id, outcome }) => {
      const who = ctx.actor()
      if (outcome !== 'approved' && outcome !== 'declined') throw invalid('Choose what happened to the refund.', 'Choisissez ce qui est arrivé au remboursement.')
      const r = rowOf(ctx, id)
      if (r.status !== outcome) {
        if (r.status !== 'waiting' && r.status !== 'unknown') throw new AppError('CONFLICT', 'This refund is already settled. Look at the receipt.', 'Ce remboursement est déjà réglé. Regardez le reçu.')
        ctx.audit('refund.resolve', `${money(r.amount_cents)}: ${outcome}`)
        // Look once more before believing a person; without an answer, their word stands.
        try { apply(ctx, id, await checkOnce(ctx, r)) } catch { /* no internet */ }
        if (!isLive(rowOf(ctx, id).status)) return toRefund(rowOf(ctx, id))
        if (outcome === 'approved') settle(ctx, id, { transactionId: null, cardLast4: null, cardBrand: null })
        else setStatus(ctx, id, 'declined', say(ctx, `Marked as not refunded by ${who.name}.`, `Noté comme non remboursé par ${who.name}.`))
      }
      return toRefund(rowOf(ctx, id))
    }
  } satisfies Pick<Handlers, 'refund.state' | 'refund.card' | 'refund.check' | 'refund.resolve'>
}
