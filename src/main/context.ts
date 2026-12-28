import { randomUUID } from 'node:crypto'
import type { DB } from './db'
import type { ApiError, ErrorCode, Events } from '@shared/api'
import type { DeepPartial, Settings, Staff } from '@shared/types'
import type { Permission } from '@shared/permissions'
import { defaultSettings, merge } from '@shared/defaults'

/** Throw this for anything a person should read. */
export class AppError extends Error implements ApiError {
  constructor(public code: ErrorCode, public en: string, public fr: string, public permission?: Permission) { super(en) }
}
/** Encrypts API tokens at rest (macOS Keychain through Electron safeStorage). */
export interface SecretBox { encrypt(s: string): Buffer; decrypt(b: Buffer): string }
/** Runs a connector file where it can reach nothing by itself: every request goes through `ask`. */
export interface ConnectorBox {
  run(c: { id: string; sha: string; script: string }, method: 'start' | 'check' | 'test', input: unknown, ask: (what: string, a: unknown, b: unknown) => Promise<unknown>): Promise<unknown>
  /** stop it at once, whatever it is doing */ stop(id: string): void
}
/** Everything the services need from Electron, so they can be tested without it. */
export interface Platform {
  dataDir: string; version: string; secretBox: SecretBox; connectors: ConnectorBox
  saveFile(defaultName: string, content: string): Promise<string | null>
  /** a window to pick one file of this kind */ chooseFile(ext: string): Promise<string | null>
  /** GitHub owner/name that publishes new versions; from "repository" in package.json */ updateSource: string
  installer: { blocked(): AppError | null; unpack(zip: string, dir: string): Promise<{ app: string; version: string }> }
  chooseFolder(): Promise<string | null>
  /** close everything and start again */ restart(): void
  quit(): void
}
export interface Ctx {
  db: DB; platform: Platform; practice: boolean
  /** signed-in person */ session: Staff | null
  /** manager who approved the current call with their PIN, if any */ approvedBy: Staff | null
  settings(): Settings
  updateSettings(patch: DeepPartial<Settings>): Settings
  secret(key: string): string | null
  setSecret(key: string, value: string): void
  emit<E extends keyof Events>(event: E, payload: Events[E]): void
  /** by: only for work the register does on its own, whoever is signed in */ audit(action: string, detail?: string, by?: string): void
  nextNumber(counter: 'sale' | 'shift'): number
  now(): string
  id(): string
  /** the signed-in person, or a PERMISSION error */ actor(): Staff
}
export function createContext(db: DB, platform: Platform, opts: { practice?: boolean; emit?: Ctx['emit'] } = {}): Ctx {
  let cache: Settings | null = null
  const ctx: Ctx = {
    db, platform, practice: !!opts.practice, session: null, approvedBy: null,
    settings() {
      if (!cache) { const r = db.prepare('SELECT json FROM settings WHERE id = 1').get() as { json: string } | undefined; cache = merge<Settings>(defaultSettings, r ? JSON.parse(r.json) : {}) }
      return cache
    },
    updateSettings(patch) {
      const next = merge<Settings>(ctx.settings(), patch)
      db.prepare('INSERT INTO settings (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(JSON.stringify(next))
      cache = next
      ctx.emit('settings', next)
      return next
    },
    secret(key) {
      const r = db.prepare('SELECT value FROM secrets WHERE key = ?').get(key) as { value: Buffer } | undefined
      if (!r) return null
      try { return platform.secretBox.decrypt(r.value) } catch { return null }
    },
    setSecret(key, value) {
      if (!value) db.prepare('DELETE FROM secrets WHERE key = ?').run(key)
      else db.prepare('INSERT INTO secrets (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, platform.secretBox.encrypt(value))
    },
    emit: opts.emit ?? (() => {}),
    audit(action, detail = '', by) {
      const who = by ?? (ctx.approvedBy && ctx.approvedBy.id !== ctx.session?.id ? `${ctx.session?.name ?? '-'} (OK: ${ctx.approvedBy.name})` : (ctx.session?.name ?? 'System'))
      db.prepare('INSERT INTO audit (at, staff_name, action, detail) VALUES (?, ?, ?, ?)').run(ctx.now(), who, action, detail)
    },
    nextNumber(c) {
      return (db.prepare('INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value').get(c) as { value: number }).value
    },
    now: () => new Date().toISOString(),
    id: () => randomUUID(),
    actor() { if (!ctx.session) throw new AppError('PERMISSION', 'Please sign in first.', 'Veuillez vous connecter.'); return ctx.session }
  }
  return ctx
}
