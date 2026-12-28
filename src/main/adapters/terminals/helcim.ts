import { createHash } from 'node:crypto'
import { NeedsPersonError } from './errors'
import { NotSentError, type AdapterEnv, type TerminalAdapter, type TerminalOutcome } from '../types'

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

export const helcim: TerminalAdapter = {
  automatic: true,
  info: {
    id: 'helcim', name: 'Helcim Smart Terminal',
    fields: [
      { key: 'deviceCode', label: 'Device code', labelFr: 'Code de l’appareil', secret: false, help: 'Shown on the terminal in its API settings.', helpFr: 'Affiché sur le terminal dans les réglages API.' },
      { key: 'apiToken', label: 'API token', labelFr: 'Jeton API', secret: true, help: 'Created in your Helcim account under API access.', helpFr: 'Créé dans votre compte Helcim, section Accès API.' }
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

    const last4 = /(\d{4})\D*$/.exec(String(row.cardNumber ?? ''))?.[1] ?? null
    const type = String(row.cardType ?? '')
    return { status: 'approved', transactionId, tipCents: tip, cardLast4: last4, cardBrand: brands[type.toUpperCase()] ?? (type || null) }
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
