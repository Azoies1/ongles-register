// Installed connectors: the file is kept in the store's data, runs in a locked window, and is made to look like any other terminal.
import type { AdapterInfo, ConnectorManifest } from '@shared/types'
import type { Ctx } from '../../context'
import { NotSentError, type AdapterEnv, type TerminalAdapter, type TerminalOutcome } from '../types'
import { NeedsPersonError, neverSent } from './errors'
import { hideCards, judge, readManifest, scriptFor, shaOf } from './standard'

/** kv keys. The file itself is in the database, so backups hold it and nobody can swap it on the disk. */
export const FILE = 'terminal.connector.'
const NOTE = 'terminal.note.'
/** Some companies answer only when the customer is done. After this long the screen says "waiting" and the call goes on. */
const QUICK_MS = 4000
const LIMIT_MS = { start: 200_000, check: 30_000, test: 30_000 }
const NOTE_DAYS = 30

export interface Installed { code: string; sha: string; manifest: ConnectorManifest }
export function installedConnector(ctx: Ctx, id: string): Installed | null {
  const row = ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(FILE + id) as { value: string } | undefined
  if (!row) return null
  try { return { code: row.value, sha: shaOf(row.value), manifest: readManifest(row.value) } } catch (e) { console.error('connector', id, e); return null }
}
export function installedConnectors(ctx: Ctx): Installed[] {
  const rows = ctx.db.prepare('SELECT key FROM kv WHERE key LIKE ? ORDER BY key').all(`${FILE}%`) as { key: string }[]
  return rows.map((r) => installedConnector(ctx, r.key.slice(FILE.length))).filter((c) => c !== null)
}
/** Each connector's settings carry its name, so it never sees another's and switching back loses nothing. */
export const configKey = (id: string, key: string): string => `${id}.${key}`

const ALLOWED = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
/** The only door to the internet: https, and only to the servers the owner was shown. */
async function hostFetch(hosts: string[], fetcher: typeof fetch, address: unknown, raw: unknown): Promise<unknown> {
  const url = new URL(String(address)), init = (raw ?? {}) as Record<string, unknown>
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.includes(url.hostname)) throw new Error(`This connector may not contact ${url.hostname}.`)
  const method = String(init.method ?? 'GET').toUpperCase()
  if (!ALLOWED.includes(method)) throw new Error('Unknown method.')
  if (init.body !== undefined && (typeof init.body !== 'string' || init.body.length > 100_000)) throw new Error('The body must be text.')
  const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as object).map(([k, v]) => [k, String(v)]))
  try {
    const res = await fetcher(url, { method, headers, body: init.body as string | undefined, redirect: 'manual', signal: AbortSignal.timeout(Math.min(Math.max(Number(init.timeoutMs) || 12_000, 1000), 180_000)) })
    const text = await res.text()
    if (text.length > 1_000_000) throw new Error('The answer is too long.')
    return { status: res.status, text }
  } catch (e) {
    return { failed: e instanceof Error ? e.message : String(e), neverSent: neverSent(e) }
  }
}

interface Job { done: boolean; outcome: TerminalOutcome | null; error: unknown }
const jobs = new WeakMap<Ctx, Map<string, Job>>()
type Pay = { reference: string; amountCents: number; tipCents: number }

export function connectorAdapter(ctx: Ctx, c: Installed): TerminalAdapter {
  const { id, name, fields, hosts, countries } = c.manifest
  const sayIn = (env: AdapterEnv) => (en: string, fr: string): string => (env.config.lang === 'fr' ? fr : en)
  if (!jobs.has(ctx)) jobs.set(ctx, new Map())
  const mine = jobs.get(ctx)!

  async function run(env: AdapterEnv, method: 'start' | 'check' | 'test', payment: object | null, reference = ''): Promise<unknown> {
    const ask = async (what: string, a: unknown, b: unknown): Promise<unknown> => {
      if (what === 'fetch') return hostFetch(hosts, env.fetch, a, b)
      if (!ctx.db.open) throw new Error('The register is closing.')
      if (what === 'remember' && method === 'start' && String(a).length <= 1000) {
        const old = new Date(Date.parse(ctx.now()) - NOTE_DAYS * 86_400_000).toISOString()
        ctx.db.prepare('DELETE FROM kv WHERE key LIKE ? AND substr(key, ?) NOT IN (SELECT reference FROM terminal_attempts WHERE created_at >= ?)').run(`${NOTE}%`, NOTE.length + 1, old)
        ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(NOTE + reference, String(a))
        return null
      }
      if (what === 'saveSecret' && fields.some((f) => f.secret && f.key === a) && typeof b === 'string' && b && b.length <= 5000) return void ctx.setSecret(`terminal.${id}.${a}`, b)
      throw new Error('That is not allowed.')
    }
    const { lang, currency, ...config } = env.config
    const input = { env: { config, lang: lang === 'fr' ? 'fr' : 'en', currency, secrets: Object.fromEntries(fields.filter((f) => f.secret).map((f) => [f.key, (env.secret(f.key) ?? '').trim()])) }, payment }
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => { ctx.platform.connectors.stop(id); no(new Error('The connector took too long.')) }, LIMIT_MS[method]); timer.unref() })
    try {
      const answer = JSON.parse(String(await Promise.race([ctx.platform.connectors.run({ id, sha: c.sha, script: scriptFor(c.code) }, method, input, ask), late]))) as { value?: unknown; error?: { kind: string; message: string } }
      if (!answer.error) return answer.value
      const message = hideCards(answer.error.message)
      if (answer.error.kind === 'notSent') throw new NotSentError(message)
      if (answer.error.kind === 'needsPerson') throw new NeedsPersonError(message)
      throw new Error(message)
    } finally { clearTimeout(timer) }
  }

  /** Also refuses a payment that already paid for another sale. */
  function verdict(env: AdapterEnv, p: Pay, raw: unknown): TerminalOutcome {
    const out = judge(raw, p, env.config.currency, sayIn(env))
    if (out.status === 'approved' && ctx.db.prepare('SELECT 1 FROM terminal_attempts WHERE provider = ? AND transaction_id = ? AND reference <> ?').get(id, out.transactionId, p.reference)) {
      throw new NeedsPersonError(sayIn(env)('This approval was already used for another sale. Check the terminal and your payment account before taking another payment.', 'Cette approbation a déjà servi pour une autre vente. Vérifiez le terminal et votre compte de paiement avant de prendre un autre paiement.'))
    }
    return out
  }

  return {
    automatic: true,
    info: { id, name, fields: fields.map((f) => (f.secret ? f : { ...f, key: configKey(id, f.key) })) },

    async start(env, p) {
      if (!countries.includes(env.config.currency === 'USD' ? 'US' : 'CA')) throw new NotSentError(sayIn(env)(`${name} does not work in this country. Nothing was sent. Choose another terminal in Settings.`, `${name} ne fonctionne pas dans ce pays. Rien n’a été envoyé. Choisissez un autre terminal dans les Réglages.`))
      const job: Job = { done: false, outcome: null, error: null }
      mine.set(p.reference, job)
      const askTip = p.tipCents === 0 && ctx.settings().tips.enabled
      const work = run(env, 'start', { ...p, askTip }, p.reference)
        .then((raw) => { if (raw !== null) job.outcome = verdict(env, p, raw) })
        .catch((e) => { job.error = e }).finally(() => { job.done = true })
      let timer: NodeJS.Timeout | undefined
      await Promise.race([work, new Promise((r) => { timer = setTimeout(r, QUICK_MS); timer.unref() })])
      clearTimeout(timer)
      // Something only a person can sort out is left for check(), which can show why.
      if (job.done && job.error && !(job.error instanceof NeedsPersonError)) throw job.error
    },

    async check(env, p) {
      const job = mine.get(p.reference)
      if (job && !job.done) return { status: 'waiting' }
      if (job?.error instanceof NeedsPersonError) throw job.error
      if (job?.error instanceof NotSentError) return { status: 'cancelled', message: job.error.message }
      if (job?.outcome && job.outcome.status !== 'waiting') {
        // A refusal is told once; after that the company is asked again, in case another card went through.
        if (job.outcome.status !== 'approved') mine.delete(p.reference)
        return job.outcome
      }
      const note = (ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(NOTE + p.reference) as { value: string } | undefined)?.value ?? null
      return verdict(env, p, await run(env, 'check', { ...p, note }, p.reference))
    },

    test: async (env) => hideCards(await run(env, 'test', null))
  }
}

export const connectorAdapters = (ctx: Ctx): Record<string, { info: AdapterInfo }> => Object.fromEntries(installedConnectors(ctx).map((c) => [c.manifest.id, connectorAdapter(ctx, c)]))
