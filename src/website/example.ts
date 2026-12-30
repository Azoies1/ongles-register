// Made-up sales, shown until a register is connected. The same day always gives the same figures.
import type { PaymentMethod } from '@shared/types'
import type { DayReport, SiteData, SiteStore } from '@shared/website'

const store: SiteStore = { name: 'Example Salon', lang: 'en', timeZone: 'America/Toronto' }
const team = [['Alex', 45], ['Robin', 45], ['Sam', 40], ['Charlie', 40]] as const
const menu = [['Manicure', 'Hands', 3500], ['Gel manicure', 'Hands', 5000], ['Full set', 'Hands', 7000], ['Pedicure', 'Feet', 5500], ['Gel pedicure', 'Feet', 7000], ['Hand cream', 'Products', 1800]] as const
const taxes = [['gst', 'GST', 'TPS', 0.05], ['qst', 'QST', 'TVQ', 0.09975]] as const

/** A small repeatable random generator (mulberry32). */
function dice(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const row = <X>(list: X[], same: (x: X) => boolean, make: X): X => list.find(same) ?? (list.push(make), make)

function exampleDay(day: string, untilHour: number): DayReport {
  const roll = dice(Date.parse(day) / 86_400_000), weekday = new Date(day).getUTCDay()
  const r: DayReport = { salesCount: 0, refundsCount: 0, grossCents: 0, discountCents: 0, refundsCents: 0, netCents: 0, taxCents: 0, tipCents: 0, roundingCents: 0, giftSoldCents: 0, collectedCents: 0, byMethod: [], byTax: [], byCategory: [], byItem: [], byStaff: [], byHour: [] }
  const count = Math.round([14, 9, 10, 12, 17, 22, 24][weekday] * (0.8 + roll() * 0.4))
  for (let i = 0; i < count; i++) {
    const hour = 10 + Math.floor((i / count) * 8), [who, pct] = team[Math.floor(roll() * team.length)], [name, category, cents] = menu[Math.floor(roll() * menu.length)]
    const tip = category === 'Products' ? 0 : Math.round(cents * [0, 0.15, 0.18, 0.2][Math.floor(roll() * 4)]), method: PaymentMethod = roll() < 0.7 ? 'card' : roll() < 0.8 ? 'cash' : 'etransfer'
    if (hour >= untilHour) break
    let tax = 0
    for (const [taxId, en, nameFr, rate] of taxes) { const c = Math.round(cents * rate); tax += c; row(r.byTax, (x) => x.taxId === taxId, { taxId, name: en, nameFr, cents: 0 }).cents += c }
    const product = category === 'Products'
    r.salesCount++; r.grossCents += cents; r.netCents += cents; r.taxCents += tax; r.tipCents += tip; r.collectedCents += cents + tax + tip
    const m = row(r.byMethod, (x) => x.method === method, { method, count: 0, amountCents: 0, tipCents: 0 }); m.count++; m.amountCents += cents + tax; m.tipCents += tip
    const c = row(r.byCategory, (x) => x.name === category, { name: category, qty: 0, netCents: 0 }); c.qty++; c.netCents += cents
    const it = row(r.byItem, (x) => x.name === name, { name, kind: product ? 'product' : 'service', qty: 0, netCents: 0 }); it.qty++; it.netCents += cents
    const h = row(r.byHour, (x) => x.hour === hour, { hour, count: 0, netCents: 0 }); h.count++; h.netCents += cents
    const s = row(r.byStaff, (x) => x.staffId === who, { staffId: who, name: who, count: 0, servicesNetCents: 0, productsNetCents: 0, tipCents: 0, commissionPct: pct, commissionCents: 0, commissionRaw: 0 })
    s.count++; s.tipCents += tip
    if (product) s.productsNetCents += cents
    else { s.servicesNetCents += cents; s.commissionRaw += (cents * pct) / 100; s.commissionCents = Math.round(s.commissionRaw) }
  }
  return r
}

export function exampleData(from: string, to: string, now = new Date()): SiteData {
  const today = now.toLocaleDateString('en-CA', { timeZone: store.timeZone }), hour = Number(now.toLocaleTimeString('en-GB', { timeZone: store.timeZone, hour: '2-digit' }))
  const days: SiteData['days'] = []
  for (let t = Date.parse(from); t <= Date.parse(to) && days.length < 400; t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10)
    if (day > today) break
    const report = exampleDay(day, day === today ? hour : 24)
    if (report.salesCount) days.push({ day, report })
  }
  return { store, updatedAt: now.toISOString(), example: true, days }
}
