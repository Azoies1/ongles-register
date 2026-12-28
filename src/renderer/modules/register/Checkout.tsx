import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Banknote, CreditCard, Gift, Send, Smartphone, Split, Trash2, Wallet, type LucideIcon } from 'lucide-react'
import { cashPart, roundCash } from '@shared/pricing'
import type { Checkout as State, Payment, PaymentMethod, TerminalAttempt } from '@shared/types'
import { Button, Field, Input, Keypad, Modal } from '@/ui/kit'
import { app, useSettings } from '@/lib/app'
import { toast } from '@/ui/overlays'
import { attempt as tryIt, call, useEvent } from '@/lib/api'
import { $, L } from '@/lib/i18n'
import { completed, live, reg } from './state'

export const methodName = (m: PaymentMethod): string =>
  ({ cash: L('Cash', 'Comptant'), card: L('Card', 'Carte'), giftcard: L('Gift card', 'Carte-cadeau'), etransfer: L('E-transfer', 'Virement Interac'), other: L('Other', 'Autre') })[m]
const icons: Record<PaymentMethod, LucideIcon> = { cash: Banknote, card: CreditCard, giftcard: Gift, etransfer: Smartphone, other: Wallet }
type Stage = 'customTip' | 'method' | 'split' | PaymentMethod
type Pay = { method: PaymentMethod; amountCents: number; tipCents: number; tenderedCents?: number; reference?: string; giftCode?: string }

export function Checkout({ ticketId }: { ticketId: string }): JSX.Element {
  const settings = useSettings(), practice = app.use((s) => s.practice)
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
  if (waiting) body = <Terminal key={att!.id} attempt={att!} onUpdate={put} onCancelled={back} />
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
      <Center title={declined ? L('Card declined', 'Carte refusée') : failedAttempt.status === 'cancelled' ? L('Payment cancelled', 'Paiement annulé') : L('Not sent to the terminal', 'Non envoyé au terminal')} tone="bad">
        {failedAttempt.status === 'failed' && failedAttempt.message && <p>{failedAttempt.message}</p>}
        <Button big block kind="primary" onClick={() => void sendToTerminal()}>{L(`Try again — ${$(amount + pendingTip)}`, `Réessayer — ${$(amount + pendingTip)}`)}</Button>
        <Button big block onClick={back}>{L('Pay another way', 'Payer autrement')}</Button>
        {failedAttempt.status === 'failed' && <Button big block kind="quiet" onClick={() => setByHand(true)}>{L('Type it on the terminal', 'Taper le montant sur le terminal')}</Button>}
      </Center>
    )
  } else if (stage === 'customTip') body = <CustomTip initial={tip ?? 0} onDone={(c) => { setTip(c); setStage('method') }} onBack={() => setStage('method')} />
  else if (stage === 'split') body = <SplitStage due={due} onBack={() => setStage('method')} onPick={(s) => { setSplit(s); setStage('method') }} />
  else if (stage === 'cash') body = <Cash amount={amount} tip={pendingTip} onBack={back} onPay={(tendered) => void pay({ method: 'cash', amountCents: cashPart(amount, pendingTip, due, settings.sale.cashRounding), tipCents: pendingTip, tenderedCents: tendered })} />
  else if (stage === 'card' && (manual || byHand)) body = (
    <Center title={L('Type this on the terminal', 'Tapez ce montant sur le terminal')} onBack={back}>
      <output className="register-huge">{$(amount + pendingTip)}</output>
      {pendingTip > 0 && <p className="muted">{L('Tip included. Don’t add it again.', 'Pourboire compris. Ne l’ajoutez pas de nouveau.')}</p>}
      <div className="cols-2 register-wide">
        <Button big onClick={back}>{L('Declined', 'Refusée')}</Button>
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
    <Modal title={practice ? L('Practice payment', 'Paiement de pratique') : L('Payment', 'Paiement')} onClose={waiting ? undefined : close} size="l">
      <div className="register-checkout">
        <div className={`register-summary ${stage === 'cash' && !waiting && due > 0 ? 'calm' : ''}`}>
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
        <div className="register-stage">{practice && <p className="register-practice">{L('Practice: no card is charged', 'Pratique : aucune carte n’est débitée')}</p>}{body}</div>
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
  // after a bill is picked, Enter means "Done", so the bill does not keep the focus
  const label = (cents: number): string => $(cents).replace(/[.,]00(?!\d)/, '')
  return (
    <div className="register-cash">
      <div className="stack">
        <Button kind="quiet" icon={ArrowLeft} className="register-back" onClick={onBack}>{L('Back', 'Retour')}</Button>
        <div><span className="muted">{L('Cash to collect', 'Comptant à recevoir')}</span><output className="register-huge">{$(need)}</output></div>
        <div className={`register-change ${enough ? 'ready' : ''}`} role="status">
          {got > 0 && <><span>{enough ? L('Change', 'Monnaie à rendre') : L('Still missing', 'Il manque')}</span><output className="register-huge">{$(Math.abs(got - need))}</output></>}
        </div>
      </div>
      <div className="stack">
        <div className="register-quick" role="group" aria-label={L('What did the customer give?', 'Qu’a donné le client ?')}>
          {bills.map((b) => <button type="button" className="num" key={b} aria-pressed={got === b} onClick={(e) => { setGot(b); e.currentTarget.blur() }}>{label(b)}</button>)}
        </div>
        <Keypad value={got} onChange={setGot} onEnter={ok} />
        {got ? <Button big block kind="primary" disabled={!enough} onClick={ok}>{L('Done', 'Terminé')}</Button>
          : <Button big block kind="primary" onClick={() => onPay(need)}>{L('Exact amount', 'Montant exact')}</Button>}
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

/** One question at a time. Nothing here can charge the card: it only finds out what the terminal did. */
function Terminal({ attempt: a, onUpdate, onCancelled }: { attempt: TerminalAttempt; onUpdate: (c: State) => void; onCancelled: () => void }): JSX.Element {
  const [step, setStep] = useState<'cancel' | 'tip' | null>(null)
  const [tip, setTip] = useState(0)
  const [busy, setBusy] = useState(false)
  const amount = <output className="register-huge">{$(a.amountCents + a.tipCents)}</output>
  const run = async (p: Promise<State>): Promise<State | undefined> => { setBusy(true); const c = await tryIt(p); setBusy(false); if (c) onUpdate(c); return c }
  const approved = (tipCents: number): void => void run(call('checkout.terminalResolve', { attemptId: a.id, outcome: 'approved', tipCents }))
  const cancelled = async (): Promise<void> => {
    const c = await run(call('checkout.terminalResolve', { attemptId: a.id, outcome: 'cancelled' }))
    if (!c) return
    if (c.attempt?.status === 'cancelled') onCancelled()
    else if (c.attempt?.status === 'approved') toast(L('The card was approved. The payment is saved.', 'La carte a été approuvée. Le paiement est enregistré.'), 'info')
    else setStep(null) // the card company said something a person must read
  }

  if (step === 'cancel') return (
    <Center title={L('Press Cancel on the terminal', 'Appuyez sur Annuler sur le terminal')}>
      {amount}
      <div className="cols-2 register-wide">
        <Button big disabled={busy} onClick={() => setStep(null)}>{L('Back', 'Retour')}</Button>
        <Button big kind="primary" busy={busy} onClick={() => void cancelled()}>{L('It’s cancelled', 'C’est annulé')}</Button>
      </div>
    </Center>
  )
  if (step === 'tip') return (
    <Center title={L('Tip on the terminal?', 'Pourboire sur le terminal ?')} onBack={() => setStep(null)}>
      <Keypad value={tip} onChange={setTip} onEnter={() => { if (tip && !busy) approved(tip) }} />
      <Button big kind="primary" busy={busy} onClick={() => approved(tip)}>{tip ? L(`Add ${$(tip)} tip`, `Ajouter ${$(tip)} de pourboire`) : L('No tip', 'Aucun pourboire')}</Button>
    </Center>
  )
  if (a.status !== 'unknown') return (
    <Center title={a.status === 'sending' ? L('Sending to the terminal…', 'Envoi au terminal…') : L('Waiting for the card', 'En attente de la carte')}>
      {amount}
      {a.status === 'waiting' && <Button big onClick={() => setStep('cancel')}>{L('Cancel', 'Annuler')}</Button>}
    </Center>
  )
  return (
    <Center title={L('Did the terminal say Approved?', 'Le terminal a-t-il dit Approuvé ?')}>
      {amount}
      {a.message ? <p>{a.message}</p> : <p className="muted">{L('Check its screen or receipt.', 'Regardez son écran ou son reçu.')}</p>}
      <div className="cols-2 register-wide">
        <Button big disabled={busy} onClick={() => setStep('cancel')}>{L('No', 'Non')}</Button>
        <Button big kind="primary" disabled={busy} onClick={() => (a.tipCents ? approved(a.tipCents) : setStep('tip'))}>{L('Yes', 'Oui')}</Button>
      </div>
      <Button kind="quiet" busy={busy} onClick={() => void run(call('checkout.terminalCheck', { attemptId: a.id }))}>{L('Check again', 'Vérifier de nouveau')}</Button>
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
