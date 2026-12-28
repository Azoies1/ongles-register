import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createContext, type Ctx } from '../src/main/context'
import { openDb } from '../src/main/db'
import { NotSentError, type TerminalOutcome } from '../src/main/adapters/types'
import { NeedsPersonError, terminalFor } from '../src/main/adapters/terminals'
import { hideCards, judge, readManifest } from '../src/main/adapters/terminals/standard'
import { connectorsService } from '../src/main/services/connectors'
import { authService, seedPractice } from '../src/main/services/auth'
import { nodeBox } from './connector-box'
import { testCtx, testPlatform } from './helpers'

const manifest = (over: object = {}): string => `/* register-terminal ${JSON.stringify({ standard: 1, id: 'acme', name: 'Acme', version: '1.0.0', author: 'Someone', countries: ['CA'], hosts: ['api.acme.com'], fields: [{ key: 'key', label: 'Key', labelFr: 'Clé', secret: true }, { key: 'device', label: 'Device', labelFr: 'Appareil', secret: false }], ...over })} */\n`
const code = (body: string, over: object = {}): string => manifest(over) + `module.exports = { async start(env, p) {}, async check(env, p) { return { status: 'waiting' } }, async test(env) { return 'ok' }, ${body} }`
const approval = (over = ''): string => `({ status: 'approved', reference: p.reference, transactionId: 'T1', chargedCents: p.amountCents + p.tipCents, currency: 'CAD', cardLast4: '4242', cardBrand: 'Visa', ${over} })`

let ctx: Ctx, box: ReturnType<typeof nodeBox>, file = ''
const pay = { reference: 'RTEST0001', amountCents: 5000, tipCents: 500, startedAt: '' }
const service = (): ReturnType<typeof connectorsService> => connectorsService(ctx)
async function install(source: string): Promise<void> {
  writeFileSync(file, source)
  const s = service(), found = (await s['connectors.choose']())!
  s['connectors.install']({ sha: found.sha })
}
const attempt = (reference: string, over: { status?: string; transaction?: string; provider?: string } = {}): void => {
  const t = ctx.id()
  ctx.db.prepare("INSERT INTO terminal_attempts (id, ticket_id, provider, reference, amount_cents, tip_cents, status, message, transaction_id, created_at, updated_at) VALUES (?,?,?,?,5000,500,?,'',?,?,?)").run(t, t, over.provider ?? 'acme', reference, over.status ?? 'approved', over.transaction ?? null, ctx.now(), ctx.now())
}
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
/** a pretend company: answers by "METHOD path" */
type Server = (req: { method: string; url: URL; path: string; body: string; headers: Headers }) => Response | Promise<Response>
let sent: { method: string; path: string; body: string; headers: Headers; host: string }[] = []
const network = (cause: string) => (): never => { throw new TypeError('fetch failed', { cause: { code: cause } }) }
function terminal(id: string, server: Server = () => json({}, 500)) {
  const { adapter, env } = terminalFor(ctx, id)
  sent = []
  const fetcher = async (u: URL, init: RequestInit): Promise<Response> => {
    const req = { method: init.method!, url: u, path: u.pathname + u.search, body: String(init.body ?? ''), headers: new Headers(init.headers), host: u.hostname }
    sent.push(req)
    return server(req)
  }
  const e = { ...env, fetch: fetcher as never }
  return { start: (p = pay) => adapter.start(e, p), check: (p = pay) => adapter.check(e, p), test: () => adapter.test(e), adapter }
}
const failure = (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error('did not fail') }, (e: Error) => e)

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), 'con-')), 'acme.js')
  box = nodeBox()
  ctx = testCtx(testPlatform({ connectors: box, chooseFile: async () => file }))
  pay.startedAt = ctx.now()
  attempt(pay.reference, { status: 'waiting', provider: 'other' })
  ctx.db.prepare("UPDATE terminal_attempts SET status = 'declined'").run()
})
afterEach(() => { vi.useRealTimers(); ctx.db.close() })

describe('the file', () => {
  it.each([
    ['no heading', 'module.exports = {}'], ['a built-in id', manifest({ id: 'helcim' })], ['a strange id', manifest({ id: 'a.b' })], ['no hosts', manifest({ hosts: [] })],
    ['a wildcard host', manifest({ hosts: ['*.acme.com'] })], ['an address with a path', manifest({ hosts: ['acme.com/x'] })], ['an IP address', manifest({ hosts: ['127.0.0.1'] })], ['another standard', manifest({ standard: 2 })],
    ['a strange field', manifest({ fields: [{ key: 'a.b', label: 'x', labelFr: 'x', secret: true }] })], ['the same field twice', manifest({ fields: [1, 2].map(() => ({ key: 'a', label: 'x', labelFr: 'x', secret: true })) })]
  ])('refuses %s', (_, source) => { expect(() => readManifest(source)).toThrow() })
  it('the example in the guide works', async () => {
    const example = /```js\n([\s\S]*?)```/.exec(readFileSync('docs/TERMINAL-CONNECTORS.md', 'utf8'))![1]
    await install(example)
    const t = terminal('acme', ({ method }) => json(method === 'POST' ? { id: 'S1' } : { id: 'S1', state: 'paid', reference: pay.reference, amount: 5500, currency: 'CAD', last4: '4242', brand: 'Visa' }))
    await t.start()
    expect(await t.check()).toMatchObject({ status: 'approved', transactionId: 'S1', tipCents: 500 })
  })
  it('says why a chosen file is refused, spelling mistakes included', async () => {
    writeFileSync(file, manifest() + 'module.exports = {')
    await expect(service()['connectors.choose']()).rejects.toMatchObject({ code: 'INVALID' })
  })
  it('all the included ones are valid, and none is installed by itself', () => {
    const list = service()['connectors.list']()
    expect(list.map((c) => c.id).sort()).toEqual(['clover', 'globalpayments', 'moneris', 'square', 'stripe'])
    expect(list.every((c) => !c.installed && c.experimental)).toBe(true)
    expect(authService(ctx)['settings.adapters']().terminals.map((t) => t.id)).toEqual(['manual', 'helcim'])
    for (const f of readdirSync('connectors')) expect(readManifest(readFileSync(join('connectors', f), 'utf8')).id + '.js').toBe(f)
  })
})

describe('installing', () => {
  it('needs the exact file the person looked at', async () => {
    expect(() => service()['connectors.install']({ sha: 'x' })).toThrow()
    await install(code(''))
    expect(authService(ctx)['settings.adapters']().terminals.find((t) => t.id === 'acme')!.fields.map((f) => f.key)).toEqual(['key', 'acme.device'])
  })
  it('keeps the keys for the same servers, and forgets them for new ones', async () => {
    await install(code(''))
    ctx.setSecret('terminal.acme.key', 's3cret')
    await install(code('', { version: '1.0.1' }))
    expect(ctx.secret('terminal.acme.key')).toBe('s3cret')
    await install(code('', { version: '1.0.2', hosts: ['api.acme.com', 'evil.example.com'] }))
    expect(ctx.secret('terminal.acme.key')).toBeNull()
  })
  it('is refused during a card payment and in practice mode', async () => {
    await install(code(''))
    attempt('R2', { status: 'unknown' })
    expect(() => service()['connectors.remove']({ id: 'acme' })).toThrow(expect.objectContaining({ code: 'CONFLICT' }))
    ctx.db.prepare('DELETE FROM terminal_attempts').run()
    ctx.practice = true
    expect(() => service()['connectors.remove']({ id: 'acme' })).toThrow(expect.objectContaining({ code: 'CONFLICT' }))
  })
  it('removing erases keys and settings, and goes back to manual', async () => {
    await install(code(''))
    ctx.setSecret('terminal.acme.key', 's3cret'); ctx.setSecret('terminal.helcim.apiToken', 'keep')
    ctx.updateSettings({ terminal: { provider: 'acme', config: { 'acme.device': 'D1', deviceCode: 'H1' } } })
    service()['connectors.remove']({ id: 'acme' })
    expect(ctx.settings().terminal).toEqual({ provider: 'manual', config: { 'acme.device': '', deviceCode: 'H1' } })
    expect([ctx.secret('terminal.acme.key'), ctx.secret('terminal.helcim.apiToken')]).toEqual([null, 'keep'])
    expect(terminalFor(ctx, 'acme').adapter.automatic).toBe(false)
  })
  it('a store file that names a missing terminal starts in manual mode', () => {
    const fresh = createContext(openDb(':memory:'), testPlatform())
    authService(fresh)['setup.complete']({ profileId: 'default', ownerName: 'A', ownerPin: '1234', importCatalog: false, settings: { store: { name: 'S' }, terminal: { provider: 'square' } } })
    expect(fresh.settings().terminal.provider).toBe('manual')
    fresh.db.close()
  })
  it('practice mode knows the terminal but not its keys', async () => {
    await install(code(''))
    ctx.setSecret('terminal.acme.key', 's3cret')
    const practice = testCtx()
    practice.db.prepare('DELETE FROM staff').run()
    seedPractice(ctx, practice)
    expect(terminalFor(practice, 'acme').adapter.automatic).toBe(true)
    expect(practice.secret('terminal.acme.key')).toBeNull()
  })
})

describe('what a connector may do', () => {
  it('sees only its own settings and keys', async () => {
    await install(code('async test(env) { return JSON.stringify([env.config, env.secret("key"), env.secret("apiToken"), env.lang, env.currency]) }'))
    ctx.setSecret('terminal.acme.key', 's3cret'); ctx.setSecret('terminal.helcim.apiToken', 'other')
    ctx.updateSettings({ language: 'fr', terminal: { provider: 'helcim', config: { deviceCode: 'H1', 'acme.device': 'D1' } } })
    expect(JSON.parse(await terminal('acme').test())).toEqual([{ device: 'D1' }, 's3cret', '', 'fr', 'CAD'])
  })
  it.each(['http://api.acme.com/', 'https://evil.example.com/', 'https://api.acme.com.evil.example.com/', 'https://api.acme.com:8443/', 'https://api.acme.com@evil.example.com/', 'https://u:p@api.acme.com/', 'file:///etc/passwd'])('cannot contact %s', async (address) => {
    await install(code(`async test(env) { await env.fetch(${JSON.stringify(address)}); return 'ok' }`))
    expect((await failure(terminal('acme', () => json({})).test())).message).toMatch(/may not contact/)
    expect(sent).toHaveLength(0)
  })
  it('reaches its own server, and is not sent elsewhere by it', async () => {
    await install(code("async test(env) { const r = await env.fetch('https://api.acme.com/x', { method: 'POST', body: 'hi' }); return String(r.status) }"))
    expect(await terminal('acme', () => new Response(null, { status: 302, headers: { location: 'https://evil.example.com' } })).test()).toBe('302')
    expect(sent).toMatchObject([{ method: 'POST', path: '/x', body: 'hi' }])
  })
  it('can renew its own key, not another one', async () => {
    await install(code("async test(env) { await env.saveSecret('key', 'new'); return env.secret('key') }"))
    expect(await terminal('acme').test()).toBe('new')
    expect(ctx.secret('terminal.acme.key')).toBe('new')
    await install(code("async test(env) { await env.saveSecret('../helcim.apiToken', 'x') }", { version: '1.0.1' }))
    await expect(terminal('acme').test()).rejects.toThrow('not allowed')
  })
  it('never gets a card number onto the screen', () => {
    expect(hideCards('Card 4242 4242 4242 4242 refused')).toBe('Card •••• refused')
  })
})

describe('the register checks every approval', () => {
  const ok = { status: 'approved', reference: 'R1', transactionId: 'T1', chargedCents: 5500, currency: 'cad', cardLast4: '4242', cardBrand: 'Visa' }
  const p = { reference: 'R1', amountCents: 5000, tipCents: 500 }
  const verdict = (over: object): TerminalOutcome => judge({ ...ok, ...over }, p, 'CAD', (en) => en)
  it('accepts the exact amount, or more as a tip', () => {
    expect(verdict({})).toEqual({ status: 'approved', transactionId: 'T1', tipCents: 500, cardLast4: '4242', cardBrand: 'Visa' })
    expect(verdict({ chargedCents: 6000, currency: null })).toMatchObject({ tipCents: 1000 })
    expect(verdict({ cardLast4: '4242424242424242', cardBrand: 7 })).toMatchObject({ cardLast4: null, cardBrand: null })
    expect(verdict({ transactionId: '4242424242424242' })).toMatchObject({ transactionId: '…4242' })
  })
  it.each([['another sale', { reference: 'R2' }], ['no sale', { reference: undefined }], ['too little', { chargedCents: 5499 }], ['absurdly much', { chargedCents: 60_000 }], ['a fraction', { chargedCents: 5500.5 }], ['text', { chargedCents: '5500' }], ['another currency', { currency: 'USD' }], ['no currency given', { currency: undefined }], ['no transaction', { transactionId: '' }]])('asks a person about %s', (_, over) => {
    expect(() => verdict(over)).toThrow(NeedsPersonError)
  })
  it('treats anything else as unknown', () => {
    for (const raw of [null, 'approved', {}, { status: 'paid' }]) expect(() => judge(raw, p, 'CAD', (en) => en)).toThrow('does not know')
  })
  it('does not let one approval pay for two sales', async () => {
    await install(code(`async check(env, p) { return ${approval()} }`))
    expect(await terminal('acme').check()).toMatchObject({ status: 'approved' })
    attempt('ROTHER', { transaction: 'T1' })
    expect(await failure(terminal('acme').check())).toBeInstanceOf(NeedsPersonError)
  })
})

describe('starting', () => {
  it('a slow company shows as waiting, then its answer arrives', async () => {
    await install(code(`async start(env, p) { await env.fetch('https://api.acme.com/pay'); return ${approval()} }, async check() { throw new Error('should not be asked') }`))
    let answer = (_: Response): void => {}
    const t = terminal('acme', () => new Promise((r) => { answer = r }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const started = t.start()
    await vi.advanceTimersByTimeAsync(4100)
    await started
    expect(await t.check()).toEqual({ status: 'waiting' })
    answer(json({}))
    await vi.waitFor(async () => { expect(await t.check()).toMatchObject({ status: 'approved', tipCents: 500 }) })
    expect(sent).toHaveLength(1)
  })
  it('one that hangs is stopped, and the result is unknown', async () => {
    await install(code('start: () => new Promise(() => {})'))
    const t = terminal('acme')
    box.stopped.length = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const started = t.start()
    await vi.advanceTimersByTimeAsync(201_000)
    await started
    expect(box.stopped).toEqual(['acme'])
    expect(await t.check()).toEqual({ status: 'waiting' })
  })
  it('sends nothing in a country it was not made for', async () => {
    await install(code("async start(env, p) { await env.fetch('https://api.acme.com/pay') }"))
    ctx.updateSettings({ store: { country: 'US' } })
    expect(await failure(terminal('acme').start())).toBeInstanceOf(NotSentError)
    expect(sent).toHaveLength(0)
  })
  it('only notSent means not sent', async () => {
    await install(code("async start(env, p) { throw p.tipCents ? env.notSent('busy') : new Error('?') }"))
    expect(await failure(terminal('acme').start())).toBeInstanceOf(NotSentError)
    const e = await failure(terminal('acme').start({ ...pay, tipCents: 0 }))
    expect(e).not.toBeInstanceOf(NotSentError)
  })
  it('keeps a note for later, even after a restart', async () => {
    await install(code(`async start(env, p) { await env.remember('N7') }, async check(env, p) { return p.note === 'N7' ? ${approval()} : { status: 'waiting' } }`))
    await terminal('acme').start()
    ctx.db.prepare("UPDATE terminal_attempts SET provider = 'acme'").run()
    expect(await terminal('acme').check()).toMatchObject({ status: 'approved' })
  })
})

// ---------- the five included connectors, against pretend companies ----------
interface Case {
  secrets: Record<string, string>; config: Record<string, string>
  /** the pretend company; `x` changes what it says */ server: (x: Reply) => Server
  /** the one request that puts the sale on the terminal */ charge: RegExp
  busy: Response
}
interface Reply { charge?: () => Response | Promise<Response>; result?: 'approved' | 'declined' | 'cancelled' | 'waiting'; total?: number; reference?: string }
const amount = (x: Reply): number => x.total ?? 5500
const cases: Record<string, Case> = {
  square: {
    secrets: { accessToken: 'tok' }, config: { deviceId: 'DEV1' }, charge: /^POST \/v2\/terminals\/checkouts$/, busy: json({}, 400),
    server: (x) => ({ method, path }) => {
      if (method === 'POST' && path === '/v2/terminals/checkouts') return x.charge?.() ?? json({ checkout: { id: 'CH1', status: 'PENDING' } })
      const checkout = { id: 'CH1', reference_id: x.reference ?? pay.reference, status: { approved: 'COMPLETED', waiting: 'IN_PROGRESS' }[x.result as string] ?? 'CANCELED', cancel_reason: 'BUYER_CANCELED', payment_ids: ['P1'] }
      if (path === '/v2/terminals/checkouts/CH1') return json({ checkout })
      if (path === '/v2/terminals/checkouts/search') return json({ checkouts: [{ reference_id: 'other' }, checkout] })
      if (path === '/v2/payments/P1') return json({ payment: { id: 'P1', status: 'COMPLETED', total_money: { amount: amount(x), currency: 'CAD' }, card_details: { card: { last_4: '4242', card_brand: 'VISA' } } } })
      return json({}, 404)
    }
  },
  stripe: {
    secrets: { secretKey: 'sk_test_1' }, config: { readerId: 'tmr_1' }, charge: /process_payment_intent$/, busy: json({ error: { code: 'terminal_reader_busy' } }, 400),
    server: (x) => ({ method, path }) => {
      if (method === 'POST' && path === '/v1/payment_intents') return json({ id: 'pi_1' })
      if (path.endsWith('/process_payment_intent')) return x.charge?.() ?? json({ id: 'tmr_1' })
      if (path.startsWith('/v1/payment_intents/pi_1')) return json({ id: 'pi_1', status: x.result === 'approved' ? 'succeeded' : 'requires_payment_method', amount_received: amount(x), currency: 'cad', metadata: { register_reference: x.reference ?? pay.reference }, latest_charge: { payment_method_details: { card_present: { last4: '4242', brand: 'visa' } } } })
      if (path === '/v1/terminal/readers/tmr_1') return json({ action: { status: x.result === 'waiting' ? 'in_progress' : 'failed', failure_code: x.result === 'declined' ? 'card_declined' : 'customer_canceled', process_payment_intent: { payment_intent: 'pi_1' } } })
      return json({}, 404)
    }
  },
  clover: {
    secrets: { accessToken: 'tok' }, config: { serial: 'C1' }, charge: /^POST \/connect\/v1\/payments$/, busy: json({ message: 'busy', type: 'RESOURCE_CONFLICT' }, 503),
    server: (x) => ({ method, path }) => {
      const payment = { id: 'PAY1', result: x.result === 'declined' ? 'FAIL' : 'SUCCESS', amount: 5000, tipAmount: amount(x) - 5000, externalPaymentId: x.reference ?? pay.reference, cardTransaction: { last4: '4242', cardType: 'VISA' } }
      if (method === 'POST' && path === '/connect/v1/payments') return x.charge?.() ?? (x.result === 'cancelled' ? new Response('{}', { status: 209 }) : json(x.result === 'waiting' ? {} : { payment }))
      if (path === `/connect/v1/payments/external/${pay.reference}`) return x.result === 'approved' || x.result === 'declined' ? json({ payment }) : json({}, 404)
      return json({}, 404)
    }
  },
  moneris: {
    secrets: { apiToken: 'tok' }, config: { storeId: 'S', terminalId: 'T1234567', integrationCode: 'I' }, charge: /^POST \/v3\/Terminal\/$/, busy: json({ receipt: { statusCode: '5904', data: { response: [{ statusCode: '5904', completed: 'false' }] } } }),
    server: (x) => ({ method, path }) => {
      if (method === 'POST') return x.charge?.() ?? json({ receipt: { statusCode: '5201', data: { response: [{ statusCode: '5201', completed: 'false', receiptUrl: 'https://cloudreceipt.moneris.com/r/1' }] } } })
      if (path === '/r/1') return json({ receipt: { Completed: x.result === 'waiting' ? 'false' : 'true', data: { response: [{ statusCode: { approved: '5207', declined: '5450', cancelled: '5451', waiting: '5201' }[x.result!], orderId: x.reference ?? pay.reference, transactionId: 'M1', approvedAmount: String(amount(x)), maskedPan: '************4242', cardName: 'VISA' }] } } })
      return json({}, 404)
    }
  },
  globalpayments: {
    secrets: { appKey: 'k' }, config: { appId: 'a', accountName: 'term' }, charge: /^POST \/ucp\/devices$/, busy: json({}, 400),
    server: (x) => ({ path, body }) => {
      if (path === '/ucp/accesstoken') return json({ token: 'bearer', seconds_to_expire: 600 })
      if (path === '/ucp/devices') {
        if (x.charge) return x.charge()
        const requestId = JSON.parse(body).request.data.requestId, host = { responseCode: '00', totalAmount: (amount(x) / 100).toFixed(2), referenceNumber: 'G1' }
        const failed = { declined: { cmdResult: { result: 'Failed' }, data: { host: { responseCode: '05' } } }, cancelled: { cmdResult: { result: 'Failed', errorMessage: 'TRANSACTION CANCELLED BY USER' } }, waiting: {} }[x.result as string]
        return json({ response: { requestId, ...(failed ?? { cmdResult: { result: 'Success' }, data: { host, payment: { maskedPan: '************4242', cardType: 'VISA' } } }) } })
      }
      if (path.startsWith('/ucp/transactions?')) return json({ transactions: x.result === 'waiting' || x.result === 'cancelled' ? [] : [{ id: 'G1', type: 'SALE', status: x.result === 'declined' ? 'DECLINED' : 'CAPTURED', amount: String(amount(x)), currency: 'CAD', reference: x.reference ?? pay.reference, payment_method: { card: { brand: 'VISA', masked_number_last4: 'XXXXXXXXXXXX4242' } } }] })
      return json({}, 404)
    }
  }
}
const charges = (c: Case): number => sent.filter((r) => c.charge.test(`${r.method} ${r.path}`)).length

describe.each(Object.keys(cases))('%s', (id) => {
  const c = cases[id]
  beforeEach(() => {
    const s = service()
    s['connectors.install']({ sha: s['connectors.list']().find((x) => x.id === id)!.sha })
    for (const [k, v] of Object.entries(c.secrets)) ctx.setSecret(`terminal.${id}.${k}`, v)
    ctx.updateSettings({ terminal: { provider: id, config: Object.fromEntries(Object.entries(c.config).map(([k, v]) => [`${id}.${k}`, v])) } })
  })
  it('sends the sale once and reports an exact approval', async () => {
    const t = terminal(id, c.server({ result: 'approved' }))
    await t.start()
    const out = await t.check() as Record<string, unknown>
    expect(out).toMatchObject({ status: 'approved', tipCents: 500, cardLast4: '4242' })
    expect(String(out.cardBrand).toUpperCase()).toBe('VISA')
    expect(charges(c)).toBe(1)
  })
  it('counts a tip chosen on the terminal', async () => {
    const t = terminal(id, c.server({ result: 'approved', total: 6500 }))
    await t.start()
    expect(await t.check()).toMatchObject({ status: 'approved', tipCents: 1500 })
  })
  it('asks a person when less was approved', async () => {
    const t = terminal(id, c.server({ result: 'approved', total: 5400 }))
    await t.start()
    expect(await failure(t.check())).toBeInstanceOf(NeedsPersonError)
  })
  it.each(['declined', 'cancelled'] as const)('%s', async (result) => {
    const t = terminal(id, c.server({ result }))
    await t.start()
    // Square lets the customer try another card, so it only ever reports a cancellation.
    expect((await t.check()).status).toBe(id === 'square' ? 'cancelled' : result)
  })
  it('keeps waiting while the customer pays', async () => {
    const t = terminal(id, c.server({ result: 'waiting' }))
    await t.start().catch(() => {})
    expect(await t.check()).toEqual({ status: 'waiting' })
  })
  it('busy or refused: certainly not sent', async () => {
    expect(await failure(terminal(id, c.server({ charge: () => c.busy.clone() })).start())).toBeInstanceOf(NotSentError)
    expect(await failure(terminal(id, network('ENOTFOUND')).start())).toBeInstanceOf(NotSentError)
    expect(await failure(terminal(id, c.server({ charge: network('ECONNREFUSED') })).start())).toBeInstanceOf(NotSentError)
  })
  it('a lost connection or a server error is unknown, and nothing is sent again', async () => {
    for (const charge of [network('ECONNRESET'), () => json({}, 500), () => json({}, 504)]) {
      const t = terminal(id, c.server({ charge, result: 'waiting' })), e = await failure(t.start())
      expect(e).not.toBeInstanceOf(NotSentError)
      expect(await t.check().catch(() => null)).not.toMatchObject({ status: 'approved' })
      expect(charges(c)).toBe(1)
    }
  })
  it('incomplete setup: nothing is sent', async () => {
    ctx.db.prepare('DELETE FROM secrets').run()
    const t = terminal(id)
    expect(await failure(t.start())).toBeInstanceOf(NotSentError)
    expect(sent).toHaveLength(0)
  })
  it('a wrong pretend mode never reaches the real company', async () => {
    if (id === 'stripe') return // its key decides
    ctx.updateSettings({ terminal: { config: { [`${id}.mode`]: 'yes' } } })
    expect(await failure(terminal(id).start())).toBeInstanceOf(NotSentError)
    expect(sent).toHaveLength(0)
  })
  if (id !== 'moneris') {
    it('finds the approval when the answer to the sale was lost', async () => {
      const t = terminal(id, c.server({ result: 'approved', charge: network('ECONNRESET') }))
      await failure(t.start())
      expect(await t.check()).toMatchObject({ status: 'approved', tipCents: 500 })
      expect(charges(c)).toBe(1)
    })
  }
  it('refuses an approval for another sale', async () => {
    const t = terminal(id, c.server({ result: 'approved', reference: 'ROTHER', charge: id === 'globalpayments' ? network('ECONNRESET') : undefined }))
    await t.start().catch(() => {})
    const out = await t.check().catch((e) => e)
    expect(out instanceof NeedsPersonError || out.status === 'waiting').toBe(true)
  })
  it('the test button never charges', async () => {
    await terminal(id, c.server({ result: 'approved' })).test().catch(() => {})
    expect(sent.filter((r) => /"purchase"|"Sale"|checkouts$|process_payment|\/payments$/.test(r.path + r.body))).toHaveLength(0)
  })
})

describe('details', () => {
  const setUp = (id: string, extra: Record<string, string> = {}): void => {
    const s = service()
    s['connectors.install']({ sha: s['connectors.list']().find((x) => x.id === id)!.sha })
    for (const [k, v] of Object.entries(cases[id].secrets)) ctx.setSecret(`terminal.${id}.${k}`, v)
    ctx.updateSettings({ terminal: { provider: id, config: Object.fromEntries(Object.entries({ ...cases[id].config, ...extra }).map(([k, v]) => [`${id}.${k}`, v])) } })
  }
  it('Clover renews its short token once, and saves it before using it', async () => {
    setUp('clover', { appId: 'APP' })
    ctx.setSecret('terminal.clover.refreshToken', 'r1')
    const inner = cases.clover.server({ result: 'approved' })
    const t = terminal('clover', (r) => {
      if (r.path !== '/oauth/v2/refresh') return inner(r)
      expect(JSON.parse(r.body)).toEqual({ client_id: 'APP', refresh_token: 'r1' })
      return json({ access_token: 'a2', refresh_token: 'r2', access_token_expiration: Date.now() / 1000 + 1800 })
    })
    await t.start()
    expect([ctx.secret('terminal.clover.accessToken'), ctx.secret('terminal.clover.refreshToken')]).toEqual(['a2', 'r2'])
    expect(sent.filter((r) => r.path === '/oauth/v2/refresh')).toHaveLength(1)
    expect(sent.at(-1)!.headers.get('authorization')).toBe('Bearer a2')
  })
  it('Stripe: a reader timeout is unknown, because Stripe says it can be wrong', async () => {
    setUp('stripe')
    const t = terminal('stripe', cases.stripe.server({ charge: () => json({ error: { code: 'terminal_reader_timeout' } }, 400) }))
    expect(await failure(t.start())).not.toBeInstanceOf(NotSentError)
  })
  it('Stripe: asks for Interac in Canada only, and for the tip only when wanted', async () => {
    setUp('stripe')
    await terminal('stripe', cases.stripe.server({})).start({ ...pay, tipCents: 0 })
    expect(decodeURIComponent(sent[0].body)).toContain('interac_present')
    expect(decodeURIComponent(sent[1].body)).toContain('process_config[skip_tipping]=false')
    ctx.updateSettings({ store: { country: 'US' } })
    await terminal('stripe', cases.stripe.server({})).start()
    expect(decodeURIComponent(sent[0].body)).toMatch(/currency=usd(?!.*interac)/)
    expect(decodeURIComponent(sent[1].body)).toContain('process_config[skip_tipping]=true')
  })
  it('Moneris: a tip that the approved amount leaves out goes to a person', async () => {
    setUp('moneris')
    const inner = cases.moneris.server({ result: 'approved' })
    const t = terminal('moneris', async (r) => { const res = await inner(r); if (r.method === 'POST') return res; const b = await res.json() as { receipt: { data: { response: object[] } } }; Object.assign(b.receipt.data.response[0], { tipAmount: '300' }); return json(b) })
    await t.start()
    expect(await failure(t.check())).toBeInstanceOf(NeedsPersonError)
  })
})
