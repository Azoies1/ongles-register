import { useState } from 'react'
import { Minus, Plus, Trash2 } from 'lucide-react'
import type { TicketLine } from '@shared/types'
import { Button, Field, Input, Modal, MoneyInput } from '@/ui/kit'
import { app } from '@/lib/app'
import { L } from '@/lib/i18n'
import { DiscountPicker } from './DiscountPicker'
import { StaffPick } from './TicketPanel'
import { removeLine, updateLine } from './state'

export function LineEditor({ line, onClose }: { line: TicketLine; onClose: () => void }): JSX.Element {
  const [draft, setDraft] = useState(line)
  const [price, setPrice] = useState<number | null>(line.unitCents)
  const staff = app.use((s) => s.staff)
  const gift = line.kind === 'giftcard'
  const set = (p: Partial<TicketLine>): void => setDraft({ ...draft, ...p })
  const save = (): void => { updateLine({ ...draft, unitCents: Math.max(0, price ?? line.unitCents) }); onClose() }
  return (
    <Modal title={line.name} onClose={onClose} size={gift ? 's' : 'l'} footer={<>
      <Button big kind="danger" icon={Trash2} onClick={() => { removeLine(line.id); onClose() }}>{L('Remove', 'Retirer')}</Button>
      <span className="grow" />
      <Button big kind="primary" disabled={price === null} onClick={save}>{L('Done', 'Terminé')}</Button>
    </>}>
      {gift ? <Field label={L('Amount on the card', 'Montant sur la carte')} help={line.giftCode}><MoneyInput value={price} onChange={setPrice} /></Field> : (
        <form className="register-editor" onSubmit={(e) => { e.preventDefault(); if (price !== null) save() }}>
          <div className="stack">
            <div className="register-editor-nums">
              <div className="field"><span className="field-label">{L('Quantity', 'Quantité')}</span>
                <div className="register-stepper">
                  <Button big icon={Minus} aria-label={L('One less', 'Un de moins')} disabled={draft.qty <= 1} onClick={() => set({ qty: draft.qty - 1 })} />
                  <output>{draft.qty}</output>
                  <Button big icon={Plus} aria-label={L('One more', 'Un de plus')} onClick={() => set({ qty: draft.qty + 1 })} />
                </div>
              </div>
              <Field label={L('Price each', 'Prix unitaire')}><MoneyInput value={price} onChange={setPrice} /></Field>
            </div>
            {line.kind !== 'product' && <StaffPick staff={staff} value={draft.staffId} onPick={(staffId) => set({ staffId })} />}
            <Field label={L('Note (optional)', 'Note (facultatif)')}><Input value={draft.note} onChange={(e) => set({ note: e.target.value })} /></Field>
          </div>
          <div className="stack">
            <h3>{L('Discount on this line', 'Rabais sur cette ligne')}</h3>
            <DiscountPicker value={draft.discount} onChange={(discount) => set({ discount })} />
          </div>
          <button type="submit" hidden />
        </form>
      )}
    </Modal>
  )
}
