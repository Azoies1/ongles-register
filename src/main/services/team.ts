// Keeps the register's team matched to another system, one way. That system decides who is on the team and
// their name; roles, PINs, colours and commissions stay in the register. People are never deleted, so sales keep theirs.
import type { Handlers } from '@shared/api'
import type { TeamQuestion } from '@shared/types'
import { AppError, type Ctx } from '../context'
import { teamAdapters } from '../adapters/team'
import type { AdapterEnv, TeamMember } from '../adapters/types'
import { staffRows, type StaffRow } from './auth'

const EVERY_MS = 30 * 60_000
const colors = ['#b8456b', '#7b4fa3', '#2f6fb3', '#0f6b5c', '#b0671b', '#4a5bb8', '#3d7a3d', '#b5493a', '#2f7d8c', '#a8326e']
const text = (ctx: Ctx, en: string, fr: string): string => (ctx.settings().language === 'fr' ? fr : en)
const getKv = (ctx: Ctx, key: string): string => (ctx.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? ''
const setKv = (ctx: Ctx, key: string, value: string): void => {
  ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}
const getList = <X>(ctx: Ctx, key: string): X[] => JSON.parse(getKv(ctx, key) || '[]') as X[]

const environment = (ctx: Ctx, provider: string): AdapterEnv => ({
  config: { ...ctx.settings().team.config, lang: ctx.settings().language },
  secret: (key) => ctx.secret(`team.${provider}.${key}`),
  fetch: (...args) => fetch(...args)
})

// ---------- names ----------
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()
const fullName = (m: TeamMember): string => [m.givenName, m.familyName].filter(Boolean).join(' ')
/** First name, as printed on receipts; with the last name's initial when a colleague has the same one. */
function shortName(m: TeamMember, others: StaffRow[]): string {
  const first = m.givenName || m.familyName
  const taken = others.some((r) => plain(r.name) === plain(first))
  return taken && m.givenName && m.familyName ? `${first} ${[...m.familyName][0].toUpperCase()}.` : first
}
/** People in the register who are not matched yet and share the full or the first name. */
const matches = (ctx: Ctx, m: TeamMember): StaffRow[] => {
  const first = plain(m.givenName || m.familyName)
  return staffRows(ctx).filter((r) => !r.external_id && (plain(r.name) === plain(fullName(m)) || plain(r.name) === first || plain(r.name).startsWith(`${first} `)))
}

// ---------- applying ----------
const by = (ctx: Ctx): string => teamAdapters[ctx.settings().team.provider]?.info.name ?? 'System'
function link(ctx: Ctx, row: StaffRow, m: TeamMember): void {
  ctx.db.prepare('UPDATE staff SET external_id = ?, external_name = ?, external_active = 1 WHERE id = ?').run(m.externalId, fullName(m), row.id)
  ctx.audit('team.match', `${row.name} = ${fullName(m)}`, by(ctx))
}
function add(ctx: Ctx, m: TeamMember): void {
  const name = shortName(m, staffRows(ctx))
  const count = (ctx.db.prepare('SELECT COUNT(*) AS n FROM staff').get() as { n: number }).n
  ctx.db.prepare("INSERT INTO staff (id, name, role, color, external_id, external_name, external_active, created_at) VALUES (?, ?, 'staff', ?, ?, ?, 1, ?)")
    .run(ctx.id(), name, colors[count % colors.length], m.externalId, fullName(m), ctx.now())
  ctx.audit('staff.add', name, by(ctx))
}

/** Only a change made in the other system changes the register, so what the owner did here by hand stays. */
function follow(ctx: Ctx, row: StaffRow, m: TeamMember, owners: string[]): void {
  const full = fullName(m)
  if (row.external_name === null) ctx.db.prepare('UPDATE staff SET external_name = ? WHERE id = ?').run(full, row.id)
  else if (full !== row.external_name) {
    const name = shortName(m, staffRows(ctx).filter((r) => r.id !== row.id))
    ctx.db.prepare('UPDATE staff SET name = ?, external_name = ? WHERE id = ?').run(name, full, row.id)
    if (name !== row.name) ctx.audit('staff.update', `${row.name} → ${name}`, by(ctx))
    if (ctx.session?.id === row.id) ctx.session = { ...ctx.session, name }
  }

  const was = row.external_active ?? 1
  if (was === (m.active ? 1 : 0)) {
    if (row.external_active === null) ctx.db.prepare('UPDATE staff SET external_active = ? WHERE id = ?').run(was, row.id)
    return
  }
  if (!!row.active === m.active) return void ctx.db.prepare('UPDATE staff SET external_active = ? WHERE id = ?').run(m.active ? 1 : 0, row.id)
  if (!m.active) {
    // Not remembered in these two cases, so it is looked at again next time.
    if (row.role === 'owner') return void owners.push(row.name)
    if (ctx.session?.id === row.id) return // in the middle of something: after they lock the register
  }
  // The PIN goes both ways: a returning person gets a new one, so nobody comes back with old manager rights by surprise.
  ctx.db.prepare('UPDATE staff SET active = ?, external_active = ?, pin_hash = NULL WHERE id = ?').run(m.active ? 1 : 0, m.active ? 1 : 0, row.id)
  ctx.audit(m.active ? 'team.back' : 'team.left', row.name, by(ctx))
}

function apply(ctx: Ctx, team: TeamMember[]): void {
  const rows = staffRows(ctx, true), owners: string[] = [], waiting: TeamMember[] = [], fresh: TeamMember[] = []
  for (const m of team) {
    if (!fullName(m)) continue
    const known = rows.filter((r) => r.external_id === m.externalId)
    if (known.length) known.forEach((r) => follow(ctx, r, m, owners))
    else if (m.active) fresh.push(m)
  }
  // Same full name, one on each side: the same person. A first name alone could be somebody else, so we ask.
  for (const m of fresh) {
    const same = matches(ctx, m).filter((r) => plain(r.name) === plain(fullName(m)))
    if (same.length === 1 && fresh.filter((x) => plain(fullName(x)) === plain(fullName(m))).length === 1) link(ctx, same[0], m)
    else waiting.push(m)
  }
  const ask = waiting.filter((m) => matches(ctx, m).length)
  waiting.filter((m) => !ask.includes(m)).forEach((m) => add(ctx, m))
  setKv(ctx, 'team.waiting', JSON.stringify(ask))
  setKv(ctx, 'team.owners', JSON.stringify(owners))
  setKv(ctx, 'team.syncedAt', ctx.now())
  setKv(ctx, 'team.error', '')
}

// ---------- syncing ----------
type SyncResult = { ok: boolean; message: string }
const running = new WeakMap<Ctx, Promise<SyncResult>>()
/** One at a time. A failure (no internet, refused key) changes nobody. */
function sync(ctx: Ctx): Promise<SyncResult> {
  let job = running.get(ctx)
  if (!job) {
    job = doSync(ctx).finally(() => running.delete(ctx))
    running.set(ctx, job)
  }
  return job
}
async function doSync(ctx: Ctx): Promise<SyncResult> {
  if (ctx.practice) return { ok: false, message: text(ctx, 'Leave practice mode to update the team.', 'Quittez le mode pratique pour mettre l’équipe à jour.') }
  const setup = JSON.stringify(ctx.settings().team), { provider } = ctx.settings().team
  const adapter = teamAdapters[provider]
  if (!adapter) return { ok: false, message: text(ctx, 'Choose where the team comes from first.', 'Choisissez d’abord d’où vient l’équipe.') }
  let result: SyncResult
  try {
    const team = await adapter.fetchTeam(environment(ctx, provider))
    if (JSON.stringify(ctx.settings().team) !== setup) return { ok: false, message: text(ctx, 'The connection was changed. Please try again.', 'La connexion a été modifiée. Veuillez réessayer.') }
    ctx.db.transaction(() => apply(ctx, team))()
    result = { ok: true, message: getList(ctx, 'team.waiting').length ? text(ctx, 'Almost done: answer the question on the Team screen.', 'Presque terminé : répondez à la question dans l’écran Équipe.') : text(ctx, 'The team is up to date.', 'L’équipe est à jour.') }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    setKv(ctx, 'team.error', message)
    result = { ok: false, message }
  }
  ctx.emit('team', null)
  return result
}

/** Runs now, then every half hour. Returns a function that stops it. */
export function startTeamSync(ctx: Ctx): () => void {
  let timer: NodeJS.Timeout | undefined, stopped = false
  const tick = async (): Promise<void> => {
    try {
      const { provider } = ctx.settings().team
      // Without a key there is nothing to try yet: the owner is still setting it up.
      if (teamAdapters[provider]?.info.fields.every((f) => !f.secret || ctx.secret(`team.${provider}.${f.key}`))) await sync(ctx)
    } catch (e) { console.error('team sync', e) }
    if (stopped) return
    timer = setTimeout(tick, EVERY_MS)
    timer.unref()
  }
  void tick()
  return () => { stopped = true; clearTimeout(timer) }
}

export function teamService(ctx: Ctx) {
  const questions = (): TeamQuestion[] => getList<TeamMember>(ctx, 'team.waiting')
    .map((m) => ({ externalId: m.externalId, name: fullName(m), matches: matches(ctx, m).map((r) => ({ id: r.id, name: r.name })) }))
  return {
    'team.state': () => {
      const adapter = ctx.practice ? undefined : teamAdapters[ctx.settings().team.provider]
      if (!adapter) return { provider: null, syncedAt: null, error: null, questions: [], owners: [] }
      return { provider: adapter.info.name, syncedAt: getKv(ctx, 'team.syncedAt') || null, error: getKv(ctx, 'team.error') || null, questions: questions(), owners: getList<string>(ctx, 'team.owners') }
    },
    'team.sync': () => sync(ctx),
    'team.match': ({ externalId, staffId }) => {
      ctx.db.transaction(() => {
        const list = getList<TeamMember>(ctx, 'team.waiting'), m = list.find((x) => x.externalId === externalId)
        const row = m && staffId ? matches(ctx, m).find((r) => r.id === staffId) : undefined
        if (!m || (staffId && !row)) throw new AppError('CONFLICT', 'The team changed in the meantime. Please look again.', 'L’équipe a changé entre-temps. Veuillez vérifier de nouveau.')
        if (row) link(ctx, row, m)
        else add(ctx, m)
        setKv(ctx, 'team.waiting', JSON.stringify(list.filter((x) => x !== m)))
      })()
      ctx.emit('team', null)
    }
  } satisfies Pick<Handlers, 'team.state' | 'team.sync' | 'team.match'>
}
