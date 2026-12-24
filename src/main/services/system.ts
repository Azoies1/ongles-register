import Database from 'better-sqlite3'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { lookup } from 'node:dns/promises'
import { join } from 'node:path'
import type { Handlers } from '@shared/api'
import type { AuditEntry, BackupInfo } from '@shared/types'
import { AppError, type Ctx } from '../context'
import { migrations } from '../db/schema'

const NAME = /^register-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?:-\d+)?\.db$/
const localDir = (ctx: Ctx): string => join(ctx.platform.dataDir, 'backups')
const practiceError = (): AppError => new AppError('CONFLICT', 'Practice mode has no backups. Leave practice mode first.', 'Le mode pratique n’a pas de sauvegardes. Quittez d’abord le mode pratique.')

async function listDir(dir: string): Promise<BackupInfo[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  const out: BackupInfo[] = []
  for (const name of names) {
    const m = NAME.exec(name)
    if (!m) continue
    const path = join(dir, name)
    const info = await stat(path).catch(() => null)
    if (info?.isFile()) out.push({ path, name, at: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toISOString(), bytes: info.size })
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name, 'en', { numeric: true }))
}

async function listBackups(ctx: Ctx): Promise<BackupInfo[]> {
  const folder = ctx.settings().backup.folder
  const all = [...(await listDir(localDir(ctx))), ...(folder ? await listDir(folder) : [])]
  const byName = new Map<string, BackupInfo>()
  for (const b of all) if (!byName.has(b.name)) byName.set(b.name, b)
  return [...byName.values()].sort((a, b) => b.at.localeCompare(a.at))
}

async function prune(dir: string, keep: number): Promise<void> {
  for (const old of (await listDir(dir)).slice(Math.max(1, keep))) await rm(old.path, { force: true })
}

function freeName(dir: string): string {
  const d = new Date(), p = (n: number): string => String(n).padStart(2, '0')
  const base = `register-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  let name = `${base}.db`
  for (let i = 2; existsSync(join(dir, name)); i++) name = `${base}-${i}.db`
  return name
}

/** A complete, single-file copy in the data folder. */
async function localCopy(ctx: Ctx): Promise<string> {
  const dir = localDir(ctx)
  await mkdir(dir, { recursive: true })
  const path = join(dir, freeName(dir)), partial = `${path}.partial`
  await ctx.db.backup(partial)
  const copy = new Database(partial)
  try { copy.pragma('journal_mode = DELETE') } finally { copy.close() }
  await rename(partial, path)
  return path
}

async function backup(ctx: Ctx): Promise<BackupInfo> {
  const path = await localCopy(ctx)
  const name = path.slice(localDir(ctx).length + 1)
  const { folder, keep } = ctx.settings().backup
  await prune(localDir(ctx), keep)
  if (folder) {
    const partial = join(folder, `${name}.partial`)
    try {
      // Never create the folder: if a USB stick is unplugged we must not write somewhere else.
      if (!(await stat(folder)).isDirectory()) throw new Error('not a folder')
      await copyFile(path, partial)
      await rename(partial, join(folder, name))
      await prune(folder, keep)
    } catch {
      await rm(partial, { force: true }).catch(() => {})
      ctx.audit('backup.folder_unavailable', folder)
    }
  }
  const info = await stat(path)
  return { path, name, at: new Date().toISOString(), bytes: info.size }
}

const running = new WeakMap<Ctx, Promise<BackupInfo>>()
export function runBackup(ctx: Ctx): Promise<BackupInfo> {
  let job = running.get(ctx)
  if (!job) {
    job = backup(ctx).finally(() => running.delete(ctx))
    running.set(ctx, job)
  }
  return job
}

/** A copy shortly after start, then every six hours. Returns a function that stops it. */
export function startBackups(ctx: Ctx): () => void {
  if (ctx.practice) return () => {}
  const go = (): void => {
    runBackup(ctx).catch((e) => {
      console.error('backup', e)
      try { ctx.audit('backup.failed', String(e?.message ?? e)) } catch { /* the database is gone */ }
    })
  }
  const first = setTimeout(go, 30_000), every = setInterval(go, 6 * 3_600_000)
  first.unref()
  every.unref()
  return () => { clearTimeout(first); clearInterval(every) }
}

/** Before an update opens the data for the first time: a complete copy among the backups. */
export function copyBeforeUpdate(dataDir: string): void {
  const live = join(dataDir, 'register.db'), dir = join(dataDir, 'backups')
  if (!existsSync(live)) return
  mkdirSync(dir, { recursive: true })
  const db = new Database(live)
  try { db.prepare('VACUUM INTO ?').run(join(dir, freeName(dir))) } finally { db.close() }
}

/** Is this a healthy register database that this version can open? */
function usable(path: string): boolean {
  let db: Database.Database | undefined
  try {
    db = new Database(path, { readonly: true, fileMustExist: true })
    return db.pragma('quick_check', { simple: true }) === 'ok'
      && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get()
      && (db.pragma('user_version', { simple: true }) as number) <= migrations.length
  } catch {
    return false
  } finally {
    db?.close()
  }
}

/** Call before the database is opened. Swaps in the chosen backup, keeping the old file. */
export function applyPendingRestore(dataDir: string): void {
  const marker = join(dataDir, 'restore.json')
  if (!existsSync(marker)) return
  let source = ''
  try { source = String((JSON.parse(readFileSync(marker, 'utf8')) as { path: unknown }).path) } catch { /* unreadable */ }
  if (!source || !existsSync(source) || !usable(source)) {
    console.error('restore skipped: the backup is missing or damaged', source)
    renameSync(marker, join(dataDir, 'restore.failed.json'))
    return
  }
  const live = join(dataDir, 'register.db'), next = `${live}.new`, old = join(dataDir, 'register.before-restore.db')
  copyFileSync(source, next)
  if (existsSync(live)) {
    // Fold the write-ahead log into the old file first, so the copy we keep is complete.
    try {
      const db = new Database(live)
      try { db.pragma('wal_checkpoint(TRUNCATE)') } finally { db.close() }
    } catch { /* damaged: keep the log next to the old copy instead */ }
    rmSync(`${old}-wal`, { force: true })
    rmSync(`${old}-shm`, { force: true })
    copyFileSync(live, old)
    if (existsSync(`${live}-wal`)) copyFileSync(`${live}-wal`, `${old}-wal`)
  }
  rmSync(`${live}-wal`, { force: true })
  rmSync(`${live}-shm`, { force: true })
  renameSync(next, live)
  rmSync(marker)
  if (source === join(dataDir, 'restore-staged.db')) rmSync(source, { force: true })
}

function online(): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 2000)
    lookup('one.one.one.one').then(() => true, () => false).then((ok) => { clearTimeout(timer); resolve(ok) })
  })
}

export function systemService(ctx: Ctx) {
  return {
    'backup.run': () => {
      if (ctx.practice) throw practiceError()
      ctx.audit('backup.run')
      return runBackup(ctx)
    },
    'backup.list': () => listBackups(ctx),
    'backup.chooseFolder': async () => {
      if (ctx.practice) throw practiceError()
      const folder = await ctx.platform.chooseFolder()
      if (folder) { ctx.updateSettings({ backup: { folder } }); ctx.audit('backup.folder', folder) }
      return folder
    },
    'backup.restore': async ({ path }) => {
      if (ctx.practice) throw practiceError()
      if (ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE status IN ('sending','waiting','unknown')").get()) {
        throw new AppError('CONFLICT', 'A card payment is not finished. Finish it first, then restore.', 'Un paiement par carte n’est pas terminé. Terminez-le avant de restaurer.')
      }
      ctx.audit('backup.restore', path)
      const bad = new AppError('INVALID', 'This backup cannot be used. Choose another one from the list.', 'Cette sauvegarde est inutilisable. Choisissez-en une autre dans la liste.')
      if (!(await listBackups(ctx)).some((b) => b.path === path)) throw bad
      // Work from our own copy: a USB stick may be gone after the restart.
      const staged = join(ctx.platform.dataDir, 'restore-staged.db')
      await copyFile(path, staged)
      if (!usable(staged)) { await rm(staged, { force: true }); throw bad }
      // Safety copy of today's data. No pruning here, so nothing is removed during a restore.
      await localCopy(ctx)
      const marker = join(ctx.platform.dataDir, 'restore.json')
      writeFileSync(`${marker}.tmp`, JSON.stringify({ path: staged }))
      renameSync(`${marker}.tmp`, marker)
      ctx.platform.restart()
    },
    'audit.list': ({ limit }) =>
      ctx.db.prepare('SELECT id, at, staff_name AS staffName, action, detail FROM audit ORDER BY id DESC LIMIT ?').all(Math.min(Math.max(1, Math.floor(limit ?? 200)), 5000)) as AuditEntry[],
    'system.info': async () => ({ version: ctx.platform.version, dataPath: ctx.platform.dataDir, online: await online() }),
    'system.quit': () => ctx.platform.quit()
  } satisfies Pick<Handlers, 'backup.run' | 'backup.list' | 'backup.chooseFolder' | 'backup.restore' | 'audit.list' | 'system.info' | 'system.quit'>
}
