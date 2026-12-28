import { useState, type ReactNode } from 'react'
import { ChartColumn, ChevronRight, Download, Printer } from 'lucide-react'
import type { Out } from '@shared/api'
import type { Report } from '@shared/types'
import { dayRange } from '@shared/format'
import { Button, Empty, Field, Input, Modal, Page, Segmented } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call, useCall } from '@/lib/api'
import { $, L, date, errText, getLang, nameOf } from '@/lib/i18n'
import type { ScreenModule } from '../types'
import { methodName } from '../sales/labels'
import { BarChart, type Bar } from './Chart'
import { Services } from './Services'
import './style.css'

type Person = { staffId: string | null; name: string }
type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'year' | 'custom'
const pad = (n: number): string => String(n).padStart(2, '0')
const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const fromKey = (k: string): Date => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d || 1) }
const span = (a: Date, b: Date): { from: string; to: string } => ({ from: dayRange(a).from, to: dayRange(b).to })
/** Both end days are included. Weeks start on Sunday, as on Canadian calendars. */
function rangeOf(p: Preset, a: string, b: string): { from: string; to: string } {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth(), d = n.getDate()
  switch (p) {
    case 'today': return dayRange(n)
    case 'yesterday': return dayRange(new Date(y, m, d - 1))
    case 'week': return span(new Date(y, m, d - n.getDay()), n)
    case 'month': return span(new Date(y, m, 1), n)
    case 'lastMonth': return span(new Date(y, m - 1, 1), new Date(y, m, 0))
    case 'year': return span(new Date(y, 0, 1), n)
    case 'custom': return a <= b ? span(fromKey(a), fromKey(b)) : span(fromKey(b), fromKey(a))
  }
}

function chart(r: Report): { title: string; bars: Bar[] } {
  const first = new Date(r.from), days = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000)
  if (days <= 1) {
    const hours = r.byHour.map((h) => h.hour), lo = Math.min(9, ...hours), hi = Math.max(18, ...hours)
    return { title: L('Sales before tax, hour by hour', 'Ventes avant taxes, heure par heure'), bars: Array.from({ length: hi - lo + 1 }, (_, i) => {
      const hour = lo + i, h = r.byHour.find((x) => x.hour === hour)
      const name = getLang() === 'fr' ? `${hour} h` : `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`
      return { key: String(hour), tick: name, title: name, cents: h?.netCents ?? 0, count: h?.count ?? 0 }
    }) }
  }
  if (days <= 62) return { title: L('Sales before tax, day by day', 'Ventes avant taxes, jour par jour'), bars: Array.from({ length: days }, (_, i) => {
    const at = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i), key = dayKey(at), d = r.byDay.find((x) => x.day === key)
    return { key, tick: days <= 7 ? date(at, { weekday: 'short', day: 'numeric' }) : String(at.getDate()), title: date(at, { weekday: 'long', month: 'long', day: 'numeric' }), cents: d?.netCents ?? 0, count: d?.count ?? 0 }
  }) }
  const months = new Map<string, Bar>(), last = new Date(Date.parse(r.to) - 1)
  for (const d = new Date(first.getFullYear(), first.getMonth(), 1); d <= last; d.setMonth(d.getMonth() + 1)) {
    const key = dayKey(d).slice(0, 7)
    months.set(key, { key, tick: date(d, { month: 'short' }), title: date(d, { month: 'long', year: 'numeric' }), cents: 0, count: 0 })
  }
  for (const d of r.byDay) { const m = months.get(d.day.slice(0, 7)); if (m) { m.cents += d.netCents; m.count += d.count } }
  return { title: L('Sales before tax, month by month', 'Ventes avant taxes, mois par mois'), bars: [...months.values()] }
}

function Figure({ label, value, help }: { label: string; value: string; help: string }): JSX.Element {
  return <div className="panel reports-figure"><div className="reports-label">{label}</div><output>{value}</output><p className="muted small">{help}</p></div>
}
function Table({ title, help, head, rows }: { title: string; help?: string; head: string[]; rows: ReactNode[][] }): JSX.Element {
  return (
    <section className="stack tight">
      <div><h2>{title}</h2>{help && <p className="muted small">{help}</p>}</div>
      {rows.length === 0 ? <p className="muted">{L('Nothing for these dates.', 'Rien pour ces dates.')}</p> : (
        <table className="table"><thead><tr>{head.map((h, i) => <th key={h} className={i ? 'num' : undefined}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j ? 'num' : undefined}>{c}</td>)}</tr>)}</tbody></table>
      )}
    </section>
  )
}

function Body({ r, onPerson }: { r: Report; onPerson: (p: Person) => void }): JSX.Element {
  const c = chart(r)
  const qty = L('How many', 'Quantité'), amount = L('Before tax', 'Avant taxes')
  const items = (service: boolean): ReactNode[][] => r.byItem.filter((i) => (i.kind === 'product') !== service && i.kind !== 'giftcard').slice(0, 10).map((i) => [i.name, i.qty, $(i.netCents)])
  return (
    <div className="stack loose">
      <div className="stack tight">
        <div className="reports-figures">
          <Figure label={L('Sales before tax', 'Ventes avant taxes')} value={$(r.netCents)} help={L('Services and products, after discounts and refunds.', 'Services et produits, après rabais et remboursements.')} />
          <Figure label={L('Taxes', 'Taxes')} value={$(r.taxCents)} help={L('Sales tax collected for the government.', 'Taxes perçues pour le gouvernement.')} />
          <Figure label={L('Tips', 'Pourboires')} value={$(r.tipCents)} help={L('Extra money customers gave the team.', 'Argent donné en plus par la clientèle à l’équipe.')} />
          <Figure label={L('Money collected', 'Total encaissé')} value={$(r.collectedCents)} help={L('Everything received: sales, taxes, tips and gift cards sold.', 'Tout ce qui a été reçu : ventes, taxes, pourboires et cartes-cadeaux vendues.')} />
        </div>
        <p>{L(`${r.salesCount} sale${r.salesCount === 1 ? '' : 's'}, ${$(r.averageSaleCents)} on average before tax.`, `${r.salesCount} vente${r.salesCount > 1 ? 's' : ''}, ${$(r.averageSaleCents)} en moyenne avant taxes.`)}
          {r.refundsCount > 0 && ` ${L(`${r.refundsCount} refund${r.refundsCount === 1 ? '' : 's'}.`, `${r.refundsCount} remboursement${r.refundsCount > 1 ? 's' : ''}.`)}`}</p>
      </div>
      <section className="panel stack tight"><h2>{c.title}</h2>
        <BarChart bars={c.bars} label={c.title} countText={(n) => L(`${n} sale${n === 1 ? '' : 's'}`, `${n} vente${n > 1 ? 's' : ''}`)} />
      </section>
      <Table title={L('By technician', 'Par technicienne')} help={L('Commission is calculated on services, before tax. Press a name to see or share their services.', 'La commission est calculée sur les services, avant taxes. Touchez un nom pour voir ou partager ses services.')}
        head={[L('Name', 'Nom'), L('Sales', 'Ventes'), L('Services', 'Services'), L('Products', 'Produits'), L('Tips', 'Pourboires'), 'Commission']}
        rows={r.byStaff.map((s) => [<button type="button" className="reports-person" onClick={() => onPerson(s)}>{s.name}<ChevronRight size={18} aria-hidden /></button>, s.count, $(s.servicesNetCents), $(s.productsNetCents), $(s.tipCents), s.commissionPct ? <>{$(s.commissionCents)} <span className="muted small">({s.commissionPct} %)</span></> : '—'])} />
      <div className="reports-pair">
        <Table title={L('How customers paid', 'Modes de paiement')} help={L('Tips are shown apart. Refunds are subtracted.', 'Les pourboires sont à part. Les remboursements sont déduits.')}
          head={[L('Method', 'Mode'), qty, L('Amount', 'Montant'), L('Tips', 'Pourboires')]} rows={r.byMethod.map((m) => [methodName(m.method), m.count, $(m.amountCents), $(m.tipCents)])} />
        <Table title={L('Adds and subtracts', 'Détail du total')} help={L('What changed the totals for these dates.', 'Ce qui a modifié les totaux pour ces dates.')}
          head={['', L('Amount', 'Montant')]} rows={[[L('Sales at full price', 'Ventes au plein prix'), $(r.grossCents)], [L('Discounts given', 'Rabais accordés'), $(-r.discountCents)], [L('Refunds', 'Remboursements'), $(-r.refundsCents)], [L('Gift cards sold', 'Cartes-cadeaux vendues'), $(r.giftSoldCents)], [L('Cash rounding', 'Arrondi (comptant)'), $(r.roundingCents)]]} />
        <Table title={L('Top services', 'Services les plus vendus')} head={['Service', qty, amount]} rows={items(true)} />
        <Table title={L('Top products', 'Produits les plus vendus')} head={[L('Product', 'Produit'), qty, amount]} rows={items(false)} />
        <Table title={L('Categories', 'Catégories')} head={[L('Category', 'Catégorie'), qty, amount]} rows={r.byCategory.map((x) => [x.name, x.qty, $(x.netCents)])} />
        <Table title={L('Taxes collected', 'Taxes perçues')} help={L('The amounts to report to the government.', 'Les montants à déclarer au gouvernement.')} head={[L('Tax', 'Taxe'), L('Amount', 'Montant')]} rows={r.byTax.map((t) => [nameOf(t), $(t.cents)])} />
      </div>
    </div>
  )
}

type Kind = 'sales' | 'lines' | 'staff' | 'summary'
function Export({ range, onClose }: { range: { from: string; to: string }; onClose: () => void }): JSX.Element {
  const kinds: [Kind, string, string][] = [
    ['summary', L('Summary', 'Sommaire'), L('The totals: sales, taxes, tips, payments.', 'Les totaux : ventes, taxes, pourboires, paiements.')],
    ['sales', L('Every receipt', 'Tous les reçus'), L('One row for each sale or refund.', 'Une ligne par vente ou remboursement.')],
    ['lines', L('Every item sold', 'Tous les articles vendus'), L('One row for each service or product.', 'Une ligne par service ou produit.')],
    ['staff', L('Team', 'Équipe'), L('Sales, tips and commission for each person.', 'Ventes, pourboires et commission par personne.')]]
  const [busy, setBusy] = useState(false)
  const save = async (kind: Kind): Promise<void> => {
    setBusy(true)
    const path: Out<'reports.exportCsv'> | undefined = await attempt(call('reports.exportCsv', { kind, ...range }))
    setBusy(false)
    if (path) { toast(L(`Saved: ${path}`, `Enregistré : ${path}`)); onClose() }
  }
  return (
    <Modal title={L('Save for accountant (CSV)', 'Fichier pour le comptable (CSV)')} onClose={onClose} footer={<Button big onClick={onClose}>{L('Cancel', 'Annuler')}</Button>}>
      <p className="muted">{L('Choose what goes in the file. It opens in Excel or Numbers.', 'Choisissez le contenu du fichier. Il s’ouvre dans Excel ou Numbers.')}</p>
      {kinds.map(([k, title, help]) => <button type="button" key={k} className="reports-export" disabled={busy} onClick={() => save(k)}><b>{title}</b><span className="muted small">{help}</span></button>)}
    </Modal>
  )
}

function Screen(): JSX.Element {
  const [preset, setPreset] = useState<Preset>('today'), [a, setA] = useState(() => dayKey(new Date())), [b, setB] = useState(() => dayKey(new Date()))
  const [exporting, setExporting] = useState(false), [person, setPerson] = useState<Person | null>(null)
  const range = rangeOf(preset, a, b)
  const { data, error, reload } = useCall('reports.run', range, [range.from, range.to])
  const print = async (): Promise<void> => {
    const r = await attempt(call('print.report', range))
    if (r) toast(r.message, r.ok ? 'good' : 'bad')
  }
  const last = new Date(Date.parse(range.to) - 1), long: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', day: 'numeric' }
  const dates = dayKey(last) === dayKey(new Date(range.from)) ? date(last, { weekday: 'long', ...long }) : `${date(range.from, long)} – ${date(last, long)}`
  const options: { value: Preset; label: string }[] = [
    { value: 'today', label: L('Today', 'Aujourd’hui') }, { value: 'yesterday', label: L('Yesterday', 'Hier') }, { value: 'week', label: L('This week', 'Cette semaine') }, { value: 'month', label: L('This month', 'Ce mois-ci') },
    { value: 'lastMonth', label: L('Last month', 'Mois dernier') }, { value: 'year', label: L('This year', 'Cette année') }, { value: 'custom', label: L('Choose dates', 'Autres dates') }]
  return (
    <Page title={L('Reports', 'Rapports')} actions={<>
      <Button icon={Printer} onClick={print}>{L('Print', 'Imprimer')}</Button>
      <Button kind="primary" icon={Download} onClick={() => setExporting(true)}>{L('Save for accountant (CSV)', 'Pour le comptable (CSV)')}</Button>
    </>}>
      <div className="stack reports-page">
        <div className="row wrap"><Segmented label={L('Dates', 'Dates')} value={preset} onChange={setPreset} options={options} /></div>
        {preset === 'custom' && <div className="row wrap">
          <Field label={L('From', 'Du')}><Input type="date" value={a} onChange={(e) => e.target.value && setA(e.target.value)} /></Field>
          <Field label={L('To (included)', 'Au (inclus)')}><Input type="date" value={b} onChange={(e) => e.target.value && setB(e.target.value)} /></Field>
        </div>}
        <p className="muted reports-dates">{dates}</p>
        {error && <div className="notice bad">{errText(error)}</div>}
        {data && (data.salesCount || data.refundsCount ? <Body r={data} onPerson={setPerson} /> : <Empty icon={ChartColumn} title={L('No sales for these dates', 'Aucune vente pour ces dates')}
          action={preset !== 'month' ? <Button big onClick={() => setPreset('month')}>{L('See this month', 'Voir ce mois-ci')}</Button> : undefined}>{L('Figures appear here as soon as a sale is paid.', 'Les chiffres apparaissent dès qu’une vente est payée.')}</Empty>)}
      </div>
      {exporting && <Export range={range} onClose={() => setExporting(false)} />}
      {person && <Services range={range} staffId={person.staffId} name={person.name} onClose={() => setPerson(null)} onChanged={reload} />}
    </Page>
  )
}
export default { id: 'reports', label: ['Reports', 'Rapports'], icon: ChartColumn, needs: 'viewReports', Screen } satisfies ScreenModule
