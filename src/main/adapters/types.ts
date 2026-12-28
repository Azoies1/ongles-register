import type { AdapterInfo, Appointment } from '@shared/types'
/** Config = non-secret fields; secret(key) reads a saved token. */
/** config also carries lang ('en' | 'fr') and currency ('CAD' | 'USD') */
export interface AdapterEnv { config: Record<string, string>; secret(key: string): string | null; fetch: typeof fetch }

export type TerminalOutcome =
  | { status: 'approved'; transactionId: string; tipCents: number | null; cardLast4: string | null; cardBrand: string | null }
  | { status: 'declined' | 'cancelled'; message: string }
  /** no result yet */ | { status: 'waiting' }
/**
 * A card terminal. Rules that keep customers from being charged twice:
 *  - `start` must throw NotSentError ONLY when the request certainly never reached the terminal.
 *    Any other error or timeout means "unknown" and a person checks the screen.
 *  - `check` must only report approved for this exact reference AND amount.
 */
export interface TerminalAdapter {
  info: AdapterInfo
  /** false = the person types the amount on the terminal themselves */ automatic: boolean
  start(env: AdapterEnv, p: { reference: string; amountCents: number; tipCents: number }): Promise<void>
  check(env: AdapterEnv, p: { reference: string; amountCents: number; tipCents: number; startedAt: string }): Promise<TerminalOutcome>
  test(env: AdapterEnv): Promise<string>
  /** Left out: refunds are done on the terminal, then recorded. */ refunds?: TerminalRefunds
}

/** Saved before anything is sent, so a refund with a lost answer can still be found. */
export interface RefundPlan {
  how: 'reverse' | 'refund' | 'terminal'; transactionId: string; amountCents: number; cardLast4: string | null
  /** look for the result from this day on */ since: string; /** matching refunds that already existed */ before: string[]
}
export type RefundOutcome =
  | { status: 'approved'; transactionId: string; cardLast4: string | null; cardBrand: string | null }
  | { status: 'declined'; message: string } | { status: 'waiting' }
/**
 * Gives money back to the card that paid. Rules that keep it from being given back twice:
 *  - `plan` only reads. Any failure there means nothing was sent.
 *  - `send` must throw NotSentError ONLY when the refund certainly did not happen. Other errors mean "unknown".
 *  - `check` never sends. It reports approved only for a refund that is not in `before`.
 */
export interface TerminalRefunds {
  plan(env: AdapterEnv, p: { transactionId: string; amountCents: number }): Promise<RefundPlan>
  send(env: AdapterEnv, plan: RefundPlan, reference: string): Promise<RefundOutcome>
  check(env: AdapterEnv, plan: RefundPlan): Promise<RefundOutcome>
}
export class NotSentError extends Error {}

/** One person as the other system knows them. Never a role or a PIN: those belong to the register. */
export interface TeamMember { externalId: string; givenName: string; familyName: string; active: boolean }
export interface TeamAdapter {
  info: AdapterInfo
  /** Everyone, including people who left. Must throw rather than return part of the list. */
  fetchTeam(env: AdapterEnv): Promise<TeamMember[]>
}

export interface AppointmentAdapter {
  info: AdapterInfo
  fetchRange(env: AdapterEnv, from: Date, to: Date): Promise<Omit<Appointment, 'ticketId' | 'saleId'>[]>
  test(env: AdapterEnv): Promise<string>
}
