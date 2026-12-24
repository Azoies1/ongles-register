import type { ScreenModule } from './types'
import register from './register'
import appointments from './appointments'
import customers from './customers'
import sales from './sales'
import giftcards from './giftcards'
import cash from './cash'
import reports from './reports'
import catalog from './catalog'
import staff from './staff'
import settings from './settings'
/** Side bar order. Settings can switch each one off, except register and settings. */
export const modules: ScreenModule[] = [register, appointments, customers, sales, giftcards, cash, reports, catalog, staff, settings]
