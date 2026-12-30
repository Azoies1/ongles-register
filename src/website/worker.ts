// The private reports website: one Cloudflare Worker with one small database.
// Cloudflare Access stands in front and signs people in. Without it, everything here answers "no".
import type { Push } from '@shared/website'
import { exampleData } from './example'

interface Statement { bind(...v: unknown[]): Statement; all<T>(): Promise<{ results: T[] }>; first<T>(): Promise<T | null> }
export interface Env { DB: { prepare(sql: string): Statement; batch(list: Statement[]): Promise<unknown> } }
/** set by Cloudflare only when Access let the request through */
interface Context { access?: { aud: string } }

declare const PAGE: { css: string; js: string } // filled in by scripts/website.mjs

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_BYTES = 1_000_000
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' }
const json = (body: string, status = 200): Response => new Response(body, { status, headers: { ...headers, 'content-type': 'application/json' } })
const refuse = (status: number, error: string): Response => json(JSON.stringify({ error }), status)

/** A person has an email, the register has a key name. Access has already checked the signature of this header. */
function who(request: Request): 'person' | 'register' | null {
  try {
    const part = request.headers.get('cf-access-jwt-assertion')!.split('.')[1]
    const claims = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')))
    return claims.email ? 'person' : claims.common_name ? 'register' : null
  } catch { return null }
}

function page(): Response {
  const nonce = crypto.randomUUID()
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>Reports</title><style nonce="${nonce}">${PAGE.css}</style></head><body><main id="app"></main><script nonce="${nonce}">${PAGE.js}</script></body></html>`,
    { headers: { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` } })
}

async function read(url: URL, env: Env): Promise<Response> {
  const from = url.searchParams.get('from') ?? '', to = url.searchParams.get('to') ?? ''
  if (!DAY.test(from) || !DAY.test(to)) return refuse(400, 'dates')
  const store = await env.DB.prepare('SELECT json, updated_at FROM store WHERE id = 1').first<{ json: string; updated_at: string }>()
  if (!store) return json(JSON.stringify(exampleData(from, to)))
  const { results } = await env.DB.prepare('SELECT day, json FROM days WHERE day >= ? AND day <= ? ORDER BY day LIMIT 1100').bind(from, to).all<{ day: string; json: string }>()
  // the stored text goes out as it is: the phone adds the days up
  return json(`{"store":${store.json},"updatedAt":${JSON.stringify(store.updated_at)},"example":false,"days":[${results.map((r) => `{"day":"${r.day}","report":${r.json}}`).join(',')}]}`)
}

async function write(request: Request, env: Env): Promise<Response> {
  const text = await request.text()
  if (text.length > MAX_BYTES) return refuse(413, 'too big')
  let p: Push
  try { p = JSON.parse(text) } catch { return refuse(400, 'json') }
  if (typeof p?.store?.name !== 'string' || !Array.isArray(p.days) || !p.days.every((d) => DAY.test(d?.day) && typeof d.report?.netCents === 'number')) return refuse(400, 'shape')
  const { name, lang, timeZone } = p.store
  await env.DB.batch([
    ...(p.reset ? [env.DB.prepare('DELETE FROM days')] : []),
    ...p.days.map((d) => env.DB.prepare('INSERT OR REPLACE INTO days (day, json) VALUES (?, ?)').bind(d.day, JSON.stringify(d.report))),
    env.DB.prepare('INSERT OR REPLACE INTO store (id, json, updated_at) VALUES (1, ?, ?)').bind(JSON.stringify({ name, lang, timeZone }), new Date().toISOString())
  ])
  return json('{"ok":true}')
}

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const me = ctx.access ? who(request) : null, url = new URL(request.url), route = `${request.method} ${url.pathname}`
    if (!me) return refuse(403, 'sign in')
    if (route === 'POST /api/push') return me === 'register' ? write(request, env) : refuse(403, 'register only')
    if (me !== 'person') return refuse(403, 'people only')
    if (route === 'GET /') return page()
    if (route === 'GET /api/days') return read(url, env)
    return refuse(404, 'not found')
  }
}
