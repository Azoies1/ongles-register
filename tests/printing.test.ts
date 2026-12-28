import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkUsb, discover, send } from '../src/main/adapters/printers'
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

const tool = '/usr/libexec/cups/backend/usb'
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
  it('prints to an installed printer with lp and no shell, and refuses odd queue names', async () => {
    const ctx = testCtx()
    ctx.updateSettings({ printer: { driver: 'usb', queue: 'Office' } })
    const calls = cups({})
    await send(ctx.settings(), Buffer.from('x'))
    expect(calls.map((c) => c[0])).toEqual(['lpstat', tool, 'lpstat', 'lp'])
    expect(calls[3].slice(1, 5)).toEqual(['-d', 'Office', '-o', 'raw'])
    ctx.updateSettings({ printer: { queue: 'a; rm -rf /' } })
    await expect(send(ctx.settings(), Buffer.from('x'))).rejects.toMatchObject({ problem: 'config' })
    expect(calls).toHaveLength(4)
  })
  it('does not queue a job on a paused printer', async () => {
    const ctx = testCtx()
    ctx.updateSettings({ printer: { driver: 'usb', queue: 'Q' } })
    const calls = cups({ lpstat: 'printer Q disabled since today -' })
    await expect(send(ctx.settings(), Buffer.from('x'))).rejects.toMatchObject({ problem: 'stopped' })
    expect(calls).toHaveLength(1)
  })
  const epson = 'usb://EPSON/TM-T20III?serial=1'
  const listed = `direct ${epson} "EPSON TM-T20III" "EPSON TM-T20III USB" "MFG:EPSON;"\n`
  it('finds USB printers without an administrator, marks old entries, and accepts only what is plugged in', async () => {
    const calls = cups({ lpstat: `device for Office: socket://10.0.0.9\ndevice for Old: usb://EPSON/TM-T20III?location=14\n`, [tool]: listed })
    expect(await discover()).toEqual({ usb: [{ uri: epson, name: 'EPSON TM-T20III' }], queues: [{ name: 'Office', gone: false }, { name: 'Old', gone: true }] })
    await expect(checkUsb('usb://evil')).rejects.toMatchObject({ problem: 'unplugged' })
    const ctx = testCtx()
    expect((await printingService(ctx)['printer.setupUsb']({ uri: epson })).ok).toBe(true)
    expect(ctx.settings().printer).toMatchObject({ driver: 'usb', queue: epson })
    expect(calls.some((c) => /lpadmin|lpinfo/.test(c[0]))).toBe(false)
  })
  it('says when the search failed instead of "no printer", and calls nothing old', async () => {
    cups({ [tool]: new Error('not permitted'), lpstat: 'device for Old: usb://A/B\n' })
    expect(await discover()).toEqual({ usb: null, queues: [{ name: 'Old', gone: false }] })
  })
  it('prints straight over USB, also after a move to another socket', async () => {
    const ctx = testCtx()
    const calls = cups({ [tool]: listed })
    ctx.updateSettings({ printer: { driver: 'usb', queue: 'usb://EPSON/TM-T20III?location=14' } })
    await send(ctx.settings(), Buffer.from('x'))
    expect(calls.map((c) => c.slice(0, -1))).toEqual([[], [tool, '1', 'register', 'Receipt', '1', '']])
    expect((vi.mocked(execFile).mock.calls[1][2] as unknown as { env: Record<string, string> }).env.DEVICE_URI).toBe(epson)
  })
  it('refuses an old entry whose printer is gone: the job would only wait', async () => {
    const ctx = testCtx()
    ctx.updateSettings({ printer: { driver: 'usb', queue: 'Old' } })
    const calls = cups({ [tool]: listed, lpstat: 'device for Old: usb:///Other?serial=1\n' })
    await expect(send(ctx.settings(), Buffer.from('x'))).rejects.toMatchObject({ problem: 'unplugged' })
    expect(calls.some((c) => c[0] === 'lp')).toBe(false)
  })
  it('counts a job as printed only when every byte went out before the time limit', async () => {
    const ctx = testCtx()
    ctx.updateSettings({ printer: { driver: 'usb', queue: epson } })
    for (const [sent, ok] of [[5, true], [3, false]] as const) {
      vi.mocked(execFile).mockImplementation(((_c: string, args: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) =>
        args.length ? cb(Object.assign(new Error('killed'), { killed: true }), '', `DEBUG: Sent ${sent} bytes...`) : cb(null, listed, '')) as never)
      const job = send(ctx.settings(), Buffer.from('hello'))
      if (ok) await job
      else await expect(job).rejects.toMatchObject({ problem: 'unreachable' })
    }
  })
  it('does not send to an unplugged printer or guess between two', async () => {
    const ctx = testCtx()
    ctx.updateSettings({ printer: { driver: 'usb', queue: 'usb://EPSON/TM-T20III?serial=9' } })
    let calls = cups({ [tool]: '' })
    const r = await printReceipt(ctx, 'a')
    expect(r.ok).toBe(false)
    expect(r.message).toContain('not found')
    expect(calls).toHaveLength(1)
    calls = cups({ [tool]: listed + listed.replace('serial=1', 'serial=2') })
    await expect(send(ctx.settings(), Buffer.from('x'))).rejects.toMatchObject({ problem: 'unplugged' })
    expect(calls).toHaveLength(1)
  })
})
