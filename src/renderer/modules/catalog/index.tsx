import { useState, type FocusEvent, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronUp, FileUp, Pencil, Plus, Tags } from 'lucide-react'
import type { Category, Item } from '@shared/types'
import { parseMoney } from '@shared/format'
import { useSettings } from '@/lib/app'
import { attempt, call, useCall } from '@/lib/api'
import { L, nameOf } from '@/lib/i18n'
import { toast } from '@/ui/overlays'
import { Badge, Button, Empty, MoneyInput, Page } from '@/ui/kit'
import type { ScreenModule } from '../types'
import { CategoryModal, FillPrices, ImportModal, ItemModal } from './modals'
import './style.css'

export const unpriced = (i: Item): boolean => i.active && i.priceCents === null

/** Saves when the box is left, only if it changed. An empty box means "ask at the register". */
export function PriceBox({ item, onSaved }: { item: Item; onSaved: () => void }): JSX.Element {
  const blur = async (e: FocusEvent): Promise<void> => {
    const text = (e.target as HTMLInputElement).value.trim()
    const cents = text ? parseMoney(text) : null
    if (text && (cents === null || cents < 0)) return void toast(L('That is not a price. Example: 45.00', 'Ce n’est pas un prix. Exemple : 45,00'), 'bad')
    if (cents === item.priceCents) return
    if (await attempt(call('catalog.saveItem', { id: item.id, name: item.name, kind: item.kind, priceCents: cents }))) onSaved()
  }
  const key = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Enter') return
    const boxes = [...(e.currentTarget.closest('[data-prices]')?.querySelectorAll<HTMLInputElement>('.catalog-price input') ?? [])]
    const next = boxes[boxes.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)]
    if (next) next.focus(); else e.currentTarget.blur()
  }
  return <span className={item.priceCents === null ? 'catalog-price ask' : 'catalog-price'} onBlur={(e) => void blur(e)}>
    <MoneyInput value={item.priceCents} onChange={() => {}} onKeyDown={key} aria-label={L(`Price of ${item.name}`, `Prix de ${nameOf(item)}`)} placeholder={L('Ask', 'Demander')} />{item.priceFrom && <b title={L('Starting price', 'Prix de départ')}>+</b>}
  </span>
}

function Screen(): JSX.Element {
  const { taxes } = useSettings()
  const { data, reload } = useCall('catalog.list', { includeInactive: true })
  const [catId, setCatId] = useState(''), [hidden, setHidden] = useState(false)
  const [item, setItem] = useState<Item | 'new' | null>(null), [category, setCategory] = useState<Category | 'new' | null>(null)
  const [importing, setImporting] = useState(false), [filling, setFilling] = useState<string[] | null>(null)
  const categories = (data?.categories ?? []).filter((c) => c.active || hidden)
  const items = data?.items ?? []
  const current = categories.find((c) => c.id === catId)
  const off = new Set((data?.categories ?? []).filter((c) => !c.active).map((c) => c.id))
  const isHidden = (i: Item): boolean => !i.active || off.has(i.categoryId ?? '')
  // grouped by category, as on the register; the list arrives in the order within each category
  const place = (i: Item): number => categories.findIndex((c) => c.id === i.categoryId)
  const grouped = [...items].sort((a, b) => place(a) - place(b))
  const shown = grouped.filter((i) => (!current || i.categoryId === current.id) && (hidden || !isHidden(i)))
  const missing = grouped.filter((i) => unpriced(i) && !isHidden(i))
  const stock = shown.some((i) => i.trackStock)
  const move = async (c: Category, by: number): Promise<void> => {
    const ids = categories.map((x) => x.id), at = ids.indexOf(c.id)
    ids.splice(at, 1); ids.splice(at + by, 0, c.id)
    await attempt(call('catalog.reorder', { type: 'category', ids })); reload()
  }
  const flip = async (i: Item): Promise<void> => {
    if (await attempt(call('catalog.saveItem', { id: i.id, name: i.name, kind: i.kind, active: !i.active }))) { toast(i.active ? L(`${i.name} is hidden.`, `${nameOf(i)} est masqué.`) : L(`${i.name} is back.`, `${nameOf(i)} est de retour.`)); reload() }
  }
  return (
    <Page title={L('Services & prices', 'Services et prix')} actions={<>
      <Button kind="quiet" aria-pressed={hidden} onClick={() => setHidden(!hidden)}>{hidden ? L('Don’t show hidden', 'Cacher les masqués') : L('Show hidden', 'Voir les masqués')}</Button>
      <Button icon={FileUp} onClick={() => setImporting(true)}>{L('Import from a spreadsheet', 'Importer d’un tableur')}</Button>
      <Button kind="primary" icon={Plus} onClick={() => setItem('new')}>{L('Add a service or product', 'Ajouter un service ou produit')}</Button>
    </>}>
      {!!missing.length && <div className="notice warn row between catalog-banner">
        <b>{missing.length === 1 ? L('1 item has no price yet. The register will ask for it each time.', '1 article n’a pas encore de prix. La caisse le demandera à chaque fois.') : L(`${missing.length} items have no price yet. The register will ask for them each time.`, `${missing.length} articles n’ont pas encore de prix. La caisse les demandera à chaque fois.`)}</b>
        <Button onClick={() => setFilling(missing.map((i) => i.id))}>{L('Fill in prices', 'Remplir les prix')}</Button>
      </div>}
      <div className="catalog">
        <aside className="catalog-cats">
          <button type="button" className="catalog-cat" aria-current={!current ? 'page' : undefined} onClick={() => setCatId('')}><i className="all" /><span>{L('Everything', 'Tout')}</span></button>
          {categories.map((c, n) => <div key={c.id} className="catalog-catrow">
            <button type="button" className="catalog-cat" aria-current={c === current ? 'page' : undefined} onClick={() => setCatId(c.id)}><i style={{ background: c.color }} /><span>{nameOf(c)}{!c.active && <> <Badge>{L('Hidden', 'Masquée')}</Badge></>}</span></button>
            {c === current && <div className="catalog-cattools">
              <Button icon={ChevronUp} aria-label={L('Move up', 'Monter')} disabled={n === 0} onClick={() => void move(c, -1)} />
              <Button icon={ChevronDown} aria-label={L('Move down', 'Descendre')} disabled={n === categories.length - 1} onClick={() => void move(c, 1)} />
              <Button icon={Pencil} onClick={() => setCategory(c)}>{L('Edit', 'Modifier')}</Button>
            </div>}
          </div>)}
          <Button icon={Plus} onClick={() => setCategory('new')}>{L('New category', 'Nouvelle catégorie')}</Button>
        </aside>
        <div className="catalog-main" data-prices>
          {data && !shown.length ? <Empty icon={Tags} title={L('Nothing here yet', 'Rien ici pour le moment')} action={<Button kind="primary" icon={Plus} onClick={() => setItem('new')}>{L('Add a service or product', 'Ajouter un service ou produit')}</Button>}>{L('Your services and products appear here and become buttons on the register.', 'Vos services et produits apparaissent ici et deviennent des boutons à la caisse.')}</Empty>
            : !!shown.length && <table className="table catalog-table">
              <thead><tr><th>{L('Name', 'Nom')}</th><th>{L('Price', 'Prix')}</th><th>{L('Time', 'Durée')}</th><th>{L('Taxes', 'Taxes')}</th>{stock && <th>{L('Stock', 'Stock')}</th>}<th /></tr></thead>
              <tbody>{shown.map((i) => {
                const cat = data!.categories.find((c) => c.id === i.categoryId)
                return <tr key={i.id} className={isHidden(i) ? 'catalog-off' : undefined}>
                  <td><div className="catalog-name"><i style={{ background: cat?.color ?? 'var(--line)' }} /><span><b>{nameOf(i)}</b>{!current && cat && <small>{nameOf(cat)}</small>}</span></div></td>
                  <td><PriceBox item={i} onSaved={reload} /></td>
                  <td className="catalog-nowrap">{i.durationMin ? `${i.durationMin} min` : '—'}</td>
                  <td className="small">{taxes.filter((t) => i.taxIds.includes(t.id)).map((t) => L(t.name, t.nameFr)).join(' + ') || <span className="muted">{L('No tax', 'Sans taxe')}</span>}</td>
                  {stock && <td className="catalog-nowrap">{i.trackStock ? <>{i.stockQty} {i.lowStockAt !== null && i.stockQty <= i.lowStockAt && <Badge tone="warn">{L('Low', 'Bas')}</Badge>}</> : '—'}</td>}
                  <td><div className="row catalog-actions">{isHidden(i) && <Badge>{L('Hidden', 'Masqué')}</Badge>}{!i.active && <Button onClick={() => void flip(i)}>{L('Show', 'Afficher')}</Button>}<Button icon={Pencil} onClick={() => setItem(i)}>{L('Edit', 'Modifier')}</Button></div></td>
                </tr>
              })}</tbody>
            </table>}
        </div>
      </div>
      {item && <ItemModal item={item === 'new' ? null : item} categories={(data?.categories ?? []).filter((c) => c.active || (item !== 'new' && c.id === item.categoryId))} defaultCategory={current?.id ?? categories[0]?.id ?? null} close={() => setItem(null)} saved={() => { setItem(null); reload() }} flip={flip} reload={reload} />}
      {category && <CategoryModal category={category === 'new' ? null : category} close={() => setCategory(null)} saved={(c) => { setCategory(null); setCatId(c.active ? c.id : ''); reload() }} />}
      {importing && <ImportModal close={() => { setImporting(false); reload() }} />}
      {filling && data && <FillPrices items={filling.map((id) => items.find((i) => i.id === id)!)} categories={data.categories} reload={reload} close={() => setFilling(null)} />}
    </Page>
  )
}
export default { id: 'catalog', label: ['Services & prices', 'Services et prix'], icon: Tags, needs: 'manageCatalog', Screen } satisfies ScreenModule
