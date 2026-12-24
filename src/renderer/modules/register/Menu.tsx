import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Gift, Plus } from 'lucide-react'
import type { Category, Item } from '@shared/types'
import { Avatar, Button, Empty, SearchBox } from '@/ui/kit'
import { app, go, useCan, useSettings } from '@/lib/app'
import { $, L, nameOf } from '@/lib/i18n'
import { reg, setLineStaff } from './state'

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const NONE = 'none'

const Grid = memo(function Grid({ items, onPick, lang }: { items: Item[]; onPick: (i: Item) => void; lang: string }) {
  return (
    <div className="register-grid" lang={lang}>
      {items.map((i) => (
        <button type="button" key={i.id} className="register-tile" onClick={() => onPick(i)}>
          <span className="register-tile-name">{nameOf(i)}</span>
          <span className="register-tile-foot">
            {i.priceCents === null ? <span className="register-tile-ask">{L('Set price', 'Prix à entrer')}</span> : <b className="num">{$(i.priceCents)}{i.priceFrom && '+'}</b>}
          </span>
          {i.trackStock && i.stockQty <= 0 && <span className="register-tile-stock">{L('Out of stock', 'En rupture')}</span>}
        </button>
      ))}
    </div>
  )
})

/** Who the next services are for. Right above the services, so the answer is a short move from the question. */
function Who(): JSX.Element | null {
  const staff = app.use((s) => s.staff).filter((s) => s.active)
  const { askLine, lastStaff, ticket } = reg.use((s) => s)
  if (staff.length < 2) return null
  const asked = ticket.lines.find((l) => l.id === askLine)
  return (
    <div className={`register-whorow ${asked ? 'asking' : ''}`} role="group" aria-labelledby="register-whorow">
      <span id="register-whorow" role="status">{asked ? L('Who did this?', 'Qui l’a fait ?') : L('Done by', 'Fait par')}</span>
      <div>{staff.map((p) => (
        <button type="button" key={p.id} aria-pressed={!asked && p.id === lastStaff} onClick={() => (asked ? setLineStaff(asked.id, p.id) : reg.set({ lastStaff: p.id }))}><Avatar name={p.name} color={p.color} size={32} />{p.name}</button>
      ))}</div>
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

  // One tap away whatever the category; those of the open category come first.
  const addons = useMemo(() => items.filter((i) => i.addon).sort((a, b) => Number(b.categoryId === current) - Number(a.categoryId === current) || a.sort - b.sort), [items, current])

  // Typing anywhere (a barcode scanner too) goes to the search box.
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key.length !== 1 || e.key === ' ' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.modal')) return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      box.current?.querySelector('input')?.focus()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const enter = (): void => {
    const q = query.trim().toLowerCase()
    if (!q) return
    const hit = items.find((i) => i.sku?.toLowerCase() === q) ?? shown[0]
    if (hit) { setQuery(''); onPick(hit) }
  }
  return (
    <section className="register-menu" aria-label={L('Services and products', 'Services et produits')}>
      <div ref={box} onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); enter() } if (e.key === 'Escape') setQuery('') }}>
        <SearchBox value={query} onChange={setQuery} placeholder={L('Search or scan', 'Chercher ou balayer')} />
      </div>
      {!query && (
        <div className="register-tabs" role="group" aria-label={L('Categories', 'Catégories')}>
          {cats.map((c) => (
            <button type="button" key={c.id} aria-pressed={c.id === current} onClick={() => reg.set({ category: c.id })}>
              <i className="register-dot" aria-hidden style={{ background: c.color }} />{nameOf(c)}
            </button>
          ))}
        </div>
      )}
      {settings.sale.askStaffPerLine && <Who />}
      <div className="register-scroll">
        <Grid items={shown} onPick={onPick} lang={settings.language} />
        {loaded && !shown.length && (query
          ? <Empty title={L('Nothing found', 'Aucun résultat')}>{L('Check the spelling, or use “Other amount” below.', 'Vérifiez l’orthographe, ou utilisez « Autre montant » ci-dessous.')}</Empty>
          : <Empty title={L('No services or products yet', 'Aucun service ni produit')} action={manage && settings.modules.catalog ? <Button big kind="primary" onClick={() => go('catalog')}>{L('Add services', 'Ajouter des services')}</Button> : undefined}>{L('They will appear here as buttons.', 'Ils apparaîtront ici sous forme de boutons.')}</Empty>)}
      </div>
      {!query && addons.length > 0 && (
        <div className="register-addons" role="group" aria-labelledby="register-addons">
          <h3 id="register-addons">{L('Add-ons', 'Suppléments')}</h3>
          <div>{addons.map((i) => (
            <button type="button" key={i.id} onClick={() => onPick(i)}><Plus size={18} aria-hidden /><span>{nameOf(i)}</span>{i.priceCents !== null && <b className="num">{$(i.priceCents)}{i.priceFrom && '+'}</b>}</button>
          ))}</div>
        </div>
      )}
      <div className="register-extras">
        <Button big icon={Plus} onClick={onCustom}>{L('Other amount', 'Autre montant')}</Button>
        <Button big icon={Gift} onClick={onGift}>{L('Sell a gift card', 'Vendre une carte-cadeau')}</Button>
      </div>
    </section>
  )
}
