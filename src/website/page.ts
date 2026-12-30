// The one page of the reports website, made for a phone. Reads only; plain DOM, no framework, so it stays small.
import { money } from '@shared/format'
import type { Lang, PaymentMethod } from '@shared/types'
import { addDays, type SiteData } from '@shared/website'

type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'year' | 'custom'
const app = document.getElementById('app')!
let lang: Lang | null = localStorage.getItem('lang') as Lang | null
let preset: Preset = 'today', custom: [string, string] | null = null, data: SiteData | null = null, failed = false, busy = false, asked = 0, picked: string | null = null

const L = (en: string, fr: string): string => (lang === 'fr' ? fr : en)
const $ = (cents: number): string => money(cents, lang ?? 'en')
const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const loc = (): string => (lang === 'fr' ? 'fr-CA' : 'en-CA')

// ---------- days, as YYYY-MM-DD in the store's own time ----------
const zone = (): string | undefined => data?.store.timeZone
const today = (): string => new Date().toLocaleDateString('en-CA', { timeZone: zone() })
const at = (day: string): Date => new Date(`${day}T00:00:00Z`)
const key = (d: Date): string => d.toISOString().slice(0, 10)
const plus = (day: string, n: number): string => key(new Date(at(day).getTime() + n * 86_400_000))
const say = (day: string, o: Intl.DateTimeFormatOptions): string => at(day).toLocaleDateString(loc(), { ...o, timeZone: 'UTC' })
/** Both ends included. Weeks start on Sunday, as in the register. */
function range(): [string, string] {
  const t = today(), first = `${t.slice(0, 7)}-01`
  switch (preset) {
    case 'today': return [t, t]
    case 'yesterday': return [plus(t, -1), plus(t, -1)]
    case 'week': return [plus(t, -at(t).getUTCDay()), t]
    case 'month': return [first, t]
    case 'lastMonth': { const end = plus(first, -1); return [`${end.slice(0, 7)}-01`, end] }
    case 'year': return [`${t.slice(0, 4)}-01-01`, t]
    case 'custom': return custom ?? [t, t]
  }
}

// ---------- pieces ----------
interface Bar { key: string; tick: string; title: string; cents: number; count: number }
type Totals = ReturnType<typeof addDays>
function bars(r: Totals, from: string, to: string): { title: string; list: Bar[] } {
  const days = Math.round((at(to).getTime() - at(from).getTime()) / 86_400_000) + 1
  if (days === 1) {
    const hours = r.byHour.map((h) => h.hour), lo = Math.min(9, ...hours), hi = Math.max(18, ...hours)
    return { title: L('Hour by hour', 'Heure par heure'), list: Array.from({ length: hi - lo + 1 }, (_, i) => {
      const hour = lo + i, h = r.byHour.find((x) => x.hour === hour), name = lang === 'fr' ? `${hour} h` : `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`
      return { key: String(hour), tick: name, title: name, cents: h?.netCents ?? 0, count: h?.count ?? 0 }
    }) }
  }
  if (days <= 62) return { title: L('Day by day', 'Jour par jour'), list: Array.from({ length: days }, (_, i) => {
    const day = plus(from, i), d = r.byDay.find((x) => x.day === day)
    return { key: day, tick: days <= 7 ? say(day, { weekday: 'short' }) : String(Number(day.slice(8))), title: say(day, { weekday: 'long', month: 'long', day: 'numeric' }), cents: d?.netCents ?? 0, count: d?.count ?? 0 }
  }) }
  const months = new Map<string, Bar>()
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = plus(`${m}-01`, 32).slice(0, 7)) months.set(m, { key: m, tick: say(`${m}-01`, { month: 'short' }), title: say(`${m}-01`, { month: 'long', year: 'numeric' }), cents: 0, count: 0 })
  for (const d of r.byDay) { const m = months.get(d.day.slice(0, 7)); if (m) { m.cents += d.netCents; m.count += d.count } }
  return { title: L('Month by month', 'Mois par mois'), list: [...months.values()] }
}
const sales = (n: number): string => L(`${n} sale${n === 1 ? '' : 's'}`, `${n} vente${n > 1 ? 's' : ''}`)

function chart(r: Totals, from: string, to: string): string {
  const { title, list } = bars(r, from, to), W = 340, H = 150, base = 122
  const hi = Math.max(1, ...list.map((b) => Math.abs(b.cents))), slot = W / list.length, w = Math.max(2, Math.min(26, slot * 0.72)), every = Math.ceil(34 / slot)
  const on = list.find((b) => b.key === picked) ?? list.reduce((a, b) => (b.cents > a.cents ? b : a))
  return `<section class="card"><h2>${esc(title)}</h2><p class="tip" role="status"><b>${esc($(on.cents))}</b> ${esc(on.title)} · ${esc(sales(on.count))}</p>
    <svg viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(title)}"><line x1="0" x2="${W}" y1="${base}" y2="${base}"/>${list.map((b, i) => {
      const h = (Math.abs(b.cents) / hi) * (base - 8), x = i * slot
      return `<g data-bar="${esc(b.key)}" tabindex="0" role="button" aria-label="${esc(`${b.title}: ${$(b.cents)}`)}"${b === on ? ' class="on"' : ''}><rect class="hit" x="${x}" y="0" width="${slot}" height="${H}"/><rect class="bar${b.cents < 0 ? ' neg' : ''}" x="${x + (slot - w) / 2}" y="${base - h}" width="${w}" height="${h}" rx="${Math.min(3, w / 2)}"/>${i % every === 0 ? `<text x="${x + slot / 2}" y="${H - 8}">${esc(b.tick)}</text>` : ''}</g>`
    }).join('')}</svg></section>`
}
const figure = (label: string, cents: number, main = false): string => `<div class="card${main ? ' main' : ''}"><span>${esc(label)}</span><output>${esc($(cents))}</output></div>`
type Row = [name: string, detail: string, value: string]
const rows = (title: string, list: Row[]): string => !list.length ? '' : `<section class="card"><h2>${esc(title)}</h2><ul>${list.map(([n, d, v]) => `<li><div><b>${esc(n)}</b>${d ? `<small>${esc(d)}</small>` : ''}</div><strong>${esc(v)}</strong></li>`).join('')}</ul></section>`
const method = (m: PaymentMethod): string => ({ cash: L('Cash', 'Comptant'), card: L('Card', 'Carte'), giftcard: L('Gift card', 'Carte-cadeau'), etransfer: L('E-transfer', 'Virement Interac'), other: L('Other', 'Autre') })[m]

function body(d: SiteData, from: string, to: string): string {
  if (!d.days.length) return `<div class="empty"><h2>${L('No sales for these dates', 'Aucune vente pour ces dates')}</h2></div>`
  const r = addDays(d.days), top = (product: boolean): Row[] => r.byItem.filter((i) => (i.kind === 'product') === product && i.kind !== 'giftcard').slice(0, 8).map((i) => [i.name, L(`${i.qty} sold`, `${i.qty} vendus`), $(i.netCents)])
  return `<div class="figures">${figure(L('Sales before tax', 'Ventes avant taxes'), r.netCents, true)}${figure(L('Tips', 'Pourboires'), r.tipCents)}${figure(L('Taxes', 'Taxes'), r.taxCents)}</div>
    <p class="line">${esc(`${sales(r.salesCount)} · ${L('average', 'moyenne')} ${$(r.averageSaleCents)}`)}${r.refundsCount ? esc(` · ${L('refunds', 'remboursements')} ${$(-r.refundsCents)}`) : ''}<br>${esc(L('Money collected, with tax and tips', 'Total encaissé, taxes et pourboires compris'))} <b>${esc($(r.collectedCents))}</b></p>
    ${chart(r, from, to)}
    ${rows(L('Team', 'Équipe'), r.byStaff.map((s) => [s.staffId ? s.name : L('Unassigned', 'Non attribué'), `${L('Tips', 'Pourboires')} ${$(s.tipCents)}${s.commissionRaw ? `\nCommission ${$(s.commissionCents)}` : ''}`, $(s.servicesNetCents + s.productsNetCents)]))}
    ${rows(L('How customers paid', 'Modes de paiement'), r.byMethod.map((m) => [method(m.method), m.tipCents ? `${L('and tips', 'et pourboires')} ${$(m.tipCents)}` : '', $(m.amountCents)]))}
    ${rows(L('Taxes to report', 'Taxes à déclarer'), r.byTax.map((t) => [lang === 'fr' && t.nameFr ? t.nameFr : t.name, '', $(t.cents)]))}
    ${rows(L('Top services', 'Services les plus vendus'), top(false))}${rows(L('Top products', 'Produits les plus vendus'), top(true))}`
}

function fresh(d: SiteData): string {
  const when = new Date(d.updatedAt), old = Date.now() - when.getTime() > 3_600_000
  const text = when.toLocaleString(loc(), { timeZone: zone(), ...(old ? { month: 'short', day: 'numeric' } : {}), hour: 'numeric', minute: '2-digit' })
  return `<p class="fresh${old ? ' old' : ''}">${esc(old ? L(`The register was last online ${text}`, `Caisse en ligne la dernière fois : ${text}`) : L(`Updated ${text}`, `Mis à jour à ${text}`))}</p>`
}

function draw(): void {
  const [from, to] = range(), long: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' }
  const chips: [Preset, string][] = [['today', L('Today', 'Aujourd’hui')], ['yesterday', L('Yesterday', 'Hier')], ['week', L('This week', 'Cette semaine')], ['month', L('This month', 'Ce mois-ci')], ['lastMonth', L('Last month', 'Mois dernier')], ['year', L('This year', 'Cette année')], ['custom', L('Choose dates', 'Autres dates')]]
  const left = app.querySelector('nav')?.scrollLeft ?? 0
  document.documentElement.lang = lang ?? 'en'
  document.title = L('Reports', 'Rapports')
  app.innerHTML = `<header><div><h1>${esc(data?.store.name ?? L('Reports', 'Rapports'))}</h1>${data && !data.example ? fresh(data) : ''}</div><button data-lang>${lang === 'fr' ? 'English' : 'Français'}</button></header>
    ${data?.example ? `<p class="note">${L('Example figures, not real sales.', 'Chiffres d’exemple, pas de vraies ventes.')}</p>` : ''}
    <nav aria-label="Dates">${chips.map(([id, label]) => `<button data-preset="${id}" aria-pressed="${id === preset}">${esc(label)}</button>`).join('')}</nav>
    ${preset === 'custom' ? `<div class="dates"><label>${L('From', 'Du')}<input type="date" data-date="0" value="${from}"></label><label>${L('To', 'Au')}<input type="date" data-date="1" value="${to}"></label></div>` : ''}
    <p class="when">${esc(from === to ? say(from, { weekday: 'long', ...long }) : `${say(from, long)} – ${say(to, long)}`)}</p>
    ${failed ? `<p class="note bad">${L('No connection. Check your internet.', 'Aucune connexion. Vérifiez votre accès Internet.')} <button data-again>${L('Try again', 'Réessayer')}</button></p>` : ''}
    <div aria-busy="${busy}">${data && !busy ? body(data, from, to) : failed ? '' : `<p class="empty">${L('Loading…', 'Chargement…')}</p>`}</div>`
  app.querySelector('nav')!.scrollLeft = left
}

async function load(quiet = false): Promise<void> {
  const [from, to] = range(), mine = ++asked
  if (!quiet) { busy = true; failed = false; draw() }
  try {
    const r = await fetch(`/api/days?from=${from}&to=${to}`, { redirect: 'manual' })
    if (r.type === 'opaqueredirect' || r.status === 403) { location.reload(); return } // the sign-in ran out
    if (!r.ok) throw new Error(String(r.status))
    const next = await r.json() as SiteData
    if (mine !== asked) return
    data = next; failed = false; lang ??= next.store.lang
  } catch { if (mine !== asked) return; failed = true }
  busy = false
  const now = range() // the store's day can differ from the phone's
  if (!failed && (now[0] !== from || now[1] !== to)) return load()
  draw()
}

app.addEventListener('click', (e) => {
  const t = (e.target as Element).closest<HTMLElement | SVGElement>('[data-preset],[data-lang],[data-again],[data-bar]')
  if (!t) return
  const d = t.dataset
  if (d.bar) { picked = d.bar; draw() }
  else if (d.preset) {
    if (d.preset === 'custom') custom = range()
    preset = d.preset as Preset; picked = null; void load()
  } else if ('lang' in d) { lang = lang === 'fr' ? 'en' : 'fr'; localStorage.setItem('lang', lang); draw() } else void load()
})
app.addEventListener('keydown', (e) => {
  const bar = (e.target as Element).closest<SVGElement>('[data-bar]')?.dataset.bar
  if (bar && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); picked = bar; draw(); app.querySelector<SVGElement>(`[data-bar="${bar}"]`)?.focus() }
})
app.addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement
  if (!t.dataset.date || !t.value) return
  const [a, b] = range()
  custom = t.dataset.date === '0' ? [t.value, b < t.value ? t.value : b] : [a > t.value ? t.value : a, t.value]
  picked = null; void load()
})
// Fresh figures when the phone is picked up again, and every minute while it is open.
const again = (): void => { if (!document.hidden && !(document.activeElement instanceof HTMLInputElement)) void load(true) }
document.addEventListener('visibilitychange', again)
setInterval(again, 60_000)
void load()
