import { useState } from 'react'
import { Check, Printer } from 'lucide-react'
import type { Sale } from '@shared/types'
import { Button, Modal } from '@/ui/kit'
import { useSettings } from '@/lib/app'
import { attempt, call } from '@/lib/api'
import { $, L } from '@/lib/i18n'
import { methodName } from './Checkout'
import { reg } from './state'

export function Done({ sale, changeCents }: { sale: Sale; changeCents: number }): JSX.Element {
  const auto = useSettings().receipt.autoPrint
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const next = (): void => reg.set({ done: null })
  const print = async (): Promise<void> => {
    setBusy(true)
    setResult((await attempt(call('print.receipt', { saleId: sale.id }))) ?? null)
    setBusy(false)
  }
  const cash = sale.payments.some((p) => p.method === 'cash')
  return (
    <Modal title={L(`Sale #${sale.number} saved`, `Vente nº ${sale.number} enregistrée`)} onClose={next} onOutside={changeCents ? undefined : next}>
      <div className="register-done">
        <span className="register-check"><Check size={36} aria-hidden /></span>
        {cash ? <><h3>{L('Change to give', 'Monnaie à rendre')}</h3><output className="register-huge">{$(changeCents)}</output></> : <h3 className="register-thanks">{L('Thank you!', 'Merci !')}</h3>}
        <p className="muted num">{[...new Set(sale.payments.map((p) => methodName(p.method)))].join(' + ')}{sale.payments.length ? ' · ' : ''}Total {$(sale.totalCents)}{sale.tipCents > 0 && ` · ${L('Tip', 'Pourboire')} ${$(sale.tipCents)}`}</p>
        {sale.lines.filter((l) => l.giftCode).map((l) => <p key={l.id} className="notice">{L('Gift card ready', 'Carte-cadeau prête')} : <b>{l.giftCode}</b> · {$(l.netCents)}</p>)}
        {result && <p className={`notice ${result.ok ? 'good' : 'bad'}`} role="status">{result.message}</p>}
        {!result && auto === 'always' && <p className="muted">{L('The receipt is printing.', 'Le reçu s’imprime.')}</p>}
        <div className="cols-2 register-wide">
          <Button big icon={Printer} busy={busy} onClick={() => void print()}>{result && !result.ok ? L('Try printing again', 'Réimprimer') : auto === 'always' || result?.ok ? L('Print again', 'Imprimer encore') : L('Print receipt', 'Imprimer le reçu')}</Button>
          <Button big kind="primary" autoFocus onClick={next}>{L('New sale', 'Nouvelle vente')}</Button>
        </div>
      </div>
    </Modal>
  )
}
