import type { DeepPartial, Settings, TaxRate } from './types'
export const defaultSettings: Settings = {
  setupDone: false,
  store: { name: 'My Store', address: '', phone: '', website: '', email: '', logo: null },
  language: 'en',
  appearance: { accent: '#0f6b5c', mode: 'light', textScale: 1, tileSize: 'large' },
  modules: { register: true, appointments: true, customers: true, sales: true, giftcards: true, cash: true, reports: true, catalog: true, staff: true, settings: true },
  taxes: [],
  sale: { cashRounding: true, askStaffPerLine: true, quickCash: [2000, 5000, 10000], discountPresets: [5, 10, 15, 20], methods: { cash: true, card: true, giftcard: true, etransfer: true, other: false }, autoLockMin: 10, maxStaffDiscountPct: 10 },
  tips: { enabled: true, presets: [15, 18, 20] },
  receipt: { header: '', footer: 'Thank you! See you soon.', footerFr: 'Merci! À bientôt.', autoPrint: 'ask', showStaff: true, lang: 'en' },
  printer: { driver: 'none', host: '', port: 9100, queue: '', widthChars: 48, codepage: 16, accents: true, openDrawerOnCash: true, drawerPin: 0 },
  terminal: { provider: 'manual', config: {} },
  appointments: { provider: 'none', config: {}, syncMinutes: 5 },
  backup: { folder: null, keep: 60 }
}
const t = (id: string, name: string, nameFr: string, ratePpm: number): TaxRate => ({ id, name, nameFr, ratePpm, number: '' })
const gst = t('gst', 'GST', 'TPS', 50_000)
const hst = (r: number): TaxRate[] => [t('hst', 'HST', 'TVH', r)]
/** Starting points only: the owner confirms rates in setup and can edit them in Settings. */
export const provinces: { code: string; name: string; nameFr: string; taxes: TaxRate[] }[] = [
  { code: 'QC', name: 'Quebec', nameFr: 'Québec', taxes: [gst, t('qst', 'QST', 'TVQ', 99_750)] },
  { code: 'ON', name: 'Ontario', nameFr: 'Ontario', taxes: hst(130_000) },
  { code: 'NB', name: 'New Brunswick', nameFr: 'Nouveau-Brunswick', taxes: hst(150_000) },
  { code: 'NS', name: 'Nova Scotia', nameFr: 'Nouvelle-Écosse', taxes: hst(140_000) },
  { code: 'PE', name: 'Prince Edward Island', nameFr: 'Île-du-Prince-Édouard', taxes: hst(150_000) },
  { code: 'NL', name: 'Newfoundland and Labrador', nameFr: 'Terre-Neuve-et-Labrador', taxes: hst(150_000) },
  { code: 'MB', name: 'Manitoba', nameFr: 'Manitoba', taxes: [gst, t('pst', 'RST', 'TVD', 70_000)] },
  { code: 'SK', name: 'Saskatchewan', nameFr: 'Saskatchewan', taxes: [gst, t('pst', 'PST', 'TVP', 60_000)] },
  { code: 'BC', name: 'British Columbia', nameFr: 'Colombie-Britannique', taxes: [gst, t('pst', 'PST', 'TVP', 70_000)] },
  { code: 'AB', name: 'Alberta', nameFr: 'Alberta', taxes: [gst] },
  { code: 'TER', name: 'Yukon / NWT / Nunavut', nameFr: 'Yukon / T.N.-O. / Nunavut', taxes: [gst] },
  { code: 'NONE', name: 'Other / no tax', nameFr: 'Autre / sans taxe', taxes: [] }
]
/** Merge objects deeply; arrays and scalars replace. */
export function merge<X>(base: X, patch: DeepPartial<X> | undefined): X {
  if (patch === undefined) return base
  if (typeof base !== 'object' || base === null || Array.isArray(base) || typeof patch !== 'object' || patch === null || Array.isArray(patch)) return patch as X
  const out = { ...base } as Record<string, unknown>
  for (const [k, v] of Object.entries(patch)) if (k !== '__proto__') out[k] = merge(out[k], v as never)
  return out as X
}
