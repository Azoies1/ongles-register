import { priceTicket } from '@shared/pricing'
import { money, rate } from '@shared/format'
import type { Lang, Settings, TicketLine } from '@shared/types'
import { useSettings } from '@/lib/app'
import { L } from '@/lib/i18n'
import { Field, Segmented } from '@/ui/kit'
import { save, SavedArea } from './parts'

export function Receipt(): JSX.Element {
  const s = useSettings(), r = s.receipt
  const set = (patch: Partial<Settings['receipt']>): Promise<boolean> => save({ receipt: patch })
  return <div className="settings-receipt">
    <div className="stack">
      <div className="panel stack">
        <Field label={L('Top of the receipt (optional)', 'Haut du reçu (facultatif)')}><SavedArea live rows={2} value={r.header} onSave={(header) => set({ header })} /></Field>
        <Field key={r.lang} label={L('Bottom message', 'Message du bas')}><SavedArea live rows={2} value={r.lang === 'fr' ? r.footerFr : r.footer} onSave={(v) => set(r.lang === 'fr' ? { footerFr: v } : { footer: v })} /></Field>
      </div>
      <div className="panel stack">
        <div className="stack tight"><b>{L('After a sale, print…', 'Après une vente, imprimer…')}</b><div><Segmented value={r.autoPrint} options={[{ value: 'always', label: L('Always', 'Toujours') }, { value: 'ask', label: L('Ask me', 'Me demander') }, { value: 'never', label: L('Never', 'Jamais') }]} onChange={(autoPrint) => void set({ autoPrint })} /></div></div>
        <div className="stack tight"><b>{L('Receipt language', 'Langue du reçu')}</b><div><Segmented<Lang> value={r.lang} options={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }]} onChange={(lang) => void set({ lang })} /></div></div>
      </div>
    </div>
    <div className="stack tight"><span className="muted small">{L('Preview', 'Aperçu')}</span><Paper s={s} /></div>
  </div>
}

/** An illustration of the printed receipt with a made-up sale. */
function Paper({ s }: { s: Settings }): JSX.Element {
  const r = s.receipt, lang = r.lang
  const pick = (en: string, fr: string): string => (lang === 'fr' ? fr : en)
  const line: TicketLine = { id: '1', kind: 'service', itemId: null, name: lang === 'fr' ? 'Manucure au gel' : 'Gel manicure', qty: 1, unitCents: 4500, taxIds: s.taxes.map((t) => t.id), discount: null, staffId: null, note: '', giftCode: null }
  const t = priceTicket({ lines: [line], discount: null }, s.taxes)
  const row = (a: string, b: string, strong = false): JSX.Element => <div className={strong ? 'settings-paperrow total' : 'settings-paperrow'}><span>{a}</span><span>{b}</span></div>
  return <div className="settings-paper">
    <b>{s.store.name}</b>
    {[s.store.address, s.store.phone, s.store.website, r.header].filter(Boolean).map((x, i) => <p key={i}>{x}</p>)}
    <hr />
    {row(line.name, money(line.unitCents, lang))}
    <hr />
    {row(pick('Subtotal', 'Sous-total'), money(t.netCents, lang))}
    {t.taxes.map((x) => <div key={x.taxId}>{row(`${pick(x.name, x.nameFr)} ${rate(x.ratePpm, lang)}`, money(x.cents, lang))}</div>)}
    {row(pick('TOTAL', 'TOTAL'), money(t.totalCents, lang), true)}
    <hr />
    {s.taxes.filter((x) => x.number).map((x) => <p key={x.id}>{pick(x.name, x.nameFr)}: {x.number}</p>)}
    <p>{pick(r.footer, r.footerFr)}</p>
  </div>
}
