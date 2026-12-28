// The connector standard, version 1. docs/TERMINAL-CONNECTORS.md explains it to people who write connectors.
import { createHash } from 'node:crypto'
import type { AdapterField, ConnectorManifest } from '@shared/types'
import { NeedsPersonError } from './errors'
import type { TerminalOutcome } from '../types'

const RESERVED = ['helcim', 'manual']
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max
const optional = (v: unknown, max: number): boolean => v === undefined || (typeof v === 'string' && v.length <= max)
const HOST = /^(?=.{4,100}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/

export const shaOf = (code: string): string => createHash('sha256').update(code).digest('hex')

/** Reads the JSON at the top of the file, without running any of it. Throws a plain Error for the author. */
export function readManifest(code: string): ConnectorManifest {
  if (code.length > 200_000) throw new Error('The file is larger than 200 KB.')
  const found = /^\s*\/\*\s*register-terminal\s*(\{[\s\S]*?\})\s*\*\//.exec(code)
  if (!found) throw new Error('The file must start with /* register-terminal { ... } */')
  const m = JSON.parse(found[1]) as ConnectorManifest
  const need = (ok: boolean, what: string): void => { if (!ok) throw new Error(`Check "${what}".`) }
  need(m.standard === 1, 'standard')
  need(/^[a-z]{2,30}$/.test(String(m.id)) && !RESERVED.includes(m.id), 'id')
  need(text(m.name, 40), 'name')
  need(/^\d+\.\d+\.\d+$/.test(String(m.version)), 'version')
  need(text(m.author, 60), 'author')
  need(Array.isArray(m.countries) && m.countries.length > 0 && m.countries.every((c) => c === 'CA' || c === 'US'), 'countries')
  need(Array.isArray(m.hosts) && m.hosts.length > 0 && m.hosts.length <= 8 && m.hosts.every((h) => typeof h === 'string' && HOST.test(h)), 'hosts')
  need(m.experimental === undefined || typeof m.experimental === 'boolean', 'experimental')
  need(Array.isArray(m.fields) && m.fields.length <= 12 && new Set(m.fields.map((f) => f?.key)).size === m.fields.length, 'fields')
  for (const f of m.fields) need(/^[A-Za-z]{1,30}$/.test(String(f.key)) && text(f.label, 60) && text(f.labelFr, 60) && typeof f.secret === 'boolean' && optional(f.placeholder, 60) && optional(f.help, 300) && optional(f.helpFr, 300), `fields: ${f?.key}`)
  // Copy only what we know, so nothing unexpected reaches the screens.
  const fields = m.fields.map(({ key, label, labelFr, secret, placeholder, help, helpFr }): AdapterField => ({ key, label, labelFr, secret, placeholder, help, helpFr }))
  return { standard: 1, id: m.id, name: m.name, version: m.version, author: m.author, countries: m.countries, hosts: m.hosts, experimental: !!m.experimental, fields }
}

/**
 * What runs inside the locked window: the connector, then the small `env` it is given.
 * `bridge.ask` is its only way out, and the register checks everything that comes through it.
 */
export const scriptFor = (code: string): string => `(() => {
const module = { exports: {} };
(function (module, exports) {
${code}
})(module, module.exports);
const problem = (kind) => (message) => Object.assign(new Error(String(message)), { kind });
globalThis.runConnector = async (call, method, { env: given, payment }) => {
  const ask = (what, a, b) => bridge.ask(call, what, a, b);
  const env = {
    config: given.config, currency: given.currency, lang: given.lang,
    secret: (key) => given.secrets[key] || '',
    say: (en, fr) => (given.lang === 'fr' ? fr : en),
    async fetch(url, init) {
      const r = await ask('fetch', String(url), init || {});
      if (r.failed) throw Object.assign(new Error(r.failed), { neverSent: r.neverSent });
      return { ok: r.status >= 200 && r.status < 300, status: r.status, text: r.text, json: () => JSON.parse(r.text) };
    },
    remember: (note) => ask('remember', String(note)),
    async saveSecret(key, value) { await ask('saveSecret', key, String(value)); given.secrets[key] = String(value); },
    notSent: problem('notSent'), needsPerson: problem('needsPerson')
  };
  try { return JSON.stringify({ value: (await module.exports[method](env, payment)) ?? null }); }
  catch (e) { return JSON.stringify({ error: { kind: String((e && e.kind) || 'unknown'), message: String((e && e.message) || e) } }); }
};
})()`

/** Nothing that looks like a card number is ever shown or saved. */
export const hideCards = (s: unknown): string => String(s ?? '').slice(0, 300).replace(/\d(?:[ -]?\d){11,}/g, '••••')
/** Our ids can be long numbers too, so only a number that passes the card check digit is shortened. */
function safeId(id: string): string {
  if (!/^[2-6]\d{12,18}$/.test(id)) return id
  const sum = [...id].reverse().reduce((t, c, i) => { const n = +c * (i % 2 ? 2 : 1); return t + (n > 9 ? n - 9 : n) }, 0)
  return sum % 10 ? id : `…${id.slice(-4)}`
}

/** A connector says what happened; the register decides whether that can be true for this exact payment. */
export function judge(raw: unknown, p: { reference: string; amountCents: number; tipCents: number }, currency: string, say: (en: string, fr: string) => string): TerminalOutcome {
  const r = (raw ?? {}) as Record<string, unknown>
  if (r.status === 'waiting') return { status: 'waiting' }
  if (r.status === 'declined' || r.status === 'cancelled') {
    return { status: r.status, message: hideCards(r.message) || (r.status === 'declined' ? say('The card was declined.', 'La carte a été refusée.') : say('The payment was cancelled on the terminal.', 'Le paiement a été annulé sur le terminal.')) }
  }
  if (r.status !== 'approved') throw new Error('The connector gave an answer the register does not know.')
  const wrong = (en: string, fr: string): Error => new NeedsPersonError(say(
    `${en} Check the terminal and your payment account before taking another payment.`, `${fr} Vérifiez le terminal et votre compte de paiement avant de prendre un autre paiement.`))
  const charged = r.chargedCents as number, sent = p.amountCents + p.tipCents
  if (r.reference !== p.reference) throw wrong('The approved payment belongs to another sale.', 'Le paiement approuvé appartient à une autre vente.')
  if (!Number.isSafeInteger(charged) || !text(r.transactionId, 100)) throw wrong('A payment was approved but its details are missing.', 'Un paiement a été approuvé, mais ses détails manquent.')
  if (r.currency !== null && String(r.currency).toUpperCase() !== currency) throw wrong(`The approved payment is not in ${currency}.`, `Le paiement approuvé n’est pas en ${currency}.`)
  const money = (c: number): string => (c / 100).toFixed(2)
  if (charged < sent) throw wrong(`The terminal approved only ${money(charged)} $, less than the ${money(sent)} $ asked.`, `Le terminal a approuvé seulement ${money(charged)} $ au lieu de ${money(sent)} $.`)
  if (charged - sent > Math.max(sent, 5000)) throw wrong('The approved amount or tip looks wrong.', 'Le montant ou le pourboire approuvé semble incorrect.')
  return {
    status: 'approved', transactionId: safeId(r.transactionId), tipCents: charged - p.amountCents,
    cardLast4: /^\d{4}$/.test(String(r.cardLast4)) ? String(r.cardLast4) : null,
    cardBrand: typeof r.cardBrand === 'string' && r.cardBrand.trim() ? hideCards(r.cardBrand).slice(0, 30) : null
  }
}
