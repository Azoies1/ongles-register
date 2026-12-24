// A day at the salon, clicked through the real app. Linux: xvfb-run -a npm run e2e
import assert from 'node:assert/strict'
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

// Refund, then close the day to the cent.
const [last] = await b.call('sales.search', {})
const sale = await b.call('sales.get', { id: last.id })
const back = await b.call('sales.refund', { saleId: sale.id, lines: sale.lines.map((l) => ({ saleLineId: l.id, qty: l.qty })), tipCents: sale.tipCents, method: 'cash', reason: 'Test', restock: false })
assert.equal(back.totalCents, -sale.totalCents)
const x = await b.call('shift.report', {})
const z = await b.call('shift.close', { countedCents: x.expectedCents, note: '' })
assert.equal(z.differenceCents, 0)

// Staff cannot reach the owner's things.
await b.call('auth.logout')
await b.page.reload()
await b.signIn('Sophie', '3333')
await assert.rejects(b.call('settings.update', { language: 'fr' }), /manager/i)
await b.close()
assert.deepEqual([...a.errors, ...b.errors].filter((e) => !/manager/i.test(e)), [])
console.log('e2e ok')
