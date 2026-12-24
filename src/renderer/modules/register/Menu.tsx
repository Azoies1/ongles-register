import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Gift, Plus } from 'lucide-react'
import type { Category, ID, Item } from '@shared/types'
import { Button, Empty, SearchBox } from '@/ui/kit'
import { go, useCan, useSettings } from '@/lib/app'
import { $, L, nameOf } from '@/lib/i18n'
import { reg } from './state'

/** A nail-polish brush stroke in the category colour. */
export function Swatch({ color }: { color: string }): JSX.Element {
  return (
    <svg className="register-swatch" viewBox="0 0 64 16" aria-hidden preserveAspectRatio="none">
      <path fill={color} d="M2 10C3 5 9 3.5 18 3C30 2.2 44 1 55 1.5C61 1.8 64 3.2 60 4.6L52 6C58 6.2 63 7 61 8.5C57 11 46 12 36 12.6C24 13.4 14 15 7 14.5C3 14.2 1.5 12.5 2 10Z" />
    </svg>
  )
}
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const NONE = 'none'

const Grid = memo(function Grid({ items, colors, onPick, lang }: { items: Item[]; colors: Map<ID, string>; onPick: (i: Item) => void; lang: string }) {
  return (
    <div className="register-grid" lang={lang}>
      {items.map((i) => (
        <button type="button" key={i.id} className="register-tile" onClick={() => onPick(i)}>
          <span className="register-tile-name">{nameOf(i)}</span>
          <span className="register-tile-foot">
            {i.priceCents === null ? <span className="register-tile-ask">{L('Set price', 'Prix à entrer')}</span> : <b className="num">{$(i.priceCents)}{i.priceFrom && '+'}</b>}
            <Swatch color={colors.get(i.categoryId ?? NONE) ?? '#8a909c'} />
          </span>
          {i.trackStock && i.stockQty <= 0 && <span className="register-tile-stock">{L('Out of stock', 'En rupture')}</span>}
        </button>
      ))}
    </div>
  )
})

export function Menu({ categories, items, loaded, onPick, onCustom, onGift }: { categories: Category[]; items: Item[]; loaded: boolean; onPick: (i: Item) => void; onCustom: () => void; onGift: () => void }): JSX.Element {
  const settings = useSettings()
  const chosen = reg.use((s) => s.category)
  const manage = useCan('manageCatalog')
  const [query, setQuery] = useState('')
  const box = useRef<HTMLDivElement>(null)

  const cats = useMemo(() => {
    const list = categories.filter((c) => c.active && items.some((i) => i.categoryId === c.id)).sort((a, b) => a.sort - b.sort)
    if (items.some((i) => !list.some((c) => c.id === i.categoryId))) list.push({ id: NONE, name: 'Other', nameFr: 'Autres', color: '#8a909c', sort: 1e9, active: true })
    return list
  }, [categories, items])
  const colors = useMemo(() => new Map(categories.map((c) => [c.id, c.color])), [categories])
  const current = cats.find((c) => c.id === chosen)?.id ?? cats[0]?.id
  const shown = useMemo(() => {
    const sorted = [...items].sort((a, b) => a.sort - b.sort)
    const q = fold(query.trim())
    if (q) return sorted.filter((i) => [i.name, i.nameFr, i.sku ?? ''].some((t) => fold(t).includes(q)))
    return sorted.filter((i) => (current === NONE ? !categories.some((c) => c.active && c.id === i.categoryId) : i.categoryId === current))
  }, [items, categories, query, current])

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
              <Swatch color={c.color} /><span>{nameOf(c)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="register-scroll">
        <Grid items={shown} colors={colors} onPick={onPick} lang={settings.language} />
        {loaded && !shown.length && (query
          ? <Empty title={L('Nothing found', 'Aucun résultat')}>{L('Check the spelling, or use “Other amount” below.', 'Vérifiez l’orthographe, ou utilisez « Autre montant » ci-dessous.')}</Empty>
          : <Empty title={L('No services or products yet', 'Aucun service ni produit')} action={manage && settings.modules.catalog ? <Button big kind="primary" onClick={() => go('catalog')}>{L('Add services', 'Ajouter des services')}</Button> : undefined}>{L('They will appear here as buttons.', 'Ils apparaîtront ici sous forme de boutons.')}</Empty>)}
      </div>
      <div className="register-extras">
        <Button big icon={Plus} onClick={onCustom}>{L('Other amount', 'Autre montant')}</Button>
        <Button big icon={Gift} onClick={onGift}>{L('Sell a gift card', 'Vendre une carte-cadeau')}</Button>
      </div>
    </section>
  )
}
