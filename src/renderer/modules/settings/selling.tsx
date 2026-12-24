import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { PaymentMethod } from '@shared/types'
import { parseMoney } from '@shared/format'
import { useSettings } from '@/lib/app'
import { $, L } from '@/lib/i18n'
import { toast } from '@/ui/overlays'
import { Button, Segmented, Toggle } from '@/ui/kit'
import { save, SavedInput } from './parts'

/** A short list of numbers shown as removable chips, with a box to add one. */
function Chips({ values, show, read, onChange, unit }: { values: number[]; show: (n: number) => string; read: (s: string) => number | null; onChange: (v: number[]) => void; unit: string }): JSX.Element {
  const [text, setText] = useState('')
  const add = (): void => {
    const n = read(text)
    if (n === null) return void toast(L('Type a number first.', 'Entrez d’abord un nombre.'), 'bad')
    if (!values.includes(n)) onChange([...values, n].sort((a, b) => a - b))
    setText('')
  }
  return <div className="row wrap">
    {values.map((v) => <button type="button" key={v} className="btn settings-chip" aria-label={L(`Remove ${show(v)}`, `Retirer ${show(v)}`)} onClick={() => onChange(values.filter((x) => x !== v))}>{show(v)}<X size={16} aria-hidden /></button>)}
    <span className="row settings-add">
      <input className="input" inputMode="decimal" aria-label={unit} placeholder={unit} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
      <Button icon={Plus} disabled={!text.trim()} onClick={add}>{L('Add', 'Ajouter')}</Button>
    </span>
  </div>
}
const pct = (s: string): number | null => { const n = Number(s.replace('%', '').trim()); return s.trim() && Number.isInteger(n) && n > 0 && n <= 100 ? n : null }

export function Selling(): JSX.Element {
  const { sale, tips } = useSettings()
  const methods: [PaymentMethod, string][] = [['cash', L('Cash', 'Comptant')], ['card', L('Card (debit and credit)', 'Carte (débit et crédit)')], ['giftcard', L('Gift card', 'Carte-cadeau')], ['etransfer', L('E-transfer', 'Virement Interac')], ['other', L('Other', 'Autre')]]
  const block = (title: string, help: string, children: JSX.Element): JSX.Element => <div className="panel stack tight"><h3>{title}</h3>{help && <p className="muted small">{help}</p>}{children}</div>
  return <>
    <div className="panel">
      <Toggle label={L('Ask who did each service', 'Demander qui a fait chaque service')} help={L('Needed for tips and commissions by person.', 'Nécessaire pour les pourboires et commissions par personne.')} on={sale.askStaffPerLine} onChange={(askStaffPerLine) => void save({ sale: { askStaffPerLine } })} />
      <Toggle label={L('Round cash to 5 cents', 'Arrondir le comptant à 5 cents')} help={L('Canada has no pennies.', 'Le Canada n’a plus de pièces d’un cent.')} on={sale.cashRounding} onChange={(cashRounding) => void save({ sale: { cashRounding } })} />
    </div>
    {block(L('Ways to pay', 'Modes de paiement'), '', <div>{methods.map(([id, label]) => <Toggle key={id} label={label} on={sale.methods[id]} onChange={(v) => {
      if (!v && methods.every(([m]) => m === id || !sale.methods[m])) return void toast(L('Keep at least one way to pay.', 'Gardez au moins un mode de paiement.'), 'bad')
      void save({ sale: { methods: { [id]: v } } })
    }} />)}</div>)}
    {block(L('Quick cash buttons', 'Boutons de montant rapide'), L('The bills customers often hand you.', 'Les billets que les clients vous donnent souvent.'),
      <Chips values={sale.quickCash} show={$} unit={L('Amount $', 'Montant $')} read={(s) => { const c = parseMoney(s); return c && c > 0 ? c : null }} onChange={(quickCash) => void save({ sale: { quickCash } })} />)}
    {block(L('Tips', 'Pourboires'), '', <>
      <Toggle label={L('Accept tips', 'Accepter les pourboires')} on={tips.enabled} onChange={(enabled) => void save({ tips: { enabled } })} />
      {tips.enabled && <><p className="muted small">{L('Suggested percentages', 'Pourcentages suggérés')}</p><Chips values={tips.presets} show={(n) => `${n} %`} unit="%" read={pct} onChange={(presets) => void save({ tips: { presets } })} /></>}
    </>)}
    {block(L('Discount buttons', 'Boutons de rabais'), '', <Chips values={sale.discountPresets} show={(n) => `${n} %`} unit="%" read={pct} onChange={(discountPresets) => void save({ sale: { discountPresets } })} />)}
    {block(L('Largest discount without a manager', 'Rabais maximal sans gérant'), L('Above this, a manager types their PIN.', 'Au-delà, un gérant entre son NIP.'),
      <div className="row"><span className="settings-short"><SavedInput inputMode="numeric" aria-label={L('Percent', 'Pourcentage')} value={String(sale.maxStaffDiscountPct)} onSave={(v) => { const n = Number(v); if (v.trim() && n >= 0 && n <= 100) return save({ sale: { maxStaffDiscountPct: n } }); toast(L('Type a number from 0 to 100.', 'Entrez un nombre de 0 à 100.'), 'bad') }} /></span><b>%</b></div>)}
    {block(L('Lock the register when nobody touches it', 'Verrouiller la caisse sans activité'), '',
      <div><Segmented value={sale.autoLockMin} options={[{ value: 0, label: L('Never', 'Jamais') }, ...[2, 5, 10, 30].map((v) => ({ value: v, label: `${v} min` }))]} onChange={(autoLockMin) => void save({ sale: { autoLockMin } })} /></div>)}
  </>
}
