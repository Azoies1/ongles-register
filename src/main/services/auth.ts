import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { can } from '@shared/permissions'
import type { Handlers, In } from '@shared/api'
import type { AdapterInfo, Role, Settings, Staff } from '@shared/types'
import { defaultSettings, merge } from '@shared/defaults'
import { AppError, type Ctx } from '../context'
import { terminals } from '../adapters/terminals'
import { connectorAdapters } from '../adapters/terminals/connector'
import { appointmentAdapters } from '../adapters/appointments'
import { teamAdapters } from '../adapters/team'
import { taxesFor } from '@shared/regions'
import { addProfile, allProfiles, toProfile, validCategories } from './profiles'
import { catalogService } from './catalog'

const bad = (en: string, fr: string): AppError => new AppError('INVALID', en, fr)

// ---------- PINs ----------
export function hashPin(pin: string): string {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${scryptSync(pin, salt, 32).toString('hex')}`
}
export function checkPin(pin: string, stored: string | null): boolean {
  const [salt, hash] = (stored ?? '').split(':')
  if (!salt || !hash || typeof pin !== 'string') return false
  const want = Buffer.from(hash, 'hex')
  return want.length === 32 && timingSafeEqual(scryptSync(pin, Buffer.from(salt, 'hex'), 32), want)
}
function requirePinShape(pin: string): void {
  if (typeof pin !== 'string' || !/^\d{4,6}$/.test(pin)) throw bad('The PIN must be 4 to 6 digits.', 'Le NIP doit contenir de 4 à 6 chiffres.')
}

// ---------- lockout (in memory) ----------
const tries = new WeakMap<Ctx, Map<string, { fails: number; until: number }>>()
const slot = (ctx: Ctx, key: string): { fails: number; until: number } => {
  let m = tries.get(ctx)
  if (!m) tries.set(ctx, (m = new Map()))
  let s = m.get(key)
  if (!s) m.set(key, (s = { fails: 0, until: 0 }))
  return s
}
function guardLock(ctx: Ctx, key: string): void {
  const wait = Math.ceil((slot(ctx, key).until - Date.now()) / 1000)
  if (wait > 0) throw new AppError('PERMISSION', `Too many wrong PINs. Please wait ${wait} seconds, then try again.`, `Trop de NIP erronés. Attendez ${wait} secondes, puis réessayez.`)
}
/** 5 wrong PINs → 30 s, then doubling with each further mistake (at most 15 minutes). */
function failed(ctx: Ctx, key: string, who: string): void {
  const s = slot(ctx, key)
  if (++s.fails < 5) return
  const seconds = Math.min(30 * 2 ** (s.fails - 5), 900)
  s.until = Date.now() + seconds * 1000
  ctx.audit('pin.lockout', `${who}: ${s.fails} wrong PINs, locked ${seconds}s`)
}

// ---------- staff rows ----------
export interface StaffRow { id: string; name: string; role: Role; color: string; active: number; commission_pct: number; external_id: string | null; pin_hash: string | null; external_name: string | null; external_active: number | null }
const toStaff = (r: StaffRow): Staff => ({ id: r.id, name: r.name, role: r.role, color: r.color, active: !!r.active, commissionPct: r.commission_pct, externalId: r.external_id, hasPin: !!r.pin_hash })
export const staffRows = (ctx: Ctx, includeInactive = false): StaffRow[] =>
  ctx.db.prepare(`SELECT * FROM staff ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY name COLLATE NOCASE`).all() as StaffRow[]
const staffRow = (ctx: Ctx, id: string): StaffRow | undefined => ctx.db.prepare('SELECT * FROM staff WHERE id = ?').get(id) as StaffRow | undefined
const privileged = (role: Role, active: boolean | number): boolean => !!active && role !== 'staff'

/** The active owner or manager this PIN belongs to (their PINs are unique, so it says who approved). */
export function verifyManagerPin(ctx: Ctx, pin: string): Staff {
  guardLock(ctx, 'manager')
  const hit = staffRows(ctx).find((r) => privileged(r.role, r.active) && checkPin(pin, r.pin_hash))
  if (!hit) {
    failed(ctx, 'manager', 'Manager approval')
    throw new AppError('PERMISSION', 'That is not a manager PIN. Please try again.', 'Ce n’est pas un NIP de gérant. Veuillez réessayer.')
  }
  slot(ctx, 'manager').fails = 0
  return toStaff(hit)
}

function saveStaff(ctx: Ctx, input: In<'staff.save'>): Staff {
  const old = input.id ? staffRow(ctx, input.id) : undefined
  if (input.id && !old) throw new AppError('NOT_FOUND', 'That staff member no longer exists.', 'Cette personne n’existe plus.')
  const name = String(input.name ?? '').trim()
  if (!name) throw bad('Please enter a name.', 'Veuillez entrer un nom.')
  const role = input.role ?? old?.role ?? 'staff'
  if (!['owner', 'manager', 'staff'].includes(role)) throw bad('Unknown role.', 'Rôle inconnu.')
  const active = input.active ?? (old ? !!old.active : true)
  const commission = input.commissionPct ?? old?.commission_pct ?? 0
  if (!Number.isFinite(commission) || commission < 0 || commission > 100) throw bad('Commission must be between 0 and 100 %.', 'La commission doit être entre 0 et 100 %.')
  const color = input.color ?? old?.color ?? '#0f6b5c'
  const externalId = input.externalId !== undefined ? input.externalId : (old?.external_id ?? null)
  const pin = input.pin || undefined
  if (pin !== undefined) requirePinShape(pin)

  if (old && old.role === 'owner' && old.active && !(role === 'owner' && active)) {
    const others = staffRows(ctx).filter((r) => r.role === 'owner' && r.id !== old.id)
    if (!others.length || (old.pin_hash && !others.some((r) => r.pin_hash)))
      throw new AppError('CONFLICT', 'The store needs at least one active owner with a PIN. Add another owner first.', 'Le commerce doit garder au moins un propriétaire actif avec un NIP. Ajoutez d’abord un autre propriétaire.')
  }
  if (privileged(role, active)) {
    // We cannot compare two stored PINs, so someone who starts approving must type a new one.
    if (!pin && old?.pin_hash && !privileged(old.role, old.active))
      throw bad('Please choose a new PIN for this person before giving them manager rights.', 'Choisissez un nouveau NIP pour cette personne avant de lui donner des droits de gérant.')
    if (pin && staffRows(ctx).some((r) => r.id !== old?.id && privileged(r.role, r.active) && checkPin(pin, r.pin_hash)))
      throw new AppError('CONFLICT', 'Please choose a different PIN.', 'Veuillez choisir un autre NIP.')
  }
  const id = old?.id ?? ctx.id()
  const hash = pin ? hashPin(pin) : (old?.pin_hash ?? null)
  ctx.db.prepare(`INSERT INTO staff (id,name,role,color,active,commission_pct,external_id,pin_hash,created_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, role=excluded.role, color=excluded.color, active=excluded.active, commission_pct=excluded.commission_pct, external_id=excluded.external_id, pin_hash=excluded.pin_hash`)
    .run(id, name, role, color, active ? 1 : 0, commission, externalId, hash, ctx.now())
  // another person in the team system: forget what was known about the previous one
  if (old && externalId !== old.external_id) ctx.db.prepare('UPDATE staff SET external_name = NULL, external_active = NULL WHERE id = ?').run(id)
  ctx.audit(old ? 'staff.update' : 'staff.add', `${name} (${role}${active ? '' : ', inactive'}${pin ? ', new PIN' : ''})`)
  if (pin) tries.get(ctx)?.delete(id)
  const saved = toStaff(staffRow(ctx, id) as StaffRow)
  if (ctx.session?.id === id) ctx.session = saved.active ? saved : null
  return saved
}

// ---------- settings ----------
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** Every known key keeps the kind of value the default has. */
function sameShape(def: unknown, v: unknown): boolean {
  if (def === null) return v === null || typeof v === 'string'
  if (Array.isArray(def)) return Array.isArray(v)
  if (!isObj(def)) return typeof v === typeof def && (typeof v !== 'number' || Number.isFinite(v))
  if (!isObj(v)) return false
  if (!Object.keys(def).length) return Object.values(v).every((x) => typeof x === 'string') // provider config
  return Object.entries(def).every(([k, d]) => sameShape(d, v[k]))
}
const int = (n: unknown, min: number, max: number): boolean => Number.isInteger(n) && (n as number) >= min && (n as number) <= max
function validateSettings(s: Settings): void {
  const invalid = (en = 'Some settings are not valid. Please check what you typed.', fr = 'Certains réglages ne sont pas valides. Vérifiez ce que vous avez entré.'): never => { throw bad(en, fr) }
  if (!sameShape(defaultSettings, s)) invalid()
  const oneOf = <T>(v: T, list: T[]): void => { if (!list.includes(v)) invalid() }
  oneOf(s.store.country, ['CA', 'US']); oneOf(s.language, ['en', 'fr']); oneOf(s.appearance.mode, ['light', 'dark']); oneOf(s.appearance.textScale, [1, 1.15, 1.3]); oneOf(s.appearance.tileSize, ['medium', 'large'])
  oneOf(s.receipt.lang, ['en', 'fr']); oneOf(s.receipt.autoPrint, ['always', 'ask', 'never']); oneOf(s.printer.driver, ['none', 'network', 'usb'])
  oneOf(s.printer.widthChars, [48, 42, 32]); oneOf(s.printer.drawerPin, [0, 1])
  if (!s.store.name.trim()) invalid('Please enter the store name.', 'Veuillez entrer le nom du commerce.')
  if (!/^#[0-9a-fA-F]{6}$/.test(s.appearance.accent)) invalid('Please choose a colour like #0f6b5c.', 'Choisissez une couleur comme #0f6b5c.')
  if (!int(s.printer.port, 1, 65535)) invalid('The printer port must be a number from 1 to 65535 (usually 9100).', 'Le port de l’imprimante doit être un nombre de 1 à 65535 (souvent 9100).')
  if (!Object.values(s.modules).every((v) => typeof v === 'boolean') || !s.modules.register || !s.modules.settings)
    invalid('The register and settings screens cannot be turned off.', 'La caisse et les réglages ne peuvent pas être désactivés.')
  const ids = new Set<string>()
  for (const t of s.taxes) {
    if (!isObj(t) || typeof t.id !== 'string' || !t.id || ids.has(t.id) || typeof t.name !== 'string' || !t.name.trim() || typeof t.nameFr !== 'string' || typeof t.number !== 'string' || !int(t.ratePpm, 0, 1_000_000)
      || (t.on !== undefined && !(Array.isArray(t.on) && t.on.every((k) => k === 'service' || k === 'product'))))
      invalid('Please check the taxes: each needs a name and a rate from 0 to 100 %.', 'Vérifiez les taxes : chacune doit avoir un nom et un taux de 0 à 100 %.')
    ids.add(t.id)
  }
  const logo = s.store.logo
  if (logo !== null && (logo.length > 500 * 1024 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(logo)))
    invalid('The logo must be a PNG or JPEG picture under 500 KB.', 'Le logo doit être une image PNG ou JPEG de moins de 500 Ko.')
  if (!int(s.sale.autoLockMin, 0, 1440) || !(s.sale.maxStaffDiscountPct >= 0 && s.sale.maxStaffDiscountPct <= 100) || !s.sale.quickCash.every((n) => int(n, 1, 100_000_000))
    || !s.sale.discountPresets.every((n) => int(n, 0, 100)) || !s.tips.presets.every((n) => int(n, 0, 100)) || !int(s.appointments.syncMinutes, 1, 1440) || !int(s.backup.keep, 1, 10_000)) invalid()
}

const SECRET_KEY = /^(terminal|appointments|team)\.[a-z]+\.[A-Za-z]+$/
const infos = (list: unknown): AdapterInfo[] => Object.values(list as Record<string, { info: AdapterInfo }>).map((a) => a.info)

// ---------- practice mode ----------
/** The host opens practice.db instead of register.db while this file exists. */
export const PRACTICE_MARKER = 'practice.on'
/** Fill an empty practice database with the real store's setup, staff and catalog (never secrets or sales). */
export function seedPractice(from: Ctx, to: Ctx): void {
  to.db.transaction(() => {
    for (const table of ['staff', 'categories', 'items']) {
      for (const row of from.db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]) {
        const cols = Object.keys(row)
        to.db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`).run(row)
      }
    }
    for (const row of from.db.prepare("SELECT key, value FROM kv WHERE key LIKE 'terminal.connector.%'").all() as object[]) to.db.prepare('INSERT INTO kv (key, value) VALUES (@key, @value)').run(row)
    to.updateSettings({ ...from.settings(), setupDone: true, backup: { ...from.settings().backup, folder: null } })
  })()
}

export function authService(ctx: Ctx) {
  return {
    'auth.state': () => ({
      setupDone: ctx.settings().setupDone, practice: ctx.practice, session: ctx.session, settings: ctx.settings(),
      // shown on the sign-in screen to anyone, so no commission or provider ids
      staff: staffRows(ctx).map((r) => ({ ...toStaff(r), commissionPct: 0, externalId: null }))
    }),
    'auth.login': ({ staffId, pin }) => {
      const row = staffRow(ctx, staffId)
      if (!row || !row.active) throw new AppError('NOT_FOUND', 'That person can no longer sign in. Ask the owner.', 'Cette personne ne peut plus se connecter. Demandez au propriétaire.')
      if (!row.pin_hash) throw new AppError('PERMISSION', `${row.name} has no PIN yet. Ask the owner to set one in Staff.`, `${row.name} n’a pas encore de NIP. Demandez au propriétaire d’en créer un dans Personnel.`)
      guardLock(ctx, row.id)
      if (!checkPin(pin, row.pin_hash)) {
        failed(ctx, row.id, row.name)
        throw new AppError('PERMISSION', 'Wrong PIN. Please try again.', 'NIP erroné. Veuillez réessayer.')
      }
      slot(ctx, row.id).fails = 0
      return (ctx.session = toStaff(row))
    },
    'auth.logout': () => { ctx.session = null },

    'setup.profiles': () => allProfiles(ctx.platform.dataDir),
    'setup.importProfile': async () => {
      const file = await ctx.platform.chooseFile('json')
      if (!file) return null
      const p = addProfile(ctx.platform.dataDir, file)
      if (!p) throw bad('That is not a store file from this register. Choose another one.', 'Ce n’est pas un fichier de commerce de cette caisse. Choisissez-en un autre.')
      return p
    },
    'profile.export': async () => {
      const { categories, items } = catalogService(ctx)['catalog.list']({ includeInactive: true })
      const p = toProfile(ctx.settings(), categories, items)
      ctx.audit('profile.export')
      return ctx.platform.saveFile(`${p.id}.json`, JSON.stringify(p, null, 2))
    },
    'setup.complete': (input) => {
      if (ctx.settings().setupDone) throw new AppError('CONFLICT', 'Setup is already done.', 'La configuration est déjà faite.')
      const profile = allProfiles(ctx.platform.dataDir).find((p) => p.id === input.profileId)
      if (!profile) throw new AppError('NOT_FOUND', 'That store profile was not found. Choose another one.', 'Ce profil de commerce est introuvable. Choisissez-en un autre.')
      const ownerName = String(input.ownerName ?? '').trim()
      if (!ownerName) throw bad('Please enter the owner’s name.', 'Veuillez entrer le nom du propriétaire.')
      requirePinShape(input.ownerPin)
      if (input.categories !== undefined && !validCategories(input.categories)) throw bad('Please check the list of services: each needs a name.', 'Vérifiez la liste des services : chacun doit avoir un nom.')
      const settings: Settings = { ...merge<Settings>(merge<Settings>(ctx.settings(), profile.settings), input.settings), setupDone: true }
      // a store file saved when receipts could be bilingual; same rule as the database step
      if ((settings.receipt.lang as string) === 'both') settings.receipt = { ...settings.receipt, lang: settings.taxes.some((t) => t.id === 'qst') ? 'fr' : settings.language }
      // a store file can name a terminal connector that this register does not have
      if (!Object.hasOwn(terminals, settings.terminal.provider)) settings.terminal = { provider: 'manual', config: {} }
      validateSettings(settings)
      let owner: Staff | undefined
      ctx.db.transaction(() => {
        owner = saveStaff(ctx, { name: ownerName, role: 'owner', pin: input.ownerPin })
        if (input.importCatalog) {
          const known = new Set(settings.taxes.map((t) => t.id))
          const list = (input.categories ?? profile.categories).map((c) => ({ ...c, id: ctx.id() }))
          list.forEach((c, ci) => ctx.db.prepare('INSERT INTO categories (id,name,name_fr,color,sort) VALUES (?,?,?,?,?)').run(c.id, c.name, c.nameFr, c.color, ci))
          for (const c of list) c.items.forEach((i, ii) => ctx.db.prepare('INSERT INTO items (id,category_id,kind,name,name_fr,price_cents,price_from,addon,addon_with,card,duration_min,tax_ids,sort,external_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(ctx.id(), c.id, i.kind, i.name, i.nameFr, i.priceCents, i.priceFrom ? 1 : 0, i.addon ? 1 : 0, JSON.stringify(list.filter((x) => i.addonWith?.includes(x.name)).map((x) => x.id)), i.card ? JSON.stringify(i.card) : null,
              i.durationMin ?? null, JSON.stringify(i.taxIds?.filter((t) => known.has(t)) ?? taxesFor(settings.taxes, i.kind)), ii, i.externalId ?? null))
        }
        ctx.audit('setup.complete', profile.id)
        ctx.updateSettings(settings) // last: the cached copy only changes once everything else worked
      })()
      ctx.session = owner as Staff
    },
    'practice.set': ({ on }) => {
      // Otherwise someone could switch to practice mid-day, take cash, and leave no real sale behind.
      if (on && !can(ctx.actor().role, 'drawer') && !ctx.approvedBy) throw new AppError('PERMISSION', 'A manager needs to approve this.', 'Un gérant doit approuver cette action.', 'drawer')
      if (on && ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE status IN ('sending','waiting','unknown')").get())
        throw new AppError('CONFLICT', 'Finish the card payment first, then start practice mode.', 'Terminez d’abord le paiement par carte, puis activez le mode pratique.')
      const marker = join(ctx.platform.dataDir, PRACTICE_MARKER)
      // start from today's prices and team each time (the open practice file itself is never touched)
      if (on && !ctx.practice) { for (const end of ['', '-wal', '-shm']) rmSync(join(ctx.platform.dataDir, `practice.db${end}`), { force: true }); writeFileSync(marker, '') }
      else if (existsSync(marker)) rmSync(marker)
      ctx.audit(on ? 'practice.on' : 'practice.off')
      ctx.platform.restart()
    },

    'settings.update': (patch) => {
      if (!isObj(patch)) throw bad('Nothing to save.', 'Rien à enregistrer.')
      const { setupDone: _ignored, ...rest } = patch // only setup can change this
      validateSettings(merge<Settings>(ctx.settings(), rest))
      const next = ctx.updateSettings(rest)
      ctx.audit('settings.update', Object.keys(rest).join(', '))
      return next
    },
    'settings.setSecret': ({ key, value }) => {
      if (!SECRET_KEY.test(String(key)) || typeof value !== 'string') throw bad('That setting cannot be saved.', 'Ce réglage ne peut pas être enregistré.')
      ctx.setSecret(key, value.trim())
      ctx.audit('settings.secret', `${key} ${value.trim() ? 'saved' : 'removed'}`)
    },
    'settings.secrets': () => Object.fromEntries((ctx.db.prepare('SELECT key FROM secrets').all() as { key: string }[]).map((r) => [r.key, true])),
    'settings.adapters': () => ({ terminals: infos({ ...terminals, ...connectorAdapters(ctx) }), appointments: infos(appointmentAdapters), teams: infos(teamAdapters) }),

    'staff.list': ({ includeInactive }) => staffRows(ctx, includeInactive).map((r) => (can(ctx.session?.role, 'viewReports') ? toStaff(r) : { ...toStaff(r), commissionPct: 0 })),
    'staff.save': (input) => ctx.db.transaction(() => saveStaff(ctx, input))()
  } satisfies Pick<Handlers, 'auth.state' | 'auth.login' | 'auth.logout' | 'setup.profiles' | 'setup.importProfile' | 'profile.export' | 'setup.complete' | 'practice.set' | 'settings.update' | 'settings.setSecret' | 'settings.secrets' | 'settings.adapters' | 'staff.list' | 'staff.save'>
}
