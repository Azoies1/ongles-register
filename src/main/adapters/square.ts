// Talking to Square, shared by the bookings and team adapters. Read-only: the POSTs are Square's way of asking for many records.
import type { AdapterEnv } from './types'

const BASE = 'https://connect.squareup.com/v2'
const VERSION = '2025-01-23'

export const say = (env: AdapterEnv, en: string, fr: string): string => (env.config.lang === 'fr' ? fr : env.config.lang === 'en' ? en : `${en} / ${fr}`)

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function call(env: AdapterEnv, path: string, body?: unknown): Promise<any> {
  const token = (env.secret('accessToken') ?? '').trim()
  if (!token) throw new Error(say(env, 'Enter the Square access token in Settings first.', 'Entrez d’abord le jeton d’accès Square dans les Réglages.'))
  const lost = (): Error => new Error(say(env, 'Could not reach Square. Check the internet connection; what was already received stays here.', 'Impossible de joindre Square. Vérifiez la connexion Internet; ce qui a déjà été reçu reste ici.'))
  let res: Response
  try {
    res = await env.fetch(BASE + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Square-Version': VERSION, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12_000)
    })
  } catch {
    throw lost()
  }
  if (res.status === 401) throw new Error(say(env, 'Square refused the access token. Copy it again from the Square Developer page.', 'Square a refusé le jeton d’accès. Copiez-le de nouveau à partir de la page Développeur de Square.'))
  if (res.status === 403) throw new Error(say(env, 'This Square token is not allowed to read this. Copy the production access token again from the Square Developer page.', 'Ce jeton Square n’a pas le droit de lire ceci. Copiez de nouveau le jeton d’accès de production à partir de la page Développeur de Square.'))
  if (!res.ok) throw new Error(say(env, `Square answered with error ${res.status}. It will be tried again.`, `Square a répondu avec l’erreur ${res.status}. Un nouvel essai aura lieu.`))
  return res.json().catch(() => { throw lost() }) // the line can also drop halfway through the answer
}

export async function locations(env: AdapterEnv): Promise<{ id: string; name: string; status: string }[]> {
  return (await call(env, '/locations')).locations ?? []
}
