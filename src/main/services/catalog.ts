import type { Handlers, In } from '@shared/api'
import type { Category, Item, ItemCard, ItemKind } from '@shared/types'
import { parseMoney } from '@shared/format'
import { taxesFor } from '@shared/regions'
import { AppError, type Ctx } from '../context'

const bad = (en: string, fr: string): AppError => new AppError('INVALID', en, fr)
const gone = (): AppError => new AppError('NOT_FOUND', 'That item no longer exists. Refresh and try again.', 'Cet élément n’existe plus. Actualisez et réessayez.')

interface CatRow { id: string; name: string; name_fr: string; color: string; sort: number; active: number }
interface ItemRow { id: string; category_id: string | null; kind: ItemKind; name: string; name_fr: string; price_cents: number | null; price_from: number; addon: number; addon_with: string; card: string | null; duration_min: number | null; tax_ids: string; sku: string | null; track_stock: number; stock_qty: number; low_stock_at: number | null; sort: number; active: number; external_id: string | null }
const toCategory = (r: CatRow): Category => ({ id: r.id, name: r.name, nameFr: r.name_fr, color: r.color, sort: r.sort, active: !!r.active })
const toItem = (r: ItemRow): Item => ({
  id: r.id, categoryId: r.category_id, kind: r.kind, name: r.name, nameFr: r.name_fr, priceCents: r.price_cents, priceFrom: !!r.price_from, addon: !!r.addon, addonWith: JSON.parse(r.addon_with), card: r.card ? JSON.parse(r.card) : null, durationMin: r.duration_min,
  taxIds: JSON.parse(r.tax_ids), sku: r.sku, trackStock: !!r.track_stock, stockQty: r.stock_qty, lowStockAt: r.low_stock_at, sort: r.sort, active: !!r.active, externalId: r.external_id
})
const catRow = (ctx: Ctx, id: string): CatRow | undefined => ctx.db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as CatRow | undefined
const itemRow = (ctx: Ctx, id: string): ItemRow | undefined => ctx.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow | undefined
const nextSort = (ctx: Ctx, table: 'categories' | 'items'): number => (ctx.db.prepare(`SELECT COALESCE(MAX(sort) + 1, 0) n FROM ${table}`).get() as { n: number }).n
const pick = <T>(v: T | undefined, old: T): T => (v === undefined ? old : v)
const cleanName = (n: unknown): string => {
  const s = String(n ?? '').trim()
  if (!s) throw bad('Please enter a name.', 'Veuillez entrer un nom.')
  return s
}
/** null when both names are empty; a card needs a name and a choice */
function cleanCard(c: ItemCard | null): ItemCard | null {
  if (!c) return null
  const [name, nameFr, option, optionFr] = [c.name, c.nameFr, c.option, c.optionFr].map((x) => String(x ?? '').trim())
  if (!name && !nameFr && !option && !optionFr) return null
  if (!(name || nameFr) || !(option || optionFr)) throw bad('A shared card needs a card name and a choice.', 'Une carte partagée a besoin d’un nom et d’un choix.')
  return { name: name || nameFr, nameFr, option: option || optionFr, optionFr }
}
const whole = (n: number | null, en: string, fr: string): void => { if (n !== null && (!Number.isInteger(n) || n < 0)) throw bad(en, fr) }

function saveCategory(ctx: Ctx, input: In<'catalog.saveCategory'>): Category {
  const old = input.id ? catRow(ctx, input.id) : undefined
  if (input.id && !old) throw gone()
  const c: Category = {
    id: old?.id ?? ctx.id(), name: cleanName(input.name), nameFr: pick(input.nameFr, old?.name_fr ?? '').trim(),
    color: pick(input.color, old?.color ?? '#0f6b5c'), sort: pick(input.sort, old?.sort ?? nextSort(ctx, 'categories')), active: pick(input.active, old ? !!old.active : true)
  }
  ctx.db.prepare('INSERT INTO categories (id,name,name_fr,color,sort,active) VALUES (@id,@name,@nameFr,@color,@sort,@active) ON CONFLICT(id) DO UPDATE SET name=@name, name_fr=@nameFr, color=@color, sort=@sort, active=@active')
    .run({ ...c, active: c.active ? 1 : 0 })
  ctx.audit(old ? 'catalog.category.update' : 'catalog.category.add', c.name)
  return c
}

const move = (ctx: Ctx, itemId: string, delta: number, reason: string): void => {
  ctx.db.prepare('INSERT INTO stock_moves (id,item_id,delta,reason,at) VALUES (?,?,?,?,?)').run(ctx.id(), itemId, delta, reason, ctx.now())
}

/** Only the fields that are given change; an explicit null clears. Call inside a transaction. */
function saveItem(ctx: Ctx, input: In<'catalog.saveItem'>): Item {
  const old = input.id ? itemRow(ctx, input.id) : undefined
  if (input.id && !old) throw gone()
  const o = old ? toItem(old) : undefined
  const item: Item = {
    id: o?.id ?? ctx.id(), name: cleanName(input.name), kind: input.kind ?? o?.kind,
    categoryId: pick(input.categoryId, o?.categoryId ?? null), nameFr: pick(input.nameFr, o?.nameFr ?? '').trim(),
    priceCents: pick(input.priceCents, o ? o.priceCents : null), priceFrom: pick(input.priceFrom, o?.priceFrom ?? false), addon: pick(input.addon, o?.addon ?? false), addonWith: pick(input.addonWith, o?.addonWith ?? []), card: cleanCard(pick(input.card, o?.card ?? null)), durationMin: pick(input.durationMin, o ? o.durationMin : null),
    taxIds: pick(input.taxIds, o?.taxIds ?? taxesFor(ctx.settings().taxes, input.kind ?? 'service')), sku: pick(input.sku, o?.sku ?? null) || null,
    trackStock: pick(input.trackStock, o?.trackStock ?? false), stockQty: pick(input.stockQty, o?.stockQty ?? 0), lowStockAt: pick(input.lowStockAt, o?.lowStockAt ?? null),
    sort: pick(input.sort, o?.sort ?? nextSort(ctx, 'items')), active: pick(input.active, o?.active ?? true), externalId: pick(input.externalId, o?.externalId ?? null)
  }
  if (item.kind !== 'service' && item.kind !== 'product') throw bad('Choose service or product.', 'Choisissez service ou produit.')
  if (item.categoryId && !catRow(ctx, item.categoryId)) throw bad('Choose a category from the list.', 'Choisissez une catégorie dans la liste.')
  if (item.priceCents === null) item.priceFrom = false
  whole(item.priceCents, 'The price must be zero or more.', 'Le prix doit être de zéro ou plus.')
  whole(item.durationMin, 'The duration must be a whole number of minutes.', 'La durée doit être un nombre entier de minutes.')
  whole(item.lowStockAt, 'The low stock warning must be a whole number.', 'L’alerte de stock bas doit être un nombre entier.')
  if (!Number.isInteger(item.stockQty)) throw bad('The stock must be a whole number.', 'Le stock doit être un nombre entier.')
  if (!Array.isArray(item.taxIds) || item.taxIds.some((t) => typeof t !== 'string')) throw bad('Please check the taxes.', 'Vérifiez les taxes.')
  if (!Array.isArray(item.addonWith) || item.addonWith.some((c) => typeof c !== 'string' || !catRow(ctx, c))) throw bad('Choose categories from the list.', 'Choisissez des catégories dans la liste.')
  ctx.db.prepare(`INSERT INTO items (id,category_id,kind,name,name_fr,price_cents,price_from,addon,addon_with,card,duration_min,tax_ids,sku,track_stock,stock_qty,low_stock_at,sort,active,external_id)
    VALUES (@id,@categoryId,@kind,@name,@nameFr,@priceCents,@priceFrom,@addon,@addonWith,@card,@durationMin,@taxIds,@sku,@trackStock,@stockQty,@lowStockAt,@sort,@active,@externalId)
    ON CONFLICT(id) DO UPDATE SET category_id=@categoryId, kind=@kind, name=@name, name_fr=@nameFr, price_cents=@priceCents, price_from=@priceFrom, addon=@addon, addon_with=@addonWith, card=@card, duration_min=@durationMin, tax_ids=@taxIds, sku=@sku,
    track_stock=@trackStock, stock_qty=@stockQty, low_stock_at=@lowStockAt, sort=@sort, active=@active, external_id=@externalId`)
    .run({ ...item, priceFrom: item.priceFrom ? 1 : 0, addon: item.addon ? 1 : 0, addonWith: JSON.stringify(item.addonWith), card: item.card && JSON.stringify(item.card), taxIds: JSON.stringify(item.taxIds), trackStock: item.trackStock ? 1 : 0, active: item.active ? 1 : 0 })
  const delta = item.stockQty - (o?.stockQty ?? 0)
  if (delta) move(ctx, item.id, delta, o ? 'Correction' : 'Opening stock')
  ctx.audit(old ? 'catalog.item.update' : 'catalog.item.add', item.name + (o && o.priceCents !== item.priceCents ? ` (price ${o.priceCents} → ${item.priceCents})` : ''))
  return item
}

/** RFC-style CSV: quotes, doubled quotes, line breaks inside quotes, BOM, ; or , */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, '')
  const head = s.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '')
  const sep = head.split(';').length > head.split(',').length ? ';' : ','
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (s[i + 1] === '"') { cell += '"'; i++ }
      else quoted = false
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = '' }
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      rows.push([...row, cell]); row = []; cell = ''
    } else cell += c
  }
  if (cell || row.length) rows.push([...row, cell])
  return rows
}

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLocaleLowerCase('fr')
const HEADERS: Record<string, string> = {
  category: 'category', categorie: 'category', name: 'name', nom: 'name', name_fr: 'nameFr', 'name fr': 'nameFr', nom_fr: 'nameFr', 'nom fr': 'nameFr',
  price: 'price', prix: 'price', duration: 'duration', duree: 'duration', kind: 'kind', type: 'kind', external_id: 'externalId', addon: 'addon', supplement: 'addon',
  card: 'card', carte: 'card', card_fr: 'cardFr', carte_fr: 'cardFr', option: 'option', choix: 'option', option_fr: 'optionFr', choix_fr: 'optionFr'
}
const KINDS: Record<string, ItemKind> = { service: 'service', product: 'product', produit: 'product' }

function importCsv(ctx: Ctx, csv: string): { added: number; updated: number; errors: string[] } {
  const fr = ctx.settings().language === 'fr'
  const rows = parseCsv(String(csv ?? ''))
  const cols = (rows.shift() ?? []).map((h) => HEADERS[fold(h)])
  if (!cols.includes('name')) throw bad('The first line of the file must have column titles, including "name".', 'La première ligne du fichier doit contenir les titres des colonnes, dont « name » ou « nom ».')
  let added = 0, updated = 0
  const errors: string[] = []
  rows.forEach((row, n) => {
    if (row.every((c) => !c.trim())) return
    const get = (k: string): string => (cols.indexOf(k) < 0 ? '' : (row[cols.indexOf(k)] ?? '').trim())
    const fail = (en: string, frText: string): void => { errors.push(fr ? `Ligne ${n + 2} : ${frText}` : `Line ${n + 2}: ${en}`) }
    const name = get('name')
    if (!name) return fail('the name is missing.', 'le nom manque.')
    let price: number | null | undefined, priceFrom: boolean | undefined
    if (cols.includes('price')) {
      priceFrom = get('price').endsWith('+') // "55+" = from $55
      price = get('price') ? parseMoney(get('price').replace(/\s*\+$/, '')) : null
      if (get('price') && (price === null || price < 0)) return fail(`"${get('price')}" is not a price (example: 45.00).`, `« ${get('price')} » n’est pas un prix (exemple : 45,00).`)
    }
    let duration: number | undefined
    if (get('duration')) {
      const m = /^(\d+)\s*(min)?$/i.exec(get('duration'))
      if (!m) return fail('the duration must be a number of minutes.', 'la durée doit être un nombre de minutes.')
      duration = Number(m[1])
    }
    const kind = get('kind') ? KINDS[fold(get('kind'))] : undefined
    if (get('kind') && !kind) return fail('the type must be "service" or "product".', 'le type doit être « service » ou « produit ».')
    try {
      ctx.db.transaction(() => {
        const category = (wanted: string): string => {
          const cats = ctx.db.prepare('SELECT * FROM categories ORDER BY active DESC').all() as CatRow[]
          const hit = cats.find((c) => fold(c.name) === fold(wanted)) ?? cats.find((c) => fold(c.name_fr) === fold(wanted))
          return hit?.id ?? saveCategory(ctx, { name: wanted }).id
        }
        const categoryId = get('category') ? category(get('category')) : undefined
        // add-on: "yes", or the categories it goes with: "Manicure|Pedicure"
        const extra = get('addon'), yes = /^(yes|oui|1|true)$/i.test(extra), no = /^(no|non|0|false)?$/i.test(extra)
        const same = (ctx.db.prepare('SELECT * FROM items ORDER BY active DESC').all() as ItemRow[]).filter((i) => i.name.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr'))
        const old = same.find((i) => i.category_id === categoryId) ?? same[0]
        saveItem(ctx, { id: old?.id, name, kind: kind ?? old?.kind ?? 'service', categoryId, nameFr: get('nameFr') || undefined, priceCents: price, priceFrom, durationMin: duration, externalId: get('externalId') || undefined, ...(cols.includes('addon') ? { addon: !no, addonWith: yes || no ? [] : extra.split('|').filter((x) => x.trim()).map((x) => category(x)) } : {}), ...(cols.includes('card') ? { card: { name: get('card'), nameFr: get('cardFr'), option: get('option'), optionFr: get('optionFr') } } : {}), active: true })
        if (old) updated++; else added++
      })()
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      fail(e.en, e.fr)
    }
  })
  ctx.audit('catalog.import', `${added} added, ${updated} updated, ${errors.length} errors`)
  return { added, updated, errors }
}

export function catalogService(ctx: Ctx) {
  return {
    'catalog.list': ({ includeInactive }) => {
      const categories = (ctx.db.prepare('SELECT * FROM categories ORDER BY sort, name COLLATE NOCASE').all() as CatRow[]).map(toCategory)
      const items = (ctx.db.prepare('SELECT * FROM items ORDER BY sort, name COLLATE NOCASE').all() as ItemRow[]).map(toItem)
      if (includeInactive) return { categories, items }
      const hidden = new Set(categories.filter((c) => !c.active).map((c) => c.id))
      return { categories: categories.filter((c) => c.active), items: items.filter((i) => i.active && !(i.categoryId && hidden.has(i.categoryId))) }
    },
    'catalog.saveCategory': (input) => ctx.db.transaction(() => saveCategory(ctx, input))(),
    'catalog.saveItem': (input) => ctx.db.transaction(() => saveItem(ctx, input))(),
    'catalog.reorder': ({ type, ids }) => {
      const stmt = ctx.db.prepare(`UPDATE ${type === 'category' ? 'categories' : 'items'} SET sort = ? WHERE id = ?`)
      ctx.db.transaction(() => ids.forEach((id, i) => stmt.run(i, id)))()
    },
    'catalog.applyTaxes': () => ctx.db.transaction(() => {
      const { taxes } = ctx.settings(), stmt = ctx.db.prepare('UPDATE items SET tax_ids = ? WHERE kind = ?')
      ctx.audit('catalog.taxes')
      return (['service', 'product'] as ItemKind[]).reduce((n, kind) => n + stmt.run(JSON.stringify(taxesFor(taxes, kind)), kind).changes, 0)
    })(),
    'catalog.adjustStock': ({ itemId, delta, reason }) => ctx.db.transaction(() => {
      if (!Number.isInteger(delta) || !delta) throw bad('Enter how many to add or remove.', 'Indiquez combien ajouter ou retirer.')
      const old = itemRow(ctx, itemId)
      if (!old) throw gone()
      ctx.db.prepare('UPDATE items SET stock_qty = stock_qty + ? WHERE id = ?').run(delta, itemId)
      move(ctx, itemId, delta, String(reason ?? '').trim() || 'Adjustment')
      ctx.audit('catalog.stock', `${old.name} ${delta > 0 ? '+' : ''}${delta} ${reason ?? ''}`)
      return toItem(itemRow(ctx, itemId) as ItemRow)
    })(),
    'catalog.importCsv': ({ csv }) => ctx.db.transaction(() => importCsv(ctx, csv))()
  } satisfies Pick<Handlers, 'catalog.list' | 'catalog.saveCategory' | 'catalog.saveItem' | 'catalog.reorder' | 'catalog.applyTaxes' | 'catalog.adjustStock' | 'catalog.importCsv'>
}
