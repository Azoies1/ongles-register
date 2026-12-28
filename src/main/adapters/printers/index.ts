import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/types'

export type PrinterProblem = 'none' | 'config' | 'unreachable' | 'missing' | 'refused' | 'stopped' | 'unplugged'
export class PrinterError extends Error {
  constructor(public problem: PrinterProblem, detail = '') { super(detail || problem) }
}
/** The Mac's own USB printing program. Unlike lpadmin it needs no administrator and leaves no queue that can get stuck. Listing printers takes it 5 seconds, printing does not. */
const USB_TOOL = '/usr/libexec/cups/backend/usb'
export interface FoundPrinters { /** null = the search itself failed */ usb: { uri: string; name: string }[] | null; queues: { name: string; /** its USB printer is not plugged in now */ gone: boolean }[] }

export async function send(settings: Settings, bytes: Buffer): Promise<void> {
  const p = settings.printer
  if (p.driver === 'network') return sendNetwork(p.host.trim(), p.port, bytes)
  if (p.driver === 'usb') return p.queue.startsWith('usb://') ? sendUsb(p.queue, bytes) : sendQueue(p.queue, bytes)
  throw new PrinterError('none')
}

function sendNetwork(host: string, port: number, bytes: Buffer): Promise<void> {
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return Promise.reject(new PrinterError('config'))
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    let done = false, flushed = false
    const finish = (error?: Error): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(new PrinterError('unreachable', error.message))
      else resolve()
    }
    let timer = setTimeout(() => finish(new Error('connect timeout')), 3000)
    socket.on('error', (e) => finish(e))
    socket.once('connect', () => {
      clearTimeout(timer)
      timer = setTimeout(() => finish(new Error('send timeout')), 10_000)
      socket.end(bytes, () => {
        flushed = true
        // Most printers close their side at once; do not wait for the ones that do not.
        clearTimeout(timer)
        timer = setTimeout(() => finish(), 1000)
      })
    })
    socket.on('close', () => finish(flushed ? undefined : new Error('closed early')))
    socket.resume()
  })
}

/** Never through a shell. `enough`: stop the command once it reports one of these; the caller finds it in the error's message. */
function run(command: string, args: string[], more: Record<string, string> = {}, enough: string[] = []): Promise<string> {
  const env = { ...process.env, LC_ALL: 'C', ...more }
  return new Promise((resolve, reject) => {
    // SIGKILL: a job given up on must not come out later.
    const child = execFile(command, args, { env, timeout: 30_000, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (!error) return resolve(String(stdout))
      const problem = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : error.killed ? 'unreachable' : 'refused'
      reject(new PrinterError(problem, String(stderr || error.message).trim()))
    })
    let log = '', stopped = false
    if (enough.length) child.stderr?.on('data', (d) => {
      log += d
      if (!stopped && enough.some((x) => log.includes(x))) { stopped = true; child.kill() }
    })
  })
}
async function withFile(bytes: Buffer, job: (file: string) => Promise<unknown>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'receipt-'))
  try {
    const file = join(dir, 'job.bin')
    await writeFile(file, bytes)
    await job(file)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function sendQueue(queue: string, bytes: Buffer): Promise<void> {
  if (!/^[A-Za-z0-9_.-]+$/.test(queue) || queue.startsWith('-')) throw new PrinterError('config')
  // lp happily accepts jobs for a stopped queue and prints them much later, drawer kick included.
  const state = await run('lpstat', ['-p', queue]).catch((e: PrinterError) => { if (e.problem === 'refused') throw new PrinterError('config', e.message); return '' })
  if (/\bdisabled\b/i.test(state)) throw new PrinterError('stopped')
  const uri = (await installed()).find((q) => q.name === queue)?.uri
  if (uri?.startsWith('usb://') && !(await usbPrinters().catch(() => [uri])).includes(uri)) throw new PrinterError('unplugged')
  await withFile(bytes, (file) => run('lp', ['-d', queue, '-o', 'raw', file]))
}

const model = (uri: string): string => uri.split('?')[0]
const usbName = (uri: string): string => {
  const path = model(uri).slice('usb://'.length)
  try { return decodeURIComponent(path).replace(/\//g, ' ') } catch { return path }
}
const usbPrinters = async (): Promise<string[]> => [...(await run(USB_TOOL, [])).matchAll(/^direct (usb:\/\/\S+)/gm)].map((m) => m[1])
/** The saved printer, or the only one of the same model: the address can change with the USB socket. */
function plugged(uri: string, now: string[]): string | undefined {
  const same = now.filter((u) => model(u) === model(uri))
  return now.includes(uri) ? uri : same.length === 1 ? same[0] : undefined
}

/** false = that printer is not there, and nothing was sent */
async function usbJob(uri: string, file: string, size: number): Promise<boolean> {
  // The tool says `sent` once the printer has taken every byte. It then waits 7 more seconds for a reply that receipt
  // printers never send, and the next job (a receipt after the drawer) would wait too. So stop it there.
  // It says `absent` after a second without finding the printer, and would then wait for it forever.
  const sent = `DEBUG: Sent ${size} bytes`, absent = 'STATE: +offline-report'
  try { await run(USB_TOOL, ['1', 'register', 'Receipt', '1', '', file], { DEVICE_URI: uri }, [sent, absent]) } catch (e) {
    const { problem, message } = e as PrinterError
    if (problem !== 'unreachable') throw e
    if (message.includes(absent) && !message.includes('DEBUG: Opening connection')) return false
    if (!message.includes(sent)) throw e
  }
  return true
}
async function sendUsb(saved: string, bytes: Buffer): Promise<void> {
  await withFile(bytes, async (file) => {
    if (await usbJob(saved, file, bytes.length)) return
    const uri = plugged(saved, await usbPrinters())
    if (!uri || !(await usbJob(uri, file, bytes.length))) throw new PrinterError('unplugged')
  })
}

const installed = async (): Promise<{ name: string; uri: string }[]> =>
  [...(await run('lpstat', ['-v']).catch(() => '')).matchAll(/^device for (\S+): (\S+)/gm)].map(([, name, uri]) => ({ name, uri }))

export async function discover(): Promise<FoundPrinters> {
  const [usb, queues] = await Promise.all([
    usbPrinters().catch((e) => { console.error('usb search', e); return null }),
    installed()
  ])
  return {
    usb: usb && usb.map((uri) => ({ uri, name: usbName(uri) })),
    queues: queues.map(({ name, uri }) => ({ name, gone: !!usb && uri.startsWith('usb://') && !usb.includes(uri) }))
  }
}

/** Only a printer the computer itself reports can be chosen. */
export async function checkUsb(uri: string): Promise<string> {
  if (!(await usbPrinters()).includes(uri)) throw new PrinterError('unplugged')
  return uri
}
