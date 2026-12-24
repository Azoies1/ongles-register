import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Banknote, CreditCard, Gift, Send, Smartphone, Split, Trash2, Wallet, type LucideIcon } from 'lucide-react'
import { roundCash } from '@shared/pricing'
import type { Checkout as State, Payment, PaymentMethod, TerminalAttempt } from '@shared/types'
import { Button, Field, Input, Keypad, Modal, MoneyInput } from '@/ui/kit'
import { useSettings } from '@/lib/app'
import { attempt as tryIt, call, useEvent } from '@/lib/api'
import { $, L } from '@/lib/i18n'
import { completed, live, reg } from './state'

export const methodName = (m: PaymentMethod): string =>
  ({ cash: L('Cash', 'Comptant'), card: L('Card', 'Carte'), giftcard: L('Gift card', 'Carte-cadeau'), etransfer: L('E-transfer', 'Virement Interac'), other: L('Other', 'Autre') })[m]
const icons: Record<PaymentMethod, LucideIcon> = { cash: Banknote, card: CreditCard, giftcard: Gift, etransfer: Smartphone, other: Wallet }
type Stage = 'customTip' | 'method' | 'split' | PaymentMethod
type Pay = { method: PaymentMethod; amountCents: number; tipCents: number; tenderedCents?: number; reference?: string; giftCode?: string }

export function Checkout({ ticketId }: { ticketId: string }): JSX.Element {
  const settings = useSettings()
  const co = reg.use((s) => s.co)
  const [tip, setTip] = useState<number | null>(null)
  const [stage, setStage] = useState<Stage>('method')
  /** split: how many parts are left, or one typed amount */
  const [split, setSplit] = useState<{ parts: number } | { cents: number } | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [byHand, setByHand] = useState(false)
  const [removing, setRemoving] = useState<Payment | null>(null)
  const [failed, setFailed] = useState(false)
  const busy = useRef(false)

  const put = (next: State): void => { if (reg.get().ticket.id === next.ticket.id) reg.set({ co: next }) }
  const refresh = async (): Promise<void> => { const c = await tryIt(call('checkout.get', { ticketId })); if (c) put(c) }
  const close = (): void => reg.set({ paying: false })

  const baseCents = useMemo(() => (co ? co.totals.lines.reduce((a, t) => (co.ticket.lines.find((l) => l.id === t.lineId)?.kind === 'giftcard' ? a : a + t.netCents), 0) : 0), [co])
  const tipsOn = settings.tips.enabled && baseCents > 0

  useEffect(() => {
    void (async () => {
      const c = await tryIt(call('checkout.get', { ticketId }))
      if (!c) return close()
      put(c)
    })()
    // eslint-disable-next-line
  }, [ticketId])

  useEvent('attempt', (a) => { if (a.ticketId === ticketId) void refresh() })
  const waiting = live(co)
  // In case a message from the terminal is missed, look again now and then.
  useEffect(() => { if (!waiting) return; const t = setInterval(() => void refresh(), 3000); return () => clearInterval(t) }, [waiting])

  /** A payment arrived (typed here, or approved on the terminal): move on to what is left. */
  const count = co?.ticket.id === ticketId ? co.payments.length : null
  const seen = useRef(count)
  useEffect(() => {
    const before = seen.current
    seen.current = count
    if (before === null || count === null || count <= before) return
    setSplit((s) => (s && 'parts' in s && s.parts > 2 ? { parts: s.parts - 1 } : null))
    setByHand(false)
    setStage('method')
    // the customer may have chosen a different tip on the terminal: that one is final
    if (co!.payments[count - 1].attemptId) setTip(co!.tipCents)
  }, [count])

  /** Fully paid: finish the sale by itself. */
  const finish = async (): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setFailed(false)
    const r = await tryIt(call('checkout.complete', { ticketId }))
    busy.current = false
    if (r) completed(r.sale, r.changeCents)
    else { setFailed(true); await refresh() }
  }
  const settled = !!co && co.ticket.id === ticketId && co.payments.length > 0 && co.dueCents === 0 && !waiting
  useEffect(() => { if (settled) void finish() }, [settled])

  if (!co || co.ticket.id !== ticketId) return <Modal title={L('Payment', 'Paiement')} onClose={close} size="l"><p className="muted">{L('One moment…', 'Un instant…')}</p></Modal>

  const due = Math.max(0, co.dueCents)
  const pendingTip = Math.max(0, (tip ?? 0) - co.tipCents)
  const amount = !split ? due : 'cents' in split ? Math.min(split.cents, due) : split.parts <= 1 ? due : Math.round(due / split.parts)
  const manual = settings.terminal.provider === 'manual'
  const att = co.attempt
  const failedAttempt = att && att.id !== dismissed && ['declined', 'cancelled', 'failed'].includes(att.status) ? att : null

  const pay = async (p: Pay): Promise<void> => {
    if (busy.current) return
    busy.current = true
    const next = await tryIt(call('checkout.pay', { ticketId, ...p }))
    busy.current = false
    if (!next) return
    put(next)
  }
  const sendToTerminal = async (): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setDismissed(null)
    setStage('card')
    const next = await tryIt(call('checkout.terminalStart', { ticketId, amountCents: amount, tipCents: pendingTip }))
    busy.current = false
    if (next) put(next)
    else setByHand(true)
  }
  const choose = (m: PaymentMethod): void => {
    setByHand(false)
    if (m === 'card' && !manual) return void sendToTerminal()
    setStage(m)
  }
  const back = (): void => { setByHand(false); setDismissed(att?.id ?? null); setStage('method') }

  let body: ReactNode
  if (waiting) body = <Terminal key={att!.id} attempt={att!} onUpdate={put} />
  else if (co.dueCents === 0) {
    body = co.payments.length ? (
      <Center title={L('Paid in full', 'Entièrement payé')}>
        <Button big kind="primary" busy={!failed} onClick={() => void finish()}>{L('Finish the sale', 'Terminer la vente')}</Button>
      </Center>
    ) : (
      <Center title={L('Nothing to pay', 'Rien à payer')}><Button big kind="primary" onClick={() => void finish()}>{L('Finish — nothing to pay', 'Terminer — rien à payer')}</Button></Center>
    )
  } else if (failedAttempt && stage === 'card' && !byHand) {
    const declined = failedAttempt.status === 'declined'
    body = (
      <Center title={declined ? L('Card declined', 'Carte refusée') : failedAttempt.status === 'cancelled' ? L('Payment cancelled', 'Paiement annulé') : L('The terminal did not get it', 'Le terminal n’a rien reçu')} tone="bad">
        <p>{failedAttempt.message || L('Nothing was charged.', 'Rien n’a été débité.')}</p>
        <Button big block kind="primary" onClick={() => void sendToTerminal()}>{L(`Try again — ${$(amount + pendingTip)}`, `Réessayer — ${$(amount + pendingTip)}`)}</Button>
        <Button big block onClick={back}>{L('Pay another way', 'Payer autrement')}</Button>
        <Button big block kind="quiet" onClick={() => setByHand(true)}>{L('Type it on the terminal myself', 'Taper le montant moi-même sur le terminal')}</Button>
      </Center>
    )
  } else if (stage === 'customTip') body = <CustomTip initial={tip ?? 0} onDone={(c) => { setTip(c); setStage('method') }} onBack={() => setStage('method')} />
  else if (stage === 'split') body = <SplitStage due={due} onBack={() => setStage('method')} onPick={(s) => { setSplit(s); setStage('method') }} />
  else if (stage === 'cash') body = <Cash amount={amount} tip={pendingTip} onBack={back} onPay={(tendered) => void pay({ method: 'cash', amountCents: amount, tipCents: pendingTip, tenderedCents: tendered })} />
  else if (stage === 'card' && (manual || byHand)) body = (
    <Center title={L('Type this amount on the card terminal', 'Tapez ce montant sur le terminal')} onBack={back}>
      <output className="register-huge">{$(amount + pendingTip)}</output>
      {pendingTip > 0 && <p className="muted">{L(`Includes a ${$(pendingTip)} tip. Do not add it again on the terminal.`, `Comprend un pourboire de ${$(pendingTip)}. Ne l’ajoutez pas une deuxième fois sur le terminal.`)}</p>}
      <p>{L('Then look at the terminal and press what it says.', 'Regardez ensuite le terminal et appuyez sur son résultat.')}</p>
      <div className="cols-2 register-wide">
        <Button big onClick={back}>{L('Declined — try again', 'Refusée — réessayer')}</Button>
        <Button big kind="primary" onClick={() => void pay({ method: 'card', amountCents: amount, tipCents: pendingTip })}>{L('Approved', 'Approuvée')}</Button>
      </div>
    </Center>
  )
  else if (stage === 'card') body = <Center title={L('Sending to the terminal…', 'Envoi au terminal…')}><Button onClick={back}>{L('Back', 'Retour')}</Button></Center>
  else if (stage === 'giftcard') body = <GiftPay due={amount} tip={pendingTip} onBack={back} onPay={(giftCode, amountCents, tipCents) => void pay({ method: 'giftcard', giftCode, amountCents, tipCents })} />
  else if (stage === 'etransfer' || stage === 'other') body = <Simple method={stage} total={amount + pendingTip} onBack={back} onPay={(reference) => void pay({ method: stage, amountCents: amount, tipCents: pendingTip, reference })} />
  else {
    const gifting = co.ticket.lines.some((l) => l.kind === 'giftcard')
    const otherTip = pendingTip > 0 && !settings.tips.presets.some((p) => Math.round((baseCents * p) / 100) === pendingTip)
    const methods = (['card', 'cash', 'giftcard', 'etransfer', 'other'] as const).filter((m) => settings.sale.methods[m] && !(m === 'giftcard' && gifting))
    body = (
      <div className="stack register-methods-stage">
        <h3 className="register-stage-title">{L('How is the customer paying?', 'Comment le client paie-t-il ?')}</h3>
        {split && <div className="notice row between"><b>{'parts' in split ? L(`Split: ${$(amount + pendingTip)} now, ${split.parts} payments left`, `Partage : ${$(amount + pendingTip)} maintenant, ${split.parts} paiements restants`) : L(`Next payment: ${$(amount + pendingTip)}`, `Prochain paiement : ${$(amount + pendingTip)}`)}</b><Button onClick={() => setSplit(null)}>{L('Cancel split', 'Annuler le partage')}</Button></div>}
        {tipsOn && !co.tipCents && (
          <div className="register-tiprow" role="group" aria-label={L('Tip', 'Pourboire')}>
            <span>{L('Tip', 'Pourboire')}</span>
            <button type="button" aria-pressed={!pendingTip} onClick={() => setTip(0)}><b>{L('No tip', 'Aucun')}</b></button>
            {settings.tips.presets.map((p) => { const c = Math.round((baseCents * p) / 100); return <button type="button" key={p} aria-pressed={pendingTip > 0 && pendingTip === c} onClick={() => setTip(c)}><b>{p}%</b><small className="num">{$(c)}</small></button> })}
            <button type="button" aria-pressed={otherTip} onClick={() => setStage('customTip')}><b>{L('Other', 'Autre')}</b>{otherTip && <small className="num">{$(pendingTip)}</small>}</button>
          </div>
        )}
        {!manual && tipsOn && !pendingTip && <p className="muted small">{L('For a card, the tip can also be chosen on the terminal.', 'Avec une carte, le pourboire peut aussi être choisi sur le terminal.')}</p>}
        <div className="register-methods">
          {methods.map((m) => { const Icon = icons[m]; return <button type="button" key={m} onClick={() => choose(m)}><Icon size={32} aria-hidden />{methodName(m)}</button> })}
        </div>
        <div className="row wrap">
          <Button big icon={Split} onClick={() => setStage('split')}>{L('Split payment', 'Partager le paiement')}</Button>
        </div>
      </div>
    )
  }

  const tipShown = waiting ? co.tipCents + att!.tipCents : co.tipCents + pendingTip
  return (
    <Modal title={L('Payment', 'Paiement')} onClose={waiting ? undefined : close} size="l">
      <div className="register-checkout">
        <div className="register-summary">
          <dl className="num">
            <div><dt>Total</dt><dd>{$(co.totals.totalCents)}</dd></div>
            {tipShown > 0 && <div><dt>{L('Tip', 'Pourboire')}</dt><dd>{$(tipShown)}</dd></div>}
            {co.paidCents + co.tipCents > 0 && <div><dt>{L('Paid', 'Payé')}</dt><dd>{$(co.paidCents + co.tipCents)}</dd></div>}
            <div className="register-remaining"><dt>{L('Remaining', 'À payer')}</dt><dd>{$(due + (waiting ? att!.tipCents : pendingTip))}</dd></div>
          </dl>
          {co.payments.length > 0 && (
            <ul>
              {co.payments.map((p) => (
                <li key={p.id}>
                  <span><b>{methodName(p.method)}</b><small>{p.cardLast4 ? `•••• ${p.cardLast4}` : p.giftCode ?? ''}</small></span>
                  <b className="num">{$(p.amountCents + p.tipCents)}</b>
                  <Button kind="quiet" icon={Trash2} disabled={waiting} aria-label={L(`Remove ${methodName(p.method)} payment`, `Retirer le paiement : ${methodName(p.method)}`)} onClick={() => setRemoving(p)} />
                </li>
              ))}
            </ul>
          )}
          {!waiting && stage === 'method' && <Button block icon={ArrowLeft} onClick={close}>{L('Back to the ticket', 'Retour à la facture')}</Button>}
        </div>
        <div className="register-stage">{body}</div>
      </div>
      {removing && <RemovePayment payment={removing} onClose={() => setRemoving(null)} onRemove={async (reason) => { const next = await tryIt(call('checkout.unpay', { ticketId, paymentId: removing.id, reason })); if (next) { put(next); setRemoving(null); setStage('method'); setFailed(false) } }} />}
    </Modal>
  )
}

/** After a step changes, keyboard and screen readers continue from its title, not from the top of the page. */
const focusTitle = (el: HTMLElement | null): void => { if (el && (document.activeElement === document.body || document.activeElement?.classList.contains('modal'))) el.focus() }
function Center({ title, children, tone, onBack }: { title: string; children?: ReactNode; tone?: 'bad' | 'warn'; onBack?: () => void }): JSX.Element {
  return (
    <div className="register-center">
      {onBack && <Button kind="quiet" icon={ArrowLeft} className="register-back" onClick={onBack}>{L('Back', 'Retour')}</Button>}
      <h3 className={`register-stage-title ${tone ?? ''}`} tabIndex={-1} ref={focusTitle}>{title}</h3>
      {children}
    </div>
  )
}

function CustomTip({ initial, onDone, onBack }: { initial: number; onDone: (c: number) => void; onBack: () => void }): JSX.Element {
  const [c, setC] = useState(initial)
  return (
    <Center title={L('Tip amount', 'Montant du pourboire')} onBack={onBack}>
      <Keypad value={c} onChange={setC} onEnter={() => onDone(c)} />
      <Button big kind="primary" onClick={() => onDone(c)}>{L(`Add ${$(c)} tip`, `Ajouter ${$(c)} de pourboire`)}</Button>
    </Center>
  )
}

function SplitStage({ due, onPick, onBack }: { due: number; onPick: (s: { parts: number } | { cents: number }) => void; onBack: () => void }): JSX.Element {
  const [c, setC] = useState(0)
  const ok = c > 0 && c <= due
  return (
    <Center title={L('Split payment', 'Partager le paiement')} onBack={onBack}>
      <div className="register-tips">
        {[2, 3, 4].map((n) => <button type="button" key={n} onClick={() => onPick({ parts: n })}><b>{L(`In ${n}`, `En ${n}`)}</b><span className="num">{$(Math.round(due / n))}</span></button>)}
      </div>
      <p className="muted">{L('Or type the amount of the next payment', 'Ou entrez le montant du prochain paiement')}</p>
      <Keypad value={c} onChange={setC} onEnter={() => ok && onPick({ cents: c })} />
      <Button big kind="primary" disabled={!ok} onClick={() => onPick({ cents: c })}>{c > due ? L(`Only ${$(due)} is left`, `Il reste seulement ${$(due)}`) : !c ? L('Type an amount', 'Entrez un montant') : L(`Take ${$(c)} next`, `Encaisser ${$(c)} ensuite`)}</Button>
    </Center>
  )
}

function Cash({ amount, tip, onPay, onBack }: { amount: number; tip: number; onPay: (tendered: number) => void; onBack: () => void }): JSX.Element {
  const { cashRounding, quickCash } = useSettings().sale
  const need = roundCash(amount + tip, cashRounding)
  const [got, setGot] = useState(0)
  const enough = got >= need && got > 0
  // the store's usual bills, plus the next round amounts a customer is likely to hand over
  const bills = [...new Set([...quickCash, ...[500, 2000, 5000, 10000].map((step) => Math.ceil(need / step) * step)])].filter((b) => b > need).sort((a, b) => a - b).slice(0, 4)
  const ok = (): void => { if (enough) onPay(got) }
  return (
    <div className="register-cash">
      <div className="stack">
        <Button kind="quiet" icon={ArrowLeft} className="register-back" onClick={onBack}>{L('Back', 'Retour')}</Button>
        <div><span className="muted">{L('Cash to collect', 'Comptant à recevoir')}</span><output className="register-big">{$(need)}</output>{need !== amount + tip && <span className="muted">{L(`${$(amount + tip)}, rounded to 5¢ for cash`, `${$(amount + tip)}, arrondi à 5 ¢ pour le comptant`)}</span>}</div>
        <div className="register-quick" role="group" aria-label={L('What did the customer give?', 'Qu’a donné le client ?')}>
          <button type="button" onClick={() => onPay(need)}><b>{L('Exact amount', 'Montant exact')}</b><small>{L('No change to give', 'Rien à rendre')}</small></button>
          {bills.map((b) => <button type="button" key={b} onClick={() => onPay(b)}><b className="num">{$(b)}</b><small className="num">{L(`Change ${$(b - need)}`, `Rendre ${$(b - need)}`)}</small></button>)}
        </div>
        <div className={`register-change ${enough ? 'ready' : ''}`} role="status">
          <span>{!got || enough ? L('Change', 'Monnaie à rendre') : L('Still missing', 'Il manque')}</span>
          <output>{$(!got ? 0 : enough ? got - need : need - got)}</output>
        </div>
      </div>
      <div className="stack">
        <span className="muted center">{L('Or type what you received', 'Ou entrez ce que vous avez reçu')}</span>
        <Keypad value={got} onChange={setGot} onEnter={ok} />
        <Button big block kind="primary" disabled={!enough} onClick={ok}>{L('Finish cash sale', 'Terminer la vente comptant')}</Button>
      </div>
    </div>
  )
}

function GiftPay({ due, tip, onPay, onBack }: { due: number; tip: number; onPay: (code: string, amount: number, tip: number) => void; onBack: () => void }): JSX.Element {
  const [code, setCode] = useState('')
  const [card, setCard] = useState<{ code: string; balanceCents: number; active: boolean } | null>(null)
  const [missing, setMissing] = useState(false)
  const look = async (): Promise<void> => {
    if (!code.trim()) return
    const r = await tryIt(call('giftcards.get', { code: code.trim() }))
    if (r === undefined) return
    setCard(r?.card ?? null); setMissing(!r)
  }
  const amount = card ? Math.min(card.balanceCents, due) : 0
  const tipPart = card ? Math.min(tip, card.balanceCents - amount) : 0
  const usable = !!card?.active && amount + tipPart > 0
  return (
    <Center title={L('Gift card', 'Carte-cadeau')} onBack={onBack}>
      <form className="register-code" onSubmit={(e) => { e.preventDefault(); void look() }}>
        <Field label={L('Scan the card or type its number', 'Balayez la carte ou tapez son numéro')}><Input autoFocus value={code} onChange={(e) => { setCode(e.target.value); setCard(null); setMissing(false) }} /></Field>
        <Button big type="submit" disabled={!code.trim()}>{L('Check', 'Vérifier')}</Button>
      </form>
      {missing && <p className="notice bad" role="alert">{L('No gift card has this number. Check it and try again.', 'Aucune carte-cadeau n’a ce numéro. Vérifiez-le et réessayez.')}</p>}
      {card && <p className="register-balance">{L('On this card', 'Sur cette carte')} <b className="num">{$(card.balanceCents)}</b></p>}
      {card && !usable && <p className="notice warn">{L('This card has nothing left. Choose another way to pay.', 'Cette carte est vide. Choisissez un autre mode de paiement.')}</p>}
      {card && usable && (
        <>
          <Button big kind="primary" onClick={() => onPay(card.code, amount, tipPart)}>{L(`Pay ${$(amount + tipPart)} with this card`, `Payer ${$(amount + tipPart)} avec cette carte`)}</Button>
          {amount + tipPart < due + tip && <p className="muted">{L(`${$(due + tip - amount - tipPart)} will be left to pay another way.`, `Il restera ${$(due + tip - amount - tipPart)} à payer autrement.`)}</p>}
        </>
      )}
    </Center>
  )
}

function Simple({ method, total, onPay, onBack }: { method: 'etransfer' | 'other'; total: number; onPay: (reference: string) => void; onBack: () => void }): JSX.Element {
  const [ref, setRef] = useState('')
  return (
    <Center title={method === 'etransfer' ? L('Did the e-transfer arrive?', 'Le virement est-il arrivé ?') : L('Did you receive the payment?', 'Avez-vous reçu le paiement ?')} onBack={onBack}>
      <output className="register-huge">{$(total)}</output>
      <form className="register-code" onSubmit={(e) => { e.preventDefault(); onPay(ref) }}>
        <Field label={L('Note (optional)', 'Note (facultatif)')}><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder={method === 'etransfer' ? L('Reference number', 'Numéro de référence') : L('Cheque, voucher…', 'Chèque, bon…')} /></Field>
        <Button big type="submit" kind="primary" icon={Send}>{L('Yes, received', 'Oui, reçu')}</Button>
      </form>
    </Center>
  )
}

function Terminal({ attempt: a, onUpdate }: { attempt: TerminalAttempt; onUpdate: (c: State) => void }): JSX.Element {
  const [slow, setSlow] = useState(() => Date.now() - Date.parse(a.createdAt) > 20_000)
  const [manual, setManual] = useState(false)
  const [tip, setTip] = useState<number | null>(a.tipCents)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (slow) return; const t = setTimeout(() => setSlow(true), 20_000); return () => clearTimeout(t) }, [slow])
  const run = async (p: Promise<State>): Promise<void> => { setBusy(true); const c = await tryIt(p); setBusy(false); if (c) onUpdate(c) }
  const resolve = (outcome: 'approved' | 'declined'): void => void run(call('checkout.terminalResolve', { attemptId: a.id, outcome, ...(outcome === 'approved' ? { tipCents: tip ?? 0 } : {}) }))
  const total = a.amountCents + a.tipCents

  if (a.status !== 'unknown' && !manual) return (
    <Center title={a.status === 'sending' ? L('Sending to the terminal…', 'Envoi au terminal…') : L('Customer: tap or insert card on the terminal', 'Client : approchez ou insérez la carte sur le terminal')}>
      <output className="register-huge">{$(total)}</output>
      <p className="register-wait" role="status">{L('Waiting for the terminal…', 'En attente du terminal…')}</p>
      {slow && <Button big onClick={() => setManual(true)}>{L('Internet problem? Do it by hand', 'Problème d’Internet ? Vérifier moi-même')}</Button>}
    </Center>
  )
  return (
    <Center title={L('We lost contact with the terminal', 'Le contact avec le terminal est perdu')} tone="warn">
      <p className="register-ask">{L('Look at its screen (or its receipt). Did it say APPROVED?', 'Regardez son écran (ou son reçu). Est-ce écrit APPROUVÉ ?')}</p>
      <output className="register-big">{$(total)}</output>
      <p className="muted">{L('Do not charge the card again until you have checked. This is how we avoid charging twice.', 'Ne débitez pas la carte de nouveau avant d’avoir vérifié. C’est ainsi qu’on évite de faire payer deux fois.')}</p>
      <label className="register-sliptip"><span>{L('Tip shown on the slip', 'Pourboire indiqué sur le reçu')}</span><MoneyInput value={tip} onChange={setTip} /></label>
      <div className="cols-2 register-wide">
        <Button big disabled={busy} onClick={() => resolve('declined')}>{L('No, it was declined or cancelled', 'Non, refusé ou annulé')}</Button>
        <Button big kind="primary" disabled={busy} onClick={() => resolve('approved')}>{L('Yes, approved', 'Oui, approuvé')}</Button>
      </div>
      <Button kind="quiet" busy={busy} onClick={() => { setManual(false); void run(call('checkout.terminalCheck', { attemptId: a.id })) }}>{L('Check again', 'Vérifier de nouveau')}</Button>
    </Center>
  )
}

function RemovePayment({ payment: p, onRemove, onClose }: { payment: Payment; onRemove: (reason: string) => void; onClose: () => void }): JSX.Element {
  const card = p.method === 'card'
  const [reason, setReason] = useState('')
  const reasons = [L('Wrong amount', 'Mauvais montant'), L('Customer changed how to pay', 'Le client change de mode de paiement'), L('Entered by mistake', 'Saisi par erreur')]
  const total = p.amountCents + p.tipCents
  return (
    <Modal title={L(`Remove ${methodName(p.method)} ${$(total)}?`, `Retirer ${methodName(p.method)} ${$(total)} ?`)} onClose={onClose} footer={<>
      <Button big onClick={onClose}>{L('Keep it', 'Le garder')}</Button>
      <Button big kind="danger" disabled={card && !reason.trim()} onClick={() => onRemove(reason.trim() || L('Removed at checkout', 'Retiré à la caisse'))}>{L('Remove payment', 'Retirer le paiement')}</Button>
    </>}>
      <p className={card ? 'notice warn' : ''}>{card ? L('First cancel (void) this payment on the card terminal. The register cannot give the money back by itself.', 'Annulez d’abord ce paiement sur le terminal. La caisse ne peut pas rembourser par elle-même.')
        : p.method === 'cash' ? L(`Give ${$(total + p.roundingCents)} back to the customer.`, `Rendez ${$(total + p.roundingCents)} au client.`)
          : p.method === 'giftcard' ? L('The money goes back onto the gift card.', 'L’argent retourne sur la carte-cadeau.') : L('This payment will not count.', 'Ce paiement ne comptera pas.')}</p>
      {card && <div className="register-chips">{reasons.map((r) => <button type="button" key={r} aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}</div>}
      {card && <Field label={L('Why are you removing it?', 'Pourquoi le retirez-vous ?')}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
    </Modal>
  )
}
