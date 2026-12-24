import type { ItemKind, TaxRate } from './types'
export type Country = 'CA' | 'US'
export interface Region { code: string; name: string; nameFr: string; taxes: TaxRate[] }

const t = (id: string, name: string, nameFr: string, ratePpm: number, on?: ItemKind[]): TaxRate => ({ id, name, nameFr, ratePpm, number: '', ...(on ? { on } : {}) })
const gst = t('gst', 'GST', 'TPS', 50_000)
const hst = (r: number): TaxRate[] => [t('hst', 'HST', 'TVH', r)]
/** Starting points only: the owner confirms rates in setup and can edit them in Settings. Checked December 2026. */
export const provinces: Region[] = [
  { code: 'QC', name: 'Quebec', nameFr: 'Québec', taxes: [gst, t('qst', 'QST', 'TVQ', 99_750)] },
  { code: 'ON', name: 'Ontario', nameFr: 'Ontario', taxes: hst(130_000) },
  { code: 'BC', name: 'British Columbia', nameFr: 'Colombie-Britannique', taxes: [gst, t('pst', 'PST', 'TVP', 70_000, ['product'])] },
  { code: 'AB', name: 'Alberta', nameFr: 'Alberta', taxes: [gst] },
  { code: 'MB', name: 'Manitoba', nameFr: 'Manitoba', taxes: [gst, t('pst', 'RST', 'TVD', 70_000, ['product'])] },
  { code: 'SK', name: 'Saskatchewan', nameFr: 'Saskatchewan', taxes: [gst, t('pst', 'PST', 'TVP', 60_000)] },
  { code: 'NS', name: 'Nova Scotia', nameFr: 'Nouvelle-Écosse', taxes: hst(140_000) },
  { code: 'NB', name: 'New Brunswick', nameFr: 'Nouveau-Brunswick', taxes: hst(150_000) },
  { code: 'NL', name: 'Newfoundland and Labrador', nameFr: 'Terre-Neuve-et-Labrador', taxes: hst(150_000) },
  { code: 'PE', name: 'Prince Edward Island', nameFr: 'Île-du-Prince-Édouard', taxes: hst(150_000) },
  { code: 'YT', name: 'Yukon', nameFr: 'Yukon', taxes: [gst] },
  { code: 'NT', name: 'Northwest Territories', nameFr: 'Territoires du Nord-Ouest', taxes: [gst] },
  { code: 'NU', name: 'Nunavut', nameFr: 'Nunavut', taxes: [gst] }
]
/**
 * The statewide rate only. Counties and cities add their own, so setup asks for the store's total rate.
 * Most states tax goods but not nail or hair services; '*' marks those that usually tax services too.
 * AK has no state tax but some towns do; null = no sales tax at all.
 */
const us: [code: string, name: string, nameFr: string, percent: number | null, services?: '*'][] = [
  ['AL', 'Alabama', 'Alabama', 4], ['AK', 'Alaska', 'Alaska', 0], ['AZ', 'Arizona', 'Arizona', 5.6], ['AR', 'Arkansas', 'Arkansas', 6.5], ['CA', 'California', 'Californie', 7.25],
  ['CO', 'Colorado', 'Colorado', 2.9], ['CT', 'Connecticut', 'Connecticut', 6.35], ['DE', 'Delaware', 'Delaware', null], ['DC', 'District of Columbia', 'District de Columbia', 6], ['FL', 'Florida', 'Floride', 6],
  ['GA', 'Georgia', 'Géorgie', 4], ['HI', 'Hawaii', 'Hawaï', 4, '*'], ['ID', 'Idaho', 'Idaho', 6], ['IL', 'Illinois', 'Illinois', 6.25], ['IN', 'Indiana', 'Indiana', 7],
  ['IA', 'Iowa', 'Iowa', 6], ['KS', 'Kansas', 'Kansas', 6.5], ['KY', 'Kentucky', 'Kentucky', 6], ['LA', 'Louisiana', 'Louisiane', 5], ['ME', 'Maine', 'Maine', 5.5],
  ['MD', 'Maryland', 'Maryland', 6], ['MA', 'Massachusetts', 'Massachusetts', 6.25], ['MI', 'Michigan', 'Michigan', 6], ['MN', 'Minnesota', 'Minnesota', 6.875], ['MS', 'Mississippi', 'Mississippi', 7],
  ['MO', 'Missouri', 'Missouri', 4.225], ['MT', 'Montana', 'Montana', null], ['NE', 'Nebraska', 'Nebraska', 5.5], ['NV', 'Nevada', 'Nevada', 6.85], ['NH', 'New Hampshire', 'New Hampshire', null],
  ['NJ', 'New Jersey', 'New Jersey', 6.625], ['NM', 'New Mexico', 'Nouveau-Mexique', 4.875, '*'], ['NY', 'New York', 'New York', 4], ['NC', 'North Carolina', 'Caroline du Nord', 4.75], ['ND', 'North Dakota', 'Dakota du Nord', 5],
  ['OH', 'Ohio', 'Ohio', 5.75], ['OK', 'Oklahoma', 'Oklahoma', 4.5], ['OR', 'Oregon', 'Oregon', null], ['PA', 'Pennsylvania', 'Pennsylvanie', 6], ['RI', 'Rhode Island', 'Rhode Island', 7],
  ['SC', 'South Carolina', 'Caroline du Sud', 6], ['SD', 'South Dakota', 'Dakota du Sud', 4.2, '*'], ['TN', 'Tennessee', 'Tennessee', 7], ['TX', 'Texas', 'Texas', 6.25], ['UT', 'Utah', 'Utah', 4.85],
  ['VT', 'Vermont', 'Vermont', 6], ['VA', 'Virginia', 'Virginie', 5.3], ['WA', 'Washington', 'Washington', 6.5], ['WV', 'West Virginia', 'Virginie-Occidentale', 6, '*'], ['WI', 'Wisconsin', 'Wisconsin', 5], ['WY', 'Wyoming', 'Wyoming', 4]
]
export const states: Region[] = us.map(([code, name, nameFr, percent, services]) => ({
  code, name, nameFr, taxes: percent === null ? [] : [t('sales-tax', 'Sales tax', 'Taxe de vente', Math.round(percent * 10_000), services ? undefined : ['product'])]
}))
export const regionsOf = (c: Country): Region[] => (c === 'US' ? states : provinces)
/** Province and state codes never overlap. */
export function findRegion(code: string | undefined): { country: Country; region: Region } | undefined {
  for (const country of ['CA', 'US'] as Country[]) { const region = regionsOf(country).find((r) => r.code === code); if (region) return { country, region } }
}
/** The taxes a new service or product starts with. */
export const taxesFor = (taxes: TaxRate[], kind: ItemKind): string[] => taxes.filter((x) => !x.on || x.on.includes(kind)).map((x) => x.id)
