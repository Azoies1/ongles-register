// Sends the totals of each day to the store's private reports website. One way: nothing is ever read from it.
// The register always makes the connection. Without internet the days wait in `site_days` and go out later.
import type { Handlers } from '@shared/api'
import { dayRange } from '@shared/format'
import { toDay, type Push } from '@shared/website'
import type { Ctx } from '../context'
import { runReport } from './reports'

const EVERY_MS = 30_000, HELLO_MS = 10 * 60_000, PER_SEND = 20
const text = (ctx: Ctx, en: string, fr: string): string => (ctx.settings().language === 'fr' ? fr : en)
const getKv = (ctx: Ctx, key: string): string => (ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? ''
const setKv = (ctx: Ctx, key: string, value: string): void => { ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value) }

interface Target { url: string; id: string; secret: string }
function target(ctx: Ctx): Target | null {
  const { on, url } = ctx.settings().website, id = ctx.secret('website.access.clientId'), secret = ctx.secret('website.access.clientSecret')
  return on && url && id && secret && !ctx.practice ? { url: new URL(url).origin, id, secret } : null
}

async function post(ctx: Ctx, to: Target, body: Push): Promise<void> {
  let r: Response
  try {
    r = await fetch(`${to.url}/api/push`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', 'cf-access-client-id': to.id, 'cf-access-client-secret': to.secret }, body: JSON.stringify(body) })
  } catch { throw new Error(text(ctx, 'The website could not be reached. The register keeps trying by itself.', 'Le site est injoignable. La caisse réessaie d’elle-même.')) }
  // Access answers a wrong key with its sign-in page
  if (r.status === 403 || r.status === 401 || (r.status >= 300 && r.status < 400)) throw new Error(text(ctx, 'The website refused the key. Copy both parts of the key again.', 'Le site a refusé la clé. Copiez de nouveau les deux parties de la clé.'))
  if (!r.ok || (await r.json().catch(() => null))?.ok !== true) throw new Error(text(ctx, `The website had a problem (${r.status}). The register keeps trying by itself.`, `Le site a eu un problème (${r.status}). La caisse réessaie d’elle-même.`))
}

async function send(ctx: Ctx, to: Target): Promise<void> {
  // A new address (or the add-on turned on again) starts from nothing with every day there is.
  if (getKv(ctx, 'website.sentTo') !== to.url && getKv(ctx, 'website.reset') !== to.url) ctx.db.transaction(() => {
    ctx.db.prepare("INSERT INTO site_days (day) SELECT DISTINCT date(created_at, 'localtime') FROM sales WHERE true ON CONFLICT(day) DO UPDATE SET rev = rev + 1").run()
    setKv(ctx, 'website.reset', to.url)
  })()
  for (;;) {
    const reset = getKv(ctx, 'website.sentTo') !== to.url, s = ctx.settings()
    const rows = ctx.db.prepare('SELECT day, rev FROM site_days ORDER BY day DESC LIMIT ?').all(PER_SEND) as { day: string; rev: number }[]
    const days = rows.map(({ day }) => { const [y, m, d] = day.split('-').map(Number); return { day, report: toDay(runReport(ctx, dayRange(new Date(y, m - 1, d)))) } })
    await post(ctx, to, { reset, store: { name: s.store.name, lang: s.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, days })
    if (target(ctx)?.url !== to.url) return // turned off or changed in the meantime
    ctx.db.transaction(() => {
      // a sale made while this was on its way raised `rev`, so its day stays and goes out again
      for (const r of rows) ctx.db.prepare('DELETE FROM site_days WHERE day = ? AND rev = ?').run(r.day, r.rev)
      setKv(ctx, 'website.sentTo', to.url); setKv(ctx, 'website.reset', ''); setKv(ctx, 'website.sentAt', ctx.now()); setKv(ctx, 'website.error', '')
    })()
    if (rows.length < PER_SEND) return
  }
}

type Result = { ok: boolean; message: string }
const running = new WeakMap<Ctx, Promise<Result>>()
/** One at a time. */
export function sendDays(ctx: Ctx): Promise<Result> {
  let job = running.get(ctx)
  if (!job) {
    job = (async (): Promise<Result> => {
      const to = target(ctx)
      if (!to) return { ok: false, message: ctx.practice ? text(ctx, 'Leave practice mode to send the reports.', 'Quittez le mode pratique pour envoyer les rapports.') : text(ctx, 'Fill in the address and both parts of the key first.', 'Remplissez d’abord l’adresse et les deux parties de la clé.') }
      try {
        await send(ctx, to)
        return { ok: true, message: text(ctx, 'The website is up to date.', 'Le site est à jour.') }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        setKv(ctx, 'website.error', message)
        return { ok: false, message }
      }
    })().finally(() => running.delete(ctx))
    running.set(ctx, job)
  }
  return job
}

/** Looks every half minute. With nothing new it still says hello now and then, so the website knows how fresh it is. */
export function startWebsite(ctx: Ctx): () => void {
  let timer: NodeJS.Timeout | undefined, stopped = false, wait = 0
  const tick = async (): Promise<void> => {
    try {
      if (!ctx.settings().website.on) { if (getKv(ctx, 'website.sentTo')) setKv(ctx, 'website.sentTo', '') }
      else if (target(ctx) && Date.now() >= wait) {
        const last = Date.parse(getKv(ctx, 'website.sentAt')) || 0
        if (ctx.db.prepare('SELECT 1 FROM site_days').get() || Date.now() - last > HELLO_MS || getKv(ctx, 'website.sentTo') !== target(ctx)!.url) wait = (await sendDays(ctx)).ok ? 0 : Date.now() + 2 * 60_000
      }
    } catch (e) { if (!stopped) console.error('website', e) }
    if (stopped) return
    timer = setTimeout(tick, EVERY_MS)
    timer.unref()
  }
  void tick()
  return () => { stopped = true; clearTimeout(timer) }
}

export function websiteService(ctx: Ctx) {
  return {
    'website.state': () => ({ waiting: (ctx.db.prepare('SELECT COUNT(*) AS n FROM site_days').get() as { n: number }).n, sentAt: getKv(ctx, 'website.sentAt') || null, error: getKv(ctx, 'website.error') || null }),
    'website.send': () => sendDays(ctx)
  } satisfies Pick<Handlers, 'website.state' | 'website.send'>
}
