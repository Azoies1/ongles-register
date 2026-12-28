import { useEffect, useState } from 'react'
import { Printer, ReceiptText, RotateCcw, Users } from 'lucide-react'
import type { Sale, SaleSummary } from '@shared/types'
import { dayRange } from '@shared/format'
import { Badge, Button, Empty, Page, SearchBox, Segmented } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call, useCall } from '@/lib/api'
import { $, L, date, errText, time } from '@/lib/i18n'
import { app } from '@/lib/app'
import { useDebounced } from '@/lib/store'
import type { ScreenModule } from '../types'
import { Receipt } from './Receipt'
import { RefundModal, left } from './Refund'
import { ShareModal } from './Share'
import { methodName } from './labels'
import './style.css'

type When = 'today' | 'yesterday' | 'week' | 'all'
function range(w: When): { from?: string; to?: string } {
  const n = new Date(), ago = (d: number): Date => new Date(n.getFullYear(), n.getMonth(), n.getDate() - d)
  return w === 'today' ? dayRange(n) : w === 'yesterday' ? dayRange(ago(1)) : w === 'week' ? dayRange(ago(6), 7) : {}
}

function Status({ s }: { s: SaleSummary }): JSX.Element | null {
  if (s.type === 'refund') return <Badge tone="warn">{L('Refund', 'Remboursement')}</Badge>
  if (!s.refundedCents) return null
  return <Badge tone="warn">{s.refundedCents >= s.totalCents ? L('Refunded', 'Remboursé') : L('Partly refunded', 'Remb. en partie')}</Badge>
}

function Detail({ id, version, onOpen, onChanged }: { id: string; version: number; onOpen: (id: string) => void; onChanged: () => void }): JSX.Element {
  const { data: sale, error } = useCall('sales.get', { id }, [id, version])
  const [modal, setModal] = useState<{ kind: 'refund' | 'tips'; sale: Sale } | null>(null)
  if (error) return <div className="notice bad">{errText(error)}</div>
  const print = async (): Promise<void> => {
    const r = await attempt(call('print.receipt', { saleId: id }))
    if (r) toast(r.message, r.ok ? 'good' : 'bad')
  }
  const current = sale && sale.id === id ? sale : null
  const isSale = current?.type === 'sale'
  return (
    <>
      <div className="sales-paper-scroll">{current && <Receipt sale={current} onOpen={onOpen} />}</div>
      <div className="stack tight sales-actions">
        {current && <>
          <Button big block kind="primary" icon={Printer} onClick={print}>{L('Print again', 'Réimprimer')}</Button>
          {isSale && <Button big block icon={RotateCcw} disabled={!current.lines.some((l) => left(l) > 0)} onClick={() => setModal({ kind: 'refund', sale: current })}>{L('Refund', 'Rembourser')}</Button>}
          {isSale && current.tipCents > 0 && !current.refundedTipCents && <Button big block icon={Users} onClick={() => setModal({ kind: 'tips', sale: current })}>{L('Change tips', 'Modifier les pourboires')}</Button>}
          {isSale && !current.lines.some((l) => left(l) > 0) && <p className="muted small">{L('Everything on this receipt has been refunded.', 'Tout ce reçu a été remboursé.')}</p>}
        </>}
      </div>
      {modal?.kind === 'refund' && <RefundModal sale={modal.sale} onClose={() => setModal(null)} onDone={onChanged} onShow={onOpen} />}
      {modal?.kind === 'tips' && <ShareModal title={L(`Share the ${$(modal.sale.tipCents)} tip`, `Partager le pourboire de ${$(modal.sale.tipCents)}`)} totalCents={modal.sale.tipCents} shares={modal.sale.tips} onClose={() => setModal(null)}
        onSave={async (shares) => { if (await attempt(call('sales.setTips', { saleId: modal.sale.id, shares }))) { toast(L('Tips changed', 'Pourboires modifiés')); setModal(null); onChanged() } }} />}
    </>
  )
}

function Screen(): JSX.Element {
  const param = app.use((s) => s.params.id)
  const [query, setQuery] = useState(''), [when, setWhen] = useState<When>(param ? 'all' : 'today')
  const [id, setId] = useState<string | null>(param ?? null), [version, setVersion] = useState(0)
  useEffect(() => { if (param) setId(param) }, [param])
  const q = useDebounced(query).trim(), LIMIT = 200
  const r = range(when)
  const { data, error } = useCall('sales.search', { query: q || undefined, ...r, limit: LIMIT }, [q, when, r.from, version])
  let day = ''
  return (
    <Page title={L('Receipts', 'Reçus')} actions={<Segmented label={L('When', 'Période')} value={when} onChange={setWhen} options={[
      { value: 'today', label: L('Today', 'Aujourd’hui') }, { value: 'yesterday', label: L('Yesterday', 'Hier') }, { value: 'week', label: L('7 days', '7 jours') }, { value: 'all', label: L('All', 'Tout') }]} />}>
      <div className="sales-split">
        <div className="sales-left">
          <SearchBox autoFocus value={query} onChange={setQuery} placeholder={L('Number, name or item', 'Numéro, nom ou article')} />
          {error && <div className="notice bad">{errText(error)}</div>}
          <ul className="sales-list">
            {data?.map((s) => {
              const d = date(s.createdAt, { weekday: 'long', month: 'long', day: 'numeric' }), head = d !== day
              day = d
              return (
                <li key={s.id}>
                  {head && <div className="sales-day">{d}</div>}
                  <button type="button" aria-current={s.id === id} onClick={() => setId(s.id)}>
                    <span className="row between"><b className="ellipsis">{s.customerName ?? L('Walk-in', 'Sans rendez-vous')}</b><b className="num">{$(s.totalCents)}</b></span>
                    <span className="row between muted small"><span className="ellipsis">{s.itemsText || '—'}</span><Status s={s} /></span>
                    <span className="muted small">#{s.number} · {time(s.createdAt)} · {s.methods.map(methodName).join(' + ')}</span>
                  </button>
                </li>)
            })}
          </ul>
          {data && !data.length && <Empty icon={ReceiptText} title={L('No receipt found', 'Aucun reçu trouvé')} action={when !== 'all' ? <Button big onClick={() => setWhen('all')}>{L('Search all dates', 'Chercher à toutes les dates')}</Button> : undefined}>
            {q ? L('Check the number or the name.', 'Vérifiez le numéro ou le nom.') : L('Receipts appear here after a sale is paid.', 'Les reçus apparaissent ici après un paiement.')}</Empty>}
          {data?.length === LIMIT && <p className="muted small center">{L('Only the newest 200 are shown. Search to find older ones.', 'Seuls les 200 plus récents sont affichés. Faites une recherche pour les autres.')}</p>}
        </div>
        {id ? <Detail key={id} id={id} version={version} onOpen={setId} onChanged={() => setVersion((v) => v + 1)} />
          : <Empty icon={ReceiptText} title={L('Pick a receipt', 'Choisissez un reçu')}>{L('You can print it again, refund it or change the tips.', 'Vous pourrez le réimprimer, le rembourser ou modifier les pourboires.')}</Empty>}
      </div>
    </Page>
  )
}
export default { id: 'sales', label: ['Receipts', 'Reçus'], icon: ReceiptText, Screen } satisfies ScreenModule
