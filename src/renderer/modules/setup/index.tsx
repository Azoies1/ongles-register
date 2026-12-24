/** First-run wizard: one question per step. */
import { useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CircleCheck, FileInput, FilePlus2, Store } from 'lucide-react'
import { findRegion, type Country } from '@shared/regions'
import { rate } from '@shared/format'
import type { Lang, Profile, ProfileCategory, TaxRate } from '@shared/types'
import { boot, readableOn } from '@/lib/app'
import { attempt, call, useCall } from '@/lib/api'
import { getLang, L, setLang } from '@/lib/i18n'
import { Button, Field, Input, PinPad, Toggle } from '@/ui/kit'
import { Swatches } from '../settings/parts'
import { RegionPick, TaxAdvice, TaxRow } from '../settings/taxes'
import { autoLabel } from '../settings/updates'
import { emptyList, Prices, tidy } from './Prices'
import './style.css'

const STEPS = 7
const paint = (accent: string): void => {
  document.documentElement.style.setProperty('--accent', accent)
  document.documentElement.style.setProperty('--on-accent', readableOn(accent))
}

export function Setup(): JSX.Element {
  const { data: profiles, reload } = useCall('setup.profiles', undefined)
  const [step, setStep] = useState(1), [lang, set] = useState<Lang>(getLang()), [busy, setBusy] = useState(false)
  const [profileId, setProfileId] = useState('')
  const [store, setStore] = useState({ name: '', address: '', phone: '', website: '' }), [accent, setAccent] = useState('#0f6b5c')
  const [country, setCountry] = useState<Country>('CA'), [region, setRegion] = useState(''), [taxes, setTaxes] = useState<TaxRate[] | null>(null)
  const [list, setList] = useState<ProfileCategory[]>(emptyList), [auto, setAuto] = useState(false)
  const [owner, setOwner] = useState(''), [pin, setPin] = useState('')
  const profile = profiles?.find((p) => p.id === profileId)

  const pickRegion = (c: Country, code: string): void => { setCountry(c); setRegion(code); setTaxes(findRegion(code)?.region.taxes ?? null) }
  const fromFile = async (): Promise<void> => { const p = await attempt(call('setup.importProfile')); if (p) { reload(); choose(p) } }
  const choose = (p: Profile): void => {
    setProfileId(p.id)
    const s = p.settings.store ?? {}
    setStore({ name: s.name ?? '', address: s.address ?? '', phone: s.phone ?? '', website: s.website ?? '' })
    pickRegion(p.settings.store?.country ?? findRegion(p.province)?.country ?? 'CA', p.province ?? '')
    if (p.settings.taxes) setTaxes(p.settings.taxes)
    setList(p.categories.length ? p.categories : emptyList())
    const colour = p.settings.appearance?.accent ?? '#0f6b5c'
    setAccent(colour); paint(colour)
  }
  const ready = [true, !!profile, !!store.name.trim(), !!taxes, true, !!owner.trim() && !!pin, true][step - 1]
  const finish = async (): Promise<void> => {
    setBusy(true)
    const done = await attempt(call('setup.complete', {
      profileId, ownerName: owner.trim(), ownerPin: pin, importCatalog: true, categories: tidy(list),
      settings: {
        language: lang, store: { ...store, country, name: store.name.trim() }, appearance: { accent }, taxes: taxes ?? [], updates: { auto },
        ...(country === 'US' ? { sale: { cashRounding: false, methods: { etransfer: false } } } : {}),
        receipt: { lang: profile?.settings.receipt?.lang ?? lang }
      }
    }).then(() => true))
    if (done) await attempt(boot())
    setBusy(false)
  }

  return (
    <div className="setup">
      <header>
        <b>{L(`Step ${step} of ${STEPS}`, `Étape ${step} de ${STEPS}`)}</b>
        <div className="setup-bar">{Array.from({ length: STEPS }, (_, i) => <i key={i} className={i < step ? 'on' : ''} />)}</div>
      </header>
      <div className="setup-body">
        <div className={step === 5 ? 'setup-card wide' : 'setup-card'} key={step}>
          {step === 1 && <>
            <h1 className="center">Bienvenue · Welcome</h1>
            <p className="center muted">Choisissez votre langue · Choose your language</p>
            <div className="setup-lang">
              {(['en', 'fr'] as Lang[]).map((l) => <button type="button" key={l} className="setup-choice" aria-pressed={lang === l} onClick={() => { setLang(l); set(l) }}>
                <b>{l === 'en' ? 'English' : 'Français'}</b>{lang === l && <CircleCheck size={24} aria-hidden />}
              </button>)}
            </div>
            <div className="setup-intro">
              <h3>{L('This takes about 5 minutes. Good to have nearby:', 'Cela prend environ 5 minutes. À garder à portée :')}</h3>
              <ul><li>{L('your price list', 'votre liste de prix')}</li><li>{L('your tax registration numbers', 'vos numéros de taxes')}</li></ul>
              <p className="muted">{L('Not sure about something? Skip it. Everything can be changed later.', 'Un doute? Passez. Tout peut être changé plus tard.')}</p>
            </div>
          </>}
          {step === 2 && <>
            <h1>{L('What kind of store is this?', 'De quel type de commerce s’agit-il?')}</h1>
            <p className="muted">{L('This only fills in a starting list. You can change everything later.', 'Cela prépare seulement une liste de départ. Vous pourrez tout changer plus tard.')}</p>
            <div className="setup-profiles">
              {[...(profiles ?? [])].sort((a, b) => Number(!a.categories.length) - Number(!b.categories.length)).map((p) => {
                const blank = !p.categories.length, count = p.categories.reduce((n, c) => n + c.items.length, 0)
                return <button type="button" key={p.id} className="setup-choice column" aria-pressed={p.id === profileId} onClick={() => choose(p)}>
                  {blank ? <FilePlus2 size={32} aria-hidden /> : <Store size={32} aria-hidden />}
                  <b>{blank ? L('Start blank', 'Commencer à vide') : p.label}</b>
                  <span className="muted small">{blank ? L('No services yet: you add your own.', 'Aucun service : vous ajoutez les vôtres.') : L(`${p.categories.length} categories, ${count} services and products ready to use.`, `${p.categories.length} catégories, ${count} services et produits prêts à utiliser.`)}</span>
                </button>
              })}
            </div>
            <div className="center"><Button icon={FileInput} onClick={() => void fromFile()}>{L('I have a store file', 'J’ai un fichier de commerce')}</Button></div>
          </>}
          {step === 3 && <>
            <h1>{L('Your store', 'Votre commerce')}</h1>
            <div className="setup-split">
              <div className="stack">
                <Field label={L('Store name', 'Nom du commerce')}><Input autoFocus value={store.name} onChange={(e) => setStore({ ...store, name: e.target.value })} /></Field>
                <Field label={L('Address', 'Adresse')}><Input value={store.address} onChange={(e) => setStore({ ...store, address: e.target.value })} /></Field>
                <div className="cols-2">
                  <Field label={L('Phone', 'Téléphone')}><Input value={store.phone} onChange={(e) => setStore({ ...store, phone: e.target.value })} /></Field>
                  <Field label={L('Website', 'Site Web')}><Input value={store.website} onChange={(e) => setStore({ ...store, website: e.target.value })} /></Field>
                </div>
                <div className="stack tight"><span className="field-label">{L('Your colour', 'Votre couleur')}</span><Swatches label={L('Your colour', 'Votre couleur')} value={accent} onChange={(c) => { setAccent(c); paint(c) }} /></div>
              </div>
              <div className="setup-preview" aria-hidden>
                <span className="muted small">{L('Preview', 'Aperçu')}</span>
                <div className="setup-preview-head"><b>{store.name || L('Store name', 'Nom du commerce')}</b></div>
                <div className="setup-preview-body">
                  <span>{store.address}</span><span>{store.phone}</span><span>{store.website}</span>
                  <span className="btn primary block">{L('Take payment', 'Encaisser')}</span>
                </div>
              </div>
            </div>
          </>}
          {step === 4 && <>
            <h1>{L('Where is the store?', 'Où se trouve le commerce?')}</h1>
            <p className="muted">{L('This sets the currency and the usual sales taxes.', 'Cela détermine la devise et les taxes de vente habituelles.')}</p>
            <RegionPick country={country} region={region} onPick={pickRegion} />
            {taxes && !taxes.length && <div className="notice">{L('No sales tax here. Nothing will be added to sales.', 'Aucune taxe de vente ici. Rien ne sera ajouté aux ventes.')}</div>}
            {taxes?.map((t) => <TaxRow key={`${region}-${t.id}`} tax={t} onChange={(p) => setTaxes((now) => now && now.map((x) => (x.id === t.id ? { ...x, ...p } : x)))} />)}
            {!!taxes?.length && <TaxAdvice country={country} />}
          </>}
          {step === 5 && <Prices list={list} onChange={setList} />}
          {step === 6 && <Owner name={owner} setName={setOwner} pin={pin} setPin={setPin} />}
          {step === 7 && <>
            <h1>{L('Ready!', 'C’est prêt!')}</h1>
            <table className="table"><tbody>
              <tr><th>{L('Store', 'Commerce')}</th><td>{store.name}</td></tr>
              <tr><th>{L('Services and products', 'Services et produits')}</th><td>{tidy(list).reduce((n, c) => n + c.items.length, 0)}</td></tr>
              <tr><th>{L('Taxes', 'Taxes')}</th><td>{taxes?.length ? taxes.map((t) => `${L(t.name, t.nameFr)} ${rate(t.ratePpm)}`).join(' + ') : L('None', 'Aucune')}</td></tr>
              <tr><th>{L('Owner', 'Propriétaire')}</th><td>{owner}</td></tr>
            </tbody></table>
            <div className="panel"><Toggle {...autoLabel()} on={auto} onChange={setAuto} /></div>
            <p className="notice">{L('The receipt printer, the card terminal and the appointments are set up later, in Settings. The register works without them.', 'L’imprimante à reçus, le terminal de paiement et les rendez-vous se configurent plus tard, dans les Réglages. La caisse fonctionne sans eux.')}</p>
          </>}
        </div>
      </div>
      <footer>
        {step > 1 ? <Button big icon={ArrowLeft} onClick={() => setStep(step - 1)}>{L('Back', 'Retour')}</Button> : <span />}
        {step === 6 && !pin ? <span className="muted setup-hint">{L('Choose a PIN to continue', 'Choisissez un NIP pour continuer')}</span> : step < STEPS
          ? <Button big kind="primary" disabled={!ready} onClick={() => setStep(step + 1)}>{L('Next', 'Suivant')} <ArrowRight size={20} aria-hidden /></Button>
          : <Button big kind="primary" icon={Check} busy={busy} onClick={() => void finish()}>{L('Start using the register', 'Commencer à utiliser la caisse')}</Button>}
      </footer>
    </div>
  )
}

function Owner({ name, setName, pin, setPin }: { name: string; setName: (v: string) => void; pin: string; setPin: (v: string) => void }): JSX.Element {
  const [first, setFirst] = useState(''), [typed, setTyped] = useState(''), [error, setError] = useState('')
  const enter = (): void => {
    if (!first) { setFirst(typed); setTyped('') } else if (typed === first) { setPin(typed); setTyped(''); setFirst('') } else {
      setFirst(''); setTyped(''); setError(L('The two PINs were different. Start again.', 'Les deux NIP sont différents. Recommencez.'))
    }
  }
  return <>
    <h1>{L('Who is the owner?', 'Qui est le propriétaire?')}</h1>
    <div className="setup-split even">
      <div className="stack">
        <Field label={L('Your name', 'Votre nom')}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <p className="muted">{L('You will type a PIN (4 to 6 digits) to open the register. Choose one you will remember, and keep it to yourself.', 'Vous entrerez un NIP (4 à 6 chiffres) pour ouvrir la caisse. Choisissez-en un facile à retenir et gardez-le pour vous.')}</p>
      </div>
      <div className="setup-pin">
        {pin ? <div className="stack center">
          <CircleCheck size={48} className="good-text" aria-hidden />
          <h2>{L('PIN saved', 'NIP enregistré')}</h2>
          <Button onClick={() => setPin('')}>{L('Choose another PIN', 'Choisir un autre NIP')}</Button>
        </div> : <>
          <h3 className="center">{first ? L('Type the same PIN again', 'Entrez le même NIP encore une fois') : L('Choose your PIN', 'Choisissez votre NIP')}</h3>
          <PinPad value={typed} onChange={(v) => { setTyped(v); if (v) setError('') }} onEnter={enter} error={error} />
        </>}
      </div>
    </div>
  </>
}
