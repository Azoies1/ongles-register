import { useEffect, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import type { Appointment } from '@shared/types'
import { dayRange } from '@shared/format'
import { Avatar, Badge, Button, Empty, Page, Segmented } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call, useCall, useEvent } from '@/lib/api'
import { $, L, date, errText, time } from '@/lib/i18n'
import { app, go, useSettings } from '@/lib/app'
import type { ScreenModule } from '../types'
import './style.css'

const startOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const duration = (min: number): string => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${String(min % 60).padStart(2, '0')}` : ''}`)
const hourLabel = (iso: string): string => L(new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric' }), `${new Date(iso).getHours()} h`)
const staffNames = (a: Appointment): string[] => [...new Set(a.services.map((s) => s.staffName || L('No technician', 'Sans technicienne')))]

function ago(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000))
  if (min < 1) return L('Updated just now', 'Mis à jour à l’instant')
  if (min < 60) return L(`Updated ${min} min ago`, `Mis à jour il y a ${min} min`)
  if (min < 24 * 60) return L(`Updated ${Math.round(min / 60)} h ago`, `Mis à jour il y a ${Math.round(min / 60)} h`)
  return L(`Updated ${date(iso)}`, `Mis à jour le ${date(iso)}`)
}

function Status({ a }: { a: Appointment }): JSX.Element {
  if (a.saleId) return <Badge tone="good">{L('Paid', 'Payé')}</Badge>
  if (a.status === 'cancelled') return <Badge tone="bad">{L('Cancelled', 'Annulé')}</Badge>
  if (a.status === 'no_show') return <Badge tone="bad">{L('Did not come', 'Absence')}</Badge>
  if (a.ticketId) return <Badge tone="accent">{L('At the register', 'À la caisse')}</Badge>
  return a.status === 'pending' ? <Badge tone="warn">{L('Not confirmed', 'À confirmer')}</Badge> : <Badge>{L('Booked', 'Réservé')}</Badge>
}

function Card({ a }: { a: Appointment }): JSX.Element {
  const staff = app.use((s) => s.staff), [busy, setBusy] = useState(false)
  const off = a.status === 'cancelled' || a.status === 'no_show'
  const checkOut = async (): Promise<void> => {
    setBusy(true)
    const t = await attempt(call('appointments.toTicket', { id: a.id }))
    setBusy(false)
    if (t) go('register', { ticketId: t.id })
  }
  const price = a.services.reduce((n, s) => n + (s.priceCents ?? 0), 0)
  return (
    <article className={off ? 'appointments-card off' : 'appointments-card'}>
      <div className="appointments-time"><b>{time(a.startAt)}</b><span className="muted small">{duration(a.durationMin)}</span></div>
      <div className="appointments-who">
        <h3 className="ellipsis">{a.customerName || L('Walk-in', 'Sans rendez-vous')}</h3>
        <div>{a.services.map((s) => s.name).join(', ')}{price > 0 && <span className="muted"> · {$(price)}</span>}</div>
        {(a.customerPhone || a.note) && <div className="muted small ellipsis">{[a.customerPhone, a.note].filter(Boolean).join(' · ')}</div>}
      </div>
      <div className="appointments-staff">{staffNames(a).map((n, i) => {
        const match = staff.find((p) => a.services.some((s) => s.staffName === n && s.staffExternalId && s.staffExternalId === p.externalId)) ?? staff.find((p) => p.name === n)
        return <div key={i} className="row"><Avatar name={n} color={match?.color ?? '#6b7280'} size={28} /><span className="ellipsis">{n}</span></div>
      })}</div>
      <div><Status a={a} /></div>
      <div className="appointments-action">
        {a.saleId ? <Button big block onClick={() => go('sales', { id: a.saleId! })}>{L('See receipt', 'Voir le reçu')}</Button>
          : !off && <Button big block kind="primary" busy={busy} onClick={checkOut}>{a.ticketId ? L('Continue', 'Continuer') : L('Check out', 'Encaisser')}</Button>}
      </div>
    </article>
  )
}

function Screen(): JSX.Element {
  const provider = useSettings().appointments.provider, practice = app.use((s) => s.practice)
  const [day, setDay] = useState(() => startOfDay(new Date())), [group, setGroup] = useState<'hour' | 'staff'>('hour')
  const [busy, setBusy] = useState(false), [, tick] = useState(0)
  const range = dayRange(day)
  const { data, error, reload } = useCall('appointments.list', range, [range.from])
  useEvent('appointments', reload)
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t) }, [])
  const refresh = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('appointments.sync'))
    setBusy(false)
    if (r) toast(r.message, r.ok ? 'good' : 'bad')
    reload()
  }
  const title = L('Appointments', 'Rendez-vous')
  if (provider === 'none' && !practice) return (
    <Page title={title}>
      <Empty icon={CalendarDays} title={L('No appointment app is connected', 'Aucune application de rendez-vous n’est reliée')}>
        {L('The owner can connect one in Settings, under Appointments. Then each day’s bookings show here and you can check people out with one tap.', 'La propriétaire peut en relier une dans Réglages, sous Rendez-vous. Les réservations du jour s’afficheront ici et vous pourrez encaisser d’un seul geste.')}
      </Empty>
    </Page>
  )
  const list = [...(data?.appointments ?? [])].sort((a, b) => a.startAt.localeCompare(b.startAt))
  const groups = new Map<string, Appointment[]>()
  for (const a of list) for (const k of group === 'hour' ? [hourLabel(a.startAt)] : staffNames(a)) groups.set(k, [...(groups.get(k) ?? []), a])
  const entries = [...groups.entries()]
  if (group === 'staff') entries.sort((a, b) => a[0].localeCompare(b[0]))
  const today = day.getTime() === startOfDay(new Date()).getTime()
  return (
    <Page title={title} actions={<>
      <span className="muted">{data?.syncedAt ? ago(data.syncedAt) : ''}</span>
      <Button icon={RefreshCw} busy={busy} onClick={refresh}>{busy ? L('Refreshing…', 'Actualisation…') : L('Refresh', 'Actualiser')}</Button>
    </>}>
      <div className="stack">
        <div className="row wrap between">
          <div className="row">
            <Button icon={ChevronLeft} onClick={() => setDay(addDays(day, -1))}>{L('Previous', 'Précédent')}</Button>
            <Button onClick={() => setDay(startOfDay(new Date()))} aria-pressed={today}>{L('Today', 'Aujourd’hui')}</Button>
            <Button onClick={() => setDay(addDays(day, 1))}><span className="row">{L('Next', 'Suivant')}<ChevronRight size={18} aria-hidden /></span></Button>
            <h2 className="appointments-date">{today ? `${L('Today', 'Aujourd’hui')}, ` : ''}{date(day, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
          </div>
          <Segmented label={L('Group by', 'Grouper par')} value={group} onChange={setGroup} options={[{ value: 'hour', label: L('By time', 'Par heure') }, { value: 'staff', label: L('By technician', 'Par technicienne') }]} />
        </div>
        {data?.error && <div className="notice warn" role="status"><b>{L('Can’t reach the appointment app: showing the last saved schedule', 'L’application de rendez-vous ne répond pas : voici le dernier horaire enregistré')}</b><div className="small">{data.error}</div></div>}
        {error && <div className="notice bad">{errText(error)}</div>}
        {data && !list.length && <Empty icon={CalendarDays} title={L('No appointments this day', 'Aucun rendez-vous ce jour-là')}>{L('Bookings appear here as soon as they are made in the appointment app.', 'Les réservations apparaissent ici dès qu’elles sont faites dans l’application de rendez-vous.')}</Empty>}
        {entries.map(([k, items]) => <section key={k} className="stack tight"><h3 className="muted">{k}</h3>{items.map((a) => <Card key={a.id} a={a} />)}</section>)}
        <p className="muted small">{L('This schedule is read-only. To add, move or cancel a booking, use the appointment app.', 'Cet horaire est en lecture seule. Pour ajouter, déplacer ou annuler une réservation, utilisez l’application de rendez-vous.')}</p>
      </div>
    </Page>
  )
}
export default { id: 'appointments', label: ['Appointments', 'Rendez-vous'], icon: CalendarDays, Screen } satisfies ScreenModule
