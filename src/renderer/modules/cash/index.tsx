import { useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, Banknote, Printer } from 'lucide-react'
import type { Shift, ShiftReport } from '@shared/types'
import { Button, Field, Input, Keypad, Modal, MoneyInput, Page, Segmented } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call, useCall } from '@/lib/api'
import { $, L, date, dateTime, errText, time } from '@/lib/i18n'
import { app, refreshShift, useCan } from '@/lib/app'
import type { ScreenModule } from '../types'
import { differenceText } from '../sales/labels'
import './style.css'

async function print(shiftId: string): Promise<void> {
  const r = await attempt(call('print.shift', { shiftId }))
  if (r) toast(r.message, r.ok ? 'good' : 'bad')
}

function OpenDay({ onDone }: { onDone: () => void }): JSX.Element {
  const [float, setFloat] = useState(0), [busy, setBusy] = useState(false)
  const open = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    const s = await attempt(call('shift.open', { floatCents: float }))
    await attempt(refreshShift())
    setBusy(false)
    if (s) { toast(L('The day is open. You can sell.', 'La journée est ouverte. Vous pouvez vendre.')); onDone() }
  }
  return (
    <div className="panel stack cash-open">
      <div className="center stack tight"><h2>{L('The drawer is closed', 'La caisse est fermée')}</h2><p className="muted">{L('Count the money in the drawer now, type it, then open the day.', 'Comptez l’argent dans le tiroir, tapez le montant, puis ouvrez la journée.')}</p></div>
      <Keypad value={float} onChange={setFloat} onEnter={open} />
      <Button big block kind="primary" busy={busy} onClick={open}>{L(`Open the day with ${$(float)}`, `Ouvrir la journée avec ${$(float)}`)}</Button>
    </div>
  )
}

function Move({ type, onClose, onDone }: { type: 'in' | 'out'; onClose: () => void; onDone: () => void }): JSX.Element {
  const presets = type === 'out' ? [L('Bank deposit', 'Dépôt à la banque'), L('Supplies', 'Fournitures'), L('Tip payout', 'Remise de pourboires'), L('Other', 'Autre')] : [L('Change from the bank', 'Monnaie de la banque'), L('Extra float', 'Ajout au fond de caisse'), L('Other', 'Autre')]
  const [amount, setAmount] = useState(0), [pick, setPick] = useState<number | null>(null), [other, setOther] = useState(''), [busy, setBusy] = useState(false)
  const reason = pick === null ? '' : pick === presets.length - 1 ? other.trim() : presets[pick]
  const verb = type === 'out' ? L(`Take out ${$(amount)}`, `Retirer ${$(amount)}`) : L(`Put in ${$(amount)}`, `Ajouter ${$(amount)}`)
  const save = async (): Promise<void> => {
    if (!amount || !reason || busy) return
    setBusy(true)
    const r = await attempt(call('shift.move', { type, amountCents: amount, reason }))
    setBusy(false)
    if (r) { toast(L('Saved', 'Enregistré')); onDone() }
  }
  return (
    <Modal title={type === 'out' ? L('Take cash out', 'Retirer de l’argent') : L('Put cash in', 'Ajouter de l’argent')} onClose={onClose}
      footer={<><Button big onClick={onClose}>{L('Cancel', 'Annuler')}</Button><Button big kind="primary" busy={busy} disabled={!amount || !reason} onClick={save}>{verb}</Button></>}>
      <div className="cash-move">
        <Keypad value={amount} onChange={setAmount} onEnter={save} />
        <div className="stack tight" role="radiogroup" aria-label={L('Why?', 'Pourquoi ?')}>
          <b>{L('Why?', 'Pourquoi ?')}</b>
          {presets.map((p, i) => <button type="button" className="cash-reason" role="radio" aria-checked={pick === i} key={p} onClick={(e) => { setPick(i); e.currentTarget.blur() }}>{p}</button>)}
          {pick === presets.length - 1 && <Field label={L('Write the reason', 'Écrivez la raison')}><Input autoFocus value={other} onChange={(e) => setOther(e.target.value)} /></Field>}
        </div>
      </div>
    </Modal>
  )
}

const BILLS = [10000, 5000, 2000, 1000, 500], COINS = [200, 100, 25, 10, 5]
function Close({ onClose }: { onClose: () => void }): JSX.Element {
  const [way, setWay] = useState<'count' | 'total'>('count'), [counts, setCounts] = useState<Record<number, string>>({}), [typed, setTyped] = useState<number | null>(null)
  const [check, setCheck] = useState<ShiftReport | null>(null), [note, setNote] = useState(''), [closed, setClosed] = useState<ShiftReport | null>(null), [busy, setBusy] = useState(false)
  const counted = way === 'count' ? [...BILLS, ...COINS].reduce((a, d) => a + d * (Number(counts[d]) || 0), 0) : typed ?? 0
  const has = way === 'count' ? Object.values(counts).some(Boolean) : typed !== null
  const next = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('shift.report', {}))
    setBusy(false)
    if (r) setCheck(r)
  }
  const close = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('shift.close', { countedCents: counted, note: note.trim() }))
    if (r) setClosed(r)
    await attempt(refreshShift())
    setBusy(false)
  }
  const label = (d: number): string => (d >= 100 ? L(`$${d / 100}`, `${d / 100} $`) : L(`${d}¢`, `${d} ¢`))
  const column = (title: string, list: number[]): JSX.Element => (
    <div className="stack tight"><h3>{title}</h3>{list.map((d) => (
      <label className="cash-denom" key={d}><b>{label(d)}</b><span className="muted">×</span>
        <input className="input num" inputMode="numeric" value={counts[d] ?? ''} onFocus={(e) => e.target.select()} onChange={(e) => setCounts({ ...counts, [d]: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
        <span className="num">{$(d * (Number(counts[d]) || 0))}</span></label>
    ))}</div>
  )

  if (closed) {
    const diff = (closed.shift.countedCents ?? 0) - closed.expectedCents
    return (
      <Modal title={L('The day is closed', 'La journée est fermée')} onClose={onClose}
        footer={<><Button big icon={Printer} onClick={() => print(closed.shift.id)}>{L('Print', 'Imprimer')}</Button><Button big kind="primary" onClick={onClose}>{L('Done', 'Terminé')}</Button></>}>
        <div className={diff === 0 ? 'notice good center' : 'notice warn center'}><b className="cash-diff">{differenceText(diff)}</b></div>
        <Lines rows={[
          [L('Counted in the drawer', 'Compté dans le tiroir'), $(closed.shift.countedCents ?? 0)], [L('Should be', 'Devrait y avoir'), $(closed.expectedCents)],
          [L('Number of sales', 'Nombre de ventes'), String(closed.report.salesCount)], [L('Money collected (all methods)', 'Total encaissé (tous les modes)'), $(closed.report.collectedCents)], [L('Tips', 'Pourboires'), $(closed.report.tipCents)]]} />
        {closed.shift.note && <p className="muted">{closed.shift.note}</p>}
      </Modal>
    )
  }
  if (check) {
    const diff = counted - check.expectedCents
    return (
      <Modal title={L('Close the day', 'Fermer la journée')} onClose={onClose}
        footer={<><Button big onClick={() => setCheck(null)}>{L('Count again', 'Recompter')}</Button><Button big kind="primary" busy={busy} onClick={close}>{L('Close the day', 'Fermer la journée')}</Button></>}>
        <div className={diff === 0 ? 'notice good center' : 'notice warn center'}><b className="cash-diff">{differenceText(diff)}</b></div>
        <Lines rows={[[L('You counted', 'Vous avez compté'), $(counted)], [L('Should be in the drawer', 'Devrait être dans le tiroir'), $(check.expectedCents)]]} />
        <Field label={diff === 0 ? L('Note (optional)', 'Note (facultatif)') : L('Note: do you know why?', 'Note : savez-vous pourquoi ?')}><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="muted">{L('Once closed, this day cannot be changed.', 'Une fois fermée, cette journée ne peut plus être modifiée.')}</p>
      </Modal>
    )
  }
  return (
    <Modal title={L('Count the money in the drawer', 'Comptez l’argent du tiroir')} onClose={onClose}
      footer={<><div className="cash-counted">{L('Counted', 'Compté')}: <b className="num">{$(counted)}</b></div><Button big onClick={onClose}>{L('Cancel', 'Annuler')}</Button><Button big kind="primary" busy={busy} disabled={!has} onClick={next}>{L('Next', 'Suivant')}</Button></>}>
      <Segmented label={L('How to count', 'Façon de compter')} value={way} onChange={setWay} options={[{ value: 'count', label: L('Count bills and coins', 'Compter billets et pièces') }, { value: 'total', label: L('Type the total', 'Taper le total') }]} />
      {way === 'count' ? <div className="cols-2 cash-count">{column(L('Bills', 'Billets'), BILLS)}{column(L('Coins', 'Pièces'), COINS)}</div>
        : <Field label={L('Total in the drawer', 'Total dans le tiroir')}><MoneyInput autoFocus value={typed} onChange={setTyped} /></Field>}
    </Modal>
  )
}

function Lines({ rows }: { rows: [string, string][] }): JSX.Element {
  return <dl className="cash-lines">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>)}</dl>
}

function Today({ shift, version, onMove, onClose, hidden }: { shift: Shift; version: number; onMove: (t: 'in' | 'out') => void; onClose: () => void; hidden: boolean }): JSX.Element {
  const { data: r, error } = useCall('shift.report', {}, [shift.id, version])
  const drawer = async (): Promise<void> => {
    const x = await attempt(call('drawer.open', { reason: L('Opened from the Cash drawer screen', 'Ouvert depuis l’écran Tiroir-caisse') }))
    if (x) toast(x.message, x.ok ? 'good' : 'bad')
  }
  const rows: [string, string, number][] = r ? [
    ['', L('Money at the start of the day', 'Argent au début de la journée'), shift.floatCents],
    ['+', L('Cash sales', 'Ventes comptant'), r.cashSalesCents], ['+', L('Cash tips', 'Pourboires comptant'), r.cashTipsCents], ['−', L('Cash refunds', 'Remboursements comptant'), r.cashRefundsCents],
    ['+', L('Cash put in', 'Argent ajouté'), r.cashInCents], ['−', L('Cash taken out', 'Argent retiré'), r.cashOutCents]] : []
  return (
    <div className="cash-grid">
      <div className="panel stack">
        <div><h2>{L('The day is open', 'La journée est ouverte')}</h2><p className="muted">{L(`Since ${dateTime(shift.openedAt)}, by ${shift.openedBy}`, `Depuis le ${dateTime(shift.openedAt)}, par ${shift.openedBy}`)}</p></div>
        {error && <div className="notice bad">{errText(error)}</div>}
        {r && !hidden && <table className="cash-sum"><tbody>
          {rows.map(([sign, label, v]) => <tr key={label}><td className="cash-sign">{sign}</td><td>{label}</td><td className="num">{$(v)}</td></tr>)}
          <tr className="cash-total"><td className="cash-sign">=</td><td>{L('Should be in the drawer', 'Devrait être dans le tiroir')}</td><td className="num">{$(r.expectedCents)}</td></tr>
        </tbody></table>}
      </div>
      <div className="stack">
        <Button big block kind="primary" icon={Banknote} onClick={onClose}>{L('Close the day', 'Fermer la journée')}</Button>
        <div className="cols-2">
          <Button big icon={ArrowDownToLine} onClick={() => onMove('in')}>{L('Put cash in', 'Ajouter')}</Button>
          <Button big icon={ArrowUpFromLine} onClick={() => onMove('out')}>{L('Take cash out', 'Retirer')}</Button>
        </div>
        <Button big block onClick={drawer}>{L('Open drawer', 'Ouvrir le tiroir')}</Button>
        {!!r?.moves.length && <div className="panel stack tight"><h3>{L('Money moved today', 'Mouvements du jour')}</h3>
          <ul className="cash-moves">{r.moves.map((m) => <li key={m.id}><div className="grow"><b>{m.reason}</b><div className="muted small">{time(m.createdAt)} · {m.staffName}</div></div><b className="num">{m.type === 'in' ? '+' : '−'}{$(m.amountCents)}</b></li>)}</ul></div>}
      </div>
    </div>
  )
}

function History({ version }: { version: number }): JSX.Element | null {
  const { data } = useCall('shift.list', { limit: 30 }, [version])
  const past = data?.filter((s) => s.closedAt) ?? []
  if (!past.length) return null
  return (
    <div className="stack tight"><h2>{L('Past days', 'Journées précédentes')}</h2>
      <table className="table"><thead><tr><th>{L('Day', 'Journée')}</th><th>{L('Closed by', 'Fermée par')}</th><th className="num">{L('Start', 'Début')}</th><th className="num">{L('Should be', 'Attendu')}</th><th className="num">{L('Counted', 'Compté')}</th><th>{L('Difference', 'Écart')}</th><th /></tr></thead>
        <tbody>{past.map((s) => {
          const diff = (s.countedCents ?? 0) - (s.expectedCents ?? 0)
          return <tr key={s.id}><td>{date(s.openedAt)}</td><td>{s.closedBy}</td><td className="num">{$(s.floatCents)}</td><td className="num">{$(s.expectedCents ?? 0)}</td><td className="num">{$(s.countedCents ?? 0)}</td>
            <td className={diff === 0 ? 'good-text' : 'bad-text'}>{differenceText(diff)}{s.note && <div className="muted small">{s.note}</div>}</td><td className="right"><Button icon={Printer} onClick={() => print(s.id)}>{L('Print', 'Imprimer')}</Button></td></tr>
        })}</tbody></table>
    </div>
  )
}

function Screen(): JSX.Element {
  const shift = app.use((s) => s.shift), canHistory = useCan('viewReports')
  const [move, setMove] = useState<'in' | 'out' | null>(null), [closing, setClosing] = useState(false), [version, setVersion] = useState(0)
  const changed = (): void => setVersion((v) => v + 1)
  return (
    <Page title={L('Cash drawer', 'Tiroir-caisse')}>
      <div className="stack loose cash-page">
        {shift ? <Today shift={shift} version={version} hidden={closing} onMove={setMove} onClose={() => setClosing(true)} /> : !closing && <OpenDay onDone={changed} />}
        {canHistory && <History version={version} />}
      </div>
      {move && <Move type={move} onClose={() => setMove(null)} onDone={() => { setMove(null); changed() }} />}
      {closing && <Close onClose={() => { setClosing(false); changed() }} />}
    </Page>
  )
}
export default { id: 'cash', label: ['Cash drawer', 'Tiroir-caisse'], icon: Banknote, Screen } satisfies ScreenModule
