// What the register sends to the reports website, and how the website adds days up.
import type { Lang, Report } from './types'

/** Totals of one local day. Never single sales, clients or card details. */
export type DayReport = Omit<Report, 'from' | 'to' | 'byDay' | 'averageSaleCents'>
export interface SiteStore { name: string; lang: Lang; /** IANA name, so "today" is the store's today */ timeZone: string }
export interface Push { /** forget the days sent before */ reset: boolean; store: SiteStore; days: { day: string; report: DayReport }[] }
export interface SiteData { store: SiteStore; /** last time the register got in touch */ updatedAt: string; /** made-up sales, until a register is connected */ example: boolean; days: { day: string; report: DayReport }[] }

export function toDay({ from: _f, to: _t, byDay: _d, averageSaleCents: _a, ...rest }: Report): DayReport { return rest }

/** Adds the numbers of rows that share a key; anything else keeps the value of the latest day. */
function addUp<X extends object>(lists: X[][], key: (x: X) => unknown): X[] {
  const out = new Map<unknown, X>()
  for (const x of lists.flat()) {
    const was = out.get(key(x)) as Record<string, unknown> | undefined
    out.set(key(x), was ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'number' && k !== 'commissionPct' && k !== 'hour' ? (was[k] as number) + v : v])) as X : x)
  }
  return [...out.values()]
}

/** The same figures the register shows for these days. `days` is in date order. */
export function addDays(days: { day: string; report: DayReport }[]): Omit<Report, 'from' | 'to'> {
  const r = days.map((d) => d.report), sum = (f: (x: DayReport) => number): number => r.reduce((a, x) => a + f(x), 0)
  const salesCount = sum((x) => x.salesCount), grossCents = sum((x) => x.grossCents), discountCents = sum((x) => x.discountCents)
  const biggest = (a: { netCents: number }, b: { netCents: number }): number => b.netCents - a.netCents
  return {
    salesCount, grossCents, discountCents, refundsCount: sum((x) => x.refundsCount), refundsCents: sum((x) => x.refundsCents), netCents: sum((x) => x.netCents), taxCents: sum((x) => x.taxCents),
    tipCents: sum((x) => x.tipCents), roundingCents: sum((x) => x.roundingCents), giftSoldCents: sum((x) => x.giftSoldCents), collectedCents: sum((x) => x.collectedCents),
    averageSaleCents: salesCount ? Math.round((grossCents - discountCents) / salesCount) : 0,
    byMethod: addUp(r.map((x) => x.byMethod), (x) => x.method).sort((a, b) => b.amountCents - a.amountCents),
    byTax: addUp(r.map((x) => x.byTax), (x) => x.taxId),
    byCategory: addUp(r.map((x) => x.byCategory), (x) => x.name).sort(biggest),
    byItem: addUp(r.map((x) => x.byItem), (x) => `${x.kind}\n${x.name}`).sort(biggest),
    byStaff: addUp(r.map((x) => x.byStaff), (x) => x.staffId).map((x) => ({ ...x, commissionCents: Math.round(x.commissionRaw) || 0 }))
      .sort((a, b) => b.servicesNetCents + b.productsNetCents - a.servicesNetCents - a.productsNetCents),
    byDay: days.map(({ day, report }) => ({ day, count: report.salesCount, netCents: report.netCents, tipCents: report.tipCents })),
    byHour: addUp(r.map((x) => x.byHour), (x) => x.hour).sort((a, b) => a.hour - b.hour)
  }
}
