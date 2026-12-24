import { useState } from 'react'
import type { Sale } from '@shared/types'
import { Button, Modal, MoneyInput } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call } from '@/lib/api'
import { $, L } from '@/lib/i18n'
import { app } from '@/lib/app'

export function TipsModal({ sale, onClose, onSaved }: { sale: Sale; onClose: () => void; onSaved: () => void }): JSX.Element {
  const staff = app.use((s) => s.staff)
  const people = [...staff.filter((p) => p.active), ...sale.tips.filter((t) => !staff.some((p) => p.active && p.id === t.staffId)).map((t) => ({ id: t.staffId, name: t.staffName }))]
  const [shares, setShares] = useState<Record<string, number>>(() => Object.fromEntries(sale.tips.map((t) => [t.staffId, t.cents])))
  const [busy, setBusy] = useState(false)
  const left = sale.tipCents - Object.values(shares).reduce((a, b) => a + b, 0)
  const save = async (): Promise<void> => {
    setBusy(true)
    const r = await attempt(call('sales.setTips', { saleId: sale.id, shares: people.filter((p) => shares[p.id]).map((p) => ({ staffId: p.id, cents: shares[p.id] })) }))
    setBusy(false)
    if (r) { toast(L('Tips changed', 'Pourboires modifiés')); onSaved() }
  }
  return (
    <Modal title={L(`Share the ${$(sale.tipCents)} tip`, `Partager le pourboire de ${$(sale.tipCents)}`)} onClose={onClose}
      footer={<><Button big onClick={onClose}>{L('Cancel', 'Annuler')}</Button><Button big kind="primary" busy={busy} disabled={left !== 0} onClick={save}>{L('Save tips', 'Enregistrer')}</Button></>}>
      <div className="stack tight">
        {people.map((p) => (
          <div key={p.id} className="sales-tip">
            <b className="ellipsis">{p.name}</b>
            <Button disabled={left <= 0} onClick={() => setShares({ ...shares, [p.id]: (shares[p.id] ?? 0) + left })}>{L('Give the rest', 'Donner le reste')}</Button>
            <MoneyInput aria-label={p.name} value={shares[p.id] ?? null} onChange={(c) => setShares({ ...shares, [p.id]: Math.max(0, c ?? 0) })} />
          </div>
        ))}
      </div>
      <div className={left === 0 ? 'notice good' : 'notice warn'} role="status">
        {left === 0 ? L('All shared. You can save.', 'Tout est partagé. Vous pouvez enregistrer.') : left > 0 ? L(`Left to share: ${$(left)}`, `Reste à partager : ${$(left)}`) : L(`Too much by ${$(-left)}`, `Il y a ${$(-left)} de trop`)}
      </div>
    </Modal>
  )
}
