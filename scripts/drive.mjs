// Launch the built app on a throwaway data folder, for tests and screenshots.
//   import { launch } from './drive.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')

export async function launch({ setup = true, demo = false, dataDir = mkdtempSync(join(tmpdir(), 'register-')), width = 1920, height = 1040, settings = {} } = {}) {
  const env = { ...process.env, REGISTER_DATA_DIR: dataDir }
  delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', '--disable-gpu', '.'], env })
  const page = await app.firstWindow()
  // a headless Linux box has no keychain: without this, saving an API token is refused
  if (process.platform === 'linux') await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true))
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.unmaximize(); b.setContentSize(w, h) }, [width, height])
  await page.waitForFunction(() => document.querySelector('#root')?.childElementCount)
  /** call('sales.search', {}) through the real bridge; throws on failure */
  const call = (channel, input, pin) => page.evaluate(async ([c, i, p]) => { const r = await window.register.call(c, i, p); if (!r.ok) throw new Error(c + ': ' + r.error.en); return r.data }, [channel, input, pin])
  /** what the person sees after signing in */
  const signIn = async (name, pin) => { await page.click(`.person:has-text("${name}")`); await page.keyboard.type(pin); await page.keyboard.press('Enter'); await page.waitForSelector('.rail') }
  if (setup) {
    const taxes = [{ id: 'gst', name: 'GST', nameFr: 'TPS', ratePpm: 50000, number: '123456789 RT0001' }, { id: 'qst', name: 'QST', nameFr: 'TVQ', ratePpm: 99750, number: '1234567890 TQ0001' }]
    await call('setup.complete', { profileId: 'amy-ongles-spa', ownerName: 'Amy', ownerPin: '1234', importCatalog: true, settings: { taxes, terminal: { provider: 'manual' }, printer: { driver: 'none' }, appointments: { provider: 'none' }, ...settings } })
    if (demo) await seed(call)
    await page.reload(); await page.waitForSelector('.rail')
  }
  return { app, page, call, signIn, errors, dataDir, close: () => app.close() }
}
/** Made-up people, prices and sales so screens have something to show. */
async function seed(call) {
  const { items } = await call('catalog.list', {})
  for (const [n, i] of items.entries()) if (n % 7 !== 6) await call('catalog.saveItem', { ...i, priceCents: 1500 + (n % 9) * 500 })
  const team = []
  for (const [name, role, color, pin] of [['Linh', 'manager', '#a8326e', '2222'], ['Sophie', 'staff', '#2f6fb3', '3333'], ['Mai', 'staff', '#b0671b', '4444']]) team.push(await call('staff.save', { name, role, color, pin, active: true, commissionPct: 40 }))
  const people = []
  for (const [name, phone] of [['Émilie Tremblay', '514 555 0142'], ['Sarah Cohen', '514 555 0178'], ['Chloé Gagnon', '438 555 0111'], ['Priya Nair', '450 555 0190']]) people.push(await call('customers.save', { name, phone }))
  await call('shift.open', { floatCents: 20000 })
  const now = new Date().toISOString(), priced = items.slice(0, 6)
  for (let n = 0; n < 9; n++) {
    const id = crypto.randomUUID(), who = people[n % 5]
    const line = (i, k) => ({ id: crypto.randomUUID(), kind: i.kind, itemId: i.id, name: i.name, qty: 1, unitCents: 1500 + k * 500, taxIds: i.taxIds, discount: null, staffId: team[(n + k) % 3].id, note: '', giftCode: null })
    await call('tickets.save', { id, label: '', customerId: who?.id ?? null, customerName: who?.name ?? null, lines: [line(priced[n % 6], n % 6), line(priced[(n + 2) % 6], (n + 2) % 6)], discount: n === 4 ? { type: 'percent', value: 10, reason: 'Birthday' } : null, note: '', appointmentId: null, createdAt: now, updatedAt: now })
    if (n >= 7) continue // leave two held tickets
    if (n % 3 === 0) await call('checkout.pay', { ticketId: id, method: 'cash', tenderedCents: 20000, tipCents: 500 })
    else await call('checkout.pay', { ticketId: id, method: 'card', tipCents: 700 + n * 100 })
    await call('checkout.complete', { ticketId: id })
  }
}
