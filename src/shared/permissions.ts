import type { Channel } from './api'
import type { Role } from './types'
export type Permission = 'sell' | 'discount' | 'refund' | 'drawer' | 'shift' | 'viewReports' | 'manageCatalog' | 'manageStaff' | 'manageSettings' | 'adjustGiftcards'
export const rolePermissions: Record<Role, Permission[]> = {
  staff: ['sell', 'shift'],
  manager: ['sell', 'discount', 'refund', 'drawer', 'shift', 'viewReports', 'manageCatalog', 'adjustGiftcards'],
  owner: ['sell', 'discount', 'refund', 'drawer', 'shift', 'viewReports', 'manageCatalog', 'adjustGiftcards', 'manageStaff', 'manageSettings']
}
export const can = (role: Role | undefined, p: Permission): boolean => !!role && rolePermissions[role].includes(p)
/** 'public' = no login needed. 'setup' = only before setup is done. Enforced in the main process. */
export const channelAccess: Record<Channel, Permission | 'public' | 'setup'> = {
  'auth.state': 'public', 'auth.login': 'public', 'auth.logout': 'public', 'setup.profiles': 'public', 'setup.complete': 'setup', 'setup.importProfile': 'setup', 'profile.export': 'manageSettings', 'practice.set': 'sell',
  'settings.update': 'manageSettings', 'settings.setSecret': 'manageSettings', 'settings.secrets': 'manageSettings', 'settings.adapters': 'manageSettings',
  'catalog.list': 'sell', 'catalog.saveCategory': 'manageCatalog', 'catalog.saveItem': 'manageCatalog', 'catalog.reorder': 'manageCatalog', 'catalog.adjustStock': 'manageCatalog', 'catalog.applyTaxes': 'manageSettings', 'catalog.importCsv': 'manageCatalog',
  'staff.list': 'sell', 'staff.save': 'manageStaff', 'team.state': 'manageStaff', 'team.sync': 'manageStaff', 'team.match': 'manageStaff',
  'website.state': 'manageSettings', 'website.send': 'manageSettings',
  'customers.search': 'sell', 'customers.get': 'sell', 'customers.save': 'sell', 'customers.archive': 'manageCatalog',
  'tickets.list': 'sell', 'tickets.save': 'sell', 'tickets.remove': 'sell',
  'checkout.get': 'sell', 'checkout.pay': 'sell', 'checkout.unpay': 'sell', 'checkout.terminalStart': 'sell', 'checkout.terminalCheck': 'sell', 'checkout.terminalResolve': 'sell', 'checkout.complete': 'sell',
  'sales.search': 'sell', 'sales.get': 'sell', 'sales.refund': 'refund', 'sales.setTips': 'refund', 'sales.setShares': 'refund', 'refund.card': 'refund', 'refund.state': 'sell', 'refund.check': 'sell', 'refund.resolve': 'refund',
  'giftcards.search': 'sell', 'giftcards.get': 'sell', 'giftcards.adjust': 'adjustGiftcards', 'giftcards.newCode': 'sell',
  'shift.current': 'sell', 'shift.open': 'shift', 'shift.move': 'shift', 'shift.report': 'shift', 'shift.close': 'shift', 'shift.list': 'viewReports',
  'reports.run': 'viewReports', 'reports.services': 'viewReports', 'reports.exportCsv': 'viewReports',
  'print.receipt': 'sell', 'print.shift': 'shift', 'print.report': 'viewReports', 'print.test': 'manageSettings', 'printer.discover': 'manageSettings', 'printer.setupUsb': 'manageSettings', 'drawer.open': 'drawer',
  'appointments.list': 'sell', 'appointments.sync': 'sell', 'appointments.toTicket': 'sell', 'integrations.test': 'manageSettings',
  'backup.run': 'manageSettings', 'backup.list': 'manageSettings', 'backup.chooseFolder': 'manageSettings', 'backup.restore': 'manageSettings',
  'updates.state': 'public', 'updates.check': 'manageSettings', 'updates.fromFile': 'manageSettings', 'updates.install': 'public' /* the handler asks for an owner unless updates are automatic; the sign-in screen offers it too */,
  'audit.list': 'manageSettings', 'system.info': 'sell', 'system.quit': 'public'
}
