import { describe, expect, it, vi } from 'vitest'
import { helcim, idempotencyKey } from '../src/main/adapters/terminals/helcim'
import { NeedsPersonError } from '../src/main/adapters/terminals/errors'
import { NotSentError, type AdapterEnv } from '../src/main/adapters/types'

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
function env(fetchImpl: () => Promise<Response>, config: Record<string, string> = { deviceCode: 'DEV1' }): AdapterEnv & { fetch: ReturnType<typeof vi.fn> } {
  return { config, secret: (k) => (k === 'apiToken' ? 'tok' : null), fetch: vi.fn(fetchImpl) as never }
}
const pay = { reference: 'ref-123', amountCents: 5000, tipCents: 500, startedAt: '2026-01-01T00:00:00.000Z' }
const row = (over: Record<string, unknown> = {}) => ({ transactionId: 111, invoiceNumber: 'ref-123', type: 'purchase', status: 'APPROVED', amount: 55, cardNumber: '4242********4242', cardType: 'VI', ...over })
const check = (rows: unknown) => helcim.check(env(async () => json(rows)), pay)
const failStart = async (e: AdapterEnv): Promise<Error> => helcim.start(e, pay).then(() => { throw new Error('did not fail') }, (x: Error) => x)
const network = (code: string) => async (): Promise<Response> => { throw new TypeError('fetch failed', { cause: { code } }) }

describe('helcim start', () => {
  it('sends the total once with a stable idempotency key', async () => {
    const e = env(async () => new Response(null, { status: 202 }))
    await helcim.start(e, pay)
    await helcim.start(e, pay)
    const [[url, init], [, again]] = e.fetch.mock.calls
    expect(url).toBe('https://api.helcim.com/v2/devices/DEV1/payment/purchase')
    expect(JSON.parse(init.body)).toEqual({ currency: 'CAD', transactionAmount: 55, invoiceNumber: 'ref-123' })
    expect(init.headers['api-token']).toBe('tok')
    expect(init.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{25,36}$/)
    expect(again.headers['idempotency-key']).toBe(init.headers['idempotency-key'])
    expect(idempotencyKey('ref-124')).not.toBe(init.headers['idempotency-key'])
    expect(idempotencyKey('x'.repeat(80))).toHaveLength(32)
  })
  it.each([400, 401, 403, 404, 422])('%i: certainly not sent', async (status) => {
    expect(await failStart(env(async () => json({}, status)))).toBeInstanceOf(NotSentError)
  })
  it.each([409, 429, 500, 502, 503])('%i: unknown', async (status) => {
    const e = await failStart(env(async () => json({}, status)))
    expect(e).not.toBeInstanceOf(NotSentError)
    expect(e.message).toContain('terminal screen')
  })
  it.each(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH'])('%s: certainly not sent', async (code) => {
    expect(await failStart(env(network(code)))).toBeInstanceOf(NotSentError)
  })
  it.each(['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'])('%s: unknown', async (code) => {
    expect(await failStart(env(network(code)))).not.toBeInstanceOf(NotSentError)
  })
  it('a timeout is unknown, and the request has a time limit', async () => {
    const e = env(async () => { throw new DOMException('timed out', 'TimeoutError') })
    expect(await failStart(e)).not.toBeInstanceOf(NotSentError)
    expect(e.fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
    expect(e.fetch).toHaveBeenCalledTimes(1)
  })
  it('does not call anything when setup is incomplete', async () => {
    const e = env(async () => json({}), {})
    expect(await failStart(e)).toBeInstanceOf(NotSentError)
    expect(e.fetch).not.toHaveBeenCalled()
  })
})

describe('helcim check', () => {
  it('approves an exact match, as an array or wrapped in data', async () => {
    const want = { status: 'approved', transactionId: '111', tipCents: 500, cardLast4: '4242', cardBrand: 'Visa' }
    expect(await check([row()])).toEqual(want)
    expect(await check({ data: [row()] })).toEqual(want)
  })
  it('counts a tip added on the terminal', async () => {
    expect(await check([row({ amount: 60.5 })])).toMatchObject({ status: 'approved', tipCents: 1050 })
    expect(await check([row({ amount: 60.5, tipAmount: 5.5 })])).toMatchObject({ tipCents: 1050 })
  })
  it.each([
    ['a lower amount', [row({ amount: 50 })]],
    ['a tip the amount does not include', [row({ tipAmount: 8 })]],
    ['an absurd amount', [row({ amount: 5500 })]],
    ['no amount', [row({ amount: undefined })]],
    ['no transaction id', [row({ transactionId: undefined })]],
    ['another currency', [row({ currency: 'USD' })]],
    ['two approvals', [row(), row({ transactionId: 112 })]],
    ['a reversal', [row(), row({ type: 'reverse', transactionId: 112 })]]
  ])('asks a person when there is %s', async (_, rows) => {
    await expect(check(rows)).rejects.toThrow(/Check the terminal/)
  })
  it('ignores other invoices and non-purchases', async () => {
    for (const rows of [[], [row({ invoiceNumber: 'ref-1234' })], [row({ invoiceNumber: 'REF-123' })], [row({ type: 'refund' })], [row({ status: 'PENDING' })], [null]]) {
      expect(await check(rows)).toEqual({ status: 'waiting' })
    }
  })
  it('a retry after a decline counts; a decline alone is a decline', async () => {
    expect(await check([row({ status: 'DECLINED', transactionId: 1 }), row()])).toMatchObject({ status: 'approved' })
    expect(await check([row({ status: 'DECLINED' })])).toMatchObject({ status: 'declined' })
  })
  it('throws on errors and strange answers', async () => {
    await expect(helcim.check(env(async () => json({}, 500)), pay)).rejects.toThrow()
    await expect(check({ message: 'hello' })).rejects.toThrow()
    for (const status of [401, 403]) await expect(helcim.check(env(async () => json({}, status)), pay)).rejects.toBeInstanceOf(NeedsPersonError)
    await expect(helcim.check(env(async () => new Response('<html>')), pay)).rejects.toThrow()
    await expect(helcim.check(env(network('ECONNRESET')), pay)).rejects.toThrow()
  })
  it('asks for this invoice only', async () => {
    const e = env(async () => json([]))
    await helcim.check(e, pay)
    expect(e.fetch.mock.calls[0][0]).toBe('https://api.helcim.com/v2/card-transactions?invoiceNumber=ref-123')
  })
})

describe('helcim test', () => {
  it('checks the token and says what it did not check', async () => {
    expect(await helcim.test(env(async () => json([]), { deviceCode: 'D', lang: 'en' }))).toContain('does not check the terminal')
    await expect(helcim.test(env(async () => json({}, 401), { lang: 'fr' }))).rejects.toThrow('jeton')
  })
})
