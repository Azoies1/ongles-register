// The vocabulary of the register. All money is integer cents. All times are ISO-8601 UTC strings.
export type ID = string
export type Lang = 'en' | 'fr'
export type Role = 'owner' | 'manager' | 'staff'

export interface Staff {
  id: ID; name: string; role: Role; color: string; active: boolean
  /** Percent of net service sales, 0-100. */ commissionPct: number
  /** Team member id in the appointment provider, for matching. */ externalId: string | null
  hasPin: boolean
}

export type ItemKind = 'service' | 'product'
export interface Category { id: ID; name: string; nameFr: string; color: string; sort: number; active: boolean }
/** Services that differ in one word share a card on the register: card "Color Change", options "Hands" and "Toes". Receipts keep the full name. */
export interface ItemCard { name: string; nameFr: string; option: string; optionFr: string }
export interface Item {
  id: ID; categoryId: ID | null; kind: ItemKind; name: string; nameFr: string
  /** null means "ask for the price at the register". */ priceCents: number | null; /** a starting price ("55+"): the register asks for the final amount */ priceFrom: boolean
  /** small extra sold with a service ("Chrome"); has its own row of buttons */ addon: boolean; /** categories it is offered with, besides its own */ addonWith: ID[]
  card: ItemCard | null
  durationMin: number | null; taxIds: string[]; sku: string | null
  trackStock: boolean; stockQty: number; lowStockAt: number | null
  sort: number; active: boolean; externalId: string | null
}

/** rate in parts per million: 5% = 50_000, 9.975% = 99_750 */
export interface TaxRate { id: string; name: string; nameFr: string; ratePpm: number; number: string; /** what new items it is ticked on; missing = everything */ on?: ItemKind[] }

export type Discount = { type: 'percent'; /** 0-100 */ value: number; reason: string } | { type: 'amount'; /** cents */ value: number; reason: string }

export type LineKind = 'service' | 'product' | 'custom' | 'giftcard'
export interface TicketLine {
  id: ID; kind: LineKind; itemId: ID | null; name: string; qty: number; unitCents: number
  taxIds: string[]; discount: Discount | null; staffId: ID | null; note: string
  /** For gift card lines: the code to issue or top up. */ giftCode: string | null
}
export interface Ticket {
  id: ID; label: string; customerId: ID | null; customerName: string | null; lines: TicketLine[]
  discount: Discount | null; note: string; appointmentId: ID | null
  createdAt: string; updatedAt: string
}
export interface TaxAmount { taxId: string; name: string; nameFr: string; ratePpm: number; cents: number }
export interface LineTotals { lineId: ID; grossCents: number; discountCents: number; netCents: number; taxes: TaxAmount[]; taxCents: number }
export interface Totals {
  lines: LineTotals[]; subtotalCents: number; discountCents: number; netCents: number
  taxes: TaxAmount[]; taxCents: number; totalCents: number
}

export type PaymentMethod = 'cash' | 'card' | 'giftcard' | 'etransfer' | 'other'
/** amountCents is what counts toward the bill. Cash physically kept = amount + tip + rounding. */
export interface Payment {
  id: ID; method: PaymentMethod; amountCents: number; tipCents: number
  tenderedCents: number | null; changeCents: number; /** nickel rounding, may be negative */ roundingCents: number
  reference: string | null; cardLast4: string | null; cardBrand: string | null
  giftCode: string | null; /** set when it came through a connected terminal */ attemptId: ID | null; createdAt: string
}
export interface Checkout { ticket: Ticket; totals: Totals; payments: Payment[]; paidCents: number; dueCents: number; tipCents: number; attempt: TerminalAttempt | null }

/**
 * sending   → about to be sent (saved BEFORE any network call)
 * waiting   → terminal accepted it, customer is paying
 * unknown   → no result (no contact, or it took too long); a person must look at the terminal
 */
export type AttemptStatus = 'sending' | 'waiting' | 'unknown' | 'approved' | 'declined' | 'cancelled' | 'failed'
export interface TerminalAttempt {
  id: ID; ticketId: ID; provider: string; /** unique per attempt, used to look up the result */ reference: string
  amountCents: number; tipCents: number; status: AttemptStatus; message: string
  transactionId: string | null; cardLast4: string | null; cardBrand: string | null; createdAt: string; updatedAt: string
}

/** Money going back to the card that paid. Statuses as above; once approved, refundSaleId is its receipt. */
export interface CardRefund { id: ID; saleId: ID; amountCents: number; status: AttemptStatus; /** the customer must tap their card */ onTerminal: boolean; message: string; refundSaleId: ID | null }
/** Cards on a sale that the register can refund by itself, and a refund that is not finished yet. */
export interface CardRefundState { cards: { last4: string | null; brand: string | null; leftCents: number }[]; pending: CardRefund | null }

export interface SaleLine {
  id: ID; kind: LineKind; itemId: ID | null; categoryName: string | null; name: string; /** catalog names for the receipt; null when typed by hand */ nameEn: string | null; nameFr: string | null; qty: number; unitCents: number
  grossCents: number; discountCents: number; netCents: number; taxCents: number; taxes: TaxAmount[]
  staffId: ID | null; staffName: string | null; /** who did how much of it, when shared afterwards; empty otherwise */ shares: TipShare[]; giftCode: string | null
  /** For refunds: the original sale line. */ refundOf: ID | null
  /** Already refunded on this line (sale lines only). */ refundedQty: number; refundedNetCents: number; refundedTaxCents: number
}
export interface TipShare { staffId: ID; staffName: string; cents: number }
/** A refund is a sale with type 'refund' and negative amounts. Sales are never edited or deleted. */
export interface Sale {
  id: ID; number: number; type: 'sale' | 'refund'; refundOf: ID | null; refundOfNumber: number | null; reason: string
  shiftId: ID; cashierId: ID; cashierName: string; customerId: ID | null; customerName: string | null; note: string
  subtotalCents: number; discountCents: number; netCents: number; taxCents: number; taxes: TaxAmount[]
  totalCents: number; tipCents: number; roundingCents: number; /** tip already given back through refunds, positive */ refundedTipCents: number
  lines: SaleLine[]; payments: Payment[]; tips: TipShare[]; createdAt: string
}
export interface SaleSummary {
  id: ID; number: number; type: 'sale' | 'refund'; customerName: string | null; cashierName: string
  totalCents: number; tipCents: number; methods: PaymentMethod[]; itemsText: string; refundedCents: number; createdAt: string
}

export interface Customer {
  id: ID; name: string; phone: string; email: string; notes: string; /** 'MM-DD' or 'YYYY-MM-DD' */ birthday: string | null
  externalId: string | null; visits: number; spentCents: number; lastVisitAt: string | null; createdAt: string
}
export interface GiftCard { code: string; balanceCents: number; issuedCents: number; active: boolean; note: string; createdAt: string; updatedAt: string }
export interface GiftCardEntry { id: ID; code: string; deltaCents: number; kind: 'issue' | 'redeem' | 'refund' | 'adjust'; saleNumber: number | null; note: string; createdAt: string }

export interface CashMove { id: ID; type: 'in' | 'out'; amountCents: number; reason: string; staffName: string; createdAt: string }
export interface Shift {
  id: ID; number: number; openedAt: string; openedBy: string; closedAt: string | null; closedBy: string | null
  floatCents: number; expectedCents: number | null; countedCents: number | null; note: string
}
export interface ShiftReport { shift: Shift; moves: CashMove[]; cashSalesCents: number; cashTipsCents: number; cashRefundsCents: number; cashInCents: number; cashOutCents: number; expectedCents: number; differenceCents: number | null; report: Report }

export interface Report {
  from: string; to: string
  salesCount: number; refundsCount: number
  /** subtotal before discounts, sales only */ grossCents: number; discountCents: number; refundsCents: number
  /** net of discounts and refunds, before tax, excluding gift cards sold */ netCents: number
  taxCents: number; tipCents: number; roundingCents: number; giftSoldCents: number
  /** everything collected: net + gift sold + tax + tips + rounding */ collectedCents: number; averageSaleCents: number
  byMethod: { method: PaymentMethod; count: number; amountCents: number; tipCents: number }[]
  byTax: { taxId: string; name: string; nameFr: string; cents: number }[]
  byCategory: { name: string; qty: number; netCents: number }[]
  byItem: { name: string; kind: LineKind; qty: number; netCents: number }[]
  byStaff: { staffId: ID | null; name: string; count: number; servicesNetCents: number; productsNetCents: number; tipCents: number; commissionPct: number; commissionCents: number; /** before rounding, so that days can be added up */ commissionRaw: number }[]
  byDay: { day: string; count: number; netCents: number; tipCents: number }[]
  /** local hour 0-23 */ byHour: { hour: number; count: number; netCents: number }[]
}

/** A service sold, as listed under a person in Reports. `shares` always adds up to `netCents`, except when nobody is named. */
export interface ServiceLine { id: ID; saleId: ID; saleNumber: number; at: string; name: string; qty: number; netCents: number; shares: TipShare[] }

export interface Appointment {
  id: ID; provider: string; startAt: string; durationMin: number
  status: 'booked' | 'pending' | 'cancelled' | 'no_show'
  customerExternalId: string | null; customerName: string; customerPhone: string; note: string
  services: { externalId: string | null; name: string; priceCents: number | null; staffExternalId: string | null; staffName: string; durationMin: number }[]
  /** set once it became a ticket / sale */ ticketId: ID | null; saleId: ID | null
}

export type ModuleId = 'register' | 'appointments' | 'customers' | 'sales' | 'giftcards' | 'cash' | 'reports' | 'catalog' | 'staff' | 'settings'

export interface Settings {
  setupDone: boolean
  store: { /** decides the currency */ country: 'CA' | 'US'; name: string; address: string; phone: string; website: string; email: string; /** data: URL */ logo: string | null }
  language: Lang
  appearance: { accent: string; mode: 'light' | 'dark'; textScale: 1 | 1.15 | 1.3; tileSize: 'medium' | 'large' }
  modules: Record<ModuleId, boolean>
  taxes: TaxRate[]
  sale: { cashRounding: boolean; askStaffPerLine: boolean; quickCash: number[]; discountPresets: number[]; methods: Record<PaymentMethod, boolean>; /** staff must type a PIN after this many idle minutes; 0 = never */ autoLockMin: number; maxStaffDiscountPct: number }
  tips: { enabled: boolean; presets: number[] }
  receipt: { header: string; footer: string; footerFr: string; autoPrint: 'always' | 'ask' | 'never'; lang: Lang }
  printer: { driver: 'none' | 'network' | 'usb'; host: string; port: number; queue: string; widthChars: 48 | 42 | 32; codepage: number; accents: boolean; openDrawerOnCash: boolean; drawerPin: 0 | 1 }
  terminal: { provider: string; /** provider specific */ config: Record<string, string> }
  appointments: { provider: string; config: Record<string, string>; syncMinutes: number }
  /** where the team list comes from; apart from bookings, with its own key */ team: { provider: string; config: Record<string, string> }
  backup: { folder: string | null; keep: number }
  /** the private reports website; its key is kept with the secrets */ website: { on: boolean; url: string }
  /** the owner said yes to automatic updates */ updates: { auto: boolean }
}
export type DeepPartial<T> = T extends unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T

/** A store profile pre-fills setup. See profiles/. */
/** province: a code from src/shared/regions.ts (a US state works too) */
export interface Profile { id: string; label: string; description: string; settings: DeepPartial<Settings>; province?: string; categories: ProfileCategory[] }
export interface ProfileCategory { name: string; nameFr: string; color: string; items: { name: string; nameFr: string; kind: ItemKind; priceCents: number | null; priceFrom?: boolean; addon?: boolean; /** category names */ addonWith?: string[]; card?: ItemCard; durationMin?: number; /** only when different from the usual taxes */ taxIds?: string[]; /** the service's id in the appointment system */ externalId?: string }[] }

/** Someone in the team system who may already be in the register under a shorter name: a person decides. */
export interface TeamQuestion { externalId: string; name: string; matches: { id: ID; name: string }[] }
export interface TeamState { provider: string | null; syncedAt: string | null; error: string | null; questions: TeamQuestion[]; /** owners who left the team system; only a person can remove an owner */ owners: string[] }
export interface WebsiteState { /** days that still have to be sent */ waiting: number; sentAt: string | null; error: string | null }
export interface AuditEntry { id: number; at: string; staffName: string; action: string; detail: string }
export interface UpdateState { version: string; status: 'idle' | 'checking' | 'downloading' | /** seen, but it cannot be installed from here */ 'found' | 'ready'; next: string | null; notes: string; percent: number; error: { code: string; en: string; fr: string } | null; checkedAt: string | null }
export interface PrintResult { ok: boolean; message: string }
export interface BackupInfo { path: string; name: string; at: string; bytes: number }
/** describes the settings form of a terminal/appointment adapter, so the UI is generic */
export interface AdapterField { key: string; label: string; labelFr: string; secret: boolean; placeholder?: string; help?: string; helpFr?: string }
export interface AdapterInfo { id: string; name: string; fields: AdapterField[] }
