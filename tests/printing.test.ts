import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discover, send, setupUsb } from '../src/main/adapters/printers'
import { kickDrawer, printingService, printReceipt } from '../src/main/services/printing'
import { testCtx } from './helpers'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))
vi.mock('../src/main/services/sales', () => ({
  loadSale: (_: unknown, id: string) => ({ id, number: 7, type: 'sale', refundOfNumber: null, cashierName: 'A', customerName: null, createdAt: new Date().toISOString(), subtotalCents: 100, discountCents: 0, taxes: [], totalCents: 100, tipCents: 0, roundingCents: 0, payments: [], lines: [] })
}))
vi.mock('../src/main/services/shifts', () => ({ shiftReport: vi.fn() }))
vi.mock('../src/main/services/reports', () => ({ runReport: vi.fn() }))
vi.mock('../src/main/services/giftcards', () => ({ giftBalance: vi.fn() }))

let server: Server, port = 0
let received: Buffer[] = []
beforeEach(async () => {
  received = []
  server = createServer((s) => {
    const chunks: Buffer[] = []
    s.on('data', (d) => chunks.push(d))
    s.on('end', () => { received.push(Buffer.concat(chunks)); s.end() })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as { port: number }).port
})
afterEach(() => { server.close(); vi.mocked(execFile).mockReset() })
const printerCtx = () => {
  const ctx = testCtx()
  ctx.updateSettings({ printer: { driver: 'network', host: '127.0.0.1', port } })
  return ctx
}
/** Fake the CUPS commands. */
function cups(answers: Record<string, string | Error>): string[][] {
  const calls: string[][] = []
  vi.mocked(execFile).mockImplementation(((cmd: string, args: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
    calls.push([cmd, ...args])
    const a = answers[cmd] ?? ''
    if (a instanceof Error) cb(a, '', a.message)
    else cb(null, a, '')
  }) as never)
  return calls
}

describe('printing', () => {
  it('delivers whole jobs to a network printer, one at a time', async () => {
    const ctx = printerCtx()
    const results = await Promise.all([printReceipt(ctx, 'a'), printReceipt(ctx, 'b'), kickDrawer(ctx)])
    expect(results.every((r) => r.ok)).toBe(true)
    await vi.waitFor(() => expect(received).toHaveLength(3))
    expect(received.map((b) => [...b.subarray(-5)])).toContainEqual([0x1b, 0x70, 0, 25, 250])
  })
  it('labels a second print as a copy', async () => {
    const ctx = printerCtx()
    await printReceipt(ctx, 'a')
    await printReceipt(ctx, 'a')
    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(received[0].toString('latin1')).not.toContain('COPY')
    expect(received[1].toString('latin1')).toContain('COPY')
  })
  it('explains in the store language instead of throwing', async () => {
    const ctx = printerCtx()
    server.close()
    const r = await printReceipt(ctx, 'a')
    expect(r.ok).toBe(false)
    expect(r.message).toContain('turned on')
    ctx.updateSettings({ language: 'fr' })
    expect((await printReceipt(ctx, 'a')).message).toContain('allumée')
    ctx.updateSettings({ printer: { driver: 'none' } })
    expect((await printingService(ctx)['print.test']()).message).toContain('Aucune imprimante')
  })
  it('audits the drawer and never opens it in practice mode', async () => {
    const ctx = printerCtx()
    ctx.practice = true
    expect((await printingService(ctx)['drawer.open']({ reason: 'change' })).ok).toBe(true)
    expect(ctx.db.prepare("SELECT detail FROM audit WHERE action = 'drawer.open'").get()).toEqual({ detail: 'change' })
    await new Promise((r) => setTimeout(r, 50))
    expect(received).toHaveLength(0)
  })
  it('prints over USB with lp and no shell, and refuses odd queue names', async () => {
    const ctx = testCtx()
    ctx.updateSettings({ printer: { driver: 'usb', queue: 'RegisterReceipt' } })
    const calls = cups({})
    await send(ctx.settings(), Buffer.from('x'))
    expect(calls.map((c) => c[0])).toEqual(['lpstat', 'lp'])
    expect(calls[1].slice(1, 5)).toEqual(['-d', 'RegisterReceipt', '-o', 'raw'])
    ctx.updateSettings({ printer: { queue: 'a; rm -rf /' } })
    await expect(send(ctx.settings(), Buffer.from('x'))).rejects.toMatchObject({ problem: 'config' })
    expect(calls).toHaveLength(2)
  })
  it('does not queue a job on a paused printer', async () => {
    const ctx = testCtx()
    ctx.updateSettings({ printer: { driver: 'usb', queue: 'Q' } })
    const calls = cups({ lpstat: 'printer Q disabled since today -' })
    await expect(send(ctx.settings(), Buffer.from('x'))).rejects.toMatchObject({ problem: 'stopped' })
    expect(calls).toHaveLength(1)
  })
  it('discovers and sets up only printers the computer reports', async () => {
    const calls = cups({ lpstat: 'Office\nRegisterReceipt\n', lpinfo: 'network socket\ndirect usb://EPSON/TM-T20III?serial=1\n' })
    expect(await discover()).toEqual({ queues: ['Office', 'RegisterReceipt'], usb: [{ uri: 'usb://EPSON/TM-T20III?serial=1', name: 'EPSON TM-T20III' }] })
    await expect(setupUsb('usb://evil')).rejects.toMatchObject({ problem: 'unknown-uri' })
    expect(calls.some((c) => c[0] === 'lpadmin')).toBe(false)
    const ctx = testCtx()
    expect((await printingService(ctx)['printer.setupUsb']({ uri: 'usb://EPSON/TM-T20III?serial=1' })).ok).toBe(true)
    expect(ctx.settings().printer).toMatchObject({ driver: 'usb', queue: 'RegisterReceipt' })
  })
  it('suggests the network cable when macOS refuses the USB queue', async () => {
    cups({ lpinfo: 'direct usb://X/Y\n', lpadmin: new Error('raw queues are not supported') })
    const ctx = testCtx()
    const r = await printingService(ctx)['printer.setupUsb']({ uri: 'usb://X/Y' })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('network cable')
    expect(ctx.settings().printer.driver).toBe('none')
  })
})
