import { afterEach, describe, expect, it, vi } from 'vitest'
import { teamAdapters } from '../src/main/adapters/team'
import type { AdapterEnv, TeamMember } from '../src/main/adapters/types'
import { authService } from '../src/main/services/auth'
import { startTeamSync, teamService } from '../src/main/services/team'
import type { Staff } from '../src/shared/types'
import { addStaff, testCtx } from './helpers'

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
const person = (externalId: string, givenName: string, familyName = '', active = true): TeamMember => ({ externalId, givenName, familyName, active })

function setup() {
  const ctx = testCtx()
  ctx.updateSettings({ team: { provider: 'square' } })
  const fetchTeam = vi.spyOn(teamAdapters.square, 'fetchTeam')
  const team = teamService(ctx), auth = authService(ctx)
  const sync = async (...list: TeamMember[]) => { fetchTeam.mockResolvedValueOnce(list); return team['team.sync']() }
  const find = (name: string): Staff | undefined => auth['staff.list']({ includeInactive: true }).find((s) => s.name === name)
  const audit = () => ctx.db.prepare("SELECT staff_name AS who, action, detail FROM audit WHERE action LIKE 'team.%' OR action LIKE 'staff.%' ORDER BY id").all()
  return { ctx, fetchTeam, team, auth, sync, find, audit }
}

describe('team sync', () => {
  it('adds new people as staff without a PIN, once', async () => {
    const { sync, find, auth, audit } = setup()
    expect(await sync(person('T1', 'Rosa', 'Bell'), person('T2', 'Kim', 'Lane', false))).toEqual({ ok: true, message: 'The team is up to date.' })
    await sync(person('T1', 'Rosa', 'Bell'))
    expect(find('Rosa')).toMatchObject({ role: 'staff', hasPin: false, active: true, externalId: 'T1' })
    expect(find('Kim')).toBeUndefined() // already gone before we started
    expect(auth['staff.list']({}).map((s) => s.name)).toEqual(['Olive Owner', 'Rosa'])
    expect(audit()).toEqual([{ who: 'Square', action: 'staff.add', detail: 'Rosa' }])
  })
  it('tells two people with the same first name apart', async () => {
    const { sync, find } = setup()
    await sync(person('T1', 'Rosa', 'Bell'), person('T2', 'Rosa', 'Çelik'))
    expect(find('Rosa')?.externalId).toBe('T1')
    expect(find('Rosa Ç.')?.externalId).toBe('T2')
  })
  it('matches the same full name by itself and keeps role, PIN and commission', async () => {
    const { auth, sync } = setup()
    const m = auth['staff.save']({ name: 'Éva Roy', role: 'manager', pin: '5555', commissionPct: 40 })
    await sync(person('T1', 'Eva', 'Roy'))
    expect(auth['staff.list']({}).find((s) => s.externalId === 'T1')).toEqual({ ...m, externalId: 'T1' })
  })
  it('asks when only the first name fits, and does what the person answers', async () => {
    const { ctx, sync, team, find } = setup()
    const rosa = addStaff(ctx, 'Rosa', 'staff'), max = addStaff(ctx, 'Max', 'staff')
    const list = [person('T1', 'Rosa', 'Bell'), person('T2', 'Max', 'Lane')]
    expect((await sync(...list)).message).toContain('Team screen')
    expect(team['team.state']().questions).toEqual([
      { externalId: 'T1', name: 'Rosa Bell', matches: [{ id: rosa.id, name: 'Rosa' }] }, { externalId: 'T2', name: 'Max Lane', matches: [{ id: max.id, name: 'Max' }] }
    ])
    expect(() => team['team.match']({ externalId: 'T1', staffId: max.id })).toThrow(/look again/)
    team['team.match']({ externalId: 'T1', staffId: rosa.id })
    team['team.match']({ externalId: 'T2', staffId: null })
    expect(() => team['team.match']({ externalId: 'T2', staffId: null })).toThrow(/look again/)
    expect(find('Rosa')?.externalId).toBe('T1')
    expect(find('Max L.')?.externalId).toBe('T2')
    await sync(...list)
    expect(team['team.state']().questions).toEqual([])
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM staff').get()).toEqual({ n: 4 })
  })
  it('follows a new name but leaves a nickname typed in the register alone', async () => {
    const { sync, find, auth } = setup()
    await sync(person('T1', 'Rosa', 'Bell'))
    const id = find('Rosa')!.id
    auth['staff.save']({ id, name: 'Rosie' })
    await sync(person('T1', 'Rosa', 'Bell'))
    expect(find('Rosie')?.id).toBe(id)
    await sync(person('T1', 'Rosalie', 'Bell'))
    expect(find('Rosalie')?.id).toBe(id)
  })
  it('signs out for good someone who left, and asks for a new PIN if they return', async () => {
    const { ctx, sync, find, auth, audit } = setup()
    const m = auth['staff.save']({ name: 'Mo Lane', role: 'manager', pin: '5555', externalId: 'T1' })
    await sync(person('T1', 'Mo', 'Lane', false))
    expect(find('Mo Lane')).toMatchObject({ id: m.id, active: false, hasPin: false })
    expect(() => auth['auth.login']({ staffId: m.id, pin: '5555' })).toThrow(/no longer sign in/)
    await sync(person('T1', 'Mo', 'Lane'))
    expect(find('Mo Lane')).toMatchObject({ id: m.id, active: true, hasPin: false, role: 'manager' })
    expect(audit().slice(-2)).toEqual([{ who: 'Square', action: 'team.left', detail: 'Mo Lane' }, { who: 'Square', action: 'team.back', detail: 'Mo Lane' }])
    expect(ctx.session?.name).toBe('Olive Owner')
  })
  it('respects what the owner did by hand until Square changes', async () => {
    const { sync, find, auth } = setup()
    const on = person('T1', 'Rosa', 'Bell'), off = person('T1', 'Rosa', 'Bell', false)
    await sync(on)
    const id = find('Rosa')!.id
    auth['staff.save']({ id, name: 'Rosa', active: false })
    await sync(on)
    expect(find('Rosa')?.active).toBe(false)
    await sync(off)
    auth['staff.save']({ id, name: 'Rosa', active: true, pin: '4321' })
    await sync(off)
    await sync(on)
    expect(find('Rosa')).toMatchObject({ active: true, hasPin: true })
  })
  it('never removes an owner, and says so', async () => {
    const { ctx, sync, team, auth } = setup()
    auth['staff.save']({ id: ctx.session!.id, name: 'Olive Owner', externalId: 'T1', pin: '1234' })
    for (let i = 0; i < 2; i++) {
      await sync(person('T1', 'Olive', 'Owner', false))
      expect(team['team.state']().owners).toEqual(['Olive Owner'])
    }
    expect(auth['staff.list']({})[0]).toMatchObject({ active: true, hasPin: true })
  })
  it('waits for the person at the register to finish', async () => {
    const { ctx, sync, find, auth } = setup()
    const owner = ctx.session
    ctx.session = auth['staff.save']({ name: 'Mo Lane', pin: '5555', externalId: 'T1' })
    await sync(person('T1', 'Mo', 'Lane', false))
    expect(find('Mo Lane')?.active).toBe(true)
    ctx.session = owner
    await sync(person('T1', 'Mo', 'Lane', false))
    expect(find('Mo Lane')?.active).toBe(false)
  })
  it('changes nobody when the internet drops, the list is empty or people are missing from it', async () => {
    const { ctx, sync, fetchTeam, team, auth } = setup()
    await sync(person('T1', 'Rosa', 'Bell'))
    const before = ctx.db.prepare('SELECT * FROM staff').all()
    fetchTeam.mockRejectedValueOnce(new Error('offline'))
    expect(await team['team.sync']()).toEqual({ ok: false, message: 'offline' })
    expect(team['team.state']()).toMatchObject({ provider: 'Square', error: 'offline' })
    await sync()
    expect(ctx.db.prepare('SELECT * FROM staff').all()).toEqual(before)
    expect(team['team.state']().error).toBeNull()
    expect(auth['staff.list']({})).toHaveLength(2)
  })
  it('keeps past sales with the person', async () => {
    const { ctx, sync, find } = setup()
    await sync(person('T1', 'Rosa', 'Bell'))
    const id = find('Rosa')!.id
    await sync(person('T1', 'Rosalie', 'Bell', false))
    expect(find('Rosalie')).toMatchObject({ id, active: false })
    expect(ctx.db.prepare('SELECT COUNT(*) AS n FROM staff').get()).toEqual({ n: 2 })
  })
  it('drops an answer that arrives after the connection was turned off', async () => {
    const { ctx, fetchTeam, team, find } = setup()
    fetchTeam.mockImplementationOnce(async () => { ctx.updateSettings({ team: { provider: 'none' } }); return [person('T1', 'Rosa')] })
    expect((await team['team.sync']()).ok).toBe(false)
    expect(find('Rosa')).toBeUndefined()
    expect(team['team.state']().provider).toBeNull()
  })
  it('starts by itself only once there is a key, never in practice mode', async () => {
    const { ctx, fetchTeam, team } = setup()
    vi.useFakeTimers()
    fetchTeam.mockResolvedValue([])
    const stop = startTeamSync(ctx)
    await vi.advanceTimersByTimeAsync(10)
    expect(fetchTeam).not.toHaveBeenCalled()
    authService(ctx)['settings.setSecret']({ key: 'team.square.accessToken', value: 'tok' })
    await vi.advanceTimersByTimeAsync(31 * 60_000)
    expect(fetchTeam).toHaveBeenCalledTimes(1)
    stop()
    ctx.practice = true
    expect((await team['team.sync']()).ok).toBe(false)
    expect(fetchTeam).toHaveBeenCalledTimes(1)
  })
  it('is only for owners', async () => {
    const { createRouter } = await import('../src/main/router')
    const { ctx } = setup()
    ctx.session = addStaff(ctx, 'Mo', 'manager')
    for (const c of ['team.state', 'team.sync']) expect(await createRouter(ctx)(c, undefined)).toMatchObject({ ok: false, error: { permission: 'manageStaff' } })
  })
})

describe('square team', () => {
  const fake = (config: Record<string, string>, pages: unknown[], status = 200) => {
    const calls: { url: string; init: RequestInit }[] = []
    const env: AdapterEnv = { config: { lang: 'en', ...config }, secret: () => 'tok', fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      const body = url.endsWith('/locations') ? { locations: [{ id: 'L1', status: 'ACTIVE' }, { id: 'L2', status: 'ACTIVE' }] } : pages.shift()
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
    }) as never }
    return { env, calls }
  }
  const raw = (id: string, over = {}) => ({ id, given_name: ' Rosa ', family_name: 'Bell', status: 'ACTIVE', email_address: 'x@example.com', assigned_locations: { assignment_type: 'EXPLICIT_LOCATIONS', location_ids: ['L1'] }, ...over })
  it('reads every page and keeps only names and who left', async () => {
    const { env, calls } = fake({}, [{ team_members: [raw('T1')], cursor: 'n' }, { team_members: [raw('T2', { status: 'INACTIVE' })] }])
    expect(await teamAdapters.square.fetchTeam(env)).toEqual([person('T1', 'Rosa', 'Bell'), person('T2', 'Rosa', 'Bell', false)])
    expect(calls.map((c) => c.url)).toEqual(Array(2).fill('https://connect.squareup.com/v2/team-members/search'))
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ cursor: 'n' })
  })
  it('keeps one location, and refuses one that does not exist', async () => {
    const list = [raw('T1'), raw('T2', { assigned_locations: { assignment_type: 'ALL_CURRENT_AND_FUTURE_LOCATIONS' } })]
    expect((await teamAdapters.square.fetchTeam(fake({ locationId: 'L2' }, [{ team_members: list }]).env)).map((m) => m.active)).toEqual([false, true])
    await expect(teamAdapters.square.fetchTeam(fake({ locationId: 'nope' }, []).env)).rejects.toThrow('location ID')
  })
  it('explains a refused key and an answer cut short', async () => {
    await expect(teamAdapters.square.fetchTeam(fake({}, [{}], 401).env)).rejects.toThrow('access token')
    await expect(teamAdapters.square.fetchTeam(fake({}, ['{"team_mem']).env)).rejects.toThrow('Could not reach Square')
  })
})
