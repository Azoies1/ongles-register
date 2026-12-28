import type { AdapterEnv, TeamAdapter, TeamMember } from '../types'
import { call, locations, say } from '../square'

/* eslint-disable @typescript-eslint/no-explicit-any */
const clean = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '')

/** The chosen location, checked: a mistyped ID must never look like "everybody left". */
async function chosen(env: AdapterEnv): Promise<string> {
  const id = (env.config.locationId ?? '').trim()
  if (id && !(await locations(env)).some((l) => l.id === id)) throw new Error(say(env, 'That location ID was not found in Square. Leave it blank or copy it again.', 'Cet ID d’établissement est introuvable dans Square. Laissez-le vide ou copiez-le de nouveau.'))
  return id
}

async function fetchTeam(env: AdapterEnv): Promise<TeamMember[]> {
  const location = await chosen(env)
  const works = (m: any): boolean => !location || m.assigned_locations?.assignment_type === 'ALL_CURRENT_AND_FUTURE_LOCATIONS' || !!m.assigned_locations?.location_ids?.includes(location)
  const team: TeamMember[] = []
  let cursor = ''
  for (let page = 0; ; page++) {
    if (page >= 100) throw new Error('Square: too many pages')
    // no filter: people who left are listed too, which is how we learn that they did
    const body = await call(env, '/team-members/search', cursor ? { cursor } : {})
    for (const m of body.team_members ?? []) if (m.id) team.push({ externalId: m.id, givenName: clean(m.given_name), familyName: clean(m.family_name), active: m.status === 'ACTIVE' && works(m) })
    cursor = body.cursor ?? ''
    if (!cursor) return team
  }
}

export const square: TeamAdapter = {
  info: {
    id: 'square', name: 'Square',
    fields: [
      { key: 'accessToken', label: 'Access token', labelFr: 'Jeton d’accès', secret: true, help: 'developer.squareup.com: your application, Credentials, Production.', helpFr: 'developer.squareup.com : votre application, Credentials, Production.' },
      { key: 'locationId', label: 'Location ID (optional)', labelFr: 'ID de l’établissement (facultatif)', secret: false, help: 'Only if you have several locations: keeps the people of this one.', helpFr: 'Seulement si vous avez plusieurs établissements : garde l’équipe de celui-ci.' }
    ]
  },
  fetchTeam
}
