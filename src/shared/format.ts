import type { Lang } from './types'
/** 1234 → "$12.34" / "12,34 $" */
export function money(cents: number, lang: Lang = 'en'): string {
  const neg = cents < 0 ? '-' : '', a = Math.abs(Math.round(cents))
  const whole = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'fr' ? '\u00a0' : ',')
  const c = (a % 100).toString().padStart(2, '0')
  return lang === 'fr' ? `${neg}${whole},${c}\u00a0$` : `${neg}$${whole}.${c}`
}
/** "12.5", "12,50", "$1 200" → cents; null when it is not a number */
export function parseMoney(s: string): number | null {
  const t = s.replace(/[\s\u00a0$]/g, '').replace(/,(\d{1,2})$/, '.$1').replace(/,/g, '')
  if (!/^-?(\d+\.?\d{0,2}|\.\d{1,2})$/.test(t)) return null
  return Math.round(parseFloat(t) * 100)
}
/** 99750 → "9.975%" / "9,975 %" */
export const rate = (ppm: number, lang: Lang = 'en'): string => { const n = String(+(ppm / 10_000).toFixed(4)); return lang === 'fr' ? `${n.replace('.', ',')}\u00a0%` : `${n}%` }
/** Local-calendar day range as ISO instants, [from, to). */
export function dayRange(d: Date, days = 1): { from: string; to: string } {
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()), b = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days)
  return { from: a.toISOString(), to: b.toISOString() }
}
