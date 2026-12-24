import type { ApiError } from '@shared/api'
import type { Lang } from '@shared/types'
import { money } from '@shared/format'
let lang: Lang = 'en'
export const setLang = (l: Lang): void => { lang = l; document.documentElement.lang = l }
export const getLang = (): Lang => lang
/** L('Pay', 'Payer') — both languages live next to each other so none is ever missing. */
export const L = (en: string, fr: string): string => (lang === 'fr' ? fr : en)
/** Bilingual record names: falls back to the main name. */
export const nameOf = (x: { name: string; nameFr?: string }): string => (lang === 'fr' && x.nameFr ? x.nameFr : x.name)
export const errText = (e: ApiError): string => (lang === 'fr' ? e.fr : e.en)
export const $ = (cents: number): string => money(cents, lang)
/** For buttons, where a glance matters: $25, but $25.50. Totals and receipts use $(). */
export const short = (cents: number): string => $(cents).replace(/[.,]00(?!\d)/, '')
const loc = (): string => (lang === 'fr' ? 'fr-CA' : 'en-CA')
export const time = (iso: string): string => new Date(iso).toLocaleTimeString(loc(), { hour: 'numeric', minute: '2-digit' })
export const date = (iso: string | Date, o: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }): string => new Date(iso).toLocaleDateString(loc(), o)
export const dateTime = (iso: string): string => `${date(iso, { year: 'numeric', month: 'short', day: 'numeric' })}, ${time(iso)}`
