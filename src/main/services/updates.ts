import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { Handlers } from '@shared/api'
import type { UpdateState } from '@shared/types'
import { can } from '@shared/permissions'
import { AppError, type Ctx } from '../context'
import { isWhole, removeApp } from '../installer'
import { cardBusy } from './tickets'
import { runBackup } from './system'

/**
 * App updates. Opt-in: with "automatic" off, the register never contacts the update server by itself.
 * With it on, an update is downloaded in the background (resuming after a lost connection), its fingerprint is
 * checked, and it is put in place when someone presses Restart, or the next time the register opens: never by itself during the day.
 */
const FIRST_MS = 3 * 60_000, EVERY_MS = 6 * 3_600_000, IDLE_MS = 60_000
const dirOf = (dataDir: string): string => join(dataDir, 'updates')
interface Ready { version: string; app: string; /** put it in place at the next start */ install: boolean }

const numbers = (v: string): number[] | null => (/^v?\d+\.\d+\.\d+$/.test(v) ? v.replace('v', '').split('.').map(Number) : null)
export function newer(a: string, b: string): boolean {
  const x = numbers(a), y = numbers(b)
  if (!x || !y) return false
  const i = x.findIndex((n, k) => n !== y[k])
  return i >= 0 && x[i] > y[i]
}
export function readReady(dataDir: string, file = 'ready.json'): Ready | null {
  try { const r = JSON.parse(readFileSync(join(dirOf(dataDir), file), 'utf8')) as Ready; return isWhole(r.app) && numbers(r.version) ? r : null } catch { return null }
}
function writeReady(dataDir: string, r: Ready): void {
  const path = join(dirOf(dataDir), 'ready.json')
  writeFileSync(`${path}.tmp`, JSON.stringify(r)); renameSync(`${path}.tmp`, path)
}

/** At start, before the data is opened. Tried once: a failed swap must never keep the register from opening. */
export function takePending(dataDir: string, version: string): Ready | null {
  const dir = dirOf(dataDir), tried = join(dir, 'installing.json')
  if (existsSync(tried)) return null // the check after the start reports how it went
  const r = readReady(dataDir)
  if (!r?.install || !newer(r.version, version)) return null
  renameSync(join(dir, 'ready.json'), tried)
  return r
}

interface Asset { name: string; size: number; digest?: string | null; browser_download_url: string }
interface Found { version: string; notes: string; asset: Asset }
const offline = (): AppError => new AppError('INTERNAL', 'The update could not be reached. Check the internet, or try later. The register keeps working.', 'Impossible de joindre la mise à jour. Vérifiez Internet ou réessayez plus tard. La caisse continue de fonctionner.')

async function latest(ctx: Ctx, get: typeof fetch): Promise<Found | null> {
  const source = ctx.platform.updateSource
  if (!/^[\w.-]+\/[\w.-]+$/.test(source)) throw new AppError('INVALID', 'This copy of the register has no update address.', 'Cette copie de la caisse n’a pas d’adresse de mise à jour.')
  let res: Response
  try { res = await get(`https://api.github.com/repos/${source}/releases/latest`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15_000) }) } catch { throw offline() }
  if (res.status === 404) throw new AppError('NOT_FOUND', 'No update has been published yet.', 'Aucune mise à jour n’a encore été publiée.')
  if (!res.ok) throw offline()
  const r = (await res.json()) as { tag_name?: string; body?: string; assets?: Asset[] }
  const version = String(r.tag_name ?? '').replace(/^v/, '')
  if (!newer(version, ctx.platform.version)) return null
  const asset = r.assets?.find((a) => a.name.endsWith('x64.zip'))
  if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest ?? '') || !asset.browser_download_url.startsWith('https://github.com/')) throw new AppError('INVALID', 'The new version is not ready to download yet. Try again later.', 'La nouvelle version n’est pas encore prête à télécharger. Réessayez plus tard.')
  return { version, notes: String(r.body ?? '').slice(0, 4000), asset }
}

const hashOf = (path: string): Promise<string> => new Promise((ok, no) => {
  const h = createHash('sha256')
  createReadStream(path).on('data', (d) => h.update(d)).on('error', no).on('end', () => ok(h.digest('hex')))
})

/** Continues a partial file. Pauses while a card payment is in progress, so it never competes for a weak connection. */
export async function download(ctx: Ctx, { asset, version }: Found, onProgress: (done: number) => void, get: typeof fetch = fetch): Promise<string> {
  const path = join(dirOf(ctx.platform.dataDir), `${version}.zip`), partial = `${path}.partial`
  mkdirSync(dirOf(ctx.platform.dataDir), { recursive: true })
  if (existsSync(path)) rmSync(path)
  let have = existsSync(partial) ? statSync(partial).size : 0
  if (have > asset.size) { rmSync(partial); have = 0 }
  if (have < asset.size) {
    const stop = new AbortController()
    let timer = setTimeout(() => stop.abort(), IDLE_MS)
    const file = await open(partial, 'a')
    try {
      const res = await get(asset.browser_download_url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: stop.signal })
      if (!res.ok || !res.body) throw new Error(`status ${res.status}`)
      if (have && res.status !== 206) { await file.truncate(0); have = 0 }
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        await file.write(chunk)
        onProgress((have += chunk.length))
        if (have > asset.size) break
        clearTimeout(timer)
        while (cardBusy(ctx)) await new Promise((r) => setTimeout(r, 1000))
        timer = setTimeout(() => stop.abort(), IDLE_MS)
      }
    } catch (e) { console.error('update download', e); throw offline() } finally { clearTimeout(timer); await file.close() }
  }
  if (have < asset.size) throw offline()
  if (`sha256:${await hashOf(partial)}` !== asset.digest) {
    rmSync(partial)
    throw new AppError('INVALID', 'The download was damaged, so it was thrown away. Try again.', 'Le téléchargement était endommagé et a été supprimé. Réessayez.')
  }
  renameSync(partial, path)
  return path
}

const states = new WeakMap<Ctx, UpdateState>(), jobs = new WeakMap<Ctx, Promise<void>>()
function stateOf(ctx: Ctx): UpdateState {
  let s = states.get(ctx)
  if (!s) {
    const r = readReady(ctx.platform.dataDir), ok = !!r && newer(r.version, ctx.platform.version)
    states.set(ctx, (s = { version: ctx.platform.version, status: ok ? 'ready' : 'idle', next: ok ? r.version : null, notes: '', percent: 0, error: null, checkedAt: null }))
  }
  return s
}
function set(ctx: Ctx, patch: Partial<UpdateState>): void { const s = { ...stateOf(ctx), ...patch }; states.set(ctx, s); ctx.emit('updates', s) }

async function stage(ctx: Ctx, zip: string): Promise<string> {
  // Each update gets its own folder, so the one already waiting stays whole until the next is ready to take its place.
  const { dataDir, version: current } = ctx.platform, dir = dirOf(dataDir), folder = `new-${ctx.id()}`
  const { app, version } = await ctx.platform.installer.unpack(zip, join(dir, folder)).catch(async (e) => { await removeApp(join(dir, folder)); throw e })
  if (!newer(version, current)) {
    await removeApp(join(dir, folder))
    throw new AppError('CONFLICT', `That is version ${version}. This register already has ${current}.`, `C’est la version ${version}. Cette caisse a déjà la ${current}.`)
  }
  writeReady(ctx.platform.dataDir, { version, app, install: ctx.settings().updates.auto })
  for (const n of readdirSync(dir)) if (n !== folder && /^new|\.zip$/.test(n)) await removeApp(join(dir, n)).catch((e) => console.error('update cleanup', e))
  set(ctx, { status: 'ready', next: version, error: null })
  ctx.audit('update.ready', version)
  return version
}
/** Look, and download when there is something new. Runs one at a time; never throws. */
export function checkNow(ctx: Ctx, get: typeof fetch = fetch): Promise<void> {
  let job = jobs.get(ctx)
  if (job) return job
  job = (async () => {
    const before = stateOf(ctx)
    try {
      set(ctx, { status: 'checking', error: null })
      const found = await latest(ctx, get)
      set(ctx, { checkedAt: ctx.now() })
      const ready = readReady(ctx.platform.dataDir)
      if (!found || (ready && !newer(found.version, ready.version))) return set(ctx, ready && newer(ready.version, ctx.platform.version) ? { status: 'ready', next: ready.version, notes: found?.notes ?? before.notes } : { status: 'idle', next: null, notes: '' })
      const stop = ctx.platform.installer.blocked()
      if (stop) return set(ctx, { status: 'found', next: found.version, notes: found.notes, error: { code: stop.code, en: stop.en, fr: stop.fr } })
      set(ctx, { status: 'downloading', next: found.version, notes: found.notes, percent: 0 })
      let shown = 0
      const zip = await download(ctx, found, (done) => { const p = Math.floor((done / found.asset.size) * 100); if (p > shown) set(ctx, { percent: (shown = p) }) }, get)
      await stage(ctx, zip).finally(() => rmSync(zip, { force: true }))
    } catch (e) {
      const x = e instanceof AppError ? e : new AppError('INTERNAL', 'The update could not be prepared. The register keeps working as before.', 'La mise à jour n’a pas pu être préparée. La caisse fonctionne comme avant.')
      if (!(e instanceof AppError)) console.error('update', e)
      const ready = readReady(ctx.platform.dataDir)
      set(ctx, { status: ready ? 'ready' : 'idle', next: ready?.version ?? null, error: { code: x.code, en: x.en, fr: x.fr } })
    }
  })().finally(() => jobs.delete(ctx))
  jobs.set(ctx, job)
  return job
}

/** Tell how the last installation went, then look for new versions if the owner opted in. */
export function startUpdates(ctx: Ctx): () => void {
  const tried = join(dirOf(ctx.platform.dataDir), 'installing.json')
  if (existsSync(tried)) {
    let version = ''
    try { version = (JSON.parse(readFileSync(tried, 'utf8')) as Ready).version } catch { /* unreadable */ }
    rmSync(tried)
    const ok = version === ctx.platform.version
    ctx.audit(ok ? 'update.done' : 'update.failed', version)
    if (!ok) set(ctx, { error: { code: 'INTERNAL', en: 'The last update could not be put in place. The register still has the version from before.', fr: 'La dernière mise à jour n’a pas pu être installée. La caisse a encore la version d’avant.' } })
  }
  const go = (): void => { if (ctx.settings().updates.auto) void checkNow(ctx) }
  const first = setTimeout(go, FIRST_MS), every = setInterval(go, EVERY_MS)
  first.unref(); every.unref()
  return () => { clearTimeout(first); clearInterval(every) }
}

export function updatesService(ctx: Ctx) {
  return {
    'updates.state': () => stateOf(ctx),
    'updates.check': async () => { await checkNow(ctx); return stateOf(ctx) },
    'updates.fromFile': async () => {
      const stop = ctx.platform.installer.blocked()
      if (stop) throw stop
      const file = await ctx.platform.chooseFile('zip')
      if (file) await stage(ctx, file)
      return stateOf(ctx)
    },
    'updates.install': async () => {
      // With automatic updates the owner already agreed (closing and opening the register installs too), so staff may choose the moment.
      if (!ctx.settings().updates.auto && !can(ctx.session?.role, 'manageSettings')) throw new AppError('CONFLICT', 'Ask the owner to install this update.', 'Demandez au propriétaire d’installer cette mise à jour.')
      const r = readReady(ctx.platform.dataDir)
      if (!r || !newer(r.version, ctx.platform.version)) set(ctx, { status: 'idle', next: null })
      if (!r || !newer(r.version, ctx.platform.version)) throw new AppError('NOT_FOUND', 'There is no update to install.', 'Il n’y a aucune mise à jour à installer.')
      if (cardBusy(ctx)) throw new AppError('CONFLICT', 'A card payment is not finished. Finish it first, then update.', 'Un paiement par carte n’est pas terminé. Terminez-le avant la mise à jour.')
      ctx.audit('update.install', r.version)
      if (!ctx.practice) await runBackup(ctx) // in practice mode, the copy made before the swap covers the real data
      writeReady(ctx.platform.dataDir, { ...r, install: true })
      ctx.platform.restart()
    }
  } satisfies Pick<Handlers, 'updates.state' | 'updates.check' | 'updates.fromFile' | 'updates.install'>
}
