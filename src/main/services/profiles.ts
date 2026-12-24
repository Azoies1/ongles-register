import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Profile } from '@shared/types'

/** Built app: out/main/index.js → ../../profiles. Tests and scripts: the project folder. */
function profilesDir(): string {
  const built = join(__dirname, '../../profiles')
  return existsSync(built) ? built : join(process.cwd(), 'profiles')
}
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): boolean => typeof v === 'string' && v.length > 0
const validItem = (i: unknown): boolean =>
  isObj(i) && str(i.name) && typeof i.nameFr === 'string' && (i.kind === 'service' || i.kind === 'product')
  && (i.priceCents === null || (Number.isInteger(i.priceCents) && (i.priceCents as number) >= 0))
  && (i.durationMin === undefined || Number.isInteger(i.durationMin)) && (i.priceFrom === undefined || typeof i.priceFrom === 'boolean')
  && (i.externalId === undefined || str(i.externalId))
const validProfile = (p: unknown): p is Profile =>
  isObj(p) && str(p.id) && str(p.label) && typeof p.description === 'string' && isObj(p.settings) && Array.isArray(p.categories)
  && p.categories.every((c) => isObj(c) && str(c.name) && typeof c.nameFr === 'string' && str(c.color) && Array.isArray(c.items) && c.items.every(validItem))

/** Store profiles, the blank one first. A broken file is skipped, never fatal. */
export function loadProfiles(dir = profilesDir()): Profile[] {
  const out: Profile[] = []
  let files: string[] = []
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort() } catch (e) { console.warn('No profiles folder', dir, e) }
  for (const f of files) {
    try {
      const p: unknown = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      if (validProfile(p) && !out.some((o) => o.id === p.id)) out.push(p)
      else console.warn('Ignored profile (wrong shape or repeated id):', f)
    } catch (e) { console.warn('Ignored profile (not readable):', f, e) }
  }
  return out.sort((a, b) => Number(b.id === 'default') - Number(a.id === 'default'))
}
