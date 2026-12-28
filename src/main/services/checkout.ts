import { randomInt } from 'node:crypto'
import type { Handlers } from '@shared/api'
import type { AttemptStatus, Checkout, PaymentMethod, Sale, TerminalAttempt, Ticket } from '@shared/types'
import { priceTicket, roundCash, splitTips } from '@shared/pricing'
import { money } from '@shared/format'
import { AppError, type Ctx } from '../context'
import { NotSentError, type TerminalOutcome } from '../adapters/types'
import { NeedsPersonError, terminalFor } from '../adapters/terminals'
import { addGiftEntry, cents, giftBalance, giftCodeOf, invalid } from './giftcards'
import { doneError, findTicket, hasLiveAttempt, liveAttemptError } from './tickets'
import { requireShift } from './shifts'
import { loadSale, loadPayments } from './sales'
import { kickDrawer, printReceipt } from './printing'

export interface Timing { intervalMs: number; timeoutMs: number; practiceMs: number; lingerMs: number; recheckMs: number; lostMs: number }
const defaultTiming: Timing = { intervalMs: 2500, timeoutMs: 180_000, practiceMs: 1500, lingerMs: 20_000, recheckMs: 6000, lostMs: 20_000 }
/** How far back an earlier try on the same bill is asked about before charging again. */
const RECHECK_WINDOW_MS = 30 * 60_000

interface AttemptRow { id: string; ticket_id: string; provider: string; reference: string; amount_cents: number; tip_cents: number; status: AttemptStatus; message: string; transaction_id: string | null; card_last4: string | null; card_brand: string | null; created_at: string; updated_at: string }
const toAttempt = (r: AttemptRow): TerminalAttempt => ({ id: r.id, ticketId: r.ticket_id, provider: r.provider, reference: r.reference, amountCents: r.amount_cents, tipCents: r.tip_cents, status: r.status, message: r.message, transactionId: r.transaction_id, cardLast4: r.card_last4, cardBrand: r.card_brand, createdAt: r.created_at, updatedAt: r.updated_at })
const isLive = (s: AttemptStatus): boolean => s === 'sending' || s === 'waiting' || s === 'unknown'

const attemptRow = (ctx: Ctx, id: string): AttemptRow | undefined => ctx.db.prepare('SELECT * FROM terminal_attempts WHERE id = ?').get(id) as AttemptRow | undefined
function mustAttempt(ctx: Ctx, id: string): AttemptRow {
  const r = attemptRow(ctx, id)
  if (!r) throw new AppError('NOT_FOUND', 'That card payment was not found. Go back to the bill and try again.', 'Ce paiement par carte est introuvable. Retournez à la facture et réessayez.')
  return r
}
const emitAttempt = (ctx: Ctx, id: string): void => { const r = attemptRow(ctx, id); if (r) ctx.emit('attempt', toAttempt(r)) }
interface Memory { watching: Set<string>; declined: Set<string>; starting: Set<string> }
const memories = new WeakMap<Ctx, Memory>()
function memory(ctx: Ctx): Memory {
  let m = memories.get(ctx)
  if (!m) memories.set(ctx, m = { watching: new Set(), declined: new Set(), starting: new Set() })
  return m
}
const say = (ctx: Ctx, en: string, fr: string): string => (ctx.settings().language === 'fr' ? fr : en)

function setStatus(ctx: Ctx, id: string, status: AttemptStatus, message: string): void {
  ctx.db.prepare('UPDATE terminal_attempts SET status = ?, message = ?, updated_at = ? WHERE id = ?').run(status, message, ctx.now(), id)
}

/** One transaction: the attempt is approved and its payment exists, or neither. attempt_id is unique. */
function approve(ctx: Ctx, id: string, got: { tipCents: number | null; transactionId: string | null; cardLast4: string | null; cardBrand: string | null }, revive = false): boolean {
  return ctx.db.transaction(() => {
    const a = attemptRow(ctx, id)
    // `revive`: the customer tried again on the terminal after we had written the attempt off.
    if (!a || a.status === 'approved' || !(revive || isLive(a.status))) return false
    const tip = Number.isSafeInteger(got.tipCents) && got.tipCents! >= 0 ? got.tipCents! : a.tip_cents
    ctx.db.prepare('UPDATE terminal_attempts SET status = \'approved\', message = \'\', transaction_id = ?, card_last4 = ?, card_brand = ?, updated_at = ? WHERE id = ?')
      .run(got.transactionId, got.cardLast4, got.cardBrand, ctx.now(), id)
    ctx.db.prepare('INSERT INTO payments (id, ticket_id, method, amount_cents, tip_cents, reference, card_last4, card_brand, attempt_id, created_at) VALUES (?,?,\'card\',?,?,?,?,?,?,?)')
      .run(ctx.id(), a.ticket_id, a.amount_cents, tip, got.transactionId ?? a.reference, got.cardLast4, got.cardBrand, id, ctx.now())
    return true
  })()
}

/** Apply what the provider says. A person's earlier decision is never silently overwritten. */
function applyOutcome(ctx: Ctx, id: string, outcome: TerminalOutcome): void {
  const a = attemptRow(ctx, id)
  if (!a || outcome.status === 'waiting') return
  if (isLive(a.status)) {
    if (outcome.status === 'approved') approve(ctx, id, outcome)
    else { setStatus(ctx, id, outcome.status, outcome.message); memory(ctx).declined.add(id) }
  } else {
    const approved = outcome.status === 'approved'
    if (approved === (a.status === 'approved')) return
    const message = approved
      ? say(ctx, `WARNING: the terminal company says this card was CHARGED (${money(a.amount_cents + a.tip_cents)}). Check the terminal before taking another payment, and tell a manager.`,
        `ATTENTION : le fournisseur dit que cette carte a été DÉBITÉE (${money(a.amount_cents + a.tip_cents, 'fr')}). Vérifiez le terminal avant de prendre un autre paiement et avisez un gérant.`)
      : say(ctx, 'WARNING: this was recorded as approved, but the terminal company says it was NOT charged. Check the terminal and tell a manager.',
        'ATTENTION : ceci a été noté comme approuvé, mais le fournisseur dit qu’il n’y a PAS eu de débit. Vérifiez le terminal et avisez un gérant.')
    if (a.message === message) return
    setStatus(ctx, id, a.status, message)
    ctx.audit('terminal.conflict', `${a.reference} ${money(a.amount_cents + a.tip_cents)}: recorded ${a.status}, provider says ${outcome.status}`)
    ctx.emit('terminalWarning', message)
  }
  emitAttempt(ctx, id)
}

/** check() said a person has to look: stop guessing and show them why. */
function needsPerson(ctx: Ctx, id: string, message: string): void {
  const a = attemptRow(ctx, id)
  if (!a || a.message === message) return
  setStatus(ctx, id, isLive(a.status) ? 'unknown' : a.status, message)
  ctx.audit('terminal.attention', `${a.reference} ${money(a.amount_cents + a.tip_cents)}: ${message}`)
  emitAttempt(ctx, id)
}

/** A late approval of a try written off (declined, or cancelled by hand) is recorded only if nothing else happened on that bill since. */
function lateApproval(ctx: Ctx, a: AttemptRow, outcome: Extract<TerminalOutcome, { status: 'approved' }>): void {
  const untouched = findTicket(ctx, a.ticket_id)?.status === 'open' &&
    !ctx.db.prepare('SELECT 1 FROM payments WHERE ticket_id = ? AND (voided_at IS NULL OR created_at >= ?)').get(a.ticket_id, a.created_at) &&
    !ctx.db.prepare('SELECT 1 FROM terminal_attempts WHERE ticket_id = ? AND rowid > (SELECT rowid FROM terminal_attempts WHERE id = ?)').get(a.ticket_id, a.id)
  if (!untouched) return applyOutcome(ctx, a.id, outcome)
  if (!approve(ctx, a.id, outcome, true)) return
  ctx.audit('terminal.late_approval', `${a.reference} ${money(a.amount_cents + a.tip_cents)}: approved after it was ${a.status}, payment recorded`)
  emitAttempt(ctx, a.id)
}

/** Apply a final answer, whatever a person decided in the meantime. */
function settle(ctx: Ctx, id: string, outcome: TerminalOutcome): void {
  const a = attemptRow(ctx, id)
  if (a && outcome.status === 'approved' && (a.status === 'declined' || a.status === 'cancelled')) lateApproval(ctx, a, outcome)
  else applyOutcome(ctx, id, outcome)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms).unref() })

async function checkOnce(ctx: Ctx, a: AttemptRow): Promise<TerminalOutcome> {
  // Practice mode must never reach a real terminal.
  if (ctx.practice) return { status: 'approved', transactionId: `PRACTICE-${a.reference}`, tipCents: null, cardLast4: '0000', cardBrand: 'Practice' }
  const { adapter, env } = terminalFor(ctx, a.provider)
  return adapter.check(env, { reference: a.reference, amountCents: a.amount_cents, tipCents: a.tip_cents, startedAt: a.created_at })
}


/** Ask until the provider gives a final answer, or for about three minutes. Safe to call twice. */
export async function watchAttempt(ctx: Ctx, attemptId: string, timing: Partial<Timing> = {}): Promise<void> {
  const t = { ...defaultTiming, ...timing }
  const { watching } = memory(ctx)
  if (watching.has(attemptId)) return
  watching.add(attemptId)
  try {
    const end = Date.now() + t.timeoutMs
    let failingSince = 0, lost = false
    while (Date.now() < end) {
      await sleep(ctx.practice ? t.practiceMs : t.intervalMs)
      if (!ctx.db.open) return
      const a = attemptRow(ctx, attemptId)
      if (!a || a.status === 'failed' || (ctx.practice && !isLive(a.status))) return
      let outcome: TerminalOutcome
      try { outcome = await checkOnce(ctx, a) } catch (e) {
        if (e instanceof NeedsPersonError) { if (ctx.db.open) needsPerson(ctx, attemptId, e.message); return }
        // Weak internet: try again. If it lasts, say so, and keep asking.
        failingSince ||= Date.now()
        if (ctx.db.open && !lost && Date.now() - failingSince >= t.lostMs && attemptRow(ctx, attemptId)?.status === 'waiting') {
          lost = true
          setStatus(ctx, attemptId, 'unknown', '')
          ctx.audit('terminal.attention', `${a.reference} ${money(a.amount_cents + a.tip_cents)}: no contact, ${e instanceof Error ? e.message : String(e)}`)
          emitAttempt(ctx, attemptId)
        }
        continue
      }
      if (!ctx.db.open) return
      failingSince = 0
      if (outcome.status === 'waiting') {
        if (lost && attemptRow(ctx, attemptId)?.status === 'unknown') { setStatus(ctx, attemptId, 'waiting', ''); emitAttempt(ctx, attemptId) }
        lost = false
        continue
      }
      settle(ctx, attemptId, outcome)
      if (outcome.status !== 'approved' && memory(ctx).declined.has(attemptId)) await linger(ctx, attemptId, t)
      return
    }
    if (attemptRow(ctx, attemptId)?.status === 'waiting') {
      setStatus(ctx, attemptId, 'unknown', '')
      emitAttempt(ctx, attemptId)
    }
  } finally { watching.delete(attemptId) }
}

/** Customers often tap another card right after a decline: keep asking quietly for a little while. */
async function linger(ctx: Ctx, attemptId: string, t: Timing): Promise<void> {
  const end = Date.now() + t.lingerMs
  while (Date.now() < end) {
    await sleep(t.intervalMs)
    if (!ctx.db.open) return
    const a = attemptRow(ctx, attemptId)
    if (!a || (a.status !== 'declined' && a.status !== 'cancelled')) return
    try {
      const outcome = await checkOnce(ctx, a)
      if (!ctx.db.open) return
      if (outcome.status === 'approved') return lateApproval(ctx, a, outcome)
    } catch (e) {
      if (e instanceof NeedsPersonError) { if (ctx.db.open) needsPerson(ctx, attemptId, e.message); return }
    }
  }
}

/** Earlier tries on this bill that could still turn out to have charged the card. */
const earlierTries = (ctx: Ctx, ticketId: string): AttemptRow[] => ctx.practice ? [] :
  ctx.db.prepare("SELECT * FROM terminal_attempts WHERE ticket_id = ? AND status IN ('declined','cancelled','failed','unknown') AND created_at >= ? ORDER BY rowid DESC")
    .all(ticketId, new Date(Date.parse(ctx.now()) - RECHECK_WINDOW_MS).toISOString()) as AttemptRow[]

/** Returns true when one of them had in fact been approved: it is now recorded, so do not charge again. */
async function recheck(ctx: Ctx, tries: AttemptRow[], recheckMs: number): Promise<boolean> {
  const results = await Promise.all(tries.map(async (a) => {
    try {
      const late = sleep(recheckMs).then((): never => { throw new Error('too slow') })
      return { a, outcome: await Promise.race([checkOnce(ctx, a), late]), problem: null }
    } catch (e) {
      // No answer: a new charge is still safe after a definite result; a live 'unknown' blocks it anyway.
      return { a, outcome: null, problem: e instanceof NeedsPersonError ? e.message : null }
    }
  }))
  let charged = false
  for (const { a, outcome, problem } of results) {
    if (problem) {
      needsPerson(ctx, a.id, problem)
      throw new AppError('CONFLICT', problem, problem)
    }
    if (outcome?.status === 'approved') {
      if (approve(ctx, a.id, outcome, true)) {
        ctx.audit('terminal.late_approval', `${a.reference} ${money(a.amount_cents + a.tip_cents)}: found approved before a new charge, payment recorded`)
        emitAttempt(ctx, a.id)
      }
      charged = true
    } else if (outcome && a.status === 'unknown') applyOutcome(ctx, a.id, outcome)
    // It may also have been recorded by someone else while we were asking.
    if (attemptRow(ctx, a.id)?.status === 'approved') charged = true
  }
  return charged
}

async function runAttempt(ctx: Ctx, id: string, timing: Partial<Timing>): Promise<void> {
  // Let the handler return the saved 'sending' attempt first.
  await Promise.resolve()
  if (!ctx.db.open) return
  const a = attemptRow(ctx, id)!
  let status: AttemptStatus = 'waiting', message = ''
  if (!ctx.practice) {
    try {
      const { adapter, env } = terminalFor(ctx, a.provider)
      await adapter.start(env, { reference: a.reference, amountCents: a.amount_cents, tipCents: a.tip_cents })
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      if (e instanceof NotSentError) { status = 'failed'; message = detail }
      else status = 'unknown'
    }
  }
  if (!ctx.db.open) return
  if (attemptRow(ctx, id)?.status === 'sending') { setStatus(ctx, id, status, message); emitAttempt(ctx, id) }
  if (status !== 'failed') await watchAttempt(ctx, id, timing)
}

/** At app start: anything in flight is now uncertain, so ask the provider once. */
export async function recoverAttempts(ctx: Ctx): Promise<void> {
  const changed = ctx.db.prepare("SELECT id FROM terminal_attempts WHERE status IN ('sending','waiting')").all() as { id: string }[]
  for (const { id } of changed) { setStatus(ctx, id, 'unknown', ''); emitAttempt(ctx, id) }
  const open = ctx.db.prepare("SELECT * FROM terminal_attempts WHERE status = 'unknown'").all() as AttemptRow[]
  for (const a of open) {
    try {
      const outcome = await checkOnce(ctx, a)
      if (ctx.db.open) applyOutcome(ctx, a.id, outcome)
    } catch (e) {
      // Offline: the person can check again from the bill.
      if (e instanceof NeedsPersonError && ctx.db.open) needsPerson(ctx, a.id, e.message)
    }
  }
}

function openTicket(ctx: Ctx, id: string): Ticket {
  const found = findTicket(ctx, id)
  if (!found) throw new AppError('NOT_FOUND', 'This bill no longer exists. Start a new one.', 'Cette facture n’existe plus. Commencez-en une nouvelle.')
  if (found.status === 'done') throw doneError()
  return found.ticket
}
/** Checked before any money is taken, so a bill can't get stuck paid but impossible to finish. */
function checkSellable(ticket: Ticket): void {
  if (!ticket.lines.length) throw invalid('This bill is empty. Add something first.', 'Cette facture est vide. Ajoutez d’abord un article.')
  for (const l of ticket.lines) {
    if (l.kind !== 'giftcard') continue
    giftCodeOf(l.giftCode)
    if (l.unitCents <= 0) throw invalid('A gift card needs an amount larger than zero.', 'Une carte-cadeau doit avoir un montant plus grand que zéro.')
  }
}

function checkout(ctx: Ctx, ticketId: string): Checkout {
  const found = findTicket(ctx, ticketId)
  if (!found) throw new AppError('NOT_FOUND', 'This bill no longer exists. Start a new one.', 'Cette facture n’existe plus. Commencez-en une nouvelle.')
  const totals = priceTicket(found.ticket, ctx.settings().taxes)
  const payments = loadPayments(ctx, 'ticket_id', ticketId)
  const paidCents = payments.reduce((a, p) => a + p.amountCents, 0)
  const last = ctx.db.prepare('SELECT * FROM terminal_attempts WHERE ticket_id = ? ORDER BY rowid DESC LIMIT 1').get(ticketId) as AttemptRow | undefined
  return { ticket: found.ticket, totals, payments, paidCents, dueCents: totals.totalCents - paidCents, tipCents: payments.reduce((a, p) => a + p.tipCents, 0), attempt: last ? toAttempt(last) : null }
}

/** Common checks before taking money. Returns what is still owed. */
function readyToPay(ctx: Ctx, ticketId: string, method: PaymentMethod): { ticket: Ticket; due: number } {
  const ticket = openTicket(ctx, ticketId)
  requireShift(ctx)
  if (!ctx.settings().sale.methods[method]) throw invalid('This way of paying is turned off. Choose another one.', 'Ce mode de paiement est désactivé. Choisissez-en un autre.')
  if (hasLiveAttempt(ctx, ticketId)) throw liveAttemptError()
  checkSellable(ticket)
  return { ticket, due: checkout(ctx, ticketId).dueCents }
}
function checkAmount(amount: number, tip: number, due: number): void {
  if (amount > Math.max(due, 0)) throw invalid(`That is more than what is left to pay (${money(Math.max(due, 0))}).`, `C’est plus que ce qu’il reste à payer (${money(Math.max(due, 0), 'fr')}).`)
  if (amount <= 0 && tip <= 0) {
    if (due <= 0) throw new AppError('CONFLICT', 'There is nothing left to pay. Finish the sale.', 'Il ne reste rien à payer. Terminez la vente.')
    throw invalid('Type an amount larger than zero.', 'Saisissez un montant plus grand que zéro.')
  }
}

function complete(ctx: Ctx, ticketId: string): { sale: Sale; changeCents: number; created: boolean } {
  const actor = ctx.actor()
  return ctx.db.transaction(() => {
    const done = ctx.db.prepare('SELECT id FROM sales WHERE ticket_id = ?').get(ticketId) as { id: string } | undefined
    if (done) {
      const sale = loadSale(ctx, done.id)
      return { sale, changeCents: sale.payments.reduce((a, p) => a + p.changeCents, 0), created: false }
    }
    const ticket = openTicket(ctx, ticketId)
    const shift = requireShift(ctx)
    if (hasLiveAttempt(ctx, ticketId)) throw liveAttemptError()
    checkSellable(ticket)
    const { totals, payments, dueCents, tipCents } = checkout(ctx, ticketId)
    if (dueCents > 0) throw new AppError('CONFLICT', `There is still ${money(dueCents)} to pay.`, `Il reste ${money(dueCents, 'fr')} à payer.`)
    if (dueCents < 0) throw new AppError('CONFLICT', 'More was paid than the bill. Remove a payment and take it again.', 'Le montant payé dépasse la facture. Retirez un paiement et reprenez-le.')

    const id = ctx.id(), number = ctx.nextNumber('sale'), now = ctx.now()
    ctx.db.prepare(`INSERT INTO sales (id, number, type, ticket_id, shift_id, cashier_id, cashier_name, customer_id, customer_name, note,
        subtotal_cents, discount_cents, net_cents, tax_cents, taxes, total_cents, tip_cents, rounding_cents, created_at) VALUES (?,?,'sale',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, number, ticketId, shift.id, actor.id, actor.name, ticket.customerId, ticket.customerName, ticket.note, totals.subtotalCents, totals.discountCents, totals.netCents,
        totals.taxCents, JSON.stringify(totals.taxes), totals.totalCents, tipCents, payments.reduce((a, p) => a + p.roundingCents, 0), now)

    const item = ctx.db.prepare('SELECT i.track_stock, i.name, i.name_fr, c.name AS category FROM items i LEFT JOIN categories c ON c.id = i.category_id WHERE i.id = ?')
    const staff = ctx.db.prepare('SELECT name, commission_pct FROM staff WHERE id = ?')
    const insert = ctx.db.prepare(`INSERT INTO sale_lines (id, sale_id, pos, kind, item_id, category_name, name, qty, unit_cents, gross_cents, discount_cents, net_cents, tax_cents, taxes,
        staff_id, staff_name, commission_pct, gift_code, name_en, name_fr) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    const earners: { staffId: string | null; staffName: string | null; netCents: number }[] = []
    ticket.lines.forEach((l, pos) => {
      const t = totals.lines[pos]
      const it = l.itemId ? (item.get(l.itemId) as { track_stock: number; name: string; name_fr: string; category: string | null } | undefined) : undefined
      const who = l.staffId ? (staff.get(l.staffId) as { name: string; commission_pct: number } | undefined) : undefined
      const code = l.kind === 'giftcard' ? giftCodeOf(l.giftCode) : null
      insert.run(ctx.id(), id, pos, l.kind, l.itemId, it?.category ?? null, l.name, l.qty, l.unitCents, t.grossCents, t.discountCents, t.netCents, t.taxCents, JSON.stringify(t.taxes),
        who ? l.staffId : null, who?.name ?? null, who?.commission_pct ?? 0, code, it?.name ?? null, it?.name_fr ?? null)
      if (who && !code) earners.push({ staffId: l.staffId, staffName: who.name, netCents: t.netCents })
      if (code) addGiftEntry(ctx, { code, deltaCents: t.netCents, kind: 'issue', saleNumber: number })
      if (it?.track_stock && l.kind === 'product') {
        ctx.db.prepare('UPDATE items SET stock_qty = stock_qty - ? WHERE id = ?').run(l.qty, l.itemId)
        ctx.db.prepare('INSERT INTO stock_moves (id, item_id, delta, reason, sale_id, at) VALUES (?,?,?,?,?,?)').run(ctx.id(), l.itemId, -l.qty, 'sale', id, now)
      }
    })
    ctx.db.prepare('UPDATE payments SET sale_id = ? WHERE ticket_id = ? AND voided_at IS NULL').run(id, ticketId)
    ctx.db.prepare('UPDATE gift_entries SET sale_number = ? WHERE payment_id IN (SELECT id FROM payments WHERE sale_id = ?)').run(number, id)
    for (const s of splitTips(tipCents, earners, actor)) ctx.db.prepare('INSERT INTO tip_shares (sale_id, staff_id, staff_name, cents) VALUES (?,?,?,?)').run(id, s.staffId, s.staffName, s.cents)
    ctx.db.prepare("UPDATE tickets SET status = 'done', updated_at = ? WHERE id = ?").run(now, ticketId)
    ctx.db.prepare('UPDATE appointments SET ticket_id = ?, sale_id = ? WHERE ticket_id = ? OR id = ?').run(ticketId, id, ticketId, ticket.appointmentId)
    const sale = loadSale(ctx, id)
    return { sale, changeCents: sale.payments.reduce((a, p) => a + p.changeCents, 0), created: true }
  })()
}

/** The sale is already saved: a printer or drawer problem must never undo or fail it. */
function afterSale(ctx: Ctx, sale: Sale): void {
  const { printer, receipt } = ctx.settings()
  const quietly = (job: () => Promise<unknown>): void => { void Promise.resolve().then(job).catch((e) => console.error('after sale', e)) }
  if (printer.openDrawerOnCash && sale.payments.some((p) => p.method === 'cash')) quietly(() => kickDrawer(ctx))
  if (receipt.autoPrint === 'always') quietly(() => printReceipt(ctx, sale.id))
}

/** Saves the attempt, THEN talks to the terminal in the background. */
function startAttempt(ctx: Ctx, ticketId: string, amountCents: number, tipCents: number, timing: Partial<Timing>): Checkout {
  const id = ctx.id()
  try {
    ctx.db.transaction(() => {
      const provider = ctx.settings().terminal.provider
      if (!terminalFor(ctx).adapter.automatic) throw invalid('No connected terminal is set up. Type the amount on the terminal, then record a card payment.', 'Aucun terminal n’est relié. Saisissez le montant sur le terminal, puis notez un paiement par carte.')
      const { due } = readyToPay(ctx, ticketId, 'card')
      // The index covers every bill: one terminal, one charge at a time.
      if (ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE status IN ('sending','waiting','unknown')").get()) throw liveAttemptError()
      if (ctx.db.prepare("SELECT 1 FROM card_refunds WHERE status IN ('sending','waiting')").get()) throw new AppError('CONFLICT', 'A card refund is in progress. Wait until it is done, then take this payment.', 'Un remboursement par carte est en cours. Attendez qu’il soit terminé, puis prenez ce paiement.')
      checkAmount(amountCents, tipCents, due)
      const reference = `R${Date.now().toString(36)}${randomInt(36 ** 5).toString(36).padStart(5, '0')}`.toUpperCase()
      const now = ctx.now()
      ctx.db.prepare("INSERT INTO terminal_attempts (id, ticket_id, provider, reference, amount_cents, tip_cents, status, created_at, updated_at) VALUES (?,?,?,?,?,?,'sending',?,?)")
        .run(id, ticketId, provider, reference, amountCents, tipCents, now, now)
    })()
  } catch (e) {
    if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw liveAttemptError()
    throw e
  }
  emitAttempt(ctx, id)
  const out = checkout(ctx, ticketId)
  void runAttempt(ctx, id, timing).catch((e) => console.error('terminal', e))
  return out
}

export function checkoutService(ctx: Ctx, timing: Partial<Timing> = {}) {
  return {
    'checkout.get': ({ ticketId }) => checkout(ctx, ticketId),

    'checkout.pay': (input) => {
      const { ticketId, method } = input
      ctx.actor()
      const tip = cents(input.tipCents ?? 0)
      const asked = input.amountCents === undefined ? null : cents(input.amountCents)
      ctx.db.transaction(() => {
        const { ticket, due } = readyToPay(ctx, ticketId, method)
        let amount = asked ?? Math.max(due, 0)
        let tendered: number | null = null, change = 0, rounding = 0, giftCode: string | null = null
        const id = ctx.id()
        if (method === 'cash') {
          if (amount > Math.max(due, 0)) checkAmount(amount, tip, due)
          const settles = amount === Math.max(due, 0)
          const toPay = settles ? roundCash(amount + tip, ctx.settings().sale.cashRounding) : amount + tip
          tendered = cents(input.tenderedCents ?? toPay)
          if (tendered >= toPay) { rounding = toPay - amount - tip; change = tendered - toPay } else if (tendered >= amount + tip) {
            // Between the exact bill and the rounded-up amount: it settles, the odd cent is rounding.
            rounding = tendered - amount - tip
          } else {
            amount = tendered - tip
            if (amount <= 0) throw invalid('The cash received is not enough to cover the tip. Type the amount received again.', 'L’argent reçu ne couvre pas le pourboire. Saisissez de nouveau le montant reçu.')
          }
        }
        checkAmount(amount, tip, due)
        if (method === 'giftcard') {
          if (ticket.lines.some((l) => l.kind === 'giftcard')) throw invalid('A gift card cannot be used to buy a gift card. Choose another way to pay.', 'On ne peut pas acheter une carte-cadeau avec une carte-cadeau. Choisissez un autre mode de paiement.')
          giftCode = giftCodeOf(input.giftCode)
          const card = ctx.db.prepare('SELECT active FROM gift_cards WHERE code = ?').get(giftCode) as { active: number } | undefined
          if (!card?.active) throw new AppError('NOT_FOUND', 'No active gift card has this code. Check the code and try again.', 'Aucune carte-cadeau active n’a ce code. Vérifiez le code et réessayez.')
          const has = giftBalance(ctx, giftCode)
          if (has < amount + tip) throw new AppError('CONFLICT', `This gift card only has ${money(has)} left. Use a smaller amount, then take the rest another way.`, `Il reste seulement ${money(has, 'fr')} sur cette carte-cadeau. Utilisez un montant plus petit, puis payez le reste autrement.`)
        }
        const reference = String(input.reference ?? '').trim().slice(0, 100) || null
        ctx.db.prepare('INSERT INTO payments (id, ticket_id, method, amount_cents, tip_cents, tendered_cents, change_cents, rounding_cents, reference, gift_code, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .run(id, ticketId, method, amount, tip, tendered, change, rounding, reference, giftCode, ctx.now())
        if (giftCode) addGiftEntry(ctx, { code: giftCode, deltaCents: -(amount + tip), kind: 'redeem', paymentId: id })
      })()
      return checkout(ctx, ticketId)
    },

    'checkout.unpay': ({ ticketId, paymentId, reason }) => {
      const why = String(reason ?? '').trim().slice(0, 500)
      ctx.db.transaction(() => {
        openTicket(ctx, ticketId)
        const p = ctx.db.prepare('SELECT method, amount_cents, tip_cents, gift_code, attempt_id FROM payments WHERE id = ? AND ticket_id = ? AND voided_at IS NULL AND sale_id IS NULL').get(paymentId, ticketId) as
          { method: PaymentMethod; amount_cents: number; tip_cents: number; gift_code: string | null; attempt_id: string | null } | undefined
        if (!p) throw new AppError('NOT_FOUND', 'That payment was already removed.', 'Ce paiement a déjà été retiré.')
        if (p.attempt_id && !why) throw invalid('First cancel the payment on the card terminal, then write why you are removing it.', 'Annulez d’abord le paiement sur le terminal, puis écrivez pourquoi vous le retirez.')
        ctx.db.prepare('UPDATE payments SET voided_at = ?, void_reason = ? WHERE id = ?').run(ctx.now(), why, paymentId)
        if (p.gift_code) addGiftEntry(ctx, { code: p.gift_code, deltaCents: p.amount_cents + p.tip_cents, kind: 'refund', paymentId, note: 'payment removed' })
        ctx.audit('payment.remove', `${p.method} ${money(p.amount_cents + p.tip_cents)} ${why}`.trim())
      })()
      return checkout(ctx, ticketId)
    },

    'checkout.terminalStart': ({ ticketId, amountCents, tipCents }) => {
      ctx.actor()
      cents(amountCents); cents(tipCents)
      openTicket(ctx, ticketId)
      requireShift(ctx)
      const start = (): Checkout => startAttempt(ctx, ticketId, amountCents, tipCents, timing)
      const tries = earlierTries(ctx, ticketId)
      if (!tries.length) return start()
      const { starting } = memory(ctx)
      if (starting.has(ticketId)) throw liveAttemptError()
      starting.add(ticketId)
      return recheck(ctx, tries, timing.recheckMs ?? defaultTiming.recheckMs)
        .then((charged) => (charged ? checkout(ctx, ticketId) : start()))
        .finally(() => starting.delete(ticketId))
    },

    'checkout.terminalCheck': async ({ attemptId }) => {
      const a = mustAttempt(ctx, attemptId)
      if (a.status !== 'approved' && a.status !== 'failed') {
        let outcome: TerminalOutcome
        try { outcome = await checkOnce(ctx, a) } catch (e) {
          if (e instanceof NeedsPersonError) { needsPerson(ctx, attemptId, e.message); return checkout(ctx, a.ticket_id) }
          throw new AppError('CONFLICT', 'Could not reach the terminal company. Check the internet and try again, or read the terminal’s screen and choose Approved or Declined.', 'Impossible de joindre le fournisseur du terminal. Vérifiez l’Internet et réessayez, ou lisez l’écran du terminal et choisissez Approuvé ou Refusé.')
        }
        settle(ctx, attemptId, outcome)
      }
      return checkout(ctx, a.ticket_id)
    },

    'checkout.terminalResolve': async ({ attemptId, outcome, tipCents }) => {
      const who = ctx.actor()
      if (outcome !== 'approved' && outcome !== 'declined' && outcome !== 'cancelled') throw invalid('Choose Approved or Declined.', 'Choisissez Approuvé ou Refusé.')
      const tip = tipCents === undefined ? null : cents(tipCents)
      const a = mustAttempt(ctx, attemptId)
      if (a.status === outcome) return checkout(ctx, a.ticket_id)
      // Still on its way: the terminal could light up after we let go of it.
      if (a.status === 'sending') throw liveAttemptError()
      // Ask once more: a card approved a second ago must be recorded. (Practice has no provider to ask.)
      if (isLive(a.status) && !ctx.practice) {
        try {
          const late = sleep(timing.recheckMs ?? defaultTiming.recheckMs).then((): never => { throw new Error('too slow') })
          const now = await Promise.race([checkOnce(ctx, a), late])
          if (now.status === 'approved') { settle(ctx, attemptId, now); return checkout(ctx, a.ticket_id) }
        } catch (e) {
          // Shown once; after reading it, the person's answer counts.
          if (e instanceof NeedsPersonError && attemptRow(ctx, attemptId)?.message !== e.message) { needsPerson(ctx, attemptId, e.message); return checkout(ctx, a.ticket_id) }
          // No contact: the person at the terminal knows best.
        }
      }
      ctx.db.transaction(() => {
        const now = mustAttempt(ctx, attemptId)
        if (now.status === outcome || (now.status === 'approved' && isLive(a.status))) return // answered while we were asking
        if (!isLive(now.status)) throw new AppError('CONFLICT', 'This card payment is already settled. Look at the bill to see what was paid.', 'Ce paiement par carte est déjà réglé. Regardez la facture pour voir ce qui a été payé.')
        if (outcome === 'approved') approve(ctx, attemptId, { tipCents: tip, transactionId: null, cardLast4: null, cardBrand: null })
        else setStatus(ctx, attemptId, outcome, outcome === 'declined' ? say(ctx, `Marked declined by ${who.name}.`, `Noté refusé par ${who.name}.`) : say(ctx, `Cancelled by ${who.name}.`, `Annulé par ${who.name}.`))
        ctx.audit('terminal.resolve', `${a.reference} ${money(a.amount_cents + (tip ?? a.tip_cents))}: ${outcome}`)
      })()
      emitAttempt(ctx, attemptId)
      // Keep asking quietly for a while, in case the card goes through after all.
      void watchAttempt(ctx, attemptId, timing).catch((e) => console.error('terminal', e))
      return checkout(ctx, a.ticket_id)
    },

    'checkout.complete': ({ ticketId }) => {
      const { sale, changeCents, created } = complete(ctx, ticketId)
      if (created) afterSale(ctx, sale)
      return { sale, changeCents }
    }
  } satisfies Pick<Handlers, 'checkout.get' | 'checkout.pay' | 'checkout.unpay' | 'checkout.terminalStart' | 'checkout.terminalCheck' | 'checkout.terminalResolve' | 'checkout.complete'>
}
