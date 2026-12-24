import type { PaymentMethod } from '@shared/types'
import { $, L } from '@/lib/i18n'

export const methodName = (m: PaymentMethod): string => ({
  cash: L('Cash', 'Comptant'), card: L('Card', 'Carte'), giftcard: L('Gift card', 'Carte-cadeau'), etransfer: L('E-transfer', 'Virement Interac'), other: L('Other', 'Autre')
})[m]

/** How far the counted cash is from what it should be, in plain words. */
export const differenceText = (cents: number): string =>
  cents === 0 ? L('Exactly right', 'Le compte est exact') : cents < 0 ? L(`${$(-cents)} short`, `Il manque ${$(-cents)}`) : L(`${$(cents)} over`, `${$(cents)} de trop`)
