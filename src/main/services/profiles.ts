import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Category, Item, Profile, ProfileCategory, Settings } from '@shared/types'
import { taxesFor } from '@shared/regions'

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
  && (i.durationMin === undefined || Number.isInteger(i.durationMin)) && (i.priceFrom === undefined || typeof i.priceFrom === 'boolean') && (i.addon === undefined || typeof i.addon === 'boolean')
  && (i.addonWith === undefined || (Array.isArray(i.addonWith) && i.addonWith.every(str)))
  && (i.card === undefined || (isObj(i.card) && str(i.card.name) && str(i.card.option) && typeof i.card.nameFr === 'string' && typeof i.card.optionFr === 'string'))
  && (i.taxIds === undefined || (Array.isArray(i.taxIds) && i.taxIds.every(str)))
  && (i.externalId === undefined || str(i.externalId))
export const validCategories = (list: unknown): list is ProfileCategory[] => Array.isArray(list)
  && list.every((c) => isObj(c) && str(c.name) && typeof c.nameFr === 'string' && /^#[0-9a-f]{6}$/i.test(String(c.color)) && Array.isArray(c.items) && c.items.every(validItem))
const validProfile = (p: unknown): p is Profile =>
  isObj(p) && str(p.id) && str(p.label) && typeof p.description === 'string' && isObj(p.settings) && validCategories(p.categories)

/** The store's own files, kept with its data: an update replaces the app but never this folder. */
const ownDir = (dataDir: string): string => join(dataDir, 'profiles')
/** A store's own file wins over one that came with the app under the same id. */
export function allProfiles(dataDir: string): Profile[] {
  const own = existsSync(ownDir(dataDir)) ? loadProfiles(ownDir(dataDir)).filter((p) => p.id !== 'default') : []
  const [blank, ...rest] = loadProfiles().filter((p) => !own.some((o) => o.id === p.id))
  return [blank, ...own, ...rest]
}
/** null when the file is not a store file */
export function addProfile(dataDir: string, path: string): Profile | null {
  let p: unknown
  try { p = JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
  if (!validProfile(p)) return null
  const own = { ...p, id: `my-${p.id.replace(/^my-/, '').replace(/[^\w-]/g, '-').slice(0, 60)}` }
  mkdirSync(ownDir(dataDir), { recursive: true })
  writeFileSync(join(ownDir(dataDir), `${own.id}.json`), JSON.stringify(own, null, 2))
  return own
}
/** The running store as a file another register can start from. No keys, people, customers or sales. */
export function toProfile(s: Settings, categories: Category[], items: Item[]): Profile {
  const { setupDone: _done, backup: _backup, team: _team, website: _website, ...settings } = s
  const list = (cat: Category | null): ProfileCategory['items'] => items.filter((i) => i.active && i.categoryId === (cat?.id ?? null)).map((i) => ({
    name: i.name, nameFr: i.nameFr, kind: i.kind, priceCents: i.priceCents, ...(i.priceFrom ? { priceFrom: true } : {}), ...(i.addon ? { addon: true } : {}), ...(i.addon && i.addonWith.length ? { addonWith: categories.filter((c) => i.addonWith.includes(c.id)).map((c) => c.name) } : {}),
    ...(i.card ? { card: i.card } : {}), ...(i.durationMin === null ? {} : { durationMin: i.durationMin }), ...(i.externalId ? { externalId: i.externalId } : {}),
    ...(i.taxIds.join() === taxesFor(s.taxes, i.kind).join() ? {} : { taxIds: i.taxIds })
  }))
  const loose = list(null)
  return {
    id: s.store.name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'store', label: s.store.name, description: `Saved from the register on ${new Date().toISOString().slice(0, 10)}.`,
    settings, categories: [...categories.filter((c) => c.active).map((c) => ({ name: c.name, nameFr: c.nameFr, color: c.color, items: list(c) })), ...(loose.length ? [{ name: 'Other', nameFr: 'Autres', color: '#555d6b', items: loose }] : [])]
  }
}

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
