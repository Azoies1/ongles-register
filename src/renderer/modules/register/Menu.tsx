import { flushSync } from 'react-dom'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Gift, Plus, Search } from 'lucide-react'
import type { Category, Item } from '@shared/types'
import { Avatar, Button, Empty, SearchBox } from '@/ui/kit'
import { app, go, useCan, useSettings } from '@/lib/app'
import { L, nameOf, short } from '@/lib/i18n'
import { reg, setLineStaff } from './state'

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const NONE = 'none'

const price = (i: Item): JSX.Element => i.priceCents === null ? <span className="register-ask">{L('Set price', 'Prix à entrer')}</span> : <b className="num">{short(i.priceCents)}{i.priceFrom && '+'}</b>
const stock = (i: Item): JSX.Element | null => i.trackStock && i.stockQty <= 0 ? <span className="register-tile-stock">{L('Out of stock', 'En rupture')}</span> : null

/** Services that share a card, in the place of the first one. A card left with a single service is an ordinary button. */
function cards(items: Item[]): Item[][] {
  const out = new Map<string, Item[]>()
  for (const i of items) { const key = i.card ? `card ${fold(i.card.name)}` : i.id; out.set(key, [...(out.get(key) ?? []), i]) }
  return [...out.values()]
}

const Grid = memo(function Grid({ items, grouped, onPick, lang }: { items: Item[]; grouped: boolean; onPick: (i: Item) => void; lang: string }) {
  return (
    <div className="register-grid" lang={lang}>
      {(grouped ? cards(items) : items.map((i) => [i])).map((list) => {
        const [i] = list
        if (list.length === 1) return (
          <button type="button" key={i.id} className="register-tile" onClick={() => onPick(i)}>
            <span className="register-tile-name">{nameOf(i)}</span>
            {price(i)}{stock(i)}
          </button>
        )
        return (
          <div key={i.id} className="register-card" role="group" aria-labelledby={`card-${i.id}`}>
            <span id={`card-${i.id}`} className="register-tile-name">{nameOf(i.card!)}</span>
            <div>{list.map((o) => <button type="button" key={o.id} onClick={() => onPick(o)}><span>{L(o.card!.option, o.card!.optionFr || o.card!.option)}</span>{price(o)}{stock(o)}</button>)}</div>
          </div>
        )
      })}
    </div>
  )
})

/** Appears while the register needs a name, or when the same service is added again, and below the services so that no button moves under the hand. */
function Who(): JSX.Element | null {
  const staff = app.use((s) => s.staff).filter((s) => s.active)
  const { askLine, ticket } = reg.use((s) => s)
  const asked = ticket.lines.find((l) => l.id === askLine)
  if (!asked) return null
  return (
    <div className={`register-whorow ${asked.staffId ? 'named' : ''}`} role="group" aria-labelledby="register-whorow">
      <span id="register-whorow" role="status">{L('Who did this?', 'Qui l’a fait ?')}</span>
      <div>{staff.map((p) => <button type="button" key={p.id} aria-pressed={p.id === asked.staffId} onClick={() => setLineStaff(asked.id, p.id)}><Avatar name={p.name} color={p.color} size={32} />{p.name}</button>)}</div>
    </div>
  )
}

/** With more than five categories, the first four stay in sight and the rest fold away. Their order is set in Services & prices. */
const IN_SIGHT = 4
function Tabs({ cats, current, onSearch }: { cats: Category[]; current: string | undefined; onSearch: () => void }): JSX.Element {
  const [open, setOpen] = useState(false), more = useRef<HTMLDivElement>(null)
  const folds = cats.length > IN_SIGHT + 1, rest = folds ? cats.slice(IN_SIGHT) : [], inside = rest.find((c) => c.id === current)
  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent): void => { if (!more.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', out)
    return () => document.removeEventListener('pointerdown', out)
  }, [open])
  const pick = (id: string): void => { reg.set({ category: id }); if (open) { setOpen(false); more.current?.querySelector('button')?.focus() } }
  const tab = (c: Category): JSX.Element => <button type="button" key={c.id} aria-pressed={c.id === current} onClick={() => pick(c.id)}><i className="register-dot" aria-hidden style={{ background: c.color }} />{nameOf(c)}</button>
  return (
    <div className="register-tabs" role="group" aria-label={L('Categories', 'Catégories')}>
      {(folds ? cats.slice(0, IN_SIGHT) : cats).map(tab)}
      {folds && (
        <div className="register-more" ref={more} onKeyDown={(e) => { if (e.key === 'Escape' && open) { setOpen(false); more.current?.querySelector('button')?.focus() } }}>
          <button type="button" aria-expanded={open} aria-pressed={!!inside} onClick={() => setOpen(!open)}>{inside ? <><i className="register-dot" aria-hidden style={{ background: inside.color }} />{nameOf(inside)}</> : L('More', 'Plus')}<ChevronDown size={18} aria-hidden /></button>
          {open && <div>{rest.map(tab)}</div>}
        </div>
      )}
      <button type="button" className="register-find" aria-label={L('Search', 'Chercher')} title={L('Search, or just start typing', 'Chercher, ou commencez à taper')} onClick={onSearch}><Search size={20} aria-hidden /></button>
    </div>
  )
}

export function Menu({ categories, items, loaded, onPick, onCustom, onGift }: { categories: Category[]; items: Item[]; loaded: boolean; onPick: (i: Item) => void; onCustom: () => void; onGift: () => void }): JSX.Element {
  const settings = useSettings()
  const chosen = reg.use((s) => s.category)
  const manage = useCan('manageCatalog')
  const [query, setQuery] = useState('')
  const box = useRef<HTMLDivElement>(null)

  const cats = useMemo(() => {
    const list = categories.filter((c) => c.active && items.some((i) => i.categoryId === c.id && !i.addon)).sort((a, b) => a.sort - b.sort)
    if (items.some((i) => !i.addon && !list.some((c) => c.id === i.categoryId))) list.push({ id: NONE, name: 'Other', nameFr: 'Autres', color: '#8a909c', sort: 1e9, active: true })
    return list
  }, [categories, items])
  const current = cats.find((c) => c.id === chosen)?.id ?? cats[0]?.id
  const shown = useMemo(() => {
    const sorted = [...items].sort((a, b) => a.sort - b.sort)
    const q = fold(query.trim())
    if (q) return sorted.filter((i) => [i.name, i.nameFr, i.sku ?? ''].some((t) => fold(t).includes(q)))
    return sorted.filter((i) => !i.addon && (current === NONE ? !categories.some((c) => c.active && c.id === i.categoryId) : i.categoryId === current))
  }, [items, categories, query, current])

  // Offered with what is on the ticket. In their own category they are always there, because some are also sold alone.
  const lines = reg.use((s) => s.ticket.lines)
  const addons = useMemo(() => {
    const sold = new Set(lines.map((l) => items.find((i) => i.id === l.itemId)).filter((i) => i && !i.addon).map((i) => i!.categoryId))
    return items.filter((i) => i.addon && (i.categoryId === current || sold.has(i.categoryId) || i.addonWith.some((c) => sold.has(c)))).sort((a, b) => a.sort - b.sort)
  }, [items, lines, current])

  const [searching, setSearching] = useState(false)
  const find = (): void => { flushSync(() => setSearching(true)); box.current?.querySelector('input')?.focus() }
  const endSearch = (): void => { setQuery(''); setSearching(false) }
  const choose = (i: Item): void => { if (searching) endSearch(); onPick(i) }
  // Typing anywhere (a barcode scanner too) opens the search box; the first letter lands in it.
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key.length !== 1 || e.key === ' ' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.modal')) return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      find()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const enter = (): void => {
    const q = query.trim().toLowerCase()
    if (!q) return
    const hit = items.find((i) => i.sku?.toLowerCase() === q) ?? shown[0]
    if (hit) choose(hit)
  }
  return (
    <section className="register-menu" aria-label={L('Services and products', 'Services et produits')}>
      {searching ? (
        <div ref={box} onBlur={(e) => { if (!query && !e.currentTarget.contains(e.relatedTarget)) endSearch() }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); enter() } if (e.key === 'Escape') endSearch() }}>
          <SearchBox value={query} onChange={setQuery} placeholder={L('Search or scan', 'Chercher ou balayer')} />
        </div>
      ) : <Tabs cats={cats} current={current} onSearch={find} />}
      <div className="register-scroll">
        <Grid items={shown} grouped={!query.trim()} onPick={choose} lang={settings.language} />
        {loaded && !shown.length && (query
          ? <Empty title={L('Nothing found', 'Aucun résultat')}>{L('Check the spelling, or use “Other amount” below.', 'Vérifiez l’orthographe, ou utilisez « Autre montant » ci-dessous.')}</Empty>
          : <Empty title={L('No services or products yet', 'Aucun service ni produit')} action={manage && settings.modules.catalog ? <Button big kind="primary" onClick={() => go('catalog')}>{L('Add services', 'Ajouter des services')}</Button> : undefined}>{L('They will appear here as buttons.', 'Ils apparaîtront ici sous forme de boutons.')}</Empty>)}
      </div>
      {settings.sale.askStaffPerLine && <Who />}
      {!searching && addons.length > 0 && (
        <div className="register-addons" role="group" aria-labelledby="register-addons">
          <span id="register-addons">{L('Add', 'Ajouter')}</span>
          {addons.map((i) => <button type="button" key={i.id} onClick={() => onPick(i)}>{nameOf(i)}{i.priceCents !== null && <small className="num">{short(i.priceCents)}{i.priceFrom && '+'}</small>}</button>)}
        </div>
      )}
      <div className="register-extras">
        <Button kind="quiet" icon={Plus} onClick={onCustom}>{L('Other amount', 'Autre montant')}</Button>
        <Button kind="quiet" icon={Gift} onClick={onGift}>{L('Sell a gift card', 'Vendre une carte-cadeau')}</Button>
      </div>
    </section>
  )
}
