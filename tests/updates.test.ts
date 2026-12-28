import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/main/db'
import { SWAP } from '../src/main/installer'
import { copyBeforeUpdate } from '../src/main/services/system'
import { checkNow, newer, startUpdates, takePending, updatesService } from '../src/main/services/updates'
import { addStaff, testCtx, testPlatform } from './helpers'

const file = Buffer.from('a new version of the register '.repeat(5000))
const digest = `sha256:${createHash('sha256').update(file).digest('hex')}`
const release = (over: object = {}) => ({ tag_name: 'v1.2.0', body: 'Better', assets: [{ name: 'Register-1.2.0-x64.zip', size: file.length, digest, browser_download_url: 'https://github.com/store/register/x.zip', ...over }] })
function setup(over: object = {}) {
  const restarts: number[] = []
  const platform = testPlatform({ version: '1.0.0', restart: () => { restarts.push(1) } })
  platform.installer = { blocked: () => null, unpack: async (_zip, dir) => { const app = join(dir, 'Register.app'); mkdirSync(app, { recursive: true }); return { app, version: '1.2.0' } } }
  const ctx = testCtx(platform), ranges: (string | null)[] = []
  let cut = 0
  const get = (async (url: string, init?: RequestInit) => {
    if (String(url).startsWith('https://api.github.com')) return Response.json(release(over))
    const range = new Headers(init?.headers).get('range')
    ranges.push(range)
    const from = range ? Number(/\d+/.exec(range)![0]) : 0
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(file.subarray(from, cut || undefined))); if (cut) c.error(new Error('lost')); else c.close() } })
    return new Response(body, { status: range ? 206 : 200 })
  }) as unknown as typeof fetch
  return { ctx, get, ranges, restarts, cutAt: (n: number) => { cut = n }, state: () => updatesService(ctx)['updates.state']() }
}

describe('updates', () => {
  it('compares versions as numbers', () => {
    expect([newer('0.10.0', '0.9.9'), newer('1.0.0', '1.0.0'), newer('0.9.0', '1.0.0'), newer('v2.0.0', '1.9.9'), newer('nonsense', '1.0.0')]).toEqual([true, false, false, true, false])
  })
  it('does nothing by itself unless the owner said yes', () => { expect(setup().ctx.settings().updates.auto).toBe(false) })
  it('picks up an interrupted download where it stopped', async () => {
    const t = setup()
    t.cutAt(40_000)
    await checkNow(t.ctx, t.get)
    // the pieces that arrived before the cut may or may not have been written; what matters is the second try
    expect(t.state()).toMatchObject({ status: 'idle', error: { code: 'INTERNAL' } })
    writeFileSync(join(t.ctx.platform.dataDir, 'updates', '1.2.0.zip.partial'), file.subarray(0, 40_000))
    t.cutAt(0)
    await checkNow(t.ctx, t.get)
    expect(t.ranges).toEqual([null, 'bytes=40000-'])
    expect(t.state()).toMatchObject({ status: 'ready', next: '1.2.0', error: null })
  })
  it('throws away a damaged download', async () => {
    const t = setup({ digest: `sha256:${'0'.repeat(64)}` })
    await checkNow(t.ctx, t.get)
    expect(t.state()).toMatchObject({ status: 'idle', error: { code: 'INVALID' } })
    expect(readdirSync(join(t.ctx.platform.dataDir, 'updates'))).toEqual([])
  })
  it('refuses a file without a fingerprint, or from another site', async () => {
    for (const over of [{ digest: null }, { browser_download_url: 'https://example.com/x.zip' }]) { const t = setup(over); await checkNow(t.ctx, t.get); expect(t.ranges).toEqual([]); expect(t.state().status).toBe('idle') }
  })
  it('installs only when asked, or at the next start when automatic', async () => {
    const t = setup(), dir = t.ctx.platform.dataDir
    await checkNow(t.ctx, t.get)
    expect(takePending(dir, '1.0.0')).toBeNull()
    await updatesService(t.ctx)['updates.install']()
    expect(t.restarts).toHaveLength(1)
    expect(readdirSync(join(dir, 'backups'))).toHaveLength(1)
    expect(takePending(dir, '1.0.0')).toMatchObject({ version: '1.2.0' })
    expect(takePending(dir, '1.0.0')).toBeNull() // tried once only
    startUpdates(t.ctx)()
    expect(t.state().error?.en).toMatch(/could not be put in place/)
    const auto = setup()
    auto.ctx.updateSettings({ updates: { auto: true } })
    await checkNow(auto.ctx, auto.get)
    expect(takePending(auto.ctx.platform.dataDir, '1.0.0')).toMatchObject({ version: '1.2.0' })
  })
  it('lets staff, or nobody signed in, start an update only when updates are automatic', async () => {
    const t = setup()
    await checkNow(t.ctx, t.get)
    t.ctx.session = addStaff(t.ctx, 'Sam Staff', 'staff')
    await expect(updatesService(t.ctx)['updates.install']()).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(t.restarts).toHaveLength(0)
    t.ctx.session = null
    await expect(updatesService(t.ctx)['updates.install']()).rejects.toMatchObject({ code: 'CONFLICT' })
    t.ctx.updateSettings({ updates: { auto: true } })
    await updatesService(t.ctx)['updates.install']()
    expect(t.restarts).toHaveLength(1)
  })
  it('installs from practice mode without a backup of the practice data', async () => {
    const t = setup()
    await checkNow(t.ctx, t.get)
    const practice = Object.assign(testCtx(t.ctx.platform), { practice: true })
    await updatesService(practice)['updates.install']()
    expect(t.restarts).toHaveLength(1)
    expect(existsSync(join(t.ctx.platform.dataDir, 'backups'))).toBe(false)
    expect(takePending(t.ctx.platform.dataDir, '1.0.0')).toMatchObject({ version: '1.2.0' })
  })
  it('waits for an unfinished card payment', async () => {
    const t = setup()
    await checkNow(t.ctx, t.get)
    t.ctx.db.prepare("INSERT INTO terminal_attempts (id,ticket_id,provider,reference,amount_cents,tip_cents,status,created_at,updated_at) VALUES ('a','t','helcim','r',1,0,'unknown','','')").run()
    await expect(updatesService(t.ctx)['updates.install']()).rejects.toThrow(/card payment/)
  })
  it('keeps a complete copy of the data before the new version opens it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'upd-')), db = openDb(join(dir, 'register.db'))
    db.prepare("INSERT INTO kv VALUES ('k','v')").run()
    const version = db.pragma('user_version', { simple: true })
    copyBeforeUpdate(dir)
    const copy = openDb(join(dir, 'backups', readdirSync(join(dir, 'backups'))[0]))
    expect(copy.prepare('SELECT value FROM kv').get()).toEqual({ value: 'v' })
    expect(copy.pragma('user_version', { simple: true })).toBe(version)
    copy.close(); db.close()
  })
  it('swaps the app after the old one has closed, and keeps the old app when the new one is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'swap apps-')), app = join(dir, 'Register.app'), fresh = join(dir, 'new.app'), keep = join(dir, 'previous.app'), opener = join(dir, 'open'), opened = join(dir, 'opened')
    writeFileSync(opener, `#!/bin/sh\necho "$1" >> "${opened}"\n`); chmodSync(opener, 0o755)
    for (const [d, v] of [[app, 'old'], [fresh, 'new']]) { mkdirSync(d); writeFileSync(join(d, 'v'), v) }
    const go = (pid: string): void => { spawnSync('/bin/sh', ['-c', SWAP, 'sh', pid, app, fresh, keep, opener]) }
    go('999999')
    expect(readFileSync(join(app, 'v'), 'utf8')).toBe('new')
    expect(readFileSync(join(keep, 'v'), 'utf8')).toBe('old')
    go('999999')
    expect(readFileSync(join(app, 'v'), 'utf8')).toBe('new')
    expect(readFileSync(opened, 'utf8').trim().split('\n')).toEqual([app, app])
    expect(existsSync(join(dir, '.register-new.app'))).toBe(false)
  })
})
