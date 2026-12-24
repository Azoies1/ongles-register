/** The store's list, edited before the register opens for the first time. */
import { useState } from 'react'
import { FolderPlus, Plus, Trash2 } from 'lucide-react'
import type { ItemKind, ProfileCategory } from '@shared/types'
import { getLang, L, nameOf } from '@/lib/i18n'
import { Button, Field, Input, MoneyInput, Segmented } from '@/ui/kit'
import { palette } from '../settings/parts'

type Row = ProfileCategory['items'][number]
const blank = (kind: ItemKind): Row => ({ name: '', nameFr: '', kind, priceCents: null })
export const emptyList = (): ProfileCategory[] => [{ name: 'Services', nameFr: 'Services', color: palette[0], items: [blank('service')] }]
/** Drops the lines left empty. */
export const tidy = (list: ProfileCategory[]): ProfileCategory[] => list
  .map((c) => ({ ...c, name: c.name.trim() || c.nameFr.trim() || 'Services', items: c.items.filter((i) => i.name.trim() || i.nameFr.trim()).map((i) => ({ ...i, name: i.name.trim() || i.nameFr.trim() })) }))
  .filter((c) => c.items.length)
/** A name typed in French goes in the French box, and also in the main one when that is empty. */
function rename<T extends { name: string; nameFr: string }>(x: T, v: string): T {
  if (getLang() === 'en') return { ...x, name: v }
  return { ...x, nameFr: v, name: !x.name || x.name === x.nameFr ? v : x.name }
}

export function Prices({ list, onChange }: { list: ProfileCategory[]; onChange: (l: ProfileCategory[]) => void }): JSX.Element {
  const [at, setAt] = useState(0), [added, setAdded] = useState(-1)
  const cat = list[at] ?? list[0], index = list.indexOf(cat)
  const setCat = (c: ProfileCategory): void => onChange(list.map((x) => (x === cat ? c : x)))
  const setRow = (n: number, patch: Partial<Row>): void => setCat({ ...cat, items: cat.items.map((x, i) => (i === n ? { ...x, ...patch } : x)) })
  const kind = cat.items[0]?.kind ?? 'service'
  const addRow = (): void => { setAdded(cat.items.length); setCat({ ...cat, items: [...cat.items, blank(kind)] }) }
  const real = tidy(list).flatMap((c) => c.items), priced = real.filter((i) => i.priceCents !== null).length
  const next = (e: React.KeyboardEvent<HTMLInputElement>, n: number): void => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const boxes = [...e.currentTarget.closest('.setup-rows')!.querySelectorAll<HTMLInputElement>('.money-input input')]
    if (boxes[n + 1]) boxes[n + 1].focus(); else addRow()
  }
  return <>
    <div className="row between"><h1>{L('Your services and prices', 'Vos services et vos prix')}</h1><b className="muted" role="status">{L(`${priced} of ${real.length} have a price`, `${priced} sur ${real.length} ont un prix`)}</b></div>
    <p className="muted">{L('Type a price and press Enter for the next one. Leave it empty and the register will ask at each sale. All of this can be changed later.', 'Tapez un prix et appuyez sur Entrée pour le suivant. Laissez vide et la caisse le demandera à chaque vente. Tout peut être changé plus tard.')}</p>
    <div className="setup-prices">
      <nav aria-label={L('Groups', 'Groupes')}>
        {list.map((c, i) => <button type="button" key={i} aria-current={i === index ? 'true' : undefined} onClick={() => { setAt(i); setAdded(-1) }}><span>{nameOf(c) || L('New group', 'Nouveau groupe')}</span><small className="num">{c.items.filter((x) => x.name || x.nameFr).length}</small></button>)}
        <Button icon={FolderPlus} onClick={() => { onChange([...list, { name: '', nameFr: '', color: palette[list.length % palette.length], items: [blank('service')] }]); setAt(list.length); setAdded(-1) }}>{L('Add a group', 'Ajouter un groupe')}</Button>
      </nav>
      <div className="panel stack" key={index}>
        <div className="row wrap setup-group">
          <span className="grow"><Field label={L('Group name', 'Nom du groupe')}><Input autoFocus={!nameOf(cat)} value={nameOf(cat)} onChange={(e) => setCat(rename(cat, e.target.value))} /></Field></span>
          <Segmented<ItemKind> label={L('What is in this group?', 'Que contient ce groupe?')} value={kind} options={[{ value: 'service', label: L('Services', 'Services') }, { value: 'product', label: L('Products', 'Produits') }]} onChange={(k) => setCat({ ...cat, items: cat.items.map((i) => ({ ...i, kind: k })) })} />
          {list.length > 1 && <Button icon={Trash2} onClick={() => { onChange(list.filter((x) => x !== cat)); setAt(0) }}>{L('Remove group', 'Retirer le groupe')}</Button>}
        </div>
        <div className="setup-rows">
          <div className="setup-row head" aria-hidden><span>{L('Name', 'Nom')}</span><span>{L('Price', 'Prix')}</span><span>{L('Starts at', 'À partir de')}</span><span /></div>
          {cat.items.map((i, n) => {
            const name = nameOf(i)
            return <div className="setup-row" key={n}>
              <Input autoFocus={n === added} aria-label={L('Name', 'Nom')} value={name} placeholder={L('Name', 'Nom')} onChange={(e) => setRow(n, { ...rename(i, e.target.value), /* the short name would no longer fit */ card: undefined })} />
              <MoneyInput value={i.priceCents} aria-label={L(`Price of ${name}`, `Prix de ${name}`)} placeholder={L('Ask', 'Demander')} onChange={(priceCents) => setRow(n, { priceCents })} onKeyDown={(e) => next(e, n)} />
              <input type="checkbox" className="check" aria-label={L(`${name}: this is a starting price`, `${name} : c’est un prix de départ`)} checked={!!i.priceFrom} disabled={i.priceCents === null} onChange={(e) => setRow(n, { priceFrom: e.target.checked })} />
              <Button kind="quiet" icon={Trash2} aria-label={L(`Remove ${name}`, `Retirer ${name}`)} onClick={() => setCat({ ...cat, items: cat.items.length > 1 ? cat.items.filter((_, k) => k !== n) : [blank(kind)] })} />
            </div>
          })}
        </div>
        <div><Button icon={Plus} onClick={addRow}>{kind === 'product' ? L('Add a product', 'Ajouter un produit') : L('Add a service', 'Ajouter un service')}</Button></div>
      </div>
    </div>
  </>
}
