// Adding another company's card terminal. What the owner agrees to is spelled out before anything is installed.
import { useState } from 'react'
import { FileDown, Plus, Trash2 } from 'lucide-react'
import type { ConnectorInfo } from '@shared/types'
import { attempt, call, useCall } from '@/lib/api'
import { L } from '@/lib/i18n'
import { confirm } from '@/ui/overlays'
import { Button, Modal } from '@/ui/kit'
import { markSaved, save } from './parts'

const places = (c: ConnectorInfo): string => c.countries.map((x) => (x === 'CA' ? 'Canada' : L('United States', 'États-Unis'))).join(', ')

async function agree(c: ConnectorInfo): Promise<boolean> {
  return confirm({
    title: c.update ? L(`Replace ${c.name}?`, `Remplacer ${c.name}?`) : L(`Add ${c.name}?`, `Ajouter ${c.name}?`), yes: c.update ? L('Replace', 'Remplacer') : L('Add', 'Ajouter'),
    body: <div className="stack tight">
      <p>{L(`Version ${c.version}, made by ${c.author}.`, `Version ${c.version}, créée par ${c.author}.`)}</p>
      <p>{L('It will hold the keys you type for it, and tell the register if a card was approved. Add it only if you trust who made it.', 'Il gardera les clés que vous entrez pour lui et dira à la caisse si une carte est approuvée. Ajoutez-le seulement si vous faites confiance à son auteur.')}</p>
      <p>{L('It can contact only:', 'Il peut communiquer seulement avec :')} <b className="settings-path">{c.hosts.join(', ')}</b></p>
      {c.experimental && <p className="notice warn">{L('Not yet tried on a real terminal. Do a $1 sale and refund it before using it with customers.', 'Pas encore essayé sur un vrai terminal. Faites une vente de 1 $ et remboursez-la avant de servir des clients.')}</p>}
    </div>
  })
}

export function Connectors({ selected, onChange }: { selected: string; onChange: () => void }): JSX.Element {
  const { data, reload } = useCall('connectors.list', undefined)
  const [open, setOpen] = useState(false)
  const current = data?.find((c) => c.id === selected && (c.installed || c.update))
  const done = (): void => { markSaved(); reload(); onChange() }
  const add = async (c: ConnectorInfo): Promise<void> => {
    if (!(await agree(c)) || (await attempt(call('connectors.install', { sha: c.sha }).then(() => true))) === undefined) return
    setOpen(false)
    await save({ terminal: { provider: c.id } })
    done()
  }
  const fromFile = async (): Promise<void> => { const c = await attempt(call('connectors.choose')); if (c) await add(c) }
  const remove = async (c: ConnectorInfo): Promise<void> => {
    if (!(await confirm({ title: L(`Remove ${c.name}?`, `Retirer ${c.name}?`), body: L('Its keys are erased from this register. Past sales stay.', 'Ses clés sont effacées de cette caisse. Les ventes passées restent.'), yes: L('Remove', 'Retirer'), danger: true }))) return
    if ((await attempt(call('connectors.remove', { id: c.id }).then(() => true))) !== undefined) done()
  }
  return <>
    <div className="row">
      <Button icon={Plus} onClick={() => setOpen(true)}>{L('Add another terminal', 'Ajouter un autre terminal')}</Button>
      {current?.update && <Button icon={FileDown} onClick={() => void add(current)}>{L(`Use version ${current.version}`, `Utiliser la version ${current.version}`)}</Button>}
      {current && <Button kind="danger" icon={Trash2} onClick={() => void remove(current)}>{L(`Remove ${current.name}`, `Retirer ${current.name}`)}</Button>}
    </div>
    {open && <Modal title={L('Add a card terminal', 'Ajouter un terminal de paiement')} onClose={() => setOpen(false)}>
      <div className="settings-choices">
        {data?.filter((c) => !c.installed && !c.update).map((c) => <button type="button" key={c.id} className="settings-choice" onClick={() => void add(c)}><b>{c.name}</b><small>{places(c)}</small></button>)}
      </div>
      <div><Button icon={FileDown} onClick={() => void fromFile()}>{L('Use a file I was given', 'Utiliser un fichier reçu')}</Button></div>
    </Modal>}
  </>
}
