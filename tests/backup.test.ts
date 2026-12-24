import Database from 'better-sqlite3'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createContext } from '../src/main/context'
import { openDb } from '../src/main/db'
import { applyPendingRestore, startBackups, systemService } from '../src/main/services/system'
import { addStaff, testPlatform } from './helpers'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => { throw new Error('offline') }) }))

function setup() {
  const restart = vi.fn()
  const platform = testPlatform({ restart })
  const db = openDb(join(platform.dataDir, 'register.db'))
  const ctx = createContext(db, platform)
  ctx.updateSettings({ setupDone: true, store: { name: 'Before' } })
  ctx.session = addStaff(ctx, 'O', 'owner')
  return { ctx, db, platform, restart, s: systemService(ctx) }
}
const name = (path: string): string => (new Database(path, { readonly: true }).prepare('SELECT json FROM settings').get() as { json: string }).json

describe('backups', () => {
  it('copies to both places, prunes, and lists newest first', async () => {
    const { ctx, s, platform } = setup()
    const folder = join(platform.dataDir, 'usb')
    mkdirSync(folder)
    ctx.updateSettings({ backup: { folder, keep: 2 } })
    for (let i = 0; i < 3; i++) await s['backup.run']()
    expect(readdirSync(join(platform.dataDir, 'backups'))).toHaveLength(2)
    expect(readdirSync(folder)).toHaveLength(2)
    const list = await s['backup.list']()
    expect(list).toHaveLength(2)
    expect(name(list[0].path)).toContain('Before')
  })
  it('notes a missing folder without failing or creating it', async () => {
    const { ctx, s, platform } = setup()
    const folder = join(platform.dataDir, 'unplugged')
    ctx.updateSettings({ backup: { folder } })
    expect((await s['backup.run']()).bytes).toBeGreaterThan(0)
    expect(existsSync(folder)).toBe(false)
    expect(ctx.db.prepare("SELECT 1 FROM audit WHERE action = 'backup.folder_unavailable'").get()).toBeTruthy()
  })
  it('never backs up in practice mode', async () => {
    const { ctx, s, platform } = setup()
    ctx.practice = true
    vi.useFakeTimers()
    startBackups(ctx)
    await vi.advanceTimersByTimeAsync(7 * 3_600_000)
    vi.useRealTimers()
    expect(() => s['backup.run']()).toThrow('Practice')
    expect(existsSync(join(platform.dataDir, 'backups'))).toBe(false)
  })
  it('restores on next start and keeps the old data', async () => {
    const { ctx, db, s, platform, restart } = setup()
    const made = await s['backup.run']()
    ctx.updateSettings({ store: { name: 'After' } })
    await s['backup.restore']({ path: made.path })
    expect(restart).toHaveBeenCalledOnce()
    expect((await s['backup.list']()).length).toBe(2)
    db.close()
    applyPendingRestore(platform.dataDir)
    expect(name(join(platform.dataDir, 'register.db'))).toContain('Before')
    expect(name(join(platform.dataDir, 'register.before-restore.db'))).toContain('After')
    expect(existsSync(join(platform.dataDir, 'restore.json'))).toBe(false)
    openDb(join(platform.dataDir, 'register.db')).close()
    applyPendingRestore(platform.dataDir)
  })
  it('refuses files that are not listed or are damaged', async () => {
    const { s, platform, restart } = setup()
    const made = await s['backup.run']()
    await expect(s['backup.restore']({ path: join(platform.dataDir, 'register.db') })).rejects.toThrow('cannot be used')
    writeFileSync(made.path, 'garbage')
    await expect(s['backup.restore']({ path: made.path })).rejects.toThrow('cannot be used')
    expect(restart).not.toHaveBeenCalled()
  })
  it('leaves the current data alone if the chosen copy is bad at startup', () => {
    const { db, platform } = setup()
    db.close()
    writeFileSync(join(platform.dataDir, 'restore.json'), JSON.stringify({ path: join(platform.dataDir, 'nope.db') }))
    applyPendingRestore(platform.dataDir)
    expect(name(join(platform.dataDir, 'register.db'))).toContain('Before')
    expect(readFileSync(join(platform.dataDir, 'restore.failed.json'), 'utf8')).toContain('nope.db')
  })
  it('reports offline and lists the log', async () => {
    const { ctx, s } = setup()
    expect(await s['system.info']()).toMatchObject({ online: false, version: 'test' })
    ctx.audit('x', 'y')
    expect(s['audit.list']({})[0]).toMatchObject({ action: 'x', detail: 'y', staffName: 'O' })
  })
})
