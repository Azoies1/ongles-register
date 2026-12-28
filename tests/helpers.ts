import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/main/db'
import { createContext, type Ctx, type Platform } from '../src/main/context'
import type { Role, Staff } from '../src/shared/types'
import { provinces } from '../src/shared/regions'
export function testPlatform(over: Partial<Platform> = {}): Platform {
  return { dataDir: mkdtempSync(join(tmpdir(), 'reg-')), version: 'test', secretBox: { encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() }, connectors: { run: async () => { throw new Error('not in tests') }, stop: () => {} }, saveFile: async () => null, chooseFolder: async () => null, chooseFile: async () => null, updateSource: 'store/register', installer: { blocked: () => null, unpack: async () => { throw new Error('not in tests') } }, restart: () => {}, quit: () => {}, ...over }
}
export function addStaff(ctx: Ctx, name: string, role: Role, commissionPct = 0): Staff {
  const s: Staff = { id: ctx.id(), name, role, color: '#0f6b5c', active: true, commissionPct, externalId: null, hasPin: false }
  ctx.db.prepare('INSERT INTO staff (id,name,role,color,commission_pct,created_at) VALUES (?,?,?,?,?,?)').run(s.id, name, role, s.color, commissionPct, ctx.now())
  return s
}
/** In-memory register, Quebec taxes, owner signed in. */
export function testCtx(platform = testPlatform()): Ctx {
  const ctx = createContext(openDb(':memory:'), platform)
  ctx.updateSettings({ setupDone: true, taxes: provinces[0].taxes })
  ctx.session = addStaff(ctx, 'Olive Owner', 'owner')
  return ctx
}
