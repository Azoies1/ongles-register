import { useState } from 'react'
import { Gift, Plus } from 'lucide-react'
import type { GiftCard, GiftCardEntry } from '@shared/types'
import { Badge, Button, Empty, Field, Input, Modal, MoneyInput, Page, SearchBox, Segmented } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call, useCall } from '@/lib/api'
import { $, L, date, errText } from '@/lib/i18n'
import { go } from '@/lib/app'
import { useDebounced } from '@/lib/store'
import type { ScreenModule } from '../types'
import './style.css'

const kindName = (k: GiftCardEntry['kind']): string => ({
  issue: L('Money loaded', 'Argent ajouté'), redeem: L('Used to pay', 'Utilisée pour payer'), refund: L('Refunded to card', 'Remboursé sur la carte'), adjust: L('Corrected by hand', 'Corrigée à la main')
})[k]

function Adjust({ card, onClose, onDone }: { card: GiftCard; onClose: () => void; onDone: () => void }): JSX.Element {
  const [way, setWay] = useState<'add' | 'remove'>('add'), [amount, setAmount] = useState<number | null>(null), [note, setNote] = useState(''), [busy, setBusy] = useState(false)
  const after = card.balanceCents + (way === 'add' ? 1 : -1) * (amount ?? 0)
  const ok = !!amount && amount > 0 && after >= 0 && !!note.trim()
  const save = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('giftcards.adjust', { code: card.code, deltaCents: way === 'add' ? amount! : -amount!, note: note.trim() }))
    setBusy(false)
    if (r) { toast(L(`New balance: ${$(r.balanceCents)}`, `Nouveau solde : ${$(r.balanceCents)}`)); onDone() }
  }
  return (
    <Modal title={L('Correct the balance', 'Corriger le solde')} size="s" onClose={onClose}
      footer={<><Button big onClick={onClose}>{L('Cancel', 'Annuler')}</Button><Button big kind="primary" busy={busy} disabled={!ok} onClick={save}>{L('Save', 'Enregistrer')}</Button></>}>
      <Segmented label={L('Add or remove', 'Ajouter ou retirer')} value={way} onChange={setWay} options={[{ value: 'add', label: L('Add money', 'Ajouter') }, { value: 'remove', label: L('Remove money', 'Retirer') }]} />
      <Field label={L('Amount', 'Montant')} error={after < 0 ? L('The card does not have that much.', 'La carte n’a pas autant d’argent.') : undefined}><MoneyInput autoFocus value={amount} onChange={setAmount} /></Field>
      <Field label={L('Why?', 'Pourquoi ?')} help={L('Required. This stays in the card history.', 'Obligatoire. Cela reste dans l’historique de la carte.')}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="notice">{L('New balance', 'Nouveau solde')}: <b>{$(Math.max(0, after))}</b></div>
    </Modal>
  )
}

function Detail({ code, version, onAdjust }: { code: string; version: number; onAdjust: (c: GiftCard) => void }): JSX.Element {
  const { data, error } = useCall('giftcards.get', { code }, [code, version])
  if (error) return <div className="notice bad">{errText(error)}</div>
  if (data === null) return <Empty icon={Gift} title={L('No card with this code', 'Aucune carte avec ce code')}>{L('Check the code, or scan the card again.', 'Vérifiez le code ou numérisez la carte de nouveau.')}</Empty>
  if (!data || data.card.code !== code) return <div />
  const { card, entries } = data
  return (
    <div className="stack">
      <div className="panel stack tight">
        <div className="row between"><span className="giftcards-code">{card.code}</span>{!card.active ? <Badge tone="bad">{L('Not active', 'Inactive')}</Badge> : card.balanceCents > 0 ? <Badge tone="good">{L('Has money', 'Solde disponible')}</Badge> : <Badge>{L('Empty', 'Vide')}</Badge>}</div>
        <div className="muted">{L('Balance', 'Solde')}</div>
        <output className="giftcards-balance">{$(card.balanceCents)}</output>
        <div className="row between wrap"><span className="muted">{L('Loaded in total', 'Total chargé')}: {$(card.issuedCents)}{card.note && ` · ${card.note}`}</span><Button onClick={() => onAdjust(card)}>{L('Correct the balance', 'Corriger le solde')}</Button></div>
      </div>
      <h3>{L('History', 'Historique')}</h3>
      <table className="table"><thead><tr><th>Date</th><th>{L('What happened', 'Opération')}</th><th>{L('Receipt', 'Reçu')}</th><th className="num">{L('Amount', 'Montant')}</th></tr></thead>
        <tbody>{[...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((e) => (
          <tr key={e.id}><td>{date(e.createdAt, { year: 'numeric', month: 'short', day: 'numeric' })}</td><td>{kindName(e.kind)}{e.note && <div className="muted small">{e.note}</div>}</td><td>{e.saleNumber ? `#${e.saleNumber}` : '—'}</td><td className="num">{e.deltaCents > 0 ? '+' : ''}{$(e.deltaCents)}</td></tr>
        ))}</tbody></table>
    </div>
  )
}

function Screen(): JSX.Element {
  const [query, setQuery] = useState(''), [code, setCode] = useState<string | null>(null), [version, setVersion] = useState(0), [adjusting, setAdjusting] = useState<GiftCard | null>(null)
  const q = useDebounced(query)
  const { data, error } = useCall('giftcards.search', { query: q.trim() }, [q, version])
  // A scanner types the code then presses Enter.
  const enter = async (): Promise<void> => {
    const typed = query.trim()
    if (!typed) return
    const found = await attempt(call('giftcards.get', { code: typed }))
    if (found === null) setCode(typed.toUpperCase())
    else if (found) { setCode(found.card.code); setQuery('') }
  }
  return (
    <Page title={L('Gift cards', 'Cartes-cadeaux')} actions={<Button big kind="primary" icon={Plus} onClick={() => go('register')}>{L('Sell a gift card', 'Vendre une carte-cadeau')}</Button>}>
      <div className="giftcards-split">
        <div className="giftcards-left">
          <form onSubmit={(e) => { e.preventDefault(); void enter() }}><SearchBox autoFocus value={query} onChange={setQuery} placeholder={L('Scan or type the card code', 'Numérisez ou tapez le code')} /></form>
          {error && <div className="notice bad">{errText(error)}</div>}
          <ul className="giftcards-list">{data?.map((c) => <li key={c.code}><button type="button" aria-current={c.code === code} onClick={() => setCode(c.code)}><b>{c.code}</b><span className="num">{$(c.balanceCents)}</span></button></li>)}</ul>
          {data && !data.length && <p className="muted center">{q ? L('No card matches.', 'Aucune carte trouvée.') : L('No gift cards sold yet.', 'Aucune carte-cadeau vendue pour le moment.')}</p>}
        </div>
        <div className="giftcards-right">
          {code ? <Detail code={code} version={version} onAdjust={setAdjusting} />
            : <Empty icon={Gift} title={L('Check a balance', 'Vérifier un solde')}>{L('Scan the card or type its code, then press Enter. You can also pick one from the list.', 'Numérisez la carte ou tapez son code, puis appuyez sur Entrée. Vous pouvez aussi la choisir dans la liste.')}</Empty>}
        </div>
      </div>
      {adjusting && <Adjust card={adjusting} onClose={() => setAdjusting(null)} onDone={() => { setAdjusting(null); setVersion((v) => v + 1) }} />}
    </Page>
  )
}
export default { id: 'giftcards', label: ['Gift cards', 'Cartes-cadeaux'], icon: Gift, Screen } satisfies ScreenModule
