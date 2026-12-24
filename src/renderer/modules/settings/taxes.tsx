// Taxes: used by first-run setup and by Settings.
import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { ItemKind, TaxRate } from '@shared/types'
import { findRegion, regionsOf, type Country } from '@shared/regions'
import { useSettings } from '@/lib/app'
import { attempt, call } from '@/lib/api'
import { L, nameOf } from '@/lib/i18n'
import { confirm, toast } from '@/ui/overlays'
import { Button, Field, Segmented } from '@/ui/kit'
import { save, SavedInput, settingsNow } from './parts'

const percent = (ppm: number): string => String(+(ppm / 10_000).toFixed(4)).replace('.', L('.', ','))
const KINDS: ItemKind[] = ['service', 'product']

/** Canada or the United States, then the province or state. */
export function RegionPick({ country, region, onPick }: { country: Country; region: string; onPick: (country: Country, code: string) => void }): JSX.Element {
  return <div className="settings-region">
    <Segmented<Country> label={L('Country', 'Pays')} value={country} options={[{ value: 'CA', label: 'Canada' }, { value: 'US', label: L('United States', 'États-Unis') }]} onChange={(c) => { if (c !== country) onPick(c, '') }} />
    <Field label={country === 'US' ? L('State', 'État') : L('Province or territory', 'Province ou territoire')}>
      <select className="input" value={region} onChange={(e) => onPick(country, e.target.value)}>
        <option value="" disabled>{L('Choose…', 'Choisir…')}</option>
        {regionsOf(country).map((r) => <option key={r.code} value={r.code}>{nameOf(r)}</option>)}
      </select>
    </Field>
  </div>
}

export function TaxRow({ tax, onChange, onRemove, names }: { tax: TaxRate; onChange: (patch: Partial<TaxRate>) => void | Promise<unknown>; onRemove?: () => void; /** show the name boxes */ names?: boolean }): JSX.Element {
  const on = tax.on ?? KINDS
  const setRate = (v: string): void => {
    const n = Number(v.replace('%', '').replace(',', '.').trim())
    if (v.trim() && n >= 0 && n <= 100) void onChange({ ratePpm: Math.round(n * 10_000) })
    else toast(L('Type a rate between 0 and 100, for example 9.975', 'Entrez un taux entre 0 et 100, par exemple 9,975'), 'bad')
  }
  return <div className="panel stack tight">
    {!names && <h3>{nameOf(tax)}</h3>}
    <div className="settings-taxgrid">
      {names && <><Field label={L('Name (English)', 'Nom (anglais)')}><SavedInput value={tax.name} onSave={(v) => { if (v.trim()) return onChange({ name: v.trim() }) }} /></Field>
        <Field label={L('Name (French)', 'Nom (français)')}><SavedInput value={tax.nameFr} onSave={(v) => onChange({ nameFr: v.trim() })} /></Field></>}
      <Field label={L('Rate %', 'Taux %')}><SavedInput inputMode="decimal" live value={percent(tax.ratePpm)} onSave={setRate} /></Field>
      {!names && <Field label={L('Registration number (optional)', 'Numéro d’inscription (facultatif)')}><SavedInput live value={tax.number} onSave={(v) => onChange({ number: v.trim() })} /></Field>}
    </div>
    {names && <Field label={L('Registration number (printed on receipts)', 'Numéro d’inscription (imprimé sur les reçus)')}><SavedInput live value={tax.number} onSave={(v) => onChange({ number: v.trim() })} /></Field>}
    <div className="row wrap" role="group" aria-label={L('Charged on', 'S’applique aux')}>
      <span className="field-label">{L('Charged on', 'S’applique aux')}</span>
      {KINDS.map((k) => <label key={k} className="check-label"><input type="checkbox" className="check" checked={on.includes(k)} onChange={(e) => onChange({ on: KINDS.filter((x) => (x === k ? e.target.checked : on.includes(x))) })} />{k === 'service' ? L('Services', 'Services') : L('Products', 'Produits')}</label>)}
      {onRemove && <Button kind="danger" icon={Trash2} className="settings-push" onClick={onRemove}>{L('Remove', 'Retirer')}</Button>}
    </div>
  </div>
}
export const TaxAdvice = ({ country }: { country: Country }): JSX.Element => <p className="notice warn">{country === 'US'
  ? L('This is the state rate only. Type the total rate for your address, with county and city tax. Many states do not tax nail or hair services: check with your accountant.', 'C’est le taux de l’État seulement. Entrez le taux total à votre adresse, avec les taxes du comté et de la ville. Plusieurs États ne taxent pas les services d’ongles ou de coiffure : vérifiez avec votre comptable.')
  : L('Please confirm the rates, and what they apply to, with your accountant.', 'Veuillez confirmer les taux, et ce à quoi ils s’appliquent, avec votre comptable.')}</p>

export function Taxes(): JSX.Element {
  const { taxes, store } = useSettings()
  const [region, setRegion] = useState(''), [country, setCountry] = useState<Country>(store.country)
  const change = (id: string, patch: Partial<TaxRate>): Promise<boolean> => save({ taxes: settingsNow().taxes.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
  const add = (): Promise<boolean> => save({ taxes: [...settingsNow().taxes, { id: `tax-${Date.now().toString(36)}`, name: 'Tax', nameFr: 'Taxe', ratePpm: 0, number: '' }] })
  const remove = async (t: TaxRate): Promise<void> => {
    if (await confirm({ title: L(`Remove ${t.name}?`, `Retirer ${t.nameFr || t.name}?`), body: L('New sales will no longer add this tax. Past receipts do not change.', 'Les nouvelles ventes n’ajouteront plus cette taxe. Les anciens reçus ne changent pas.'), yes: L('Remove this tax', 'Retirer cette taxe'), danger: true }))
      await save({ taxes: settingsNow().taxes.filter((x) => x.id !== t.id) })
  }
  const apply = async (): Promise<void> => {
    if (!(await confirm({ title: L('Tick these taxes on everything?', 'Cocher ces taxes partout?'), body: L('Every service and product gets the taxes shown here. Exceptions you made on single items are replaced.', 'Chaque service et produit reçoit les taxes affichées ici. Les exceptions faites sur certains articles sont remplacées.'), yes: L('Yes, apply', 'Oui, appliquer') }))) return
    const n = await attempt(call('catalog.applyTaxes'))
    if (n !== undefined) toast(L(`Done for ${n} items.`, `Fait pour ${n} articles.`))
  }
  const pick = async (c: Country, code: string): Promise<void> => {
    setCountry(c); setRegion(code)
    const found = findRegion(code)
    if (!found) return
    const ok = await confirm({ title: L(`Use the taxes of ${found.region.name}?`, `Utiliser les taxes : ${found.region.nameFr}?`), body: L('This replaces the taxes below, on every service and product. Past receipts do not change.', 'Cela remplace les taxes ci-dessous, sur chaque service et produit. Les anciens reçus ne changent pas.'), yes: L('Yes, replace', 'Oui, remplacer') })
    if (ok && (await save({ taxes: found.region.taxes.map((t) => ({ ...t, number: settingsNow().taxes.find((x) => x.id === t.id)?.number ?? '' })), store: { country: found.country } }))) await attempt(call('catalog.applyTaxes'))
    else setCountry(settingsNow().store.country)
    setRegion('')
  }
  return <>
    <TaxAdvice country={store.country} />
    {taxes.map((t) => <TaxRow key={t.id} names tax={t} onChange={(p) => change(t.id, p)} onRemove={() => void remove(t)} />)}
    {!taxes.length && <p className="notice">{L('No tax is added to sales.', 'Aucune taxe n’est ajoutée aux ventes.')}</p>}
    <div className="row wrap"><Button icon={Plus} onClick={() => void add()}>{L('Add a tax', 'Ajouter une taxe')}</Button><Button onClick={() => void apply()}>{L('Apply to all services and products', 'Appliquer à tous les services et produits')}</Button></div>
    <p className="muted small">{L('After a change here, press “Apply”. A single item can still be different: open it in “Services & prices”.', 'Après un changement ici, appuyez sur « Appliquer ». Un article peut quand même être différent : ouvrez-le dans « Services et prix ».')}</p>
    <div className="panel stack tight"><h3>{L('Start again from a province or state', 'Repartir d’une province ou d’un État')}</h3><RegionPick country={country} region={region} onPick={(c, code) => void pick(c, code)} /></div>
  </>
}
