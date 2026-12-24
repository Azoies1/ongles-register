import { taxesFor } from '@shared/regions'
import { useState } from 'react'
import { Check, Copy, EyeOff, FileUp, PackagePlus } from 'lucide-react'
import type { Category, Item, ItemKind } from '@shared/types'
import { useSettings } from '@/lib/app'
import { attempt, call } from '@/lib/api'
import { L, nameOf } from '@/lib/i18n'
import { toast } from '@/ui/overlays'
import { Button, Field, Input, Modal, MoneyInput, Segmented, Toggle } from '@/ui/kit'
import { palette, Swatches } from '../settings/parts'
import { PriceBox } from './index'

export function CategoryModal({ category, close, saved }: { category: Category | null; close: () => void; saved: (c: Category) => void }): JSX.Element {
  const [name, setName] = useState(category?.name ?? ''), [nameFr, setNameFr] = useState(category?.nameFr ?? ''), [color, setColor] = useState(category?.color ?? palette[0])
  const send = async (active: boolean): Promise<void> => {
    const c = await attempt(call('catalog.saveCategory', { id: category?.id, name: name.trim() || nameFr.trim(), nameFr: nameFr.trim(), color, active }))
    if (c) saved(c)
  }
  return <Modal title={category ? L('Edit category', 'Modifier la catégorie') : L('New category', 'Nouvelle catégorie')} onClose={close} footer={<>
    {category && <Button className="catalog-left" icon={category.active ? EyeOff : undefined} onClick={() => void send(!category.active)}>{category.active ? L('Hide this category', 'Masquer la catégorie') : L('Show again', 'Afficher de nouveau')}</Button>}
    <Button onClick={close}>{L('Cancel', 'Annuler')}</Button>
    <Button kind="primary" disabled={!name.trim() && !nameFr.trim()} onClick={() => void send(category?.active ?? true)}>{L('Save', 'Enregistrer')}</Button>
  </>}>
    <div className="cols-2">
      <Field label={L('Name (English)', 'Nom (anglais)')}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={L('Name (French)', 'Nom (français)')}><Input value={nameFr} onChange={(e) => setNameFr(e.target.value)} /></Field>
    </div>
    <div className="field"><span className="field-label">{L('Colour of its buttons', 'Couleur de ses boutons')}</span><Swatches label={L('Colour', 'Couleur')} value={color} onChange={setColor} /></div>
    {category?.active && <p className="muted small">{L('Hiding a category also hides what is in it. Nothing is deleted.', 'Masquer une catégorie masque aussi son contenu. Rien n’est effacé.')}</p>}
  </Modal>
}

export function ItemModal({ item, categories, defaultCategory, close, saved, flip, reload }: { item: Item | null; categories: Category[]; defaultCategory: string | null; close: () => void; saved: () => void; flip: (i: Item) => Promise<void>; reload: () => void }): JSX.Element {
  const { taxes } = useSettings()
  const [f, setF] = useState({
    grouped: !!item?.card, card: item?.card ?? { name: '', nameFr: '', option: '', optionFr: '' },
    name: item?.name ?? '', nameFr: item?.nameFr ?? '', kind: item?.kind ?? ('service' as ItemKind), categoryId: item ? item.categoryId : defaultCategory,
    priceCents: item?.priceCents ?? null, priceFrom: item?.priceFrom ?? false, addon: item?.addon ?? false, addonWith: item?.addonWith ?? [], duration: item?.durationMin?.toString() ?? '', taxIds: item?.taxIds ?? taxesFor(taxes, 'service'), sku: item?.sku ?? '',
    trackStock: item?.trackStock ?? false, stockQty: String(item?.stockQty ?? 0), low: item?.lowStockAt?.toString() ?? ''
  })
  const [qty, setQty] = useState(item?.stockQty ?? 0), [adjust, setAdjust] = useState(false), [busy, setBusy] = useState(false)
  const set = (p: Partial<typeof f>): void => setF((o) => ({ ...o, ...p }))
  const whole = (s: string): number | null => (s.trim() ? Number(s) : null)
  const save = async (): Promise<void> => {
    setBusy(true)
    const out = await attempt(call('catalog.saveItem', {
      id: item?.id, name: f.name.trim() || f.nameFr.trim(), nameFr: f.nameFr.trim(), kind: f.kind, categoryId: f.categoryId || null, priceCents: f.priceCents, priceFrom: f.priceFrom, addon: f.addon, addonWith: f.addon ? f.addonWith : [], card: f.grouped ? f.card : null,
      durationMin: f.kind === 'service' ? whole(f.duration) : null, taxIds: f.taxIds, sku: f.sku.trim() || null,
      trackStock: f.kind === 'product' && f.trackStock, lowStockAt: f.kind === 'product' && f.trackStock ? whole(f.low) : null,
      ...(item ? {} : { stockQty: f.kind === 'product' && f.trackStock ? Number(f.stockQty || 0) : 0 })
    }))
    setBusy(false)
    if (out) { toast(L(`${out.name} saved.`, `${nameOf(out)} : enregistré.`)); saved() }
  }
  return <Modal title={item ? nameOf(item) : L('New service or product', 'Nouveau service ou produit')} onClose={close} footer={<>
    {item && <Button className="catalog-left" icon={item.active ? EyeOff : undefined} onClick={() => void flip(item).then(saved)}>{item.active ? L('Hide from the register', 'Masquer de la caisse') : L('Show again', 'Afficher de nouveau')}</Button>}
    <Button onClick={close}>{L('Cancel', 'Annuler')}</Button>
    <Button kind="primary" busy={busy} disabled={!f.name.trim() && !f.nameFr.trim()} onClick={() => void save()}>{L('Save', 'Enregistrer')}</Button>
  </>}>
    <div><Segmented<ItemKind> label={L('Type', 'Type')} value={f.kind} options={[{ value: 'service', label: L('Service', 'Service') }, { value: 'product', label: L('Product', 'Produit') }]} onChange={(kind) => set({ kind, ...(item ? {} : { taxIds: taxesFor(taxes, kind) }) })} /></div>
    <div className="cols-2">
      <Field label={L('Name (English)', 'Nom (anglais)')}><Input autoFocus={!item} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <Field label={L('Name (French)', 'Nom (français)')}><Input value={f.nameFr} onChange={(e) => set({ nameFr: e.target.value })} /></Field>
    </div>
    <div className="cols-2">
      <Field label={L('Price', 'Prix')} help={L('Empty = the register asks each time.', 'Vide = la caisse le demande à chaque fois.')}><MoneyInput value={f.priceCents} onChange={(priceCents) => set({ priceCents })} /></Field>
      <Field label={L('Category', 'Catégorie')}><select className="input" value={f.categoryId ?? ''} onChange={(e) => set({ categoryId: e.target.value || null })}><option value="">{L('None', 'Aucune')}</option>{categories.map((c) => <option key={c.id} value={c.id}>{nameOf(c)}</option>)}</select></Field>
    </div>
    {!!taxes.length && <div className="field"><span className="field-label">{L('Taxes', 'Taxes')}</span><div className="row wrap">
      {taxes.map((t) => { const on = f.taxIds.includes(t.id); return <Button key={t.id} role="checkbox" aria-checked={on} className={on ? 'catalog-tax on' : 'catalog-tax'} onClick={() => set({ taxIds: on ? f.taxIds.filter((x) => x !== t.id) : [...f.taxIds, t.id] })}>{on ? '☑' : '☐'} {L(t.name, t.nameFr)}</Button> })}
    </div></div>}
    <div className="cols-2">
      {f.kind === 'service' && <Field label={L('Duration (minutes)', 'Durée (minutes)')}><Input inputMode="numeric" value={f.duration} onChange={(e) => set({ duration: e.target.value.replace(/\D/g, '') })} /></Field>}
      <Field label={L('Code or barcode (optional)', 'Code ou code-barres (facultatif)')}><Input value={f.sku} onChange={(e) => set({ sku: e.target.value })} /></Field>
    </div>
      {f.priceCents !== null && <Toggle label={L('This is a starting price', 'C’est un prix de départ')} help={L('Shown with a +. The register asks for the final price each time.', 'Affiché avec un +. La caisse demande le prix final à chaque fois.')} on={f.priceFrom} onChange={(priceFrom) => set({ priceFrom })} />}
    <Toggle label={L('This is an add-on', 'C’est un supplément')} help={L('Offered under the services after one is chosen, and given to the same person.', 'Offert sous les services quand on en a choisi un, et attribué à la même personne.')} on={f.addon} onChange={(addon) => set({ addon })} />
    {f.addon && <div className="field"><span className="field-label">{L('Offer it with (besides its own category)', 'L’offrir avec (en plus de sa catégorie)')}</span><div className="row wrap">
      {categories.filter((c) => c.id !== f.categoryId).map((c) => <label key={c.id} className="check-label"><input type="checkbox" className="check" checked={f.addonWith.includes(c.id)} onChange={(e) => set({ addonWith: e.target.checked ? [...f.addonWith, c.id] : f.addonWith.filter((x) => x !== c.id) })} />{nameOf(c)}</label>)}
    </div></div>}
    {!f.addon && <Toggle label={L('Share a card with similar services', 'Partager une carte avec des services semblables')} help={L('Example: one card “Color Change” with two buttons, “Hands” and “Toes”. Receipts keep the full name.', 'Exemple : une carte « Changement de couleur » avec deux boutons, « Mains » et « Orteils ». Les reçus gardent le nom complet.')} on={f.grouped} onChange={(grouped) => set({ grouped })} />}
    {!f.addon && f.grouped && <div className="cols-2">
      {([['name', L('Card (English)', 'Carte (anglais)')], ['nameFr', L('Card (French)', 'Carte (français)')], ['option', L('Button (English)', 'Bouton (anglais)')], ['optionFr', L('Button (French)', 'Bouton (français)')]] as const).map(([k, label]) =>
        <Field key={k} label={label}><Input value={f.card[k]} onChange={(e) => set({ card: { ...f.card, [k]: e.target.value } })} /></Field>)}
    </div>}
    {f.grouped && !f.addon && <p className="muted small">{L('Give the other services the same card name, in the same category.', 'Donnez le même nom de carte aux autres services, dans la même catégorie.')}</p>}
    {f.kind === 'product' && <>
      <Toggle label={L('Count the stock', 'Compter le stock')} help={L('The number goes down with each sale.', 'Le nombre diminue à chaque vente.')} on={f.trackStock} onChange={(trackStock) => set({ trackStock })} />
      {f.trackStock && <div className="cols-2">
        {item ? <div className="field"><span className="field-label">{L('In stock', 'En stock')}</span><div className="row"><b className="catalog-qty">{qty}</b><Button icon={PackagePlus} onClick={() => setAdjust(true)}>{L('Add or remove', 'Ajouter ou retirer')}</Button></div></div>
          : <Field label={L('In stock now', 'En stock maintenant')}><Input inputMode="numeric" value={f.stockQty} onChange={(e) => set({ stockQty: e.target.value.replace(/\D/g, '') })} /></Field>}
        <Field label={L('Warn me when it reaches', 'M’avertir à partir de')}><Input inputMode="numeric" value={f.low} onChange={(e) => set({ low: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>}
    </>}
    {adjust && item && <StockModal item={item} qty={qty} close={() => setAdjust(false)} done={(n) => { setQty(n); setAdjust(false); reload() }} />}
  </Modal>
}

function StockModal({ item, qty, close, done }: { item: Item; qty: number; close: () => void; done: (qty: number) => void }): JSX.Element {
  const [sign, setSign] = useState<1 | -1>(1), [n, setN] = useState(''), [reason, setReason] = useState('')
  const reasons = sign > 0 ? [L('Delivery', 'Livraison'), L('Count correction', 'Correction d’inventaire')] : [L('Used in the salon', 'Utilisé au salon'), L('Damaged', 'Endommagé'), L('Count correction', 'Correction d’inventaire')]
  const delta = sign * Number(n)
  const go = async (): Promise<void> => {
    const out = await attempt(call('catalog.adjustStock', { itemId: item.id, delta, reason: reason.trim() }))
    if (out) done(out.stockQty)
  }
  return <Modal size="s" title={L('Change the stock', 'Changer le stock')} onClose={close} footer={<><Button onClick={close}>{L('Cancel', 'Annuler')}</Button><Button kind="primary" disabled={!delta || !reason.trim()} onClick={() => void go()}>{L('Save', 'Enregistrer')}</Button></>}>
    <Segmented<1 | -1> value={sign} options={[{ value: 1, label: L('Add', 'Ajouter') }, { value: -1, label: L('Remove', 'Retirer') }]} onChange={(v) => { setSign(v); setReason('') }} />
    <Field label={L('How many?', 'Combien?')} help={L(`New total: ${qty + delta}`, `Nouveau total : ${qty + delta}`)}><Input autoFocus inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ''))} /></Field>
    <div className="field"><span className="field-label">{L('Why?', 'Pourquoi?')}</span><div className="row wrap">{reasons.map((r) => <Button key={r} aria-pressed={r === reason} className={r === reason ? 'catalog-tax on' : 'catalog-tax'} onClick={() => setReason(r)}>{r}</Button>)}</div></div>
    <Field label={L('Or write it', 'Ou écrivez-le')}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
  </Modal>
}

/** Walk down the list: type, press Enter, next. */
export function FillPrices({ items, categories, reload, close }: { items: Item[]; categories: Category[]; reload: () => void; close: () => void }): JSX.Element {
  const [ids] = useState(() => items)
  const now = new Map(items.map((i) => [i.id, i]))
  const list = ids.map((i) => now.get(i.id) ?? i)
  const done = list.filter((i) => i.priceCents !== null).length
  /** leave the box first, so what was just typed is saved */
  const finish = (): void => { (document.activeElement as HTMLElement | null)?.blur(); close() }
  return <Modal title={L('Fill in prices', 'Remplir les prix')} onClose={finish} footer={<><span className="catalog-left muted">{L(`${done} of ${list.length} done`, `${done} sur ${list.length} remplis`)}</span><Button big kind="primary" icon={Check} onClick={finish}>{L('Done', 'Terminé')}</Button></>}>
    <p className="muted">{L('Type a price and press Enter to go to the next one. Leave empty to be asked at each sale.', 'Tapez un prix et appuyez sur Entrée pour passer au suivant. Laissez vide pour qu’on vous le demande à chaque vente.')}</p>
    <div data-prices className="catalog-fill">
      {list.map((i, n) => { const c = categories.find((x) => x.id === i.categoryId); return <div key={i.id}><span><b>{nameOf(i)}</b>{c && <small>{nameOf(c)}</small>}</span><span ref={n ? undefined : (el) => { if (el && !el.dataset.focused) { el.dataset.focused = '1'; el.querySelector('input')?.focus() } }}><PriceBox item={i} onSaved={reload} /></span></div> })}
    </div>
  </Modal>
}

const TEMPLATE = 'category,name,name_fr,price,duration,kind\nManicure,Classic manicure,Manucure classique,30.00,30,service\nProducts,Nail oil,Huile à ongles,,,product'
/** Excel in French often saves Windows accents, not UTF-8. */
async function read(f: File): Promise<string> {
  const bytes = await f.arrayBuffer()
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder('windows-1252').decode(bytes) }
}
export function ImportModal({ close }: { close: () => void }): JSX.Element {
  const [result, setResult] = useState<{ added: number; updated: number; errors: string[] }>(), [busy, setBusy] = useState(false)
  const go = async (f: File | undefined): Promise<void> => {
    if (!f) return
    setBusy(true); setResult(undefined)
    setResult(await attempt(read(f).then((csv) => call('catalog.importCsv', { csv }))))
    setBusy(false)
  }
  const copy = async (): Promise<void> => { if ((await attempt(navigator.clipboard.writeText(TEMPLATE).then(() => true)))) toast(L('Copied. Paste it into your spreadsheet.', 'Copié. Collez-le dans votre tableur.')) }
  return <Modal title={L('Import from a spreadsheet', 'Importer d’un tableur')} onClose={close} footer={<Button big onClick={close}>{result ? L('Done', 'Terminé') : L('Cancel', 'Annuler')}</Button>}>
    <p>{L('In Excel or Numbers, save your list as a CSV file. The first line must be these titles (the price can be left empty):', 'Dans Excel ou Numbers, enregistrez votre liste en fichier CSV. La première ligne doit contenir ces titres (le prix peut être vide) :')}</p>
    <pre className="catalog-template">{TEMPLATE}</pre>
    <div className="row wrap">
      <label className="btn primary big" aria-busy={busy}><FileUp size={22} aria-hidden />{L('Choose the file', 'Choisir le fichier')}<input type="file" accept=".csv,text/csv" hidden onChange={(e) => { void go(e.target.files?.[0]); e.target.value = '' }} /></label>
      <Button icon={Copy} onClick={() => void copy()}>{L('Copy this example', 'Copier cet exemple')}</Button>
    </div>
    <p className="muted small">{L('An item with the same name is updated, not added twice.', 'Un article du même nom est mis à jour, pas ajouté en double.')}</p>
    {result && <div role="status" className="stack tight">
      <p className="notice good"><b>{L(`${result.added} added, ${result.updated} updated.`, `${result.added} ajoutés, ${result.updated} mis à jour.`)}</b></p>
      {!!result.errors.length && <div className="notice warn"><b>{L(`Skipped: ${result.errors.length}. Fix these lines in the file and import again.`, `Lignes ignorées : ${result.errors.length}. Corrigez-les dans le fichier et importez de nouveau.`)}</b>{result.errors.map((e, i) => <div key={i}>{e}</div>)}</div>}
    </div>}
  </Modal>
}
