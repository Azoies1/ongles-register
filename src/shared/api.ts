import type * as T from './types'
import type { Permission } from './permissions'
/** Every call the screens can make: channel → [input, output]. The main process must implement all of them. */
export interface Api {
  'auth.state': [void, { setupDone: boolean; practice: boolean; staff: T.Staff[]; session: T.Staff | null; settings: T.Settings }]
  'auth.login': [{ staffId: T.ID; pin: string }, T.Staff]
  'auth.logout': [void, void]
  'setup.profiles': [void, T.Profile[]]
  /** Creates the owner, settings and catalog. Only allowed once. */
  'setup.complete': [{ profileId: string; ownerName: string; ownerPin: string; settings: T.DeepPartial<T.Settings>; importCatalog: boolean; /** the list as edited in setup, instead of the profile's */ categories?: T.ProfileCategory[] }, void]
  /** Opens a file window; the store file is copied next to the data, so updates never remove it. */
  'setup.importProfile': [void, T.Profile | null]
  /** Settings, services and prices in one file. Never keys, people or sales. */
  'profile.export': [void, string | null]
  'practice.set': [{ on: boolean }, void]

  'settings.update': [T.DeepPartial<T.Settings>, T.Settings]
  'settings.setSecret': [{ key: string; value: string }, void]
  'settings.secrets': [void, Record<string, boolean>]
  'settings.adapters': [void, { terminals: T.AdapterInfo[]; appointments: T.AdapterInfo[]; teams: T.AdapterInfo[] }]

  'catalog.list': [{ includeInactive?: boolean }, { categories: T.Category[]; items: T.Item[] }]
  'catalog.saveCategory': [Partial<T.Category> & { name: string }, T.Category]
  'catalog.saveItem': [Partial<T.Item> & { name: string; kind: T.ItemKind }, T.Item]
  'catalog.reorder': [{ type: 'category' | 'item'; ids: T.ID[] }, void]
  /** Tick the usual taxes (TaxRate.on) on every service and product. */
  'catalog.applyTaxes': [void, number]
  'catalog.adjustStock': [{ itemId: T.ID; delta: number; reason: string }, T.Item]
  /** header row: category,name,name_fr,price,duration,kind — blank price = ask at sale */
  'catalog.importCsv': [{ csv: string }, { added: number; updated: number; errors: string[] }]

  'staff.list': [{ includeInactive?: boolean }, T.Staff[]]
  /** pin optional on update; 4-6 digits */
  'staff.save': [Partial<Omit<T.Staff, 'hasPin'>> & { name: string; pin?: string }, T.Staff]

  'team.state': [void, T.TeamState]
  'team.sync': [void, { ok: boolean; message: string }]
  /** Answer a TeamQuestion: this register person, or null for someone new. */
  'team.match': [{ externalId: string; staffId: T.ID | null }, void]

  'website.state': [void, T.WebsiteState]
  'website.send': [void, { ok: boolean; message: string }]

  'customers.search': [{ query: string; limit?: number }, T.Customer[]]
  'customers.get': [{ id: T.ID }, { customer: T.Customer; sales: T.SaleSummary[] }]
  'customers.save': [Partial<T.Customer> & { name: string }, T.Customer]
  'customers.archive': [{ id: T.ID }, void]

  'tickets.list': [void, T.Ticket[]]
  /** Upsert; called on every change so a crash or power cut loses nothing. Refused once payments exist. */
  'tickets.save': [T.Ticket, T.Ticket]
  'tickets.remove': [{ id: T.ID }, void]

  'checkout.get': [{ ticketId: T.ID }, T.Checkout]
  /** Record a payment. For cash pass tenderedCents; amount defaults to what is due. */
  'checkout.pay': [{ ticketId: T.ID; method: T.PaymentMethod; amountCents?: number; tipCents?: number; tenderedCents?: number; reference?: string; giftCode?: string }, T.Checkout]
  /** Removing a card payment requires that it was reversed on the terminal. */
  'checkout.unpay': [{ ticketId: T.ID; paymentId: T.ID; reason: string }, T.Checkout]
  'checkout.terminalStart': [{ ticketId: T.ID; amountCents: number; tipCents: number }, T.Checkout]
  /** Ask the provider again now. */
  'checkout.terminalCheck': [{ attemptId: T.ID }, T.Checkout]
  /** A person read the terminal's screen and tells us what happened. The provider is asked once more first: if the card was approved, that wins. */
  'checkout.terminalResolve': [{ attemptId: T.ID; outcome: 'approved' | 'declined' | 'cancelled'; tipCents?: number }, T.Checkout]
  'checkout.complete': [{ ticketId: T.ID }, { sale: T.Sale; changeCents: number }]

  'sales.search': [{ query?: string; from?: string; to?: string; limit?: number }, T.SaleSummary[]]
  'sales.get': [{ id: T.ID }, T.Sale]
  'sales.refund': [{ saleId: T.ID; lines: { saleLineId: T.ID; qty: number }[]; tipCents: number; method: T.PaymentMethod; giftCode?: string; reason: string; restock: boolean }, T.Sale]
  /** Sends the money back to the card, then makes the refund receipt. Follow it with the cardRefund event. */
  'refund.card': [Omit<In<'sales.refund'>, 'method' | 'giftCode'>, T.CardRefund]
  'refund.state': [{ saleId: T.ID }, T.CardRefundState]
  /** Ask the provider again now. Never sends anything. */
  'refund.check': [{ id: T.ID }, T.CardRefund]
  /** A person looked and tells us what happened. */
  'refund.resolve': [{ id: T.ID; outcome: 'approved' | 'declined' }, T.CardRefund]
  'sales.setTips': [{ saleId: T.ID; shares: { staffId: T.ID; cents: number }[] }, T.Sale]
  /** Who did how much of one service. Must add up to its price after discounts, before tax. */
  'sales.setShares': [{ saleId: T.ID; lineId: T.ID; shares: { staffId: T.ID; cents: number }[] }, T.Sale]

  'giftcards.search': [{ query: string }, T.GiftCard[]]
  'giftcards.get': [{ code: string }, { card: T.GiftCard; entries: T.GiftCardEntry[] } | null]
  'giftcards.adjust': [{ code: string; deltaCents: number; note: string }, T.GiftCard]
  'giftcards.newCode': [void, string]

  'shift.current': [void, T.Shift | null]
  'shift.open': [{ floatCents: number }, T.Shift]
  'shift.move': [{ type: 'in' | 'out'; amountCents: number; reason: string }, T.CashMove]
  'shift.report': [{ shiftId?: T.ID }, T.ShiftReport]
  'shift.close': [{ countedCents: number; note: string }, T.ShiftReport]
  'shift.list': [{ limit?: number }, T.Shift[]]

  /** from inclusive, to exclusive (ISO) */
  'reports.run': [{ from: string; to: string }, T.Report]
  /** Services a person did or shared in; null = nobody named. Newest first. */
  'reports.services': [{ from: string; to: string; staffId: T.ID | null }, T.ServiceLine[]]
  /** Shows a save dialog; returns the path or null if cancelled. */
  'reports.exportCsv': [{ kind: 'sales' | 'lines' | 'staff' | 'summary'; from: string; to: string }, string | null]

  'print.receipt': [{ saleId: T.ID }, T.PrintResult]
  'print.shift': [{ shiftId: T.ID }, T.PrintResult]
  'print.report': [{ from: string; to: string }, T.PrintResult]
  'print.test': [void, T.PrintResult]
  'printer.discover': [void, { usb: { uri: string; name: string }[] | null; queues: { name: string; gone: boolean }[] }]
  /** Print straight to this USB printer, without a queue. */
  'printer.setupUsb': [{ uri: string }, T.PrintResult]
  'drawer.open': [{ reason: string }, T.PrintResult]

  'appointments.list': [{ from: string; to: string }, { appointments: T.Appointment[]; syncedAt: string | null; error: string | null }]
  'appointments.sync': [void, { ok: boolean; message: string }]
  'appointments.toTicket': [{ id: T.ID }, T.Ticket]
  'integrations.test': [{ kind: 'terminal' | 'appointments' }, { ok: boolean; message: string }]

  'backup.run': [void, T.BackupInfo]
  'backup.list': [void, T.BackupInfo[]]
  'backup.chooseFolder': [void, string | null]
  /** Safety-copies the current data, swaps the file, then restarts the app. */
  'backup.restore': [{ path: string }, void]

  'updates.state': [void, T.UpdateState]
  'updates.check': [void, T.UpdateState]
  'updates.fromFile': [void, T.UpdateState]
  /** Backs up, restarts, and opens the new version. */
  'updates.install': [void, void]

  'audit.list': [{ limit?: number }, T.AuditEntry[]]
  'system.info': [void, { version: string; dataPath: string; online: boolean }]
  'system.quit': [void, void]
}
export type Channel = keyof Api
export type In<C extends Channel> = Api[C][0]
export type Out<C extends Channel> = Api[C][1]
export type Handlers = { [C in Channel]: (input: In<C>) => Out<C> | Promise<Out<C>> }

export interface Events { attempt: T.TerminalAttempt; /** what was recorded and what the card company says do not match: a person must act */ terminalWarning: string; cardRefund: T.CardRefund; appointments: null; team: null; settings: T.Settings; locked: null; updates: T.UpdateState }

export type ErrorCode = 'PERMISSION' | 'INVALID' | 'NOT_FOUND' | 'CONFLICT' | 'NO_SHIFT' | 'INTERNAL'
/** Errors carry both languages; the screen picks one. */
export interface ApiError { code: ErrorCode; en: string; fr: string; permission?: Permission }
export type Result<X> = { ok: true; data: X } | { ok: false; error: ApiError }
