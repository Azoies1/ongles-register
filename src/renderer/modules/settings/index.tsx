import { useEffect, useState, type ComponentType } from 'react'
import { Archive, CalendarDays, ChartColumn, CreditCard, DownloadCloud, Dumbbell, History, Info, Palette, Percent, Printer, ReceiptText, ShoppingBag, Store, ToggleRight, Users, type LucideIcon } from 'lucide-react'
import { Settings as Gear } from 'lucide-react'
import { app, useSettings } from '@/lib/app'
import { L } from '@/lib/i18n'
import { Page } from '@/ui/kit'
import type { ScreenModule } from '../types'
import { SavedMark } from './parts'
import { Features, Look, StoreSection } from './store'
import { Taxes } from './taxes'
import { Updates } from './updates'
import { Selling } from './selling'
import { Receipt } from './receipt'
import { PrinterSection } from './printer'
import { Appointments, Team, Terminal, Website } from './connections'
import { About, Activity, Backups, Practice } from './system'
import './style.css'

const sections: { id: string; label: [string, string]; icon: LucideIcon; Body: ComponentType }[] = [
  { id: 'store', label: ['Store', 'Commerce'], icon: Store, Body: StoreSection },
  { id: 'look', label: ['Look', 'Apparence'], icon: Palette, Body: Look },
  { id: 'features', label: ['Features', 'Fonctions'], icon: ToggleRight, Body: Features },
  { id: 'taxes', label: ['Taxes', 'Taxes'], icon: Percent, Body: Taxes },
  { id: 'selling', label: ['Selling', 'La vente'], icon: ShoppingBag, Body: Selling },
  { id: 'receipt', label: ['Receipt', 'Reçu'], icon: ReceiptText, Body: Receipt },
  { id: 'printer', label: ['Printer & drawer', 'Imprimante et tiroir'], icon: Printer, Body: PrinterSection },
  { id: 'terminal', label: ['Card terminal', 'Terminal de paiement'], icon: CreditCard, Body: Terminal },
  { id: 'appointments', label: ['Appointments', 'Rendez-vous'], icon: CalendarDays, Body: Appointments },
  { id: 'team', label: ['Team add-on', 'Extra Équipe'], icon: Users, Body: Team },
  { id: 'website', label: ['Reports website', 'Site des rapports'], icon: ChartColumn, Body: Website },
  { id: 'backups', label: ['Backups', 'Sauvegardes'], icon: Archive, Body: Backups },
  { id: 'updates', label: ['Updates', 'Mises à jour'], icon: DownloadCloud, Body: Updates },
  { id: 'practice', label: ['Practice mode', 'Mode pratique'], icon: Dumbbell, Body: Practice },
  { id: 'activity', label: ['Activity log', 'Journal d’activité'], icon: History, Body: Activity },
  { id: 'about', label: ['About', 'À propos'], icon: Info, Body: About }
]

function Screen(): JSX.Element {
  const wanted = app.use((s) => s.params.section)
  const [id, setId] = useState(wanted ?? 'store')
  useEffect(() => { if (wanted) setId(wanted) }, [wanted])
  const { team, website } = useSettings()
  const shown = sections.filter((s) => (s.id !== 'team' || team.provider !== 'none') && (s.id !== 'website' || website.on))
  const current = shown.find((s) => s.id === id) ?? shown[0]
  return (
    <Page title={L('Settings', 'Réglages')} actions={<SavedMark />}>
      <div className="settings">
        <nav className="settings-nav" aria-label={L('Settings sections', 'Sections des réglages')}>
          {shown.map((s) => <button type="button" key={s.id} aria-current={s === current ? 'page' : undefined} onClick={() => setId(s.id)}><s.icon size={20} aria-hidden />{L(...s.label)}</button>)}
        </nav>
        <div className="settings-body" key={current.id}><h2>{L(...current.label)}</h2><current.Body /></div>
      </div>
    </Page>
  )
}
export default { id: 'settings', label: ['Settings', 'Réglages'], icon: Gear, needs: 'manageSettings', Screen } satisfies ScreenModule
