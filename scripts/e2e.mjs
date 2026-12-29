// A day at the salon, clicked through the real app. Linux: xvfb-run -a npm run e2e
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './drive.mjs'

const a = await launch({ demo: true })
const { page, call } = a
const day = () => { const d = new Date(); return { from: new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString(), to: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).toISOString() } }

// Every screen opens without an error.
for (const b of await page.$$('.rail button[aria-current], .rail button:not([title])')) { await b.click(); await page.waitForTimeout(250); assert.equal(await page.getByText('This screen had a problem').count(), 0) }

// The books balance.
const r = await call('reports.run', day())
assert.equal(r.collectedCents, r.byMethod.reduce((t, m) => t + m.amountCents + m.tipCents, 0))
assert.equal(r.salesCount, 7)

// Pull the plug mid-sale: everything is still there afterwards.
const before = await call('tickets.list')
assert.equal(before.length, 2)
a.app.process().kill('SIGKILL')
const b = await launch({ setup: false, dataDir: a.dataDir })
await b.signIn('Amy', '1234')
assert.equal((await b.call('tickets.list')).length, 2)
assert.equal((await b.call('reports.run', day())).collectedCents, r.collectedCents)

// The trash can takes one item off the sale, and the box around the item opens it.
const lines = b.page.locator('.register-line')
await lines.first().click({ position: { x: 300, y: 80 } })
await b.page.click('.modal button:has-text("Done")')
assert.equal(await lines.count(), 2)
await b.page.click('.register-remove >> nth=0')
await b.page.waitForFunction(() => document.querySelectorAll('.register-line').length === 1)
assert.equal(await b.page.locator('.modal').count(), 0)

// A starting price offers final prices, and the one chosen is the one on the sale.
await b.page.click('.register-tabs button:has-text("Nail services")')
await b.page.click('.register-addons button:has-text("French Tip")')
const prices = b.page.locator('.register-prices button')
assert.deepEqual(await prices.allTextContents(), ['$10', '$15', '$20', '$25', '$30'])
await prices.nth(1).click()
await b.page.click('.modal button:has-text("Add at $15.00")')
assert.match(await lines.last().textContent(), /French Tip.*\$15\.00/)

// Refund, then close the day to the cent.
const [last] = await b.call('sales.search', {})
const sale = await b.call('sales.get', { id: last.id })
const back = await b.call('sales.refund', { saleId: sale.id, lines: sale.lines.map((l) => ({ saleLineId: l.id, qty: l.qty })), tipCents: sale.tipCents, method: 'cash', reason: 'Test', restock: false })
assert.equal(back.totalCents, -sale.totalCents)
const x = await b.call('shift.report', {})
const z = await b.call('shift.close', { countedCents: x.expectedCents, note: '' })
assert.equal(z.differenceCents, 0)

// The team add-on: off at first, then follows a pretend Square.
const square = (members) => b.app.evaluate((_, list) => { globalThis.fetch = async () => { if (!list) throw new Error('offline'); return new Response(JSON.stringify({ team_members: list })) } }, members)
const member = (id, given_name, family_name, status = 'ACTIVE') => ({ id, given_name, family_name, status })
assert.equal((await b.call('auth.state')).settings.team.provider, 'none')
await b.page.click('.rail button:has-text("Settings")')
assert.equal(await b.page.locator('.settings-nav button:has-text("Team add-on")').count(), 0)
await b.page.click('.settings-nav button:has-text("Features")')
await b.page.click('.toggle:has-text("Team from Square")')
await b.page.click('button:has-text("Set it up")')
await b.page.fill('input[type=password]', 'not-a-real-key'); await b.page.keyboard.press('Enter')
await b.page.waitForSelector('text=Saved ••••••••')
await square([member('T1', 'Mai', 'Bell'), member('T2', 'Rosa', 'Lane')])
await b.page.click('button:has-text("Update the team now")')
await b.page.waitForSelector('.notice.good')
await b.page.click('button:has-text("See the team")')
await b.page.click('button:has-text("Same person as Mai")')
await b.page.waitForSelector('.staff-card:has-text("Rosa")')
await b.page.waitForFunction(() => !document.querySelector('.staff-sync .panel'))
await square(null)
await b.page.click('button:has-text("Update now")')
await b.page.waitForSelector('.staff-sync .notice.warn')
await square([member('T1', 'Mai', 'Bell', 'INACTIVE'), member('T2', 'Rosa', 'Lane')])
await b.page.click('button:has-text("Update now")')
await b.page.waitForFunction(() => ![...document.querySelectorAll('.staff-card')].some((c) => c.textContent.includes('Mai')))
assert.deepEqual((await b.call('staff.list', {})).map((s) => s.name), ['Amy', 'Linh', 'Rosa', 'Sophie'])
assert.equal((await b.call('reports.run', day())).byStaff.some((s) => s.name === 'Mai'), true)

// Staff cannot reach the owner's things.
await b.call('auth.logout')
await b.page.reload()
await b.signIn('Sophie', '3333')
await assert.rejects(b.call('settings.update', { language: 'fr' }), /manager/i)
await b.close()
assert.deepEqual([...a.errors, ...b.errors].filter((e) => !/manager/i.test(e)), [])

// "Update ready" shows on any screen after a short pause, stays away during a payment, comes back two hours after "Later", and keeps the open bill.
const dir = mkdtempSync(join(tmpdir(), 'register-'))
mkdirSync(join(dir, 'updates'))
const waiting = join(dir, 'updates', 'new', 'Register.app')
for (const part of ['MacOS/Register', 'Resources/app.asar', 'Frameworks/x', 'Info.plist']) { const f = join(waiting, 'Contents', part); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, '') }
writeFileSync(join(dir, 'updates', 'ready.json'), JSON.stringify({ version: '99.0.0', app: waiting, install: true }))
const u = await launch({ dataDir: dir, settings: { updates: { auto: true } } })
await u.call('shift.open', { floatCents: 10000 })
await u.page.clock.install()
await u.page.reload(); await u.page.waitForSelector('.rail-news')
const card = u.page.locator('.update-prompt'), pass = (minutes) => u.page.clock.runFor(minutes * 60_000)
const upShot = async (name) => { if (process.env.SHOTS) await u.page.screenshot({ path: join(process.env.SHOTS, `update-${name}.png`) }) }
await pass(0.05); assert.equal(await card.count(), 0)
await u.page.click('.rail button:has-text("Customers")')
await pass(0.1); assert.equal(await card.count(), 1); await upShot('customers')
await u.page.click('.rail button:has-text("Register")')
await u.page.click('.register-tile:not(:has(.register-ask)):not(:has-text("+")) >> nth=0')
await u.page.waitForSelector('.register-line'); assert.equal(await card.count(), 1); await upShot('bill')
const later = await u.page.locator('.register-whorow button').count(); if (later) await u.page.click('.register-whorow button >> nth=0')
await u.page.click('.register-take'); await u.page.waitForSelector('.register-stage')
await pass(5); assert.equal(await card.count(), 0)
await u.page.keyboard.press('Escape'); await u.page.waitForSelector('.register-stage', { state: 'detached' })
await pass(0.1); await card.getByText('Later').click(); assert.equal(await card.count(), 0)
for (let i = 0; i < 119; i++) { await pass(1); if (i % 5 === 0) await u.page.mouse.move(300 + i, 300) } // moving, so it does not lock
assert.equal(await card.count(), 0)
await u.page.click('.rail-news'); assert.equal(await card.count(), 1) // the side bar brings it back sooner
await u.page.click('.rail button:has-text("Lock")'); await u.page.waitForSelector('.login')
await pass(0.1); assert.equal(await card.count(), 1); await upShot('login'); await u.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 700)); await u.page.waitForTimeout(400); await upShot('login-small')
await u.app.evaluate(({ app, BrowserWindow }) => { app.relaunch = () => {}; BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 30, width: 1150, height: 720 }) })
const closed = new Promise((ok) => u.app.process().once('exit', ok))
await card.getByText('Update now').click()
await closed
assert.equal(readdirSync(join(dir, 'backups')).length, 1)
assert.deepEqual(u.errors, [])
const u2 = await launch({ setup: false, dataDir: dir, width: null })
await u2.signIn('Amy', '1234'); await u2.page.waitForSelector('.register-line')
await u2.close()

// The window comes back where it was: after that restart, after a normal close, and on screen if its place is gone.
const placeFile = join(dir, 'window.json'), saved = () => JSON.parse(readFileSync(placeFile, 'utf8'))
const opened = async (then) => {
  const w = await launch({ setup: false, dataDir: dir, width: null })
  const box = await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  await then?.(w)
  await w.close()
  return box
}
const place = { x: 40, y: 30, width: 1150, height: 720 }
assert.deepEqual(saved(), { box: place, fullScreen: false })
assert.deepEqual(await opened((w) => w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 60, y: 50, width: 1120, height: 710 }))), place)
assert.deepEqual(await opened(), { x: 60, y: 50, width: 1120, height: 710 })
writeFileSync(placeFile, JSON.stringify({ box: { ...place, x: 9000, y: 9000 }, fullScreen: false }))
const found = await opened((w) => w.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea).then((a) => Object.assign(place, { x: a.x + a.width - 1150, y: a.y + a.height - 720 })))
assert.deepEqual(found, place)

// Cash: half with a bill and its change, the rest exact in one tap. The drawer adds up to the cent.
const k = await launch({ demo: true })
const drawer = (await k.call('shift.report', {})).expectedCents
const cashScreen = () => k.page.click('.register-methods button:has-text("Cash")')
const shown = (selector) => k.page.locator(selector).innerText().then((t) => Math.round(Number(t.replace(/[^\d.]/g, '')) * 100))
const toCollect = '.register-cash .stack:first-child output >> nth=0'
await k.page.click('.register-take')
await k.page.click('button:has-text("Split payment")'); await k.page.click('.register-tips button >> nth=0'); await cashScreen()
const half = await shown(toCollect)
await k.page.keyboard.type('1')
assert.equal(await k.page.locator('.register-cash button:has-text("Done")').isDisabled(), true)
await k.page.click('.register-quick button >> nth=-1')
const change = await shown('.register-change output')
assert.equal(change, await shown('.keypad-out') - half)
await k.page.keyboard.press('Enter')
await cashScreen()
const rest = await shown(toCollect)
assert.deepEqual([half % 5, rest % 5], [0, 0])
await k.page.click('button:has-text("Exact amount")')
await k.page.waitForSelector('text=Change to give')
assert.equal(await shown('.modal .register-huge'), change)
assert.equal((await k.call('shift.report', {})).expectedCents, drawer + half + rest)
await k.close()
assert.deepEqual(k.errors, [])

// Two of the same service, each done by someone else.
const w = await launch({ demo: true })
const ring = () => w.page.click('.register-tile:not(:has(.register-ask)):not(:has-text("+")) >> nth=0')
const name = (who) => w.page.click(`.register-whorow button:has-text("${who}")`)
const people = () => w.page.locator('.register-line .register-who').evaluateAll((all) => all.map((b) => b.lastChild.textContent))
const clear = async () => { await w.page.click('.register-secondary button:has-text("Clear")'); await w.page.click('.modal button:has-text("Clear ticket")'); await w.page.waitForSelector('.register-line', { state: 'detached' }) }
await clear()
await ring(); await name('Sophie'); await ring()
assert.deepEqual(await people(), ['Sophie', 'Sophie'])
assert.equal(await w.page.locator('.register-whorow [aria-pressed=true]').evaluate((b) => b.lastChild.textContent), 'Sophie')
if (process.env.SHOTS) await w.page.screenshot({ path: join(process.env.SHOTS, 'two-ask.png') })
await name('Mai')
assert.deepEqual(await people(), ['Sophie', 'Mai'])
assert.equal(await w.page.locator('.register-whorow').count(), 0)
if (process.env.SHOTS) await w.page.screenshot({ path: join(process.env.SHOTS, 'two-done.png') })
await w.page.click('.register-line-main >> nth=1'); await w.page.click('[aria-label="One more"]'); await w.page.click('.modal button:has-text("Done")')
await name('Linh')
assert.deepEqual(await people(), ['Sophie', 'Mai', 'Linh'])
await clear()
await ring(); await ring(); await name('Mai'); await name('Sophie') // both added before any name
assert.deepEqual((await people()).sort(), ['Mai', 'Sophie'])
assert.equal(await w.page.locator('.register-whorow').count(), 0)
// One service shared between two people, from Reports.
await w.page.click('.rail button:has-text("Reports")')
await w.page.click('.reports-person:has-text("Sophie")')
await w.page.click('.reports-services button >> nth=0')
const both = await w.page.locator('.modal .notice').innerText()
assert.match(both, /All shared/)
await w.page.fill('.sales-tip:has-text("Sophie") input', '20')
await w.page.click('.sales-tip:has-text("Mai") button')
if (process.env.SHOTS) await w.page.screenshot({ path: join(process.env.SHOTS, 'share.png') })
await w.page.click('.modal button:has-text("Save")')
await w.page.waitForSelector('.reports-services button:has-text("Sophie $20.00")')
if (process.env.SHOTS) await w.page.screenshot({ path: join(process.env.SHOTS, 'shared.png') })
await w.close()
assert.deepEqual(w.errors, [])

// The card terminal, with a pretend Helcim: cancelling, losing contact, and a card approved at the last second.
const t = await launch({ demo: true, settings: { terminal: { provider: 'helcim', config: { deviceCode: 'TEST' } } } })
await t.call('settings.setSecret', { key: 'terminal.helcim.apiToken', value: 'not-a-real-key' })
await t.app.evaluate(() => {
  globalThis.helcim = { purchases: 0, sent: null, lose: false, approve: null }
  globalThis.fetch = async (url, init) => {
    const h = globalThis.helcim
    if (init?.method === 'POST') { h.purchases++; h.sent = JSON.parse(init.body); if (h.lose) throw new Error('lost'); return new Response('', { status: 202 }) }
    const asked = new URL(url).searchParams.get('invoiceNumber')
    return new Response(JSON.stringify(h.approve !== null && asked === h.sent?.invoiceNumber ? [{ transactionId: 1, invoiceNumber: asked, type: 'purchase', status: 'APPROVED', amount: h.sent.transactionAmount + h.approve, cardNumber: '4242********4242', cardType: 'VI' }] : []))
  }
})
const helcim = (patch) => t.app.evaluate((_, p) => Object.assign(globalThis.helcim, p), patch)
const shot = async (name) => { if (process.env.SHOTS) await t.page.screenshot({ path: join(process.env.SHOTS, `card-${name}.png`) }) }
const press = (text) => t.page.click(`.register-stage button:text-is("${text}"), .register-stage button:has(span:text-is("${text}"))`), says = (text) => t.page.waitForSelector(`.register-stage h3:has-text("${text}")`)
const sold = (await t.call('sales.search', {})).length
await t.page.click('.register-take'); await press('Card')
await says('Waiting for the card'); await shot('waiting')
await press('Cancel'); await says('Press Cancel on the terminal'); await shot('cancel')
await press('It’s cancelled'); await says('How is the customer paying?')
await helcim({ lose: true }); await press('Card')
await says('Did the terminal say Approved?'); await shot('ask')
await press('No'); await says('Press Cancel on the terminal')
await press('It’s cancelled'); await says('How is the customer paying?')
await press('Card'); await says('Did the terminal say Approved?')
await press('Yes'); await says('Tip on the terminal?'); await shot('tip')
await t.page.keyboard.type('500'); await press('Add $5.00 tip')
await t.page.waitForSelector('.register-done')
const paid = await t.call('sales.get', { id: (await t.call('sales.search', {}))[0].id })
assert.equal(paid.payments.length, 1); assert.equal(paid.tipCents, 500)
await t.page.keyboard.press('Escape'); await t.page.reload(); await t.page.waitForSelector('.rail')
// approved on the terminal while someone presses Cancel: the sale is recorded, and the card is charged once
await t.page.click('.register-tile:not(:has(.register-ask)):not(:has-text("+")) >> nth=0')
await t.page.click('.register-take'); await helcim({ lose: false }); await press('Card')
await says('Waiting for the card'); await press('Cancel')
await helcim({ approve: 3 }); await press('It’s cancelled')
await t.page.waitForSelector('.register-done')
const charged = await t.call('sales.search', {})
assert.equal(charged.length, sold + 2)
assert.equal((await t.call('sales.get', { id: charged[0].id })).tipCents, 300)
assert.equal(await t.app.evaluate(() => globalThis.helcim.purchases), 4)
await t.close()
assert.deepEqual(t.errors, [])

// A card refund, against a pretend Helcim: the answer gets lost, the register finds the refund, and never sends a second one.
{
  const h = await launch({ demo: true, settings: { terminal: { provider: 'helcim', config: { deviceCode: 'TEST' } } } })
  await h.call('settings.setSecret', { key: 'terminal.helcim.apiToken', value: 'not-a-real-key' })
  await h.app.evaluate(() => {
    const helcim = globalThis.helcim = { rows: [], sent: [], answer: 'lost' }
    const card = { status: 'APPROVED', cardNumber: '4242424242', cardType: 'VI', cardBatchId: 7 }
    globalThis.fetch = async (url, init) => {
      const reply = (body, status = 200) => new Response(JSON.stringify(body), { status }), path = String(url).split('/v2')[1]
      if (init?.method !== 'POST') return reply(path.startsWith('/card-batches/') ? { closed: true } : path.startsWith('/card-transactions/') ? helcim.rows.find((r) => path.endsWith(`/${r.transactionId}`)) : helcim.rows)
      const body = JSON.parse(init.body)
      helcim.sent.push(path)
      if (path.endsWith('/payment/purchase')) { helcim.rows.push({ ...card, transactionId: 501, type: 'purchase', amount: body.transactionAmount, invoiceNumber: body.invoiceNumber }); return new Response(null, { status: 202 }) }
      if (helcim.answer === 'key') return reply({ errors: 'Unauthorized' }, 403)
      helcim.next = { ...card, transactionId: 502, type: 'refund', amount: body.amount }
      throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })
    }
  })
  const shot = async (name) => { if (process.env.SHOTS) await h.page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }) }
  const [ticket] = await h.call('tickets.list')
  const due = (await h.call('checkout.get', { ticketId: ticket.id })).dueCents
  await h.call('checkout.terminalStart', { ticketId: ticket.id, amountCents: due, tipCents: 0 })
  for (let i = 0; (await h.call('checkout.get', { ticketId: ticket.id })).dueCents && i < 40; i++) await h.page.waitForTimeout(250)
  const { sale: paid } = await h.call('checkout.complete', { ticketId: ticket.id })
  await h.page.click('.rail button:has-text("Receipts")')
  await h.page.click(`.sales-list button:has-text("#${paid.number}")`)
  await h.page.click('.sales-actions button:has-text("Refund")')
  await h.page.click('.modal button:has-text("Everything")'); await h.page.click('.modal button:has-text("Next")')
  await h.page.waitForSelector('.modal .notice:has-text("goes back to Visa •••• 4242")'); await shot('refund-how')
  await h.page.click('.modal button:has-text("Next")'); await h.page.click('.modal button:has-text("Not satisfied")')
  const sendIt = () => h.page.click('.modal footer button:has-text("Refund $"), .modal .btn.primary:has-text("Refund $")')
  await h.app.evaluate(() => { globalThis.helcim.answer = 'key' })
  await sendIt(); await h.page.waitForSelector('text=Transaction Processing to Admin'); await shot('refund-key')
  await h.app.evaluate(() => { globalThis.helcim.answer = 'lost' })
  await h.page.click('.modal button:has-text("Try again")'); await sendIt()
  await h.page.waitForSelector('text=Was the card refunded?'); await shot('refund-unknown')
  await assert.rejects(h.call('shift.close', { countedCents: 0, note: '' }), /not finished/)
  await h.app.evaluate(() => { globalThis.helcim.rows.push(globalThis.helcim.next) })
  await h.page.waitForSelector('text=Refund done'); await shot('refund-done')
  assert.deepEqual(await h.app.evaluate(() => globalThis.helcim.sent), ['/devices/TEST/payment/purchase', '/payment/refund', '/payment/refund'])
  const refunded = await h.call('sales.get', { id: paid.id })
  assert.deepEqual(refunded.lines.map((l) => l.refundedQty), refunded.lines.map((l) => l.qty))
  await h.close()
  assert.deepEqual(h.errors.filter((e) => !/not finished/.test(e)), [])
}

// First-run setup, start to finish, for a store in New York that types its own list.
const c = await launch({ setup: false })
const next = () => c.page.click('.setup > footer .btn.primary')
await next()
await c.page.click('.setup-choice:has-text("Start blank")'); await next()
await c.page.fill('.setup-split input >> nth=0', 'Test Nails'); await next()
await c.page.click('[role=radio]:has-text("United States")')
await c.page.selectOption('.settings-region select', 'NY')
await c.page.fill('.settings-taxgrid input >> nth=0', '8.875'); await c.page.keyboard.press('Enter'); await next()
await c.page.fill('.setup-row input >> nth=0', 'Manicure')
await c.page.fill('.setup-row .money-input input', '25'); await c.page.keyboard.press('Enter')
await c.page.keyboard.type('Pedicure'); await next()
await c.page.fill('.setup-split input >> nth=0', 'Ana')
for (let i = 0; i < 2; i++) { await c.page.evaluate(() => document.activeElement?.blur()); await c.page.keyboard.type('1234'); await c.page.keyboard.press('Enter') }
await next()
await next()
await c.page.waitForSelector('.rail')
const { settings } = await c.call('auth.state')
assert.equal(settings.store.country, 'US'); assert.equal(settings.taxes[0].ratePpm, 88750); assert.equal(settings.updates.auto, false)
assert.deepEqual((await c.call('catalog.list', {})).items.map((i) => [i.name, i.priceCents]), [['Manicure', 2500], ['Pedicure', null]])
assert.deepEqual(c.errors, [])
await c.close()
console.log('e2e ok')
