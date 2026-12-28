import { createHash } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { NeedsPersonError } from './errors'
import { NotSentError, type AdapterEnv, type RefundOutcome, type RefundPlan, type TerminalAdapter, type TerminalOutcome, type TerminalRefunds } from '../types'

const BASE = 'https://api.helcim.com/v2'
const TIMEOUT_MS = 12_000
/** The request certainly did not reach Helcim. Anything else is "unknown". */
const NEVER_SENT = ['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH']
/** Helcim refused the request, so nothing went to the terminal. */
const REJECTED = [400, 401, 403, 404, 422]

/** integrations.test passes config.lang; elsewhere both languages are shown. */
const say = (env: AdapterEnv, en: string, fr: string): string => (env.config.lang === 'fr' ? fr : env.config.lang === 'en' ? en : `${en} / ${fr}`)

const currencyOf = (env: AdapterEnv): string => env.config.currency || 'CAD'

/** 25–36 characters, always the same for the same reference. */
export const idempotencyKey = (reference: string): string =>
  /^[A-Za-z0-9_-]{25,36}$/.test(reference) ? reference : createHash('sha256').update(reference).digest('hex').slice(0, 32)

function credentials(env: AdapterEnv): { token: string; device: string } {
  return { token: (env.secret('apiToken') ?? '').trim(), device: (env.config.deviceCode ?? '').trim() }
}
const request = (env: AdapterEnv, token: string, path: string, init: RequestInit = {}): Promise<Response> =>
  env.fetch(BASE + path, { ...init, headers: { accept: 'application/json', 'api-token': token, ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) })

function neverSent(e: unknown): boolean {
  const cause = (e as { cause?: { code?: string; errors?: { code?: string }[] } } | null)?.cause
  if (!cause) return false
  if (cause.code && NEVER_SENT.includes(cause.code)) return true
  return !!cause.errors?.length && cause.errors.every((x) => NEVER_SENT.includes(x.code ?? ''))
}

function rejection(env: AdapterEnv, status: number): string {
  if (status === 401 || status === 403) return say(env, 'Helcim refused the API token. Nothing was sent. Ask the owner to check it in Settings, and type the amount on the terminal for now.', 'Helcim a refusé le jeton API. Rien n’a été envoyé. Demandez au propriétaire de le vérifier dans les Réglages et tapez le montant sur le terminal en attendant.')
  if (status === 404) return say(env, 'Helcim cannot find this terminal. Nothing was sent. Check that the terminal is on, connected to the internet, and that its device code is correct in Settings.', 'Helcim ne trouve pas ce terminal. Rien n’a été envoyé. Vérifiez que le terminal est allumé, branché à Internet et que son code d’appareil est bon dans les Réglages.')
  return say(env, `Helcim did not accept the payment request (error ${status}). Nothing was sent. You can try again, or type the amount on the terminal.`, `Helcim n’a pas accepté la demande de paiement (erreur ${status}). Rien n’a été envoyé. Réessayez ou tapez le montant sur le terminal.`)
}
const unsure = (env: AdapterEnv): string =>
  say(env, 'We are not sure the terminal got the request. Look at the terminal screen before doing anything else.', 'Nous ne savons pas si le terminal a reçu la demande. Regardez l’écran du terminal avant de faire autre chose.')
const warn = (env: AdapterEnv, en: string, fr: string): string =>
  say(env, `${en} Check the terminal and your Helcim account before taking another payment.`, `${fr} Vérifiez le terminal et votre compte Helcim avant de prendre un autre paiement.`)
/** Could not get an answer: worth asking again. */
const checkTerminal = (env: AdapterEnv, en: string, fr: string): Error => new Error(warn(env, en, fr))
/** Helcim answered, and the money does not look right. */
const needsPerson = (env: AdapterEnv, en: string, fr: string): Error => new NeedsPersonError(warn(env, en, fr))

type Row = Record<string, unknown>
const cents = (v: unknown): number => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Math.round(Number(v) * 100) : NaN)
const upper = (v: unknown): string => String(v ?? '').toUpperCase()
const brands: Record<string, string> = { VI: 'Visa', MC: 'Mastercard', AX: 'Amex', DI: 'Discover', IN: 'Interac' }

const lastFour = (v: unknown): string | null => /(\d{4})\D*$/.exec(String(v ?? ''))?.[1] ?? null
const brandOf = (v: unknown): string | null => brands[upper(v)] ?? (String(v ?? '') || null)

/** Debit networks. Helcim refunds these only on the terminal, with the customer's card. */
const DEBIT = ['IN', 'DB', 'MR', 'AF', 'AO', 'CU', 'EB', 'EX', 'IL', 'NT', 'NY', 'PS', 'ST', 'SZ', 'AT']
const REFUND_TYPES = ['REFUND', 'REVERSE']
const byHand = (env: AdapterEnv): string => say(env, 'You can do the refund in your Helcim account, then record it here.', 'Vous pouvez faire le remboursement dans votre compte Helcim, puis le noter ici.')
const notSent = (env: AdapterEnv, en: string, fr: string): NotSentError => new NotSentError(`${say(env, en, fr)} ${byHand(env)}`)
const keyRefused = (env: AdapterEnv): NotSentError => notSent(env, 'Nothing was refunded: the Helcim key in this register is not allowed to do refunds. In Helcim, set its Transaction Processing to Admin.', 'Rien n’a été remboursé : la clé Helcim de cette caisse n’a pas le droit de rembourser. Dans Helcim, mettez son Transaction Processing à Admin.')
const refundOffline = (env: AdapterEnv): NotSentError => new NotSentError(say(env, 'Could not reach Helcim, so nothing was refunded. Check the internet and try again.', 'Impossible de joindre Helcim : rien n’a été remboursé. Vérifiez l’Internet et réessayez.'))
/** Helcim asks for an address with every refund: this computer's own. */
const localAddress = (): string => Object.values(networkInterfaces()).flat().find((a) => a?.family === 'IPv4' && !a.internal)?.address ?? '127.0.0.1'

/** Approved refunds of this amount to this card. Helcim does not say which payment a refund belongs to. */
async function refundsLike(env: AdapterEnv, p: Pick<RefundPlan, 'since' | 'amountCents' | 'cardLast4'>): Promise<Row[]> {
  const res = await request(env, credentials(env).token, `/card-transactions?dateFrom=${p.since}`)
  if (!res.ok) throw new Error(`Helcim: ${res.status}`)
  const body = (await res.json()) as unknown
  const list = Array.isArray(body) ? body : (body as { data?: unknown } | null)?.data
  if (!Array.isArray(list)) throw new Error('Helcim: unexpected answer')
  return (list as (Row | null)[]).filter((r): r is Row => !!r && REFUND_TYPES.includes(upper(r.type)) && upper(r.status) === 'APPROVED' && Math.abs(cents(r.amount)) === p.amountCents && lastFour(r.cardNumber) === p.cardLast4)
}

const refunds: TerminalRefunds = {
  async plan(env, p) {
    const { token, device } = credentials(env)
    if (!token) throw keyRefused(env)
    const read = async (path: string): Promise<Row> => {
      let res: Response
      try { res = await request(env, token, path) } catch { throw refundOffline(env) }
      if (res.status === 401 || res.status === 403) throw keyRefused(env)
      if (!res.ok) throw notSent(env, `Helcim could not find this payment (error ${res.status}), so nothing was refunded.`, `Helcim ne trouve pas ce paiement (erreur ${res.status}) : rien n’a été remboursé.`)
      return ((await res.json().catch(() => null)) ?? {}) as Row
    }
    const paid = await read(`/card-transactions/${encodeURIComponent(p.transactionId)}`)
    if (upper(paid.type) !== 'PURCHASE' || upper(paid.status) !== 'APPROVED' || !(cents(paid.amount) >= p.amountCents)) throw notSent(env, 'Helcim’s record of this payment does not match the receipt, so nothing was refunded.', 'Le paiement chez Helcim ne correspond pas au reçu : rien n’a été remboursé.')
    // No batch yet means the day is still open. Helcim itself refuses the wrong choice.
    const closed = Number(paid.cardBatchId) ? ['true', '1'].includes(String((await read(`/card-batches/${Number(paid.cardBatchId)}`)).closed)) : false
    if (!closed && cents(paid.amount) !== p.amountCents) throw notSent(env, 'Nothing was refunded. Until Helcim closes the day (usually 5 PM), it can only give back the whole payment, tip included. Refund everything, or try again tomorrow.', 'Rien n’a été remboursé. Tant que Helcim n’a pas fermé la journée (habituellement à 17 h), il peut seulement rendre le paiement au complet, pourboire compris. Remboursez tout ou réessayez demain.')
    const how = !closed ? 'reverse' : DEBIT.includes(upper(paid.cardType)) ? 'terminal' : 'refund'
    if (how === 'terminal' && !device) throw notSent(env, 'A debit refund needs the card terminal, and it is not set up. Nothing was refunded.', 'Un remboursement débit se fait sur le terminal, qui n’est pas configuré. Rien n’a été remboursé.')
    // Helcim's days are in Mountain Time: start a day early.
    const plan: RefundPlan = { how, transactionId: p.transactionId, amountCents: p.amountCents, cardLast4: lastFour(paid.cardNumber), since: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), before: [] }
    try { plan.before = (await refundsLike(env, plan)).map((r) => String(r.transactionId)) } catch { throw refundOffline(env) }
    return plan
  },

  async send(env, plan, reference) {
    const { token, device } = credentials(env), id = Number(plan.transactionId), amount = plan.amountCents / 100
    const [path, body] = plan.how === 'terminal' ? [`/devices/${encodeURIComponent(device)}/payment/refund`, { transactionAmount: amount, originalTransactionId: id }]
      : plan.how === 'refund' ? ['/payment/refund', { originalTransactionId: id, amount, ipAddress: localAddress() }] : ['/payment/reverse', { cardTransactionId: id, ipAddress: localAddress() }]
    let res: Response
    try {
      res = await request(env, token, path, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey(reference) }, body: JSON.stringify(body) })
    } catch (e) {
      if (neverSent(e)) throw refundOffline(env)
      throw e
    }
    if (res.status === 401 || res.status === 403) throw keyRefused(env)
    if (plan.how === 'terminal' && (res.status === 404 || res.status === 409)) throw notSent(env, 'The terminal did not answer, so nothing was refunded. Wake it up, check that it is on its payment screen, and try again.', 'Le terminal n’a pas répondu : rien n’a été remboursé. Réveillez-le, vérifiez qu’il est à l’écran de paiement et réessayez.')
    if (REJECTED.includes(res.status)) throw notSent(env, `Helcim refused this refund (error ${res.status}). Nothing was refunded.`, `Helcim a refusé ce remboursement (erreur ${res.status}). Rien n’a été remboursé.`)
    if (!res.ok) throw new Error(`Helcim: ${res.status}`)
    if (plan.how === 'terminal') return { status: 'waiting' }
    const row = (await res.json()) as Row
    if (upper(row.status) === 'DECLINED') return { status: 'declined', message: `${say(env, 'The card company declined the refund. Nothing was refunded.', 'La compagnie de carte a refusé le remboursement. Rien n’a été remboursé.')} ${byHand(env)}` }
    if (upper(row.status) !== 'APPROVED' || !row.transactionId || Math.abs(cents(row.amount)) !== plan.amountCents) throw new Error('Helcim: unexpected refund answer')
    return refunded(row)
  },

  async check(env, plan) {
    const found = (await refundsLike(env, plan)).filter((r) => !plan.before.includes(String(r.transactionId)))
    if (found.length > 1) throw needsPerson(env, 'Helcim shows more than one refund like this. The customer may have been refunded twice.', 'Helcim montre plus d’un remboursement semblable. Le client a peut-être été remboursé deux fois.')
    return found.length ? refunded(found[0]) : { status: 'waiting' }
  }
}
const refunded = (row: Row): RefundOutcome => ({ status: 'approved', transactionId: String(row.transactionId), cardLast4: lastFour(row.cardNumber), cardBrand: brandOf(row.cardType) })

export const helcim: TerminalAdapter = {
  refunds,
  automatic: true,
  info: {
    id: 'helcim', name: 'Helcim Smart Terminal',
    fields: [
      { key: 'deviceCode', label: 'Device code', labelFr: 'Code de l’appareil', secret: false, help: 'Shown on the terminal in its API settings.', helpFr: 'Affiché sur le terminal dans les réglages API.' },
      { key: 'apiToken', label: 'API token', labelFr: 'Jeton API', secret: true, help: 'Created in your Helcim account under API access. Set Transaction Processing to Admin so this register can also refund cards.', helpFr: 'Créé dans votre compte Helcim, section Accès API. Mettez Transaction Processing à Admin pour que cette caisse puisse aussi rembourser les cartes.' }
    ]
  },

  async start(env, p) {
    const { token, device } = credentials(env)
    if (!token || !device) throw new NotSentError(say(env, 'The Helcim terminal is not fully set up. Nothing was sent. Type the amount on the terminal, and ask the owner to finish the setup.', 'Le terminal Helcim n’est pas complètement configuré. Rien n’a été envoyé. Tapez le montant sur le terminal et demandez au propriétaire de terminer la configuration.'))
    let res: Response
    try {
      res = await request(env, token, `/devices/${encodeURIComponent(device)}/payment/purchase`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey(p.reference) },
        body: JSON.stringify({ currency: currencyOf(env), transactionAmount: (p.amountCents + p.tipCents) / 100, invoiceNumber: p.reference })
      })
    } catch (e) {
      if (neverSent(e)) throw new NotSentError(say(env, 'No internet: the payment was not sent. Type the amount on the terminal, or try again when the internet is back.', 'Pas d’Internet : le paiement n’a pas été envoyé. Tapez le montant sur le terminal ou réessayez quand Internet revient.'))
      throw new Error(unsure(env))
    }
    if (res.ok) return
    if (REJECTED.includes(res.status)) throw new NotSentError(rejection(env, res.status))
    throw new Error(unsure(env))
  },

  async check(env, p): Promise<TerminalOutcome> {
    const { token } = credentials(env)
    if (!token) throw checkTerminal(env, 'The Helcim API token is missing.', 'Le jeton API Helcim est manquant.')
    const res = await request(env, token, `/card-transactions?invoiceNumber=${encodeURIComponent(p.reference)}`)
    if (res.status === 401 || res.status === 403) throw needsPerson(env, `Helcim does not let the register see card results (error ${res.status}). The owner must fix the API token’s access in Helcim.`, `Helcim ne laisse pas la caisse voir les résultats des cartes (erreur ${res.status}). Le propriétaire doit corriger l’accès du jeton API dans Helcim.`)
    if (!res.ok) throw checkTerminal(env, `Helcim could not be asked for the result (error ${res.status}).`, `Impossible de demander le résultat à Helcim (erreur ${res.status}).`)
    const body = (await res.json()) as unknown
    const list = Array.isArray(body) ? body : (body as { data?: unknown } | null)?.data
    if (!Array.isArray(list)) throw checkTerminal(env, 'Helcim sent an answer we do not understand.', 'Helcim a envoyé une réponse incompréhensible.')
    const mine = (list as (Row | null)[]).filter((r): r is Row => !!r && String(r.invoiceNumber) === p.reference)
    const purchases = mine.filter((r) => upper(r.type) === 'PURCHASE')
    const approved = purchases.filter((r) => upper(r.status) === 'APPROVED')

    if (!approved.length) {
      return purchases.some((r) => upper(r.status) === 'DECLINED')
        ? { status: 'declined', message: say(env, 'The card was declined.', 'La carte a été refusée.') }
        : { status: 'waiting' }
    }
    if (approved.length > 1) throw needsPerson(env, 'Helcim shows this payment approved more than once. The customer may have been charged twice.', 'Helcim montre ce paiement approuvé plus d’une fois. Le client a peut-être été débité deux fois.')
    if (mine.some((r) => ['REVERSE', 'REFUND'].includes(upper(r.type)) && upper(r.status) === 'APPROVED')) throw needsPerson(env, 'This payment was approved and then reversed or refunded.', 'Ce paiement a été approuvé puis annulé ou remboursé.')

    const row = approved[0]
    const paid = cents(row.amount), sent = p.amountCents + p.tipCents
    const transactionId = String(row.transactionId ?? '')
    if (!Number.isFinite(paid) || !transactionId) throw needsPerson(env, 'Helcim approved something but the details are missing.', 'Helcim a approuvé quelque chose, mais les détails manquent.')
    if (row.currency && upper(row.currency) !== currencyOf(env)) throw needsPerson(env, `The approved payment is not in ${currencyOf(env)}.`, `Le paiement approuvé n’est pas en ${currencyOf(env)}.`)
    if (paid < sent) throw needsPerson(env, `The terminal approved only ${(paid / 100).toFixed(2)} $, less than the ${(sent / 100).toFixed(2)} $ asked.`, `Le terminal a approuvé seulement ${(paid / 100).toFixed(2)} $ au lieu de ${(sent / 100).toFixed(2)} $.`)
    const tip = paid - p.amountCents
    const stated = row.tipAmount == null || row.tipAmount === '' ? 0 : cents(row.tipAmount)
    if (!(stated >= 0 && stated <= tip) || paid - sent > Math.max(sent, 5000)) throw needsPerson(env, 'The approved amount or tip looks wrong.', 'Le montant ou le pourboire approuvé semble incorrect.')

    return { status: 'approved', transactionId, tipCents: tip, cardLast4: lastFour(row.cardNumber), cardBrand: brandOf(row.cardType) }
  },

  async test(env) {
    const { token, device } = credentials(env)
    if (!token) throw new Error(say(env, 'Enter the Helcim API token first.', 'Entrez d’abord le jeton API Helcim.'))
    let res: Response
    try { res = await request(env, token, '/card-terminals') }
    catch { throw new Error(say(env, 'Could not reach Helcim. Check the internet connection and try again.', 'Impossible de joindre Helcim. Vérifiez la connexion Internet et réessayez.')) }
    if (res.status === 401 || res.status === 403) throw new Error(say(env, 'Helcim refused the API token. Copy it again from your Helcim account.', 'Helcim a refusé le jeton API. Copiez-le de nouveau à partir de votre compte Helcim.'))
    if (!res.ok) throw new Error(say(env, `Helcim answered with error ${res.status}. Try again in a few minutes.`, `Helcim a répondu avec l’erreur ${res.status}. Réessayez dans quelques minutes.`))
    const missing = device ? '' : ' ' + say(env, 'The device code is still missing.', 'Le code de l’appareil manque encore.')
    return say(env, 'Helcim accepted the API token. This does not check the terminal itself: do a small test payment to confirm it.', 'Helcim a accepté le jeton API. Ceci ne vérifie pas le terminal lui-même : faites un petit paiement d’essai pour confirmer.') + missing
  }
}
