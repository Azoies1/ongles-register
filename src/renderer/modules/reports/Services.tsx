import { useState } from 'react'
import type { ServiceLine, TipShare } from '@shared/types'
import { Button, Modal } from '@/ui/kit'
import { toast } from '@/ui/overlays'
import { attempt, call, useCall } from '@/lib/api'
import { $, L, date, errText, time } from '@/lib/i18n'
import { ShareModal } from '../sales/Share'
import '../sales/style.css'

const key = (list: TipShare[]): string => list.map((t) => `${t.staffId} ${t.cents}`).sort().join()

/** The services behind one person's row. Pressing one shares it between the people who did it. */
export function Services({ range, staffId, name, onClose, onChanged }: { range: { from: string; to: string }; staffId: string | null; name: string; onClose: () => void; onChanged: () => void }): JSX.Element {
  const { data, error, reload } = useCall('reports.services', { ...range, staffId }, [range.from, range.to, staffId])
  const [open, setOpen] = useState<ServiceLine | null>(null)
  const save = async (line: ServiceLine, shares: { staffId: string; cents: number }[]): Promise<void> => {
    const before = await attempt(call('sales.get', { id: line.saleId }))
    const after = before && await attempt(call('sales.setShares', { saleId: line.saleId, lineId: line.id, shares }))
    if (!after) return
    toast(key(before.tips) !== key(after.tips) ? L('Service shared, and its tip too', 'Service partagé, et son pourboire aussi') : L('Service shared', 'Service partagé'))
    setOpen(null); reload(); onChanged()
  }
  if (open) return <ShareModal title={`${open.name} · ${$(open.netCents)}`} totalCents={open.netCents} shares={open.shares} onClose={() => setOpen(null)} onSave={(shares) => save(open, shares)} />
  return (
    <Modal title={name} onClose={onClose} footer={<Button big onClick={onClose}>{L('Close', 'Fermer')}</Button>}>
      <p className="muted">{L('Press a service to share it between people.', 'Touchez un service pour le partager entre plusieurs personnes.')}</p>
      {error && <div className="notice bad">{errText(error)}</div>}
      <ul className="sales-list reports-services">
        {data?.map((l) => (
          <li key={l.id}>
            <button type="button" onClick={() => setOpen(l)}>
              <span className="row between"><b className="ellipsis">{l.qty > 1 && `${l.qty}× `}{l.name}</b><b className="num">{$(l.shares.length > 1 ? l.shares.find((s) => s.staffId === staffId)!.cents : l.netCents)}</b></span>
              <span className="muted small">{l.shares.length > 1 ? l.shares.map((s) => `${s.staffName} ${$(s.cents)}`).join(' · ') : `${date(l.at)}, ${time(l.at)} · #${l.saleNumber}`}</span>
            </button>
          </li>
        ))}
      </ul>
      {data && !data.length && <p className="muted">{L('No services for these dates.', 'Aucun service pour ces dates.')}</p>}
    </Modal>
  )
}
