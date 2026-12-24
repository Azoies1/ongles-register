// Store, look, features and taxes.
import { useRef, useState } from 'react'
import { ImagePlus, Plus, Trash2 } from 'lucide-react'
import type { Lang, ModuleId, Settings, TaxRate } from '@shared/types'
import { useSettings } from '@/lib/app'
import { L } from '@/lib/i18n'
import { confirm, toast } from '@/ui/overlays'
import { Button, Field, Segmented, Toggle } from '@/ui/kit'
import { save, SavedArea, SavedInput, settingsNow, Swatches } from './parts'

/** Shrink to at most 400 px wide and under the 500 KB the register accepts. */
async function shrink(file: File): Promise<string> {
  const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = no; r.readAsDataURL(file) })
  const img = await new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url })
  for (let width = Math.min(400, img.width || 400); ; width *= 0.8) {
    const c = document.createElement('canvas')
    c.width = Math.round(width); c.height = Math.max(1, Math.round((width * (img.height || 1)) / (img.width || 1)))
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    const out = c.toDataURL('image/png')
    if (out.length <= 500 * 1024 || width < 60) return out
  }
}

export function StoreSection(): JSX.Element {
  const { store } = useSettings(), file = useRef<HTMLInputElement>(null)
  const set = (patch: Partial<Settings['store']>): Promise<boolean> => save({ store: patch })
  const text = (k: 'name' | 'phone' | 'email' | 'website', en: string, fr: string): JSX.Element =>
    <Field label={L(en, fr)}><SavedInput live value={store[k]} onSave={(v) => { if (k !== 'name' || v.trim()) return set({ [k]: v.trim() }) }} /></Field>
  const logo = async (f: File | undefined): Promise<void> => {
    if (!f) return
    try { await set({ logo: await shrink(f) }) } catch { toast(L('That file is not a picture. Choose a PNG or JPEG image.', 'Ce fichier n’est pas une image. Choisissez une image PNG ou JPEG.'), 'bad') }
  }
  return <>
    <div className="panel row between wrap">
      {store.logo ? <img className="settings-logo" src={store.logo} alt={L('Your logo', 'Votre logo')} /> : <span className="muted">{L('No logo yet. It appears on the sign-in screen.', 'Aucun logo. Il apparaît à l’écran de connexion.')}</span>}
      <div className="row">
        {store.logo && <Button kind="danger" icon={Trash2} onClick={() => void set({ logo: null })}>{L('Remove', 'Retirer')}</Button>}
        <Button icon={ImagePlus} onClick={() => file.current!.click()}>{store.logo ? L('Change logo', 'Changer le logo') : L('Add a logo', 'Ajouter un logo')}</Button>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { void logo(e.target.files?.[0]); e.target.value = '' }} />
      </div>
    </div>
    <div className="panel stack">
      {text('name', 'Store name', 'Nom du commerce')}
      <Field label={L('Address', 'Adresse')}><SavedArea live rows={2} value={store.address} onSave={(v) => set({ address: v.trim() })} /></Field>
      <div className="cols-2">{text('phone', 'Phone', 'Téléphone')}{text('email', 'Email', 'Courriel')}</div>
      {text('website', 'Website', 'Site Web')}
    </div>
  </>
}

export function Look(): JSX.Element {
  const s = useSettings(), a = s.appearance
  const set = (patch: Partial<Settings['appearance']>): void => void save({ appearance: patch })
  const row = (label: string, control: JSX.Element): JSX.Element => <div className="settings-row"><b>{label}</b>{control}</div>
  return <div className="panel stack">
    {row(L('Language', 'Langue'), <Segmented<Lang> value={s.language} options={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }]} onChange={(language) => void save({ language })} />)}
    {row(L('Colour', 'Couleur'), <Swatches label={L('Colour', 'Couleur')} value={a.accent} onChange={(accent) => set({ accent })} />)}
    {row(L('Background', 'Fond'), <Segmented value={a.mode} options={[{ value: 'light', label: L('Light', 'Clair') }, { value: 'dark', label: L('Dark', 'Foncé') }]} onChange={(mode) => set({ mode })} />)}
    {row(L('Text size', 'Taille du texte'), <Segmented value={a.textScale} options={[{ value: 1, label: L('Normal', 'Normale') }, { value: 1.15, label: L('Large', 'Grande') }, { value: 1.3, label: L('Extra large', 'Très grande') }]} onChange={(textScale) => set({ textScale })} />)}
    {row(L('Register buttons', 'Boutons de la caisse'), <Segmented value={a.tileSize} options={[{ value: 'medium', label: L('Medium', 'Moyens') }, { value: 'large', label: L('Large', 'Grands') }]} onChange={(tileSize) => set({ tileSize })} />)}
  </div>
}

export function Features(): JSX.Element {
  const { modules } = useSettings()
  const list: [ModuleId, string, string][] = [
    ['appointments', L('Appointments', 'Rendez-vous'), L('Today’s bookings, ready to be paid.', 'Les réservations du jour, prêtes à encaisser.')],
    ['customers', L('Customers', 'Clients'), L('Keep names, phone numbers and visit history.', 'Noms, numéros de téléphone et historique des visites.')],
    ['sales', L('Receipts', 'Reçus'), L('Find past sales, reprint, refund.', 'Retrouver une vente, réimprimer, rembourser.')],
    ['giftcards', L('Gift cards', 'Cartes-cadeaux'), L('Sell and accept gift cards.', 'Vendre et accepter des cartes-cadeaux.')],
    ['cash', L('Cash drawer', 'Tiroir-caisse'), L('Count the money at opening and closing.', 'Compter l’argent à l’ouverture et à la fermeture.')],
    ['reports', L('Reports', 'Rapports'), L('Sales, taxes, tips and commissions.', 'Ventes, taxes, pourboires et commissions.')],
    ['catalog', L('Services & prices', 'Services et prix'), L('Change your list and your prices.', 'Modifier votre liste et vos prix.')],
    ['staff', L('Team', 'Équipe'), L('Add people and choose their PIN.', 'Ajouter des personnes et choisir leur NIP.')]
  ]
  return <>
    <p className="muted">{L('Turn off what you do not use: its button disappears from the side menu. Nothing is deleted.', 'Désactivez ce que vous n’utilisez pas : le bouton disparaît du menu. Rien n’est effacé.')}</p>
    <div className="panel">{list.map(([id, label, help]) => <Toggle key={id} label={label} help={help} on={modules[id]} onChange={(v) => void save({ modules: { [id]: v } })} />)}</div>
    <p className="muted small">{L('The Register and Settings are always there.', 'La Caisse et les Réglages restent toujours là.')}</p>
  </>
}

const percent = (ppm: number): string => String(+(ppm / 10_000).toFixed(4)).replace('.', L('.', ','))
export function Taxes(): JSX.Element {
  const { taxes } = useSettings()
  const [added, setAdded] = useState('')
  const change = (id: string, patch: Partial<TaxRate>): Promise<boolean> => save({ taxes: settingsNow().taxes.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
  const rateOf = (t: TaxRate, v: string): void => {
    const n = Number(v.replace('%', '').replace(',', '.').trim())
    if (v.trim() && n >= 0 && n <= 100) void change(t.id, { ratePpm: Math.round(n * 10_000) })
    else toast(L('Type a rate between 0 and 100, for example 9.975', 'Entrez un taux entre 0 et 100, par exemple 9,975'), 'bad')
  }
  const add = async (): Promise<void> => {
    const id = `tax-${Date.now().toString(36)}`
    if (await save({ taxes: [...settingsNow().taxes, { id, name: 'Tax', nameFr: 'Taxe', ratePpm: 0, number: '' }] })) setAdded(id)
  }
  const remove = async (t: TaxRate): Promise<void> => {
    if (await confirm({ title: L(`Remove ${t.name}?`, `Retirer ${t.nameFr || t.name}?`), body: L('New sales will no longer add this tax. Past receipts do not change.', 'Les nouvelles ventes n’ajouteront plus cette taxe. Les anciens reçus ne changent pas.'), yes: L('Remove this tax', 'Retirer cette taxe'), danger: true }))
      await save({ taxes: settingsNow().taxes.filter((x) => x.id !== t.id) })
  }
  return <>
    <p className="notice warn">{L('Please confirm rates and numbers with your accountant.', 'Veuillez confirmer les taux et les numéros avec votre comptable.')}</p>
    {taxes.map((t) => <div key={t.id} className="panel stack tight">
      <div className="settings-taxgrid">
        <Field label={L('Name (English)', 'Nom (anglais)')}><SavedInput autoFocus={t.id === added} value={t.name} onSave={(v) => { if (v.trim()) return change(t.id, { name: v.trim() }) }} /></Field>
        <Field label={L('Name (French)', 'Nom (français)')}><SavedInput value={t.nameFr} onSave={(v) => change(t.id, { nameFr: v.trim() })} /></Field>
        <Field label={L('Rate %', 'Taux %')}><SavedInput inputMode="decimal" value={percent(t.ratePpm)} onSave={(v) => rateOf(t, v)} /></Field>
      </div>
      <div className="row">
        <span className="grow"><Field label={L('Registration number (printed on receipts)', 'Numéro d’inscription (imprimé sur les reçus)')}><SavedInput live value={t.number} onSave={(v) => change(t.id, { number: v.trim() })} /></Field></span>
        <Button kind="danger" icon={Trash2} className="settings-end" onClick={() => void remove(t)}>{L('Remove', 'Retirer')}</Button>
      </div>
    </div>)}
    <div><Button icon={Plus} onClick={() => void add()}>{L('Add a tax', 'Ajouter une taxe')}</Button></div>
    <p className="muted small">{L('Each service and product has its own tax boxes. After adding a tax, tick it on the items that need it, in “Services & prices”.', 'Chaque service et produit a ses propres cases de taxes. Après avoir ajouté une taxe, cochez-la sur les articles concernés dans « Services et prix ».')}</p>
  </>
}
