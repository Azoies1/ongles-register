import type { DeepPartial, Settings } from './types'
export const defaultSettings: Settings = {
  setupDone: false,
  store: { country: 'CA', name: 'My Store', address: '', phone: '', website: '', email: '', logo: null },
  language: 'en',
  appearance: { accent: '#0f6b5c', mode: 'light', textScale: 1, tileSize: 'large' },
  modules: { register: true, appointments: true, customers: true, sales: true, giftcards: true, cash: true, reports: true, catalog: true, staff: true, settings: true },
  taxes: [],
  sale: { cashRounding: true, askStaffPerLine: true, quickCash: [2000, 5000, 10000], discountPresets: [5, 10, 15, 20], methods: { cash: true, card: true, giftcard: true, etransfer: true, other: false }, autoLockMin: 10, maxStaffDiscountPct: 10 },
  tips: { enabled: true, presets: [15, 18, 20] },
  receipt: { header: '', footer: 'Thank you! See you soon.', footerFr: 'Merci! À bientôt.', autoPrint: 'ask', lang: 'en' },
  printer: { driver: 'none', host: '', port: 9100, queue: '', widthChars: 48, codepage: 16, accents: true, openDrawerOnCash: true, drawerPin: 0 },
  terminal: { provider: 'manual', config: {} },
  appointments: { provider: 'none', config: {}, syncMinutes: 5 },
  team: { provider: 'none', config: {} },
  backup: { folder: null, keep: 60 },
  website: { on: false, url: '' },
  updates: { auto: false }
}
/** Merge objects deeply; arrays and scalars replace. */
export function merge<X>(base: X, patch: DeepPartial<X> | undefined): X {
  if (patch === undefined) return base
  if (typeof base !== 'object' || base === null || Array.isArray(base) || typeof patch !== 'object' || patch === null || Array.isArray(patch)) return patch as X
  const out = { ...base } as Record<string, unknown>
  for (const [k, v] of Object.entries(patch)) if (k !== '__proto__') out[k] = merge(out[k], v as never)
  return out as X
}
