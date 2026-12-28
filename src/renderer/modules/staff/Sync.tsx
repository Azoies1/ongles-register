// Shown on the Team screen when the team comes from another system: how fresh it is, and what needs a person.
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { TeamQuestion } from '@shared/types'
import { attempt, call, useCall, useEvent } from '@/lib/api'
import { dateTime, L } from '@/lib/i18n'
import { toast } from '@/ui/overlays'
import { Button } from '@/ui/kit'

export function Sync(): JSX.Element | null {
  const { data: s, reload } = useCall('team.state', undefined), [busy, setBusy] = useState(false)
  useEvent('team', reload)
  if (!s?.provider) return null
  const now = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('team.sync'))
    setBusy(false)
    if (r) toast(r.message, r.ok ? 'good' : 'bad')
  }
  return <div className="stack staff-sync">
    <div className="row between wrap">
      <span className="muted">{s.syncedAt ? L(`Matched with ${s.provider}: ${dateTime(s.syncedAt)}`, `Selon ${s.provider} : ${dateTime(s.syncedAt)}`) : L(`Not matched with ${s.provider} yet`, `Pas encore associée à ${s.provider}`)}</span>
      <Button icon={RefreshCw} busy={busy} onClick={() => void now()}>{L('Update now', 'Mettre à jour')}</Button>
    </div>
    {s.error && <p className="notice warn" role="status">{s.error} {L('Everyone here can keep working.', 'Tout le monde peut continuer à travailler.')}</p>}
    {s.owners.map((name) => <p key={name} className="notice warn">{L(`${name} left the team in ${s.provider} but is an owner here. If that is right, open their card and press “No longer works here”.`, `${name} ne fait plus partie de l’équipe dans ${s.provider}, mais est propriétaire ici. Si c’est exact, ouvrez sa fiche et appuyez sur « Ne travaille plus ici ».`)}</p>)}
    {s.questions.map((q) => <Question key={q.externalId} q={q} provider={s.provider!} />)}
  </div>
}

function Question({ q, provider }: { q: TeamQuestion; provider: string }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const answer = async (staffId: string | null): Promise<void> => {
    setBusy(true)
    await attempt(call('team.match', { externalId: q.externalId, staffId }))
    setBusy(false)
  }
  return <div className="panel row between wrap">
    <b>{L(`Who is ${q.name} from ${provider}?`, `Qui est ${q.name}, de ${provider}?`)}</b>
    <div className="row wrap">
      {q.matches.map((m) => <Button key={m.id} busy={busy} onClick={() => void answer(m.id)}>{L(`Same person as ${m.name}`, `La même personne que ${m.name}`)}</Button>)}
      <Button busy={busy} onClick={() => void answer(null)}>{L('Someone new', 'Une nouvelle personne')}</Button>
    </div>
  </div>
}
