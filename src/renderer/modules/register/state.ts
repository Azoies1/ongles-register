// The ticket being built. Kept outside React so it survives switching screens,
// and written to the database on every change so a power cut loses nothing.
import type { Checkout, Discount, ID, Item, Sale, Ticket, TicketLine } from '@shared/types'
import { allocate } from '@shared/pricing'
import { app } from '@/lib/app'
import { call, showError } from '@/lib/api'
import { L, nameOf } from '@/lib/i18n'
import { createStore } from '@/lib/store'
import { toast } from '@/ui/overlays'

export const newTicket = (): Ticket => {
  const now = new Date().toISOString()
  return { id: crypto.randomUUID(), label: '', customerId: null, customerName: null, lines: [], discount: null, note: '', appointmentId: null, createdAt: now, updatedAt: now }
}
export const live = (c: Checkout | null): boolean => !!c?.attempt && ['sending', 'waiting', 'unknown'].includes(c.attempt.status)

interface State {
  ticket: Ticket
  /** tickets on hold */ others: Ticket[]
  /** payment state of the current ticket, once it has been looked at */ co: Checkout | null
  paying: boolean
  done: { sale: Sale; changeCents: number } | null
  /** line that is asking "Who did this?" */ askLine: ID | null
  /** line to scroll to and highlight */ lastLine: ID | null
  lastStaff: ID | null
  category: ID | null
  /** add-ons waiting for the same answer as the service being asked about */ follow: ID[]
}
export const reg = createStore<State>({ ticket: newTicket(), others: [], co: null, paying: false, done: null, askLine: null, lastLine: null, lastStaff: null, category: null, follow: [] })

/** Lines are frozen as soon as money (or a terminal request) is attached to the ticket. */
export const isLocked = (co: Checkout | null): boolean => !!co && (co.payments.length > 0 || live(co))

// ---- saving: one at a time, in order; a refusal rolls back to what the database has ----
const saved = new Map<ID, Ticket>()
let chain: Promise<void> = Promise.resolve()
let generation = 0

function rollback(id: ID): void {
  const s = reg.get(), back = saved.get(id)
  if (s.ticket.id === id) reg.set({ ticket: back ?? { ...newTicket(), id }, askLine: null })
  else reg.set({ others: s.others.flatMap((t) => (t.id !== id ? [t] : back ? [back] : [])) })
}
function persist(t: Ticket): void {
  const g = generation
  chain = chain.then(async () => {
    if (g !== generation) return
    try {
      if (t.lines.length) saved.set(t.id, await call('tickets.save', t))
      else if (saved.has(t.id)) { await call('tickets.remove', { id: t.id }); saved.delete(t.id) }
    } catch (e) { generation++; rollback(t.id); showError(e) }
  })
}
/** Wait for pending saves. False when one of them was refused meanwhile. */
export async function flush(): Promise<boolean> { const g = generation; await chain; return g === generation }

export function change(patch: Partial<Ticket>): boolean {
  const s = reg.get()
  if (isLocked(s.co)) { toast(L('A payment was already taken. Remove the payment to change the ticket.', 'Un paiement a déjà été pris. Retirez-le pour modifier la facture.'), 'bad'); return false }
  const ticket = { ...s.ticket, ...patch, updatedAt: new Date().toISOString() }
  reg.set({ ticket })
  persist(ticket)
  return true
}

// ---- switching between tickets ----
function show(ticket: Ticket, others: Ticket[]): void {
  const staff = [...ticket.lines].reverse().find((l) => l.staffId)?.staffId ?? null
  reg.set({ ticket, others, co: null, paying: false, askLine: null, lastLine: null, lastStaff: staff })
}
const withCurrent = (s: State): Ticket[] => (s.ticket.lines.length ? [...s.others, s.ticket] : s.others).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
async function lookAtPayments(): Promise<void> {
  const id = reg.get().ticket.id
  if (!saved.has(id)) return
  try {
    const co = await call('checkout.get', { ticketId: id })
    // A card request was in progress (app restarted, or screen changed): go straight back to it.
    if (reg.get().ticket.id === id) reg.set({ co, paying: reg.get().paying || live(co) })
  } catch (e) { showError(e) }
}
export async function switchTo(id: ID): Promise<void> {
  await flush()
  const s = reg.get(), target = s.others.find((t) => t.id === id)
  if (!target) return
  show(target, withCurrent(s).filter((t) => t.id !== id))
  await lookAtPayments()
}
export function hold(label: string): void {
  const s = reg.get()
  if (!s.ticket.lines.length) return
  if (label !== s.ticket.label && !isLocked(s.co)) change({ label })
  const now = reg.get()
  show(newTicket(), withCurrent(now))
}
export async function discard(): Promise<void> {
  await flush()
  const { ticket, others } = reg.get()
  if (saved.has(ticket.id)) {
    try { await call('tickets.remove', { id: ticket.id }); saved.delete(ticket.id) } catch (e) { return showError(e) }
  }
  show(newTicket(), others)
}

let loadedFor: string | null = null
/** Bring the store in line with the database. The first time, resume what was left open. */
export async function load(wanted?: string): Promise<void> {
  await flush()
  const list = await call('tickets.list')
  const scope = String(app.get().practice), first = loadedFor !== scope
  loadedFor = scope
  saved.clear()
  list.forEach((t) => saved.set(t.id, t))
  let cur = reg.get().ticket
  if (first && !saved.has(cur.id)) cur = newTicket()
  let pick = list.find((t) => t.id === wanted)
  if (!pick && first) {
    const recent = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    // a ticket with money already on it comes before the most recent one
    for (const t of recent) { const c = await call('checkout.get', { ticketId: t.id }); if (isLocked(c)) { pick = t; break } }
    pick ??= recent[0]
  }
  // a ticket that had lines and is no longer in the list was completed or removed elsewhere
  const next = pick ?? saved.get(cur.id) ?? (cur.lines.length ? newTicket() : cur)
  show(next, list.filter((t) => t.id !== next.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
  await lookAtPayments()
}

export function completed(sale: Sale, changeCents: number): void {
  saved.delete(reg.get().ticket.id)
  show(newTicket(), reg.get().others)
  reg.set({ done: { sale, changeCents } })
}

// ---- lines ----
export function addLine(line: Omit<TicketLine, 'id'>): void {
  const s = reg.get(), id = crypto.randomUUID()
  if (change({ lines: [...s.ticket.lines, { ...line, id }] })) reg.set({ lastLine: id, askLine: null })
}
/** With a team, each service is its own line: two manicures can be done by two people. */
const ownLines = (kind: TicketLine['kind']): boolean => (kind === 'service' || kind === 'custom') && app.get().settings.sale.askStaffPerLine && app.get().staff.filter((x) => x.active).length > 1
export function addItem(item: Item, unitCents: number): void {
  const s = reg.get(), service = item.kind === 'service'
  const team = app.get().staff.filter((x) => x.active)
  const staffId = service ? s.lastStaff ?? (team.length === 1 ? team[0].id : null) : null
  const ask = service && app.get().settings.sale.askStaffPerLine && !staffId
  // The same service again is often someone else's: it goes to the last person, and the names stay one tap away.
  const own = ownLines(item.kind), again = own && s.ticket.lines.some((l) => l.itemId === item.id)
  const follows = own && item.addon && !!s.askLine
  const same = own ? undefined : s.ticket.lines.find((l) => l.itemId === item.id && l.unitCents === unitCents && l.staffId === staffId && !l.discount && !l.note)
  const id = same?.id ?? crypto.randomUUID()
  const lines = same ? s.ticket.lines.map((l) => (l === same ? { ...l, qty: l.qty + 1 } : l))
    : [...s.ticket.lines, { id, kind: item.kind, itemId: item.id, name: nameOf(item), qty: 1, unitCents, taxIds: item.taxIds, discount: null, staffId, note: '', giftCode: null }]
  if (change({ lines })) reg.set({ lastLine: id, askLine: follows ? s.askLine : ask || again ? id : null, follow: follows ? [...s.follow, id] : [] })
}
export function setLineStaff(lineId: ID, staffId: ID | null): void {
  const s = reg.get(), also = s.askLine === lineId ? s.follow : []
  const lines = s.ticket.lines.map((l) => (l.id === lineId || also.includes(l.id) ? { ...l, staffId } : l))
  if (!change({ lines })) return
  // two services added before any name: the answer to one leads to the question for the other
  const next = staffId && s.askLine === lineId ? unnamed(reg.get().ticket)[0]?.id : undefined
  reg.set({ askLine: next ?? null, follow: [], lastLine: next ?? reg.get().lastLine, lastStaff: staffId ?? reg.get().lastStaff })
}
/** Services and other amounts nobody is named on yet. */
export const unnamed = (t: Ticket): TicketLine[] => t.lines.filter((l) => !l.staffId && (l.kind === 'service' || l.kind === 'custom'))
export function nameAll(staffId: ID | null): void {
  const ids = unnamed(reg.get().ticket).map((l) => l.id)
  if (staffId && change({ lines: reg.get().ticket.lines.map((l) => (ids.includes(l.id) ? { ...l, staffId } : l)) })) reg.set({ askLine: null, follow: [], lastStaff: staffId })
}
export function updateLine(line: TicketLine): void {
  const before = reg.get().ticket.lines.find((l) => l.id === line.id)
  const d = line.discount, n = ownLines(line.kind) ? line.qty : 1
  const off = d?.type === 'amount' ? allocate(d.value, Array(n).fill(1)) : null
  const parts = n === 1 ? [line] : Array.from({ length: n }, (_, i): TicketLine => ({ ...line, id: i ? crypto.randomUUID() : line.id, qty: 1, discount: d && off ? { ...d, value: off[i] } : d }))
  const last = parts[n - 1].id
  if (change({ lines: reg.get().ticket.lines.flatMap((l) => (l.id === line.id ? parts : [l])) })) reg.set({ askLine: n > 1 ? last : null, follow: [], lastLine: last, lastStaff: line.staffId && line.staffId !== before?.staffId ? line.staffId : reg.get().lastStaff })
}
export function removeLine(id: ID): void {
  if (change({ lines: reg.get().ticket.lines.filter((l) => l.id !== id) })) reg.set({ askLine: null })
}
export const discountLabel = (d: Discount): string => (d.type === 'percent' ? `${d.value}%` : '')
