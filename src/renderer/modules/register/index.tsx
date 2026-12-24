import { useCallback, useEffect, useRef, useState } from 'react'
import { ShoppingBag } from 'lucide-react'
import type { Item, TicketLine } from '@shared/types'
import { app, useSettings } from '@/lib/app'
import { showError, useCall } from '@/lib/api'
import { L } from '@/lib/i18n'
import { confirm, toast } from '@/ui/overlays'
import type { ScreenModule } from '../types'
import { Checkout } from './Checkout'
import { CustomDialog, CustomerDialog, DiscountDialog, GiftSellDialog, HoldDialog, OpenDayDialog, PriceDialog, WhoDialog } from './dialogs'
import { Done } from './Done'
import { LineEditor } from './LineEditor'
import { Menu } from './Menu'
import { TicketPanel, type PanelActions } from './TicketPanel'
import { addItem, discard, flush, isLocked, load, nameAll, reg, unnamed } from './state'
import './style.css'

type Open = { kind: 'price'; item: Item } | { kind: 'line'; line: TicketLine } | { kind: 'custom' | 'gift' | 'customer' | 'discount' | 'hold' | 'day' | 'who' } | null

function Screen(): JSX.Element {
  const settings = useSettings()
  const catalog = useCall('catalog.list', {})
  const wanted = app.use((s) => s.params.ticketId)
  const practice = app.use((s) => s.practice)
  const { paying, done, ticket } = reg.use((s) => s)
  const [open, setOpen] = useState<Open>(null)
  const busy = useRef(false)
  const close = useCallback(() => setOpen(null), [])
  const show = (kind: 'custom' | 'gift' | 'customer' | 'discount' | 'hold' | 'day'): void => setOpen({ kind })

  useEffect(() => {
    void load(wanted).then(() => { if (wanted) app.set({ params: {} }) }, showError)
  }, [wanted, practice])

  const locked = (): boolean => {
    if (!isLocked(reg.get().co)) return false
    toast(L('A payment was already taken. Remove it before adding anything.', 'Un paiement a déjà été pris. Retirez-le avant d’ajouter quelque chose.'), 'bad')
    return true
  }
  const pick = useCallback((item: Item) => {
    if (locked()) return
    if (item.priceCents === null || item.priceFrom) setOpen({ kind: 'price', item })
    else addItem(item, item.priceCents)
  }, [])

  const actions: PanelActions = {
    customer: () => show('customer'),
    line: (line) => setOpen({ kind: 'line', line }),
    discount: () => show('discount'),
    hold: () => show('hold'),
    clear: () => void (async () => {
      if (await confirm({ title: L('Clear this ticket?', 'Effacer cette facture ?'), body: <p>{L('Everything on it is removed. This cannot be undone.', 'Tout ce qu’elle contient sera retiré. C’est définitif.')}</p>, yes: L('Clear ticket', 'Effacer la facture'), danger: true })) await discard()
    })(),
    take: () => void (async () => {
      if (busy.current) return
      busy.current = true
      // wait for the last change to be saved (or refused) before asking for money
      const s = reg.get()
      if (settings.sale.askStaffPerLine && !isLocked(s.co) && unnamed(s.ticket).length && app.get().staff.some((x) => x.active)) setOpen({ kind: 'who' })
      else if (await flush()) reg.set({ paying: true, askLine: null })
      busy.current = false
    })(),
    openDay: () => show('day')
  }

  return (
    <div className={`register ${settings.appearance.tileSize}`}>
      <Menu categories={catalog.data?.categories ?? NO_CATS} items={catalog.data?.items ?? NO_ITEMS} loaded={!!catalog.data} onPick={pick}
        onCustom={() => { if (!locked()) show('custom') }} onGift={() => { if (!locked()) show('gift') }} />
      <TicketPanel on={actions} />
      {open?.kind === 'price' && <PriceDialog item={open.item} onClose={close} onDone={(c) => addItem(open.item, c)} />}
      {open?.kind === 'line' && <LineEditor line={open.line} onClose={close} />}
      {open?.kind === 'custom' && <CustomDialog onClose={close} />}
      {open?.kind === 'gift' && <GiftSellDialog onClose={close} />}
      {open?.kind === 'customer' && <CustomerDialog onClose={close} />}
      {open?.kind === 'discount' && <DiscountDialog onClose={close} />}
      {open?.kind === 'hold' && <HoldDialog onClose={close} />}
      {open?.kind === 'day' && <OpenDayDialog onClose={close} />}
      {open?.kind === 'who' && <WhoDialog onClose={close} onDone={(id) => { nameAll(id); close(); void flush().then((ok) => { if (ok) reg.set({ paying: true, askLine: null }) }) }} />}
      {paying && settings && <Checkout ticketId={ticket.id} />}
      {done && <Done sale={done.sale} changeCents={done.changeCents} />}
    </div>
  )
}
const NO_CATS: never[] = [], NO_ITEMS: never[] = []
export default { id: 'register', label: ['Register', 'Caisse'], icon: ShoppingBag, Screen } satisfies ScreenModule
